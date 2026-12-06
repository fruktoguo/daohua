using System.Text.Json;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Server.Clean;
using Xunit;
using StoredHead = Domain.Persistence.PlayerStateHead;

namespace Server.Tests;

/// <summary>
/// 根基凝练服务端命令与协议投影门禁（TASK-20261119-01）：
/// 验证 progression.genji 的批量/单次凝练、属性增量标记、幂等重放与快照字段投影。
/// </summary>
public sealed class GenjiCommandTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();

    [Fact]
    public async Task CondenseGenjiCommand_DeductsExpMarksWireAttributesChangedAndReplaysIdempotently()
    {
        var playerId = Guid.NewGuid();
        var realm = Catalog.RealmProgression!;
        var cap30 = HeavenGateRules.ResolveExpCapWithLinggen(
            30, new LinggenValues(100, 0, 0, 0, 0), entered: true, realm);

        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate =>
            {
                aggregate.Progression.HeavenGate.Apply(
                    new LinggenValues(100, 0, 0, 0, 0),
                    new LinggenValues(100, 0, 0, 0, 0),
                    entered: true,
                    rerollCount: 0);
                aggregate.Progression.RealmLevel = 30;
                aggregate.Progression.Experience = cap30;
                aggregate.Loadout.CoreAttributes = aggregate.Loadout.CoreAttributes with
                {
                    AttackExp = realm.RootCumulativeExpFor(90)
                };
            }),
            new EmptyAssets(),
            new NoopEconomy(),
            Catalog,
            TestSimulationClock.Fixed(Epoch),
            Epoch);

        var loaded = await runtime.LoadAsync(playerId);

        var requestId = Guid.NewGuid();
        var payload = JsonSerializer.SerializeToElement(new { requestId = requestId.ToString("D"), count = 2 });
        var result = await runtime.ExecuteAsync(playerId, "progression.genji", payload, 0, requestId);

        Assert.True(result.Success, $"{result.Code}: {result.Message}");
        Assert.Equal(loaded.StateVersion + 1, result.Snapshot.StateVersion);
        Assert.Equal(2, result.Snapshot.State.Progression.GenjiPoints);
        Assert.True(result.Snapshot.State.Progression.GenjiUnlocked);
        Assert.True(result.Snapshot.WireAttributesChanged);
        Assert.Contains(PlayerSectionKind.Progression, result.Snapshot.TouchedSections!);

        // 同 requestId 幂等重放不重复扣减修为或叠加点数
        var replay = await runtime.ExecuteAsync(playerId, "progression.genji", payload, 0, requestId);
        Assert.True(replay.Success);
        Assert.Equal(2, replay.Snapshot.State.Progression.GenjiPoints);
        Assert.Equal(result.Snapshot.State.Progression.Experience, replay.Snapshot.State.Progression.Experience, 6);

        // 验证协议快照投影包含完整根基四元组
        var dto = ProtocolSnapshotMapper.ToSnapshot(result.Snapshot, Catalog.Fingerprint, Catalog);
        var progSection = dto.Sections.Single(s => s.Section == Domain.Persistence.PlayerSectionKinds.Progression);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(progSection.Data, Protocol.ProtocolJson.Options));
        Assert.Equal(2, doc.RootElement.GetProperty("genjiPoints").GetInt32());
        Assert.True(doc.RootElement.GetProperty("genjiUnlocked").GetBoolean());
        Assert.Equal(30, doc.RootElement.GetProperty("genjiCap").GetInt32());
        Assert.True(doc.RootElement.GetProperty("genjiNextCost").GetDouble() > 0);
    }

    [Fact]
    public async Task CondenseGenjiWithZhujiPillDebitsOnePillDiscountsCostAndReplaysIdempotently()
    {
        var playerId = Guid.NewGuid();
        var realm = Catalog.RealmProgression!;
        var cap30 = HeavenGateRules.ResolveExpCapWithLinggen(
            30, new LinggenValues(100, 0, 0, 0, 0), entered: true, realm);
        var plainCost = GenjiRules.ResolveCondenseExpCost(cap30, 0, GenjiRules.CalculateCap(30));
        var pillCost = GenjiRules.ResolveCondenseExpCost(cap30, 0, GenjiRules.CalculateCap(30), useZhujiPill: true);
        Assert.True(pillCost < plainCost);

        var economy = new RecordingEconomy();
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate =>
            {
                aggregate.Progression.HeavenGate.Apply(
                    new LinggenValues(100, 0, 0, 0, 0),
                    new LinggenValues(100, 0, 0, 0, 0),
                    entered: true,
                    rerollCount: 0);
                aggregate.Progression.RealmLevel = 30;
                aggregate.Progression.Experience = cap30;
            }),
            new PillAssets(playerId, 1),
            economy,
            Catalog,
            TestSimulationClock.Fixed(Epoch),
            Epoch);
        await runtime.LoadAsync(playerId);

        var requestId = Guid.NewGuid();
        var payload = JsonSerializer.SerializeToElement(new { requestId = requestId.ToString("D"), count = 1, usePill = true });
        var result = await runtime.ExecuteAsync(playerId, "progression.genji", payload, 0, requestId);

        Assert.True(result.Success, $"{result.Code}: {result.Message}");
        Assert.Equal(1, result.Snapshot.State.Progression.GenjiPoints);
        Assert.Equal(cap30 - pillCost, result.Snapshot.State.Progression.Experience, 6);
        Assert.Equal(1, economy.CommitCount);
        var delta = Assert.Single(economy.LastRequest!.Deltas);
        Assert.Equal(GenjiRules.ZhujiPillItemId, delta.AssetId);
        Assert.Equal(-1d, delta.Delta);

        var replay = await runtime.ExecuteAsync(playerId, "progression.genji", payload, 0, requestId);
        Assert.True(replay.Success);
        Assert.Equal(1, replay.Snapshot.State.Progression.GenjiPoints);
        Assert.Equal(result.Snapshot.State.Progression.Experience, replay.Snapshot.State.Progression.Experience, 6);
        Assert.Equal(1, economy.CommitCount);
    }

    [Fact]
    public async Task CondenseGenjiWithZhujiPillWithoutItemIsRejectedBeforeMutation()
    {
        var playerId = Guid.NewGuid();
        var realm = Catalog.RealmProgression!;
        var cap30 = HeavenGateRules.ResolveExpCapWithLinggen(
            30, new LinggenValues(100, 0, 0, 0, 0), entered: true, realm);
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate =>
            {
                aggregate.Progression.HeavenGate.Apply(
                    new LinggenValues(100, 0, 0, 0, 0),
                    new LinggenValues(100, 0, 0, 0, 0),
                    entered: true,
                    rerollCount: 0);
                aggregate.Progression.RealmLevel = 30;
                aggregate.Progression.Experience = cap30;
            }),
            new EmptyAssets(),
            new NoopEconomy(),
            Catalog,
            TestSimulationClock.Fixed(Epoch),
            Epoch);
        await runtime.LoadAsync(playerId);

        var payload = JsonSerializer.SerializeToElement(new { count = 1, usePill = true });
        var rejected = await runtime.ExecuteAsync(playerId, "progression.genji", payload, 0, Guid.NewGuid());
        Assert.False(rejected.Success);
        Assert.Equal("INSUFFICIENT_ITEM", rejected.Code);
        Assert.Equal(0, rejected.Snapshot.State.Progression.GenjiPoints);
        Assert.Equal(cap30, rejected.Snapshot.State.Progression.Experience, 6);
    }

    [Fact]
    public async Task UseZhujiPillGrantsFoundationOnlyDebitsPillsAndReplaysIdempotently()
    {
        var playerId = Guid.NewGuid();
        var economy = new RecordingEconomy();
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate =>
            {
                aggregate.Progression.RealmLevel = 1;
                aggregate.Progression.Experience = 120d;
                aggregate.Progression.Foundation = 250_000d;
                aggregate.Progression.LifetimeExperience = 120d;
            }),
            new PillAssets(playerId, 3),
            economy,
            Catalog,
            TestSimulationClock.Fixed(Epoch),
            Epoch);
        await runtime.LoadAsync(playerId);

        var requestId = Guid.NewGuid();
        var payload = JsonSerializer.SerializeToElement(new { itemId = GenjiRules.ZhujiPillItemId, quantity = 3 });
        var result = await runtime.ExecuteAsync(playerId, "item.use", payload, 0, requestId);

        Assert.True(result.Success, $"{result.Code}: {result.Message}");
        Assert.Equal(250_000d + GenjiRules.ZhujiPillFoundationGrant * 3, result.Snapshot.State.Progression.Foundation, 6);
        Assert.Equal(120d, result.Snapshot.State.Progression.Experience, 6);
        Assert.Equal(120d, result.Snapshot.State.Progression.LifetimeExperience, 6);
        Assert.Equal(1, economy.CommitCount);
        Assert.False(economy.LastRequest!.PersistLedger);
        var delta = Assert.Single(economy.LastRequest.Deltas);
        Assert.Equal(GenjiRules.ZhujiPillItemId, delta.AssetId);
        Assert.Equal(-3d, delta.Delta);

        var replay = await runtime.ExecuteAsync(playerId, "item.use", payload, 0, requestId);
        Assert.True(replay.Success);
        Assert.Equal(result.Snapshot.State.Progression.Foundation, replay.Snapshot.State.Progression.Foundation, 6);
        Assert.Equal(1, economy.CommitCount);
    }

    [Fact]
    public async Task UseZhujiPillWithInsufficientBalanceIsRejectedBeforeMutation()
    {
        var playerId = Guid.NewGuid();
        var economy = new RecordingEconomy();
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate =>
            {
                aggregate.Progression.Foundation = 1_000d;
            }),
            new PillAssets(playerId, 1),
            economy,
            Catalog,
            TestSimulationClock.Fixed(Epoch),
            Epoch);
        await runtime.LoadAsync(playerId);

        var payload = JsonSerializer.SerializeToElement(new { itemId = GenjiRules.ZhujiPillItemId, quantity = 2 });
        var rejected = await runtime.ExecuteAsync(playerId, "item.use", payload, 0, Guid.NewGuid());
        Assert.False(rejected.Success);
        Assert.Equal("INSUFFICIENT_RESOURCE", rejected.Code);
        Assert.Equal(1_000d, rejected.Snapshot.State.Progression.Foundation, 6);
        Assert.Equal(0, economy.CommitCount);
    }

    [Fact]
    public async Task NonObjectPayloadReturnsInvalidPayloadInsteadOfThrowing()
    {
        var playerId = Guid.NewGuid();
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, static _ => { }),
            new EmptyAssets(),
            new NoopEconomy(),
            Catalog,
            TestSimulationClock.Fixed(Epoch),
            Epoch);
        await runtime.LoadAsync(playerId);

        using var arrayPayload = JsonDocument.Parse("[1, 2, 3]");
        var rejected = await runtime.ExecuteAsync(playerId, "item.use", arrayPayload.RootElement, 0, Guid.NewGuid());
        Assert.False(rejected.Success);
        Assert.Equal("INVALID_PAYLOAD", rejected.Code);
    }

    [Fact]
    public async Task ReloadWalletAndNotifyDuringPendingSimulationDeltasEmitsExternalCredit()
    {
        var playerId = Guid.NewGuid();
        var clock = TestSimulationClock.Fixed(Epoch);
        var ledger = new SharedWalletLedger(playerId, initialSpiritStones: 50);
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, static _ => { }),
            ledger,
            ledger,
            Catalog,
            clock,
            Epoch);
        await runtime.LoadAsync(playerId);

        var enqReq = Guid.NewGuid();
        using var enqDoc = JsonDocument.Parse($$"""{"requestId":"{{enqReq:D}}","actionId":"explore.gather-ningxue-grass","repeatCount":10}""");
        var enq = await runtime.ExecuteAsync(playerId, "action.enqueue", enqDoc.RootElement, 0, enqReq);
        Assert.True(enq.Success, enq.Message);

        clock.Advance(TimeSpan.FromSeconds(15));
        await runtime.AdvanceAllAsync(clock.UtcNow);

        var snapshots = new List<PlayerRuntimeSnapshot>();
        runtime.SnapshotUpdated += snap =>
        {
            snapshots.Add(snap);
            return ValueTask.CompletedTask;
        };

        // 外部渠道（如兑换码/签到/传书）向同资产键直接入账 +200 灵石与 +2 凝血草
        ledger.CreditExternal("currency.spirit-stone", 200);
        ledger.CreditExternal("item.ningxue-grass", 2);
        await runtime.ReloadWalletAndNotifyAsync(playerId);

        var pushed = Assert.Single(snapshots, s => s.PlayerId == playerId);
        var grassQty = pushed.Assets
            .Where(a => a.AssetId == "item.ningxue-grass")
            .Sum(a => a.Quantity);
        var stoneQty = pushed.Assets
            .Where(a => a.AssetId == "currency.spirit-stone")
            .Sum(a => a.Quantity);
        Assert.True(grassQty > 2, $"期望包含缓冲采集产出 + 外部入账，实际 {grassQty}");
        Assert.Equal(250d, stoneQty, 6);
    }

    private sealed class FakeRepository : IPlayerStateRepository
    {
        private readonly PlayerStateBundle _bundle;

        public FakeRepository(Guid playerId, Action<PlayerAggregate> configure)
        {
            var aggregate = PlayerAggregate.Create(new PlayerId(playerId), AccountId.New(), "根基测试", Epoch, Catalog.Fingerprint);
            configure(aggregate);
            var state = aggregate.ExportState();
            var writes = Domain.Persistence.SectionCodec.EncodeAggregateFull(state, Epoch);
            var sections = writes.ToDictionary(
                write => write.SectionKind,
                write => new StoredSection(write.PlayerId, write.SectionKind, write.StateVersion,
                    write.SchemaVersion, write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt),
                StringComparer.Ordinal);
            var head = new StoredHead(playerId, state.StateVersion, Domain.Persistence.SectionCodec.CurrentSchemaVersion,
                Epoch, state.GameDataFingerprint, Domain.Persistence.SectionCodec.ComputeHeadChecksum(sections.Values), Epoch);
            _bundle = new PlayerStateBundle(new PlayerIdentity(playerId, Guid.NewGuid(), "根基测试", Epoch), head, sections, []);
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

    private sealed class EmptyAssets : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId,
            CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>([]);
    }

    private sealed class NoopEconomy : IEconomyTransactionStore
    {
        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request,
            CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey,
                true, false, Epoch, request.ResultPayload));
    }

    /// <summary>只持有一行筑基丹余额的钱包假实现；数量为 0 时等价空钱包。</summary>
    private sealed class PillAssets(Guid playerId, double quantity) : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid id,
            CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(quantity <= 0
                ? []
                : [new AssetBalanceRecord(playerId, GenjiRules.ZhujiPillItemId, string.Empty, quantity, 1)]);
    }

    private sealed class RecordingEconomy : IEconomyTransactionStore
    {
        public EconomyTransactionRequest? LastRequest { get; private set; }
        public int CommitCount { get; private set; }

        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request,
            CancellationToken cancellationToken = default)
        {
            LastRequest = request;
            CommitCount++;
            return ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey,
                true, false, Epoch, request.ResultPayload));
        }
    }

    private sealed class SharedWalletLedger : IAssetBalanceRepository, IEconomyTransactionStore
    {
        private readonly Guid _playerId;
        private sealed record Entry(double Qty, long Version);
        private readonly Dictionary<string, Entry> _balances = new(StringComparer.Ordinal);

        public SharedWalletLedger(Guid playerId, double initialSpiritStones)
        {
            _playerId = playerId;
            if (initialSpiritStones > 0)
                _balances["currency.spirit-stone"] = new Entry(initialSpiritStones, 1);
        }

        public void CreditExternal(string assetId, double delta)
        {
            var cur = _balances.GetValueOrDefault(assetId) ?? new Entry(0d, 0L);
            _balances[assetId] = new Entry(cur.Qty + delta, cur.Version + 1);
        }

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId,
            CancellationToken cancellationToken = default)
        {
            var rows = _balances
                .Where(kv => kv.Value.Qty > 0)
                .Select(kv => new AssetBalanceRecord(_playerId, kv.Key, string.Empty, kv.Value.Qty, kv.Value.Version))
                .ToArray();
            return ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(rows);
        }

        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request,
            CancellationToken cancellationToken = default)
        {
            var updated = new List<AssetBalanceRecord>();
            foreach (var d in request.Deltas)
            {
                var cur = _balances.GetValueOrDefault(d.AssetId) ?? new Entry(0d, 0L);
                var next = new Entry(cur.Qty + d.Delta, cur.Version + 1);
                _balances[d.AssetId] = next;
                updated.Add(new AssetBalanceRecord(_playerId, d.AssetId, d.Variant, next.Qty, next.Version));
            }
            return ValueTask.FromResult(new EconomyTransactionResult(
                request.TransactionId, request.IdempotencyKey, true, false, Epoch, request.ResultPayload, updated));
        }
    }
}
