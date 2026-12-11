using System.Reflection;
using System.Text.Json;
using DaoHua.Ecs;
using Domain.Common;
using Domain.GameData;
using Domain.Market;
using Domain.Persistence;
using Domain.Player;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server;
using Server.Clean;
using Server.Clean.Leaderboards;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 第 36 轮服务端排行榜在线零灵石权威覆盖、<c>action.enqueue</c> 前置结算与旅途目的地准入、散修已撤单幂等补偿冲销回归单测。
/// </summary>
public sealed class Round36ServerFixesTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 12, 11, 12, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// GA-FIX-20261211-23：在线已加载玩家耗尽灵石后 <c>online.Assets</c> 不含灵石条目（<c>FindSpiritStones</c> 返回 <c>null</c>），
    /// <c>LeaderboardRuntime.BuildPlayerInputs</c> 必须以权威 <c>0</c> 覆盖库表残留旧正余额，离线玩家仍沿用库表余额。
    /// </summary>
    [Fact]
    public void LeaderboardRuntime_BuildPlayerInputs_OnlineZeroSpiritStonesOverridesStaleDbBalance()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var onlineZeroId = Guid.NewGuid();
        var onlineRichId = Guid.NewGuid();
        var offlineId = Guid.NewGuid();

        var players = new Dictionary<Guid, LeaderboardRuntime.PlayerDbRow>
        {
            [onlineZeroId] = new(1, "散尽千金", 20, 100, 3, 1, "player"),
            [onlineRichId] = new(2, "富甲一方", 25, 200, 5, 0, "player"),
            [offlineId] = new(3, "闭关散修", 18, 50, 1, 2, "player")
        };
        var staleDbStones = new Dictionary<Guid, double>
        {
            [onlineZeroId] = 9_999d,
            [onlineRichId] = 1_000d,
            [offlineId] = 2_500d
        };

        PlayerRuntimeSnapshot BuildOnlineSnapshot(Guid id, string name, IReadOnlyList<AssetBalanceRecord> assets)
        {
            var agg = PlayerAggregate.Create(new PlayerId(id), AccountId.New(), name, Epoch, catalog.Fingerprint);
            var state = agg.ExportState();
            return new PlayerRuntimeSnapshot(
                id, state.AccountId.Value.ToString("D"), name, state.StateVersion, Epoch, state, state.Actions.Count, assets,
                new HashSet<PlayerSectionKind>());
        }

        var loadedById = new Dictionary<Guid, PlayerRuntimeSnapshot>
        {
            [onlineZeroId] = BuildOnlineSnapshot(onlineZeroId, "散尽千金", []),
            [onlineRichId] = BuildOnlineSnapshot(onlineRichId, "富甲一方",
                [new AssetBalanceRecord(onlineRichId, EnhancementRules.SpiritStoneItemId, string.Empty, 8_888d, 1)])
        };

        var inputs = LeaderboardRuntime.BuildPlayerInputs(
            players,
            staleDbStones,
            loadedById,
            new Dictionary<Guid, ValuationResult>(),
            new Dictionary<Guid, IReadOnlyDictionary<string, double>>(),
            new Dictionary<Guid, double>(),
            catalog);

        Assert.Equal(0d, inputs.Single(x => x.PlayerId == onlineZeroId).SpiritStones);
        Assert.Equal(8_888d, inputs.Single(x => x.PlayerId == onlineRichId).SpiritStones);
        Assert.Equal(2_500d, inputs.Single(x => x.PlayerId == offlineId).SpiritStones);
    }

    /// <summary>
    /// GA-FIX-20261211-24（Server 侧）&amp; <c>2556e297</c>：
    /// 1) 赶路计时已走完但后台节拍尚未推进时发送 <c>action.enqueue</c>，网关先推进模拟落位终点再校验地点，零误报 <c>WRONG_LOCATION</c>；
    /// 2) 赶路途中（仍处于边上）常规追加目的地专属行动放行并自动锚定目的地；优先插队或非目的地专属行动仍以 <c>WRONG_LOCATION</c> 拦截。
    /// </summary>
    [Fact]
    public async Task ActionEnqueue_SettlesElapsedTravelAndValidatesEffectiveDestinationNodeForAppend()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var map = catalog.WorldGraph;
        var startNode = "node.yunxi-village";
        // 选取一个仅允许在特定非起点节点执行的已解锁行动
        var localizedAction = catalog.Actions.All.First(a =>
            a.ExecutionKind != ActionExecutionKind.Travel
            && a.ExecutionKind != ActionExecutionKind.Dungeon
            && a.Kind != ActionKind.Enhancement
            && a.AllowedNodeIds is { Count: > 0 } allowed
            && !allowed.Contains(startNode)
            && allowed.Any(map.ContainsNode));
        var destNode = localizedAction.AllowedNodeIds!.First(map.ContainsNode);
        var otherUnrelatedNode = map.Nodes.Select(n => n.Id)
            .First(id => id != startNode && !localizedAction.AllowedNodeIds!.Contains(id));
        var fullPlan = map.Plan(startNode, destNode);
        Assert.True(fullPlan.TotalTravelSeconds > 2.0);

        // 场景 A：赶路倒计时刚走完（后台 tick 未跑），立刻以优先插队或普通入队投递终点限定行动 => 先推进落位再放行
        {
            var playerId = Guid.NewGuid();
            var clock = new TestSimulationClock(Epoch);
            var repo = new InMemoryPlayerStateRepo(playerId, catalog, agg =>
            {
                agg.World.NodeId = startNode;
                agg.SkipTutorial();
                agg.Progression.RealmLevel = 60;
                agg.Enqueue(new ActionIntent(new ActionId("world.travel"), 1, TargetNodeId: destNode), Epoch, catalog.Actions);
            });
            await using var adapter = new EcsPlayerRuntimeAdapter(
                new EcsGameRuntime(catalog, Epoch), repo, new EmptyAssetRepo(), new NoopEconomyStore(),
                catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: clock);
            await adapter.LoadAsync(playerId);

            clock.Advance(TimeSpan.FromSeconds(fullPlan.TotalTravelSeconds + 2.0));
            var reqId = Guid.NewGuid();
            var req = new ActionIntentRequest(reqId.ToString("D"), localizedAction.Id.Value, RepeatCount: 1, Priority: true);
            var res = await adapter.ExecuteAsync(playerId, "action.enqueue",
                JsonSerializer.SerializeToElement(req, ProtocolJson.Options), 0, reqId);

            Assert.True(res.Success, $"{res.Code}: {res.Message}");
            Assert.Equal(destNode, res.Snapshot.State.World.NodeId);
            Assert.Null(res.Snapshot.State.World.EdgeId);
        }

        // 场景 B：赶路尚在半途（EdgeId != null），常规追加终点限定行动放行并锚定 destNode；优先插队或赶往错误地点则拒绝
        {
            var playerId = Guid.NewGuid();
            var clock = new TestSimulationClock(Epoch);
            var repo = new InMemoryPlayerStateRepo(playerId, catalog, agg =>
            {
                agg.World.NodeId = startNode;
                agg.SkipTutorial();
                agg.Progression.RealmLevel = 60;
                agg.Enqueue(new ActionIntent(new ActionId("world.travel"), 1, TargetNodeId: destNode), Epoch, catalog.Actions);
            });
            await using var adapter = new EcsPlayerRuntimeAdapter(
                new EcsGameRuntime(catalog, Epoch), repo, new EmptyAssetRepo(), new NoopEconomyStore(),
                catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: clock);
            await adapter.LoadAsync(playerId);

            // 推进 1 秒使角色跨入边段中途（EdgeId != null）
            clock.Advance(TimeSpan.FromSeconds(1.0));

            // B1：半途优先插队终点限定行动（会打断赶路且当前在路上）=> 必须拒绝 WRONG_LOCATION
            var prioReqId = Guid.NewGuid();
            var prioReq = new ActionIntentRequest(prioReqId.ToString("D"), localizedAction.Id.Value, RepeatCount: 1, Priority: true);
            var prioRes = await adapter.ExecuteAsync(playerId, "action.enqueue",
                JsonSerializer.SerializeToElement(prioReq, ProtocolJson.Options), 0, prioReqId);
            Assert.False(prioRes.Success);
            Assert.Equal("WRONG_LOCATION", prioRes.Code);
            Assert.NotNull(prioRes.Snapshot.State.World.EdgeId);

            // B2：半途常规追加终点限定行动 => 放行且默认 AnchorNodeId == destNode
            var appendReqId = Guid.NewGuid();
            var appendReq = new ActionIntentRequest(appendReqId.ToString("D"), localizedAction.Id.Value, RepeatCount: 2, Priority: false);
            var appendRes = await adapter.ExecuteAsync(playerId, "action.enqueue",
                JsonSerializer.SerializeToElement(appendReq, ProtocolJson.Options), 0, appendReqId);
            Assert.True(appendRes.Success, $"{appendRes.Code}: {appendRes.Message}");
            Assert.Equal(destNode, appendRes.Snapshot.State.Actions[^1].Intent.AnchorNodeId);

            // B3：若再追加一条前往无关节点 otherUnrelatedNode 的移动，其后常规追加 destNode 限定行动 => 预期落点变为 otherUnrelatedNode，拒绝 WRONG_LOCATION
            var travelOtherId = Guid.NewGuid();
            var travelOtherReq = new ActionIntentRequest(travelOtherId.ToString("D"), "world.travel", 1, TargetNodeId: otherUnrelatedNode);
            var travelOtherRes = await adapter.ExecuteAsync(playerId, "action.enqueue",
                JsonSerializer.SerializeToElement(travelOtherReq, ProtocolJson.Options), 0, travelOtherId);
            Assert.True(travelOtherRes.Success);

            var badAppendId = Guid.NewGuid();
            var badAppendReq = new ActionIntentRequest(badAppendId.ToString("D"), localizedAction.Id.Value, RepeatCount: 1, Priority: false);
            var badAppendRes = await adapter.ExecuteAsync(playerId, "action.enqueue",
                JsonSerializer.SerializeToElement(badAppendReq, ProtocolJson.Options), 0, badAppendId);
            Assert.False(badAppendRes.Success);
            Assert.Equal("WRONG_LOCATION", badAppendRes.Code);
        }
    }

    /// <summary>
    /// GA-FIX-20261211-25：<c>CancelWandererResidualOrderCoreAsync</c> 遇到已处于 <see cref="MarketOrderStatus.Cancelled"/>
    /// 且 <c>RemainingQuantity &gt; 0</c> 的散修残单时，不重复调撤单接口，直接以同一幂等键 <c>market.bailout.reclaim:{orderId:D}</c> 补提交负向冲销。
    /// </summary>
    [Fact]
    public async Task MarketBailout_CancelWandererResidualOrder_CompensatesReclaimForAlreadyCancelledOrder()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        await using var unusedSource = NpgsqlDataSource.Create("Host=127.0.0.1;Database=unused_round36");
        var options = ServerOptions.From(new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ConnectionStrings:daohua"] = "Host=127.0.0.1;Database=unused_round36"
            })
            .Build());
        var marketRepo = new PostgresMarketRepository(unusedSource, options, NullLogger<PostgresMarketRepository>.Instance, catalog);
        var marketRuntime = new MarketRuntime(marketRepo, options, NullLogger<MarketRuntime>.Instance, gameData: catalog);
        var bailoutRepo = new MarketBailoutRepository(unusedSource);
        var economy = new RecordingEconomyStore();
        using var services = new ServiceCollection().BuildServiceProvider();
        using var bailout = new MarketBailoutService(
            bailoutRepo, marketRuntime, economy, new EmptyAssetRepo(), catalog,
            TestSimulationClock.Fixed(Epoch), services, NullLogger<MarketBailoutService>.Instance);

        var cancelCore = typeof(MarketBailoutService).GetMethod(
            "CancelWandererResidualOrderCoreAsync", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var wandererId = new PlayerId(MarketBailoutIdentity.PlayerId);
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"), string.Empty);

        // 构造一笔已完成撤单（Status == Cancelled）但仍带 RemainingQuantity = 6（单价 40 => 240 灵石）的买单
        var book = new OrderBook(instrument);
        var placed = book.Place(new PlaceOrderRequest(
            OrderId.New(), wandererId, instrument, MarketSide.Buy, 40, 6, Epoch, new IdempotencyKey("r36-buy"))).IncomingOrder;
        var alreadyCancelled = book.Cancel(placed.OrderId, wandererId).Order;
        Assert.Equal(MarketOrderStatus.Cancelled, alreadyCancelled.Status);
        Assert.Equal(6d, alreadyCancelled.RemainingQuantity);

        var cancelCallCount = 0;
        await (ValueTask)cancelCore.Invoke(bailout,
        [
            alreadyCancelled.OrderId.Value,
            instrument,
            (Func<Guid, PlayerId, CancellationToken, ValueTask<MarketOrder?>>)((id, owner, _) =>
                ValueTask.FromResult(id == alreadyCancelled.OrderId.Value && owner == wandererId ? alreadyCancelled : null)),
            (Func<OrderId, PlayerId, MarketInstrument, string, CancellationToken, ValueTask<CancellationResult>>)((_, _, _, _, _) =>
            {
                cancelCallCount++;
                throw new InvalidOperationException("已撤单订单不应再次发起撤单调用。");
            }),
            CancellationToken.None
        ])!;

        Assert.Equal(0, cancelCallCount);
        var reclaim = Assert.Single(economy.Requests);
        Assert.Equal($"market.bailout.reclaim:{alreadyCancelled.OrderId.Value:D}", reclaim.IdempotencyKey);
        var delta = Assert.Single(reclaim.Deltas);
        Assert.Equal(("currency.spirit-stone", string.Empty, -240d), (delta.AssetId, delta.Variant, delta.Delta));
    }

    private sealed class InMemoryPlayerStateRepo : IPlayerStateRepository
    {
        private readonly PlayerStateBundle _bundle;

        public InMemoryPlayerStateRepo(Guid playerId, GameDataCatalog catalog, Action<PlayerAggregate> configure)
        {
            var agg = PlayerAggregate.Create(new PlayerId(playerId), AccountId.New(), "第36轮网关测试", Epoch, catalog.Fingerprint);
            configure(agg);
            var state = agg.ExportState();
            var writes = SectionCodec.EncodeAggregateFull(state, Epoch);
            var sections = writes.ToDictionary(
                w => w.SectionKind,
                w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                    w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
                StringComparer.Ordinal);
            var head = new PlayerStateHead(playerId, state.StateVersion, SectionCodec.CurrentSchemaVersion,
                Epoch, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), Epoch);
            _bundle = new PlayerStateBundle(new PlayerIdentity(playerId, Guid.NewGuid(), "第36轮网关测试", Epoch), head, sections, []);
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

    private sealed class EmptyAssetRepo : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>([]);
    }

    private sealed class NoopEconomyStore : IEconomyTransactionStore
    {
        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, Epoch, request.ResultPayload));
    }

    private sealed class RecordingEconomyStore : IEconomyTransactionStore
    {
        public List<EconomyTransactionRequest> Requests { get; } = [];

        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            Requests.Add(request);
            return ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, Epoch, request.ResultPayload));
        }
    }
}
