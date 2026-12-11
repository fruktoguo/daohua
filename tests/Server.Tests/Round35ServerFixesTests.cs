using System.Reflection;
using System.Text;
using System.Text.Json;
using DaoHua.ComputeNode;
using DaoHua.Ecs;
using Domain.Common;
using Domain.GameData;
using Domain.Market;
using Domain.Persistence;
using Domain.Player;
using Domain.Social;
using Domain.World;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server;
using Server.Clean;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 第 35 轮服务端账本冲销、资产前置移动抵达建筑投影刷新与创建队伍自定义槽位上下界回归单测。
/// </summary>
public sealed class Round35ServerFixesTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 12, 11, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// GA-FIX-20261211-04（ComputeNode 侧）：<c>DeterministicBatchEngine</c> 接收大写十六进制 <c>Checksum</c> 输入时，
    /// 构造 <see cref="StoredSection"/> 统一写入规范化小写校验和，不再在 <c>SectionCodec.DecodeAggregate</c> 固定时间比对处误失败。
    /// </summary>
    [Fact]
    public async Task ComputeNode_DecodeSection_NormalizesUppercaseHexChecksumForSectionCodec()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "节点大写校验和修士", Epoch, catalog.Fingerprint);
        player.SetPresence(PresenceState.Offline, Epoch);
        player.Enqueue(new ActionIntent(new ActionId("cultivation.draw-qi"), 2), Epoch, catalog.Actions);
        var state = player.ExportState();
        var writes = SectionCodec.EncodeAggregateFull(state, Epoch);
        var storedSections = writes.Select(w => new StoredSection(
            w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
            w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt)).ToArray();
        var headChecksum = SectionCodec.ComputeHeadChecksum(storedSections);
        var wireSections = storedSections
            .OrderBy(s => s.SectionKind, StringComparer.Ordinal)
            .Select(s => ComputeSectionCodec.ToWire(s) with { Checksum = s.Checksum.ToUpperInvariant() })
            .ToArray();
        var target = Epoch.AddSeconds(15);
        var serverRequest = new ComputeAdvanceJobRequest(
            PostgresComputeJobRepository.DeriveJobId(state.PlayerId.Value, target.ToUnixTimeMilliseconds()),
            state.PlayerId.Value,
            state.AccountId.Value,
            state.DisplayName,
            Epoch.ToUnixTimeMilliseconds(),
            state.StateVersion,
            Epoch.ToUnixTimeMilliseconds(),
            target.ToUnixTimeMilliseconds(),
            headChecksum,
            catalog.Fingerprint,
            wireSections,
            [],
            $"cold:{state.PlayerId.Value:D}:{target.ToUnixTimeMilliseconds()}");

        var wireJson = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        var wireBytes = JsonSerializer.SerializeToUtf8Bytes(serverRequest, ServerJson.Options);
        var nodeJob = JsonSerializer.Deserialize<AdvanceJobRequest>(wireBytes, wireJson)!;
        var engine = new DeterministicBatchEngine(catalog);
        var result = await engine.AdvanceAsync(nodeJob);
        Assert.True(result.Success, $"{result.ErrorCode}: {result.ErrorMessage}");
        Assert.True(result.TargetStateVersion > state.StateVersion);
    }

    /// <summary>
    /// GA-FIX-20261211-07：<c>ClearWandererStaleOrderBestEffortAsync</c> 清理散修崩溃残留未结买单/卖单时，
    /// 在撤单后同步提交 <c>market.bailout.reclaim:{orderId:D}</c> 负向 <see cref="Server.Clean.AssetDelta"/> 冲销退回款物。
    /// </summary>
    [Fact]
    public async Task ClearWandererStaleOrder_CancelsAndCommitsNegativeReclaimTransactionForBuyAndSell()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        await using var unusedSource = NpgsqlDataSource.Create("Host=127.0.0.1;Database=unused_round35");
        var options = ServerOptions.From(new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ConnectionStrings:daohua"] = "Host=127.0.0.1;Database=unused_round35"
            })
            .Build());
        var marketRepo = new PostgresMarketRepository(unusedSource, options, NullLogger<PostgresMarketRepository>.Instance, catalog);
        var marketRuntime = new MarketRuntime(marketRepo, options, NullLogger<MarketRuntime>.Instance, gameData: catalog);
        var bailoutRepo = new MarketBailoutRepository(unusedSource);
        var economy = new RecordingEconomy();
        using var services = new ServiceCollection().BuildServiceProvider();
        using var bailout = new MarketBailoutService(
            bailoutRepo, marketRuntime, economy, new EmptyAssets(), catalog,
            TestSimulationClock.Fixed(Epoch), services, NullLogger<MarketBailoutService>.Instance);

        var clearCore = typeof(MarketBailoutService).GetMethod(
            "ClearWandererStaleOrderCoreAsync", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var wandererId = new PlayerId(MarketBailoutIdentity.PlayerId);
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"), string.Empty);

        // 1) 残留部分成交买单（单价 50，剩余 4 份 => 撤单退回 200 灵石，必须提交 -200 灵石冲销）
        var buyBook = new OrderBook(instrument);
        var buyPlacement = buyBook.Place(new PlaceOrderRequest(
            OrderId.New(), wandererId, instrument, MarketSide.Buy, 50, 4, Epoch, new IdempotencyKey("stale-buy")));
        var buyOrder = buyPlacement.IncomingOrder;
        var cancelledKeys = new List<string>();

        await (ValueTask)clearCore.Invoke(bailout,
        [
            instrument,
            (Func<PlayerId, MarketInstrument, MarketOrder?>)((owner, _) => owner == wandererId ? buyOrder : null),
            (Func<Guid, PlayerId, CancellationToken, ValueTask<MarketOrder?>>)((id, owner, _) =>
                ValueTask.FromResult(id == buyOrder.OrderId.Value && owner == wandererId ? buyOrder : null)),
            (Func<OrderId, PlayerId, MarketInstrument, string, CancellationToken, ValueTask<CancellationResult>>)((id, owner, _, key, _) =>
            {
                cancelledKeys.Add(key);
                return ValueTask.FromResult(buyBook.Cancel(id, owner));
            }),
            CancellationToken.None
        ])!;

        Assert.Equal($"market-cancel:{MarketBailoutIdentity.PlayerId:D}:{buyOrder.OrderId.Value:D}", Assert.Single(cancelledKeys));
        var buyReclaim = Assert.Single(economy.Requests);
        Assert.Equal($"market.bailout.reclaim:{buyOrder.OrderId.Value:D}", buyReclaim.IdempotencyKey);
        Assert.Equal(MarketBailoutIdentity.PlayerId, buyReclaim.ActorId);
        var buyDelta = Assert.Single(buyReclaim.Deltas);
        Assert.Equal(("currency.spirit-stone", string.Empty, -200d), (buyDelta.AssetId, buyDelta.Variant, buyDelta.Delta));

        // 2) 残留未结卖单（单价 30，剩余 7 份 => 撤单退回 7 份物品，必须提交 -7 物品冲销）
        economy.Requests.Clear();
        cancelledKeys.Clear();
        var sellBook = new OrderBook(instrument);
        var sellOrder = sellBook.Place(new PlaceOrderRequest(
            OrderId.New(), wandererId, instrument, MarketSide.Sell, 30, 7, Epoch, new IdempotencyKey("stale-sell"))).IncomingOrder;

        await (ValueTask)clearCore.Invoke(bailout,
        [
            instrument,
            (Func<PlayerId, MarketInstrument, MarketOrder?>)((owner, _) => owner == wandererId ? sellOrder : null),
            (Func<Guid, PlayerId, CancellationToken, ValueTask<MarketOrder?>>)((id, owner, _) =>
                ValueTask.FromResult(id == sellOrder.OrderId.Value && owner == wandererId ? sellOrder : null)),
            (Func<OrderId, PlayerId, MarketInstrument, string, CancellationToken, ValueTask<CancellationResult>>)((id, owner, _, key, _) =>
            {
                cancelledKeys.Add(key);
                return ValueTask.FromResult(sellBook.Cancel(id, owner));
            }),
            CancellationToken.None
        ])!;

        var sellReclaim = Assert.Single(economy.Requests);
        Assert.Equal($"market.bailout.reclaim:{sellOrder.OrderId.Value:D}", sellReclaim.IdempotencyKey);
        var sellDelta = Assert.Single(sellReclaim.Deltas);
        Assert.Equal(("item.ningxue-grass", string.Empty, -7d), (sellDelta.AssetId, sellDelta.Variant, sellDelta.Delta));
    }

    /// <summary>
    /// GA-FIX-20261211-08：在线移动在 <c>item.use</c> 等资产命令的前置队列结算（<c>SettleAndCommitElapsedRunningQueueBeforeAssetCommandAsync</c>）中恰好抵达新节点时，
    /// 提交前自动调用 <c>RefreshNodeBuildingsAsync</c> 刷新目的地公共建筑投影，避免客户端建筑列表空白。
    /// </summary>
    [Fact]
    public async Task PreAssetCommandQueueSettle_TravelArrivalRefreshesDestinationNodeBuildingsBeforeCommit()
    {
        var catalog = BuildCatalogWithTestBuilding();
        var map = catalog.WorldGraph;
        var probePlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "探路修士", Epoch, catalog.Fingerprint);
        var startNode = probePlayer.World.NodeId;
        var edge = map.Edges.First(e => e.FromNodeId == startNode || e.ToNodeId == startNode);
        var destNode = edge.FromNodeId == startNode ? edge.ToNodeId : edge.FromNodeId;

        await using var unusedSource = NpgsqlDataSource.Create("Host=127.0.0.1;Database=unused_round35_bldg");
        var registry = new NodeBuildingRegistry(
            new PostgresNodeBuildingRepository(unusedSource),
            catalog,
            NullLogger<NodeBuildingRegistry>.Instance);
        SeedInMemoryNodeBuilding(registry, destNode, "building.test-round35-pavilion", level: 1);

        var playerId = Guid.NewGuid();
        var tomeId = catalog.Items.Keys
            .Select(k => k.Value)
            .First(id => id.StartsWith("item.tome.", StringComparison.Ordinal)
                && catalog.Abilities.ContainsKey("ability." + id["item.tome.".Length..]));
        var clock = new TestSimulationClock(Epoch);
        var repo = new RecordingPlayerStateRepository(playerId, catalog, aggregate =>
        {
            aggregate.World.NodeId = startNode;
            aggregate.SkipTutorial();
            aggregate.Progression.RealmLevel = 10;
            aggregate.Progression.Foundation = 100_000d;
            aggregate.Enqueue(new ActionIntent(new ActionId("world.travel"), 1, TargetNodeId: destNode), Epoch, catalog.Actions);
        });
        var economy = new RecordingEconomy();
        await using var runtime = new EcsPlayerRuntimeAdapter(
            new EcsGameRuntime(catalog, Epoch),
            repo,
            new SingleItemAssets(playerId, tomeId, 2),
            economy,
            catalog,
            NullLogger<EcsPlayerRuntimeAdapter>.Instance,
            simulationClock: clock,
            nodeBuildings: registry);

        await runtime.LoadAsync(playerId);

        // 推进时钟跨过整段移动耗时（不走后台 tick，直接执行 ability.learn 触发前置队列结算）
        clock.Advance(TimeSpan.FromSeconds(edge.TravelSeconds + 5));
        var reqId = Guid.NewGuid();
        var payload = JsonSerializer.SerializeToElement(new { itemId = tomeId, quantity = 1 });
        var result = await runtime.ExecuteAsync(playerId, "ability.learn", payload, 0, reqId);

        Assert.True(result.Success, $"{result.Code}: {result.Message}");
        Assert.Equal(destNode, result.Snapshot.State.World.NodeId);
        Assert.Null(result.Snapshot.State.World.EdgeId);
        Assert.Equal(destNode, result.Snapshot.State.World.NodeBuildingNodeId);
        var projectedBuilding = Assert.Single(result.Snapshot.State.World.NodeBuildings!);
        Assert.Equal("building.test-round35-pavilion", projectedBuilding.BuildingId);
        Assert.Equal(1, projectedBuilding.Level);
        Assert.Equal(0.15, result.Snapshot.State.World.EffectiveNodeBuildingEffects.CultivationOutputRatio, 6);
    }

    /// <summary>
    /// <c>party.create</c> 自定义 <c>openSlots</c> 上下界校验：仅接受 <c>2..5</c>（缺省回落 <c>3</c>），越界值（如 <c>1</c> 或 <c>6</c>）一律以 <c>InvalidPartyProfile</c> 拒绝。
    /// </summary>
    [Fact]
    public async Task PartyCreate_ValidatesCustomOpenSlotsBounds_Accepts2To5AndRejectsOutOfRange()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var socialRepo = PartyCreateRecordingProxy.Create();
        var presence = new OnlinePresenceRegistry();
        var valuation = new PartyValuationService(null!, null!, null, catalog);
        await using var unusedSource = NpgsqlDataSource.Create("Host=127.0.0.1;Database=unused_round35_social");
        var chat = new ChatRuntime(new PostgresChatRepository(unusedSource), socialRepo.Proxy, presence);
        var social = new SocialRuntime(socialRepo.Proxy, presence, valuation, chat, catalog, NullLogger<SocialRuntime>.Instance);

        var leaderId = Guid.NewGuid();
        SocialActionDto BuildCreateAction(int? openSlots) => new(
            RequestId: Guid.NewGuid().ToString("D"),
            Action: SocialActions.PartyCreate,
            Party: new PartyProfileDto(
                Name: "太初试炼队",
                ActivityKind: PartyActivityKinds.Any,
                NodeId: null,
                MinValuation: 0,
                OpenSlots: openSlots));

        var tooSmall = await social.ApplyAsync(leaderId, BuildCreateAction(1));
        Assert.Equal(SocialFailure.InvalidPartyProfile, tooSmall.Failure);
        Assert.Empty(socialRepo.CreatedOpenSlots);

        var tooLarge = await social.ApplyAsync(leaderId, BuildCreateAction(6));
        Assert.Equal(SocialFailure.InvalidPartyProfile, tooLarge.Failure);
        Assert.Empty(socialRepo.CreatedOpenSlots);

        foreach (var (requested, expected) in new (int? Requested, int Expected)[] { (2, 2), (5, 5), (null, SocialRuntime.DefaultOpenSlots) })
        {
            var outcome = await social.ApplyAsync(leaderId, BuildCreateAction(requested));
            Assert.Equal(SocialFailure.None, outcome.Failure);
        }
        Assert.Equal([2, 5, 3], socialRepo.CreatedOpenSlots);
    }

    private static void SeedInMemoryNodeBuilding(NodeBuildingRegistry registry, string nodeId, string buildingId, int level)
    {
        var building = new NodeBuildingState(buildingId, level, 0, 0, new Dictionary<string, double>());
        var snapshotMap = new Dictionary<string, NodeBuildingSnapshot>(StringComparer.Ordinal)
        {
            [nodeId] = new(1, [building])
        };
        typeof(NodeBuildingRegistry).GetField("_snapshot", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(registry, snapshotMap);
        typeof(NodeBuildingRegistry).GetField("_usageRefreshedTicks", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(registry, Epoch.UtcTicks);
        typeof(NodeBuildingRegistry).GetField("_loaded", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(registry, true);
    }

    private static GameDataCatalog BuildCatalogWithTestBuilding()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Game.slnx")))
            dir = dir.Parent;
        var configRoot = Path.Combine(dir!.FullName, "config", "game-data");
        var docs = Directory.GetFiles(configRoot, "*.json", SearchOption.AllDirectories)
            .OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => (ReadOnlyMemory<byte>)File.ReadAllBytes(p))
            .ToList();
        docs.Add(Encoding.UTF8.GetBytes("""
            [
              {
                "id": "building.test-round35-pavilion",
                "name": "太初聚灵亭",
                "group": "production",
                "requiredRealmLevel": 1,
                "materials": [{ "itemId": "item.ningxue-grass", "quantity": 5 }],
                "modifiers": { "cultivationOutputRatio": 0.15 }
              }
            ]
            """));
        return GameDataCatalog.Parse(docs);
    }

    private sealed class RecordingPlayerStateRepository : IPlayerStateRepository
    {
        private readonly PlayerStateBundle _bundle;

        public RecordingPlayerStateRepository(Guid playerId, GameDataCatalog catalog, Action<PlayerAggregate> configure)
        {
            var aggregate = PlayerAggregate.Create(new PlayerId(playerId), AccountId.New(), "移动建筑测试", Epoch, catalog.Fingerprint);
            configure(aggregate);
            var state = aggregate.ExportState();
            var writes = SectionCodec.EncodeAggregateFull(state, Epoch);
            var sections = writes.ToDictionary(
                w => w.SectionKind,
                w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                    w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
                StringComparer.Ordinal);
            var head = new PlayerStateHead(playerId, state.StateVersion, SectionCodec.CurrentSchemaVersion,
                Epoch, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), Epoch);
            _bundle = new PlayerStateBundle(new PlayerIdentity(playerId, Guid.NewGuid(), "移动建筑测试", Epoch), head, sections, []);
        }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<PlayerStateBundle?>(_bundle);
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) =>
            ValueTask.CompletedTask;
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts,
            CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    private sealed class EmptyAssets : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>([]);
    }

    private sealed class SingleItemAssets(Guid playerId, string itemId, double quantity) : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(
                [new AssetBalanceRecord(playerId, itemId, string.Empty, quantity, 1)]);
    }

    private sealed class RecordingEconomy : IEconomyTransactionStore
    {
        public List<EconomyTransactionRequest> Requests { get; } = [];

        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            Requests.Add(request);
            return ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey,
                true, false, Epoch, request.ResultPayload));
        }
    }

    public class PartyCreateRecordingProxy : DispatchProxy
    {
        public List<int> CreatedOpenSlots { get; } = [];
        public ISocialRepository Proxy { get; private set; } = null!;

        public static PartyCreateRecordingProxy Create()
        {
            var proxy = Create<ISocialRepository, PartyCreateRecordingProxy>();
            var holder = (PartyCreateRecordingProxy)(object)proxy;
            holder.Proxy = proxy;
            return holder;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            switch (targetMethod?.Name)
            {
                case nameof(ISocialRepository.GetPartyIdAsync):
                    return ValueTask.FromResult<Guid?>(null);
                case nameof(ISocialRepository.CreatePartyAsync) when args is { Length: 5 } && args[2] is int openSlots:
                    CreatedOpenSlots.Add(openSlots);
                    return ValueTask.FromResult(Guid.NewGuid());
                case nameof(ISocialRepository.LoadStateSnapshotAsync):
                    return ValueTask.FromResult(new SocialStateSnapshot([], [], [], null, null, null));
                case nameof(ISocialRepository.GetVisibleDouDiZhuGameAsync):
                    return ValueTask.FromResult<DouDiZhuGameState?>(null);
                default:
                    throw new NotSupportedException($"Unexpected ISocialRepository call: {targetMethod?.Name}");
            }
        }
    }
}
