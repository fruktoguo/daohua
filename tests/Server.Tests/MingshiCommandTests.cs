using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.World;
using Server.Clean;
using Xunit;
using StoredHead = Domain.Persistence.PlayerStateHead;

namespace Server.Tests;

/// <summary>
/// 命石刻印与瞬息传送服务端命令门禁（TASK-20261207-06）：
/// 验证刻印不消耗、传送消耗 1 块与 300s 冷却、未开放槽位拦截、旅途/驻地限制、
/// 战斗中严格禁传、非战斗行动放行与 world 快照投影。
/// </summary>
public sealed class MingshiCommandTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 12, 7, 16, 0, 0, TimeSpan.Zero);
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();

    [Fact]
    public async Task InscribeIsFree_TeleportConsumesOneStoneSetsCooldownClearsTravelAndProjectsSnapshot()
    {
        var playerId = Guid.NewGuid();
        var clock = TestSimulationClock.Fixed(Epoch);
        var ledger = new InMemoryAssetStore(playerId, (MingshiRules.ItemId, 3d));

        var anchorNode = Catalog.WorldGraph.GetNode("node.yunxi-village");
        var otherNode = Catalog.WorldGraph.GetNode("node.cloud-gate");

        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate => aggregate.TravelTo(anchorNode.Id, anchorNode.X, anchorNode.Y)),
            ledger,
            ledger,
            Catalog,
            clock,
            Epoch);

        await runtime.LoadAsync(playerId);

        // 未开放槽位 1 被拒绝
        var lockedRes = await ExecuteMingshiAsync(runtime, playerId, "inscribe", slotIndex: 1);
        Assert.False(lockedRes.Success);
        Assert.Equal("SLOT_LOCKED", lockedRes.Code);

        // 在云溪村刻印槽位 0：成功且不消耗命石、不触发冷却
        var inscribeRes = await ExecuteMingshiAsync(runtime, playerId, "inscribe", slotIndex: 0);
        Assert.True(inscribeRes.Success, $"{inscribeRes.Code}: {inscribeRes.Message}");
        Assert.Equal(3d, ledger.GetBalance(MingshiRules.ItemId), 6);
        Assert.Equal(0d, inscribeRes.Snapshot.State.World.MingshiTeleportCooldownUntilUnixSeconds, 6);
        var anchor = Assert.Single(inscribeRes.Snapshot.State.World.TeleportAnchors!);
        Assert.Equal(0, anchor.SlotIndex);
        Assert.Equal(anchorNode.Id, anchor.NodeId);

        // 原地传送直接拒绝，不消耗命石
        var alreadyHere = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.False(alreadyHere.Success);
        Assert.Equal("ALREADY_AT_TARGET", alreadyHere.Code);
        Assert.Equal(3d, ledger.GetBalance(MingshiRules.ItemId), 6);

        // 发起去青云山门的赶路（进入旅途中）：旅途中禁止刻印，但允许使用命石瞬间传送回锚点并清除在途赶路
        var travelReq = Guid.NewGuid();
        var travelPayload = JsonSerializer.SerializeToElement(new { requestId = travelReq.ToString("D"), targetNodeId = otherNode.Id });
        var travelStart = await runtime.ExecuteAsync(playerId, "world.travel", travelPayload, 0, travelReq);
        Assert.True(travelStart.Success, travelStart.Message);
        clock.Advance(TimeSpan.FromSeconds(2));
        await runtime.AdvanceAllAsync(clock.UtcNow);

        var onEdgeInscribe = await ExecuteMingshiAsync(runtime, playerId, "inscribe", slotIndex: 0);
        Assert.False(onEdgeInscribe.Success);
        Assert.Equal("WRONG_LOCATION", onEdgeInscribe.Code);

        var teleportRes = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.True(teleportRes.Success, $"{teleportRes.Code}: {teleportRes.Message}");
        Assert.Equal(anchorNode.Id, teleportRes.Snapshot.State.World.NodeId);
        Assert.Null(teleportRes.Snapshot.State.World.EdgeId);
        Assert.DoesNotContain(teleportRes.Snapshot.State.Actions, a => a.Intent.ActionId.Value == "world.travel");
        Assert.Equal(2d, ledger.GetBalance(MingshiRules.ItemId), 6);
        Assert.True(teleportRes.Snapshot.State.World.MingshiTeleportCooldownUntilUnixSeconds > clock.UtcNow.ToUnixTimeSeconds());

        // 冷却期内再次传送拒绝且不扣命石
        var moveAgainReq = Guid.NewGuid();
        var moveAgain = await runtime.ExecuteAsync(playerId, "world.travel",
            JsonSerializer.SerializeToElement(new { requestId = moveAgainReq.ToString("D"), targetNodeId = otherNode.Id }), 0, moveAgainReq);
        Assert.True(moveAgain.Success, moveAgain.Message);
        clock.Advance(TimeSpan.FromSeconds(2));
        await runtime.AdvanceAllAsync(clock.UtcNow);

        var cooldownRes = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.False(cooldownRes.Success);
        Assert.Equal("COOLDOWN_ACTIVE", cooldownRes.Code);
        Assert.Equal(2d, ledger.GetBalance(MingshiRules.ItemId), 6);

        // 验证 world 快照投影完整包含多槽位结构与冷却时间
        var dto = ProtocolSnapshotMapper.ToSnapshot(teleportRes.Snapshot, Catalog.Fingerprint, Catalog);
        var worldSection = dto.Sections.Single(s => s.Section == PlayerSectionKinds.World);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(worldSection.Data, Protocol.ProtocolJson.Options));
        Assert.Equal(MingshiRules.DefaultUnlockedSlots, doc.RootElement.GetProperty("teleportAnchorSlots").GetInt32());
        var anchorsJson = doc.RootElement.GetProperty("teleportAnchors");
        Assert.Equal(1, anchorsJson.GetArrayLength());
        Assert.Equal(anchorNode.Id, anchorsJson[0].GetProperty("nodeId").GetString());
        Assert.Equal(anchorNode.Name, anchorsJson[0].GetProperty("nodeName").GetString());
        Assert.True(doc.RootElement.GetProperty("mingshiCooldownUntilUnixSeconds").GetDouble() > 0);
    }

    [Fact]
    public async Task Teleport_BlockedDuringCombatActionOrActiveDuel_AllowedDuringNonCombatAction()
    {
        var playerId = Guid.NewGuid();
        var clock = TestSimulationClock.Fixed(Epoch);
        var ledger = new InMemoryAssetStore(playerId, (MingshiRules.ItemId, 3d));

        var anchorNode = Catalog.WorldGraph.GetNode("node.yunxi-village");
        var combatNode = Catalog.WorldGraph.GetNode("node.cloud-gate");
        var combatAction = Catalog.Actions.All.First(a => a.Kind == ActionKind.Combat || a.ExecutionKind == ActionExecutionKind.CombatEncounter);

        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate =>
            {
                aggregate.SetTeleportAnchor(0, anchorNode.Id, Epoch);
                aggregate.TravelTo(combatNode.Id, combatNode.X, combatNode.Y);
            }),
            ledger,
            ledger,
            Catalog,
            clock,
            Epoch);

        await runtime.LoadAsync(playerId);

        // 入队一个战斗行动：此时必须禁止传送，不耗命石也不进冷却
        var combatReq = Guid.NewGuid();
        var combatEnq = await runtime.ExecuteAsync(playerId, "action.enqueue",
            JsonSerializer.SerializeToElement(new { requestId = combatReq.ToString("D"), actionId = combatAction.Id.Value, repeatCount = 5 }),
            0, combatReq);
        Assert.True(combatEnq.Success, combatEnq.Message);

        var blockedByCombat = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.False(blockedByCombat.Success);
        Assert.Equal("IN_COMBAT", blockedByCombat.Code);
        Assert.Equal(3d, ledger.GetBalance(MingshiRules.ItemId), 6);
        Assert.Equal(0d, blockedByCombat.Snapshot.State.World.MingshiTeleportCooldownUntilUnixSeconds, 6);

        // 移除战斗行动，改为非战斗打坐修炼行动（即便在队伍非战斗态亦同理）：允许传送
        var removeReq = Guid.NewGuid();
        var removeId = combatEnq.Snapshot.State.Actions[0].Id;
        var removed = await runtime.ExecuteAsync(playerId, "action.remove",
            JsonSerializer.SerializeToElement(new { requestId = removeReq.ToString("D"), actionInstanceId = removeId }),
            0, removeReq);
        Assert.True(removed.Success, removed.Message);

        var cultReq = Guid.NewGuid();
        var cultEnq = await runtime.ExecuteAsync(playerId, "action.enqueue",
            JsonSerializer.SerializeToElement(new { requestId = cultReq.ToString("D"), actionId = "cultivation.draw-qi", repeatCount = -1 }),
            0, cultReq);
        Assert.True(cultEnq.Success, cultEnq.Message);

        var allowed = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.True(allowed.Success, $"{allowed.Code}: {allowed.Message}");
        Assert.Equal(anchorNode.Id, allowed.Snapshot.State.World.NodeId);
        Assert.Equal(2d, ledger.GetBalance(MingshiRules.ItemId), 6);
    }

    private static ValueTask<PlayerCommandResult> ExecuteMingshiAsync(
        EcsPlayerRuntimeAdapter runtime,
        Guid playerId,
        string mode,
        int slotIndex = 0)
    {
        var reqId = Guid.NewGuid();
        var payload = JsonSerializer.SerializeToElement(new
        {
            requestId = reqId.ToString("D"),
            itemId = MingshiRules.ItemId,
            mode,
            slotIndex
        });
        return runtime.ExecuteAsync(playerId, "item.use", payload, 0, reqId);
    }

    private sealed class FakeRepository : IPlayerStateRepository
    {
        private readonly PlayerStateBundle _bundle;

        public FakeRepository(Guid playerId, Action<PlayerAggregate> configure)
        {
            var aggregate = PlayerAggregate.Create(new PlayerId(playerId), AccountId.New(), "命石测试", Epoch, Catalog.Fingerprint);
            configure(aggregate);
            var state = aggregate.ExportState();
            var writes = SectionCodec.EncodeAggregateFull(state, Epoch);
            var sections = writes.ToDictionary(
                write => write.SectionKind,
                write => new StoredSection(write.PlayerId, write.SectionKind, write.StateVersion,
                    write.SchemaVersion, write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt),
                StringComparer.Ordinal);
            var head = new StoredHead(playerId, state.StateVersion, SectionCodec.CurrentSchemaVersion,
                Epoch, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), Epoch);
            _bundle = new PlayerStateBundle(new PlayerIdentity(playerId, Guid.NewGuid(), "命石测试", Epoch), head, sections, []);
        }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<PlayerStateBundle?>(_bundle);
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections,
            CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections,
            IReadOnlyCollection<CommandReceipt> receipts, CancellationToken cancellationToken = default) =>
            ValueTask.CompletedTask;
        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease,
            CancellationToken cancellationToken = default) => ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    private sealed class InMemoryAssetStore : IAssetBalanceRepository, IEconomyTransactionStore
    {
        private readonly Guid _playerId;
        private readonly Dictionary<string, double> _balances = new(StringComparer.Ordinal);
        private readonly HashSet<string> _committedKeys = new(StringComparer.Ordinal);

        public InMemoryAssetStore(Guid playerId, params (string AssetId, double Qty)[] initial)
        {
            _playerId = playerId;
            foreach (var (assetId, qty) in initial) _balances[assetId] = qty;
        }

        public double GetBalance(string assetId) => _balances.GetValueOrDefault(assetId, 0d);

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default)
        {
            IReadOnlyList<AssetBalanceRecord> list = _balances
                .Select(kv => new AssetBalanceRecord(_playerId, kv.Key, string.Empty, kv.Value, 1))
                .ToArray();
            return ValueTask.FromResult(list);
        }

        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            if (!_committedKeys.Add(request.IdempotencyKey))
                return ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, true, Epoch, request.ResultPayload, []));
            foreach (var delta in request.Deltas)
            {
                var current = _balances.GetValueOrDefault(delta.AssetId, 0d);
                var next = current + delta.Delta;
                if (next < -1e-9) throw new EconomyInsufficientBalanceException(delta, current);
                _balances[delta.AssetId] = Math.Max(0d, next);
            }
            var updated = _balances
                .Select(kv => new AssetBalanceRecord(_playerId, kv.Key, string.Empty, kv.Value, 2))
                .ToArray();
            return ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, Epoch, request.ResultPayload, updated));
        }
    }
}
