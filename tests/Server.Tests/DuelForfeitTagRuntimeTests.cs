using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Components;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Microsoft.Extensions.Logging.Abstractions;
using Server.Clean;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Runtime;
using StoredHead = Domain.Persistence.PlayerStateHead;

namespace Server.Tests;

public sealed class DuelForfeitTagRuntimeTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 11, 30, 0, 0, 0, TimeSpan.Zero);
    private static readonly Guid Loser = Guid.Parse("56000000-0000-4000-8000-00000000000a");
    private static readonly Guid Peer = Guid.Parse("56000000-0000-4000-8000-00000000000b");
    private static readonly Guid Duel = Guid.Parse("56000000-0000-4000-8000-000000000001");

    [Fact]
    public async Task RemovingDuelHeadRequiresItsOwnFiberConsumerBeforeQueueAndDurableCommit()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var clock = new TestSimulationClock(Epoch);
        var store = new ForfeitStore();
        store.Seed(CreatePlayer(catalog, Loser, Peer, initiator: true));
        store.Seed(CreatePlayer(catalog, Peer, Loser, initiator: false));
        using var ecs = new EcsGameRuntime(catalog, Epoch, shardCount: 2);
        await using var adapter = new EcsPlayerRuntimeAdapter(ecs, store, store, store, catalog,
            NullLogger<EcsPlayerRuntimeAdapter>.Instance, clock, duelLogs: store);
        await adapter.AttachConnectionAsync(Loser);
        await adapter.AttachConnectionAsync(Peer);
        var fiber = ecs.GetFiber(Loser);
        Assert.NotSame(ecs.World, fiber.World);
        Assert.NotSame(ecs.GetFiber(Peer), fiber);
        var consumer = Assert.Single(fiber.World.GetAllSystem.OfType<PlayerDuelForfeitSystem>());
        var probe = Assert.Single(fiber.World.GetAllSystem.OfType<ForfeitProbe>());
        await fiber.PostAsync(_ => { consumer.Enabled = false; });

        // 队尾，即便玩家有真实对阵，也不应派发弃战。
        var queue = ecs.ExportSnapshot(Loser).State.Actions;
        var head = queue[0].Id;
        var tail = await adapter.ExecuteAsync(Loser, "action.remove", Remove(queue[1].Id), 0, Guid.NewGuid());
        Assert.True(tail.Success, tail.Message);
        Assert.Equal(head, Assert.Single(tail.Snapshot.State.Actions).Id);
        Assert.Equal(Duel.ToString("N"), tail.Snapshot.State.Duel.ActiveDuelId);
        await adapter.FlushAsync(Loser, force: true);
        await adapter.FlushAsync(Peer, force: true);
        store.Writes.Clear();
        store.Receipts.Clear();
        var before = ecs.ExportSnapshot(Loser).State;
        var beforePeer = ecs.ExportSnapshot(Peer).State;
        clock.Advance(TimeSpan.FromMilliseconds(250)); // 先推进一帧，但尚未到自然终局。
        var requestId = Guid.NewGuid();
        var failed = await adapter.ExecuteAsync(Loser, "action.remove", Remove(head), 0, requestId);
        Assert.False(failed.Success);
        Assert.Equal("INVARIANTVIOLATION", failed.Code);
        Assert.Equal($"主动弃战 Tag {nameof(IPlayerDuelForfeit)} 未被消费。", failed.Message);
        Assert.Equal(Epoch, ecs.ExportSnapshot(Loser).State.LastSimulatedAt);
        Assert.Equal(Checksums(before), Checksums(ecs.ExportSnapshot(Loser).State));
        Assert.Equal(Checksums(beforePeer), Checksums(ecs.ExportSnapshot(Peer).State));
        Assert.Null(ecs.DrainSimulationResult(Loser));
        Assert.Empty(ecs.DrainSimulationEvents(Loser));
        Assert.Empty(store.Receipts);
        Assert.Empty(store.Writes);

        await fiber.PostAsync(_ => { consumer.Enabled = true; probe.Samples = []; });
        var actual = await adapter.ExecuteAsync(Loser, "action.remove", Remove(head), 0, requestId);
        Assert.True(actual.Success, actual.Message);
        Assert.Equal(clock.UtcNow, actual.Snapshot.LastSimulatedAt);
        var sample = Assert.Single(probe.Samples!);
        Assert.Same(fiber, sample.Fiber);
        Assert.Equal((head, 1d, true, (string?)null), (sample.Head, sample.Cursor, sample.Resolved, sample.ActiveDuel));
        Assert.Empty(actual.Snapshot.State.Actions);
        Assert.Equal(new[] { (Loser, "分段"), (Loser, "斗法日志"), (Peer, "分段") }, store.Writes);
        Assert.Equal(requestId, Assert.Single(store.Receipts).RequestId);
        var savedLoser = SectionCodec.DecodeAggregate(store.Bundles[Loser]);
        Assert.Equal(1, savedLoser.Progression.DuelLosses);
        Assert.Empty(savedLoser.Duel.StagedItems);
        Assert.Equal(clock.UtcNow.ToUnixTimeMilliseconds() / 1000d + catalog.Duel.DefeatCooldownSeconds,
            savedLoser.Duel.CooldownUntilUnixSeconds);
        var report = Assert.Single(savedLoser.Duel.Reports);
        Assert.Equal(1, report.DuelLosses);
        var peer = Assert.Single(SectionCodec.DecodeAggregate(store.Bundles[Peer]).Actions).Expedition!.Duel!;
        Assert.True(peer.Resolved && peer.Forfeited);
        Assert.Equal(CombatOutcome.PlayerWon, peer.ViewerOutcome);
        var log = Assert.Single(store.Logs);
        Assert.True(log.Forfeited);
        Assert.Equal(Peer, log.WinnerPlayerId);
        Assert.Equal(2, Assert.Single(log.InitiatorLosses).Quantity);

        var replay = await adapter.ExecuteAsync(Loser, "action.remove", Remove(head), 0, requestId);
        Assert.Equal("IDEMPOTENT_REPLAY", replay.Code);
        Assert.Single(probe.Samples!);
        Assert.Equal(3, store.Writes.Count);
    }

    private static JsonElement Remove(Guid action) => JsonSerializer.SerializeToElement(new { actionInstanceId = action });

    private static IEnumerable<string> Checksums(PlayerAggregateState state)
        => SectionCodec.EncodeAggregateFull(state, Epoch).Select(part => part.Checksum);

    private static PlayerAggregateState CreatePlayer(GameDataCatalog catalog, Guid id, Guid other, bool initiator)
    {
        var player = PlayerAggregate.Create(new PlayerId(id), new AccountId(id), initiator ? "弃战者" : "对手", Epoch, catalog.Fingerprint);
        player.World.NodeId = "node.yunxi-village";
        player.SkipTutorial();
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        var at = Epoch.ToUnixTimeSeconds();
        var staged = new DuelStagedItem("item.ningxue-grass", 2, at);
        if (initiator) player.StageItem(new ItemId(staged.ItemId), staged.Quantity, at);
        var actionId = new ActionId("combat.hunt-qi-beast");
        var definition = catalog.Actions.Get(actionId);
        player.Enqueue(new ActionIntent(actionId, -1, PvpEnabled: true), Epoch, catalog.Actions);
        var action = Assert.Single(player.Actions);
        action.Status = ActionQueueStatus.Running;
        action.Expedition = SimulationEngine.CreateCombatSearchState(player, action,
            SimulationEngine.ResolveCombatEncounter(player, action, definition, catalog), CombatExpeditionPhase.Search, catalog, seed: 17);
        ActionReportBook.EnsureActionReport(player, action.Id, actionId, definition.Name, Epoch);
        player.Duel.EncounterCharges = 1;
        Assert.True(player.TryReserveDuel(Duel, at));
        player.AttachDuel(new DuelPlaybackState(Duel.ToString("N"), other.ToString("N"), "镜像", initiator,
            initiator ? CombatOutcome.PlayerWon : CombatOutcome.EnemyWon, 3,
            [new(0.125, true, false, 1, true, false, 9, "ability.heavy-slash")],
            initiator ? [staged] : [], initiator ? [] : [staged], CombatantStats.Create(10, 0, 0, 1), 10, 0));
        if (initiator) player.Enqueue(new ActionIntent(new ActionId("explore.gather-ningxue-grass"), -1), Epoch, catalog.Actions);
        player.SetPresence(PresenceState.Offline, Epoch);
        return player.ExportState();
    }

    [SystemOrder(200)]
    public sealed class ForfeitProbe : YuoSystem<PlayerActionQueueMutationComponent, PlayerActionQueueComponent, PlayerDuelComponent>, IPlayerDuelForfeit
    {
        internal List<(YuoFiber? Fiber, Guid Head, double Cursor, bool Resolved, string? ActiveDuel)>? Samples;

        public override void Run(PlayerActionQueueMutationComponent inbox, PlayerActionQueueComponent queue, PlayerDuelComponent duel)
        {
            if (Samples is null) return;
            var head = queue.Actions[0];
            var playback = head.Expedition!.Duel!;
            Samples.Add((YuoFiber.Current, head.Id, playback.EventCursor, playback.Resolved, duel.Duel.ActiveDuelId));
        }
    }

    private sealed class ForfeitStore : IPlayerStateRepository, IAssetBalanceRepository, IEconomyTransactionStore, IDuelLogRepository
    {
        internal Dictionary<Guid, PlayerStateBundle> Bundles { get; } = [];
        internal List<(Guid Player, string Kind)> Writes { get; } = [];
        internal List<CommandReceipt> Receipts { get; } = [];
        internal List<DuelLogEntry> Logs { get; } = [];

        internal void Seed(PlayerAggregateState state)
        {
            var parts = SectionCodec.EncodeAggregateFull(state, Epoch).ToDictionary(part => part.SectionKind, Store);
            var id = state.PlayerId.Value;
            var head = new StoredHead(id, state.StateVersion, SectionCodec.CurrentSchemaVersion, Epoch,
                state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(parts.Values), Epoch);
            Bundles.Add(id, new(new(id, state.AccountId.Value, state.DisplayName, Epoch), head, parts, []));
        }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid playerId, CancellationToken cancellationToken = default)
            => ValueTask.FromResult(Bundles.GetValueOrDefault(playerId));

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default)
            => EnqueueSectionsAsync(sections, [], cancellationToken);

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections,
            IReadOnlyCollection<CommandReceipt> receipts, CancellationToken cancellationToken = default)
        {
            foreach (var group in sections.GroupBy(section => section.PlayerId))
            {
                var prev = Bundles[group.Key];
                var parts = new Dictionary<string, StoredSection>(prev.Sections);
                foreach (var part in group) parts[part.SectionKind] = Store(part);
                var head = prev.Head with
                {
                    StateVersion = parts.Values.Max(part => part.StateVersion),
                    LastSimulatedAt = group.Select(part => part.LastSimulatedAt).Max() ?? prev.Head.LastSimulatedAt,
                    Checksum = SectionCodec.ComputeHeadChecksum(parts.Values)
                };
                Bundles[group.Key] = prev with { Head = head, Sections = parts };
                Writes.Add((group.Key, "分段"));
            }
            Receipts.AddRange(receipts);
            return ValueTask.CompletedTask;
        }

        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default)
            => ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default)
            => ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>([]);

        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
            => throw new InvalidOperationException("本弃战用例不应提交资产余额流水。");

        public ValueTask RecordAsync(DuelLogEntry entry, CancellationToken cancellationToken = default)
        {
            Writes.Add((entry.InitiatorPlayerId, "斗法日志"));
            Logs.Add(entry);
            return ValueTask.CompletedTask;
        }

        private static StoredSection Store(SectionWrite part) => new(part.PlayerId, part.SectionKind, part.StateVersion,
            part.SchemaVersion, part.Codec, part.Payload.ToArray(), part.RawBytes, part.Checksum, part.UpdatedAt);
    }
}
