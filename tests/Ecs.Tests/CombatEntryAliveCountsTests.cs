using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class CombatEntryAliveCountsTests
{
    private const string DungeonId = "dungeon.qingyun-secret-gorge";
    private const string NodeId = "node.cloud-peak";
    private const string Outnumbered = "buff.woyaodashige";
    private const string DuelKing = "buff.dantiaowang";
    private static readonly DateTimeOffset From = new(2026, 11, 29, 0, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Entry = From.AddSeconds(DungeonDefinition.InitialSearchSeconds);

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task PlayerEntryConsumesCarriedCountsBeforeZeroSecondPhases(bool hasListener)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = NewPlayer(catalog, hasListener);
        player.Combat.Buffs = new([
            new(Outnumbered, 15, 7, "携带人数"),
            new(DuelKing, 13, 3, "无资格人数"),
            new(CombatTraitRules.UnseenBuffId, 21, 2, "随波隐身")
        ]);
        player.Enqueue(new(new ActionId(DungeonId), 1), From, catalog.Actions);
        using var runtime = new EcsGameRuntime(catalog, From);
        var owner = runtime.CreatePlayer(player);
        var before = runtime.ExportSnapshot(owner).State;
        var observations = Watch(runtime.World);
        var consumer = CountsConsumer(runtime.World);
        consumer.Enabled = false;

        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunPlayerOnceAsync(owner, Entry).AsTask());
        Assert.Equal("存活人数反应 Tag 未被消费。", error.Message);
        Assert.Equal(new[] { "人数前", "人数后" }, observations.Select(frame => frame.Phase));
        Assert.Equal(Checksums(before), Checksums(runtime.ExportSnapshot(owner).State));
        Assert.Empty(runtime.DrainSimulationEvents(owner));
        Assert.Empty(runtime.World.GetAllComponents<CombatEncounterComponent>());

        consumer.Enabled = true;
        observations.Clear();
        await runtime.RunPlayerOnceAsync(owner, Entry);
        Assert.Equal(new[] { "人数前", "人数后", "零秒反应", "首次决策" }, observations.Select(frame => frame.Phase));
        Assert.Equal((7d, 3d, 2d), (observations[0].OutnumberedStacks, observations[0].DuelKingStacks, observations[0].UnseenStacks));
        Assert.All(observations.Skip(1), frame =>
        {
            Assert.Equal(0, frame.At);
            Assert.Equal((hasListener ? 1d : 0d, 0d, 2d), (frame.OutnumberedStacks, frame.DuelKingStacks, frame.UnseenStacks));
        });
        var after = runtime.ExportSnapshot(owner).State;
        var entered = Assert.Single(after.Actions).Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, entered.Phase);
        Assert.Equal("随波隐身", Assert.Single(entered.PlayerState!.Buffs!, b => b.BuffId == CombatTraitRules.UnseenBuffId).Name);
        Assert.True(after.Progression.TiliValue < before.Progression.TiliValue);
    }

    [Fact]
    public async Task FirstPlayerRestoreConsumesSavedCountsWithoutReplayOrClockChange()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = NewPlayer(catalog, hasListener: true);
        player.Enqueue(new(new ActionId(DungeonId), 1), From, catalog.Actions);
        PlayerAggregateState checkpoint;
        using (var entering = new EcsGameRuntime(catalog, From))
        {
            var id = entering.CreatePlayer(player);
            await entering.RunPlayerOnceAsync(id, Entry);
            checkpoint = entering.ExportSnapshot(id).State;
        }
        var action = Assert.Single(checkpoint.Actions);
        var expedition = StaleCheckpoint(action.Expedition!);
        // 模拟战中换特质：恢复只应使用已保存的入战特质。
        checkpoint = checkpoint with
        {
            Actions = [action with { Expedition = expedition }],
            Progression = checkpoint.Progression with { TraitIds = [] }
        };
        using var runtime = new EcsGameRuntime(catalog, Entry);
        var owner = runtime.CreatePlayer(checkpoint);
        var before = runtime.ExportSnapshot(owner).State;
        var observations = Watch(runtime.World);
        Assert.Single(runtime.World.GetAllSystem.OfType<CombatInitialTraitsSystem>()).Enabled = false;
        var consumer = CountsConsumer(runtime.World);
        consumer.Enabled = false;
        var target = Entry.AddMilliseconds(100);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunPlayerOnceAsync(owner, target).AsTask());
        Assert.Equal("存活人数反应 Tag 未被消费。", error.Message);
        Assert.Equal(Checksums(before), Checksums(runtime.ExportSnapshot(owner).State));
        Assert.Empty(runtime.DrainSimulationEvents(owner));
        Assert.Empty(runtime.World.GetAllComponents<CombatEncounterComponent>());

        consumer.Enabled = true;
        observations.Clear();
        await runtime.RunPlayerOnceAsync(owner, target);
        Assert.Collection(observations,
            frame => Assert.Equal(new Frame("人数前", 0, 7, 3, 0), frame),
            frame => Assert.Equal(new Frame("人数后", 0, 1, 0, 0), frame));
        var restored = Assert.Single(runtime.ExportSnapshot(owner).State.Actions).Expedition!;
        Assert.Equal(0.1, restored.BattleElapsedSeconds, 8);
        Assert.Equal(expedition.PlayerState!.NextAttackAtSeconds, restored.PlayerState!.NextAttackAtSeconds);
        Assert.DoesNotContain(restored.PlayerState.Buffs!, b => b.BuffId == CombatTraitRules.UnseenBuffId);
        Assert.Equal(CombatTraitRules.BattleLifetimeSeconds, Assert.Single(restored.PlayerState.Buffs!, b => b.BuffId == Outnumbered).ExpiresAtSeconds);
    }

    [Fact]
    public async Task PartyEntryUsesOwnedCountsButReadOnlyRestoreStillNormalizesBeforeBoundaryQuery()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var first = NewPlayer(catalog, hasListener: true).CaptureActionParticipantSnapshot(catalog) with
        {
            CombatBuffs = new([new(Outnumbered, 15, 7, "携带人数"), new(DuelKing, 13, 3, "无资格人数")])
        };
        var second = NewPlayer(catalog, hasListener: false).CaptureActionParticipantSnapshot(catalog);
        var spec = new ActionParticipationSpec("party:entry-counts", DungeonId, NodeId, 22, 0,
            From.ToUnixTimeSeconds(), [first, second])
        {
            ActionId = new(DungeonId), DungeonId = DungeonId
        };
        using var runtime = new EcsGameRuntime(catalog, From);
        var (group, _) = await runtime.CreateParticipationAsync(spec, []);
        var initial = group.Export();
        var entry = From.AddSeconds(initial.Expedition!.PhaseDurationSeconds);
        var observations = Watch(runtime.World);
        var consumer = CountsConsumer(runtime.World);
        consumer.Enabled = false;
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.AdvanceParticipationAsync(group, entry, ending: false).AsTask());
        Assert.Equal("存活人数反应 Tag 未被消费。", error.Message);
        var failed = group.Export();
        Assert.Equal((initial.Sequence, initial.AdvancedAtUnixSeconds), (failed.Sequence, failed.AdvancedAtUnixSeconds));
        Assert.Empty(runtime.World.GetAllComponents<ParticipationSessionComponent>());
        Assert.Empty(runtime.World.GetAllComponents<CombatEncounterComponent>());

        consumer.Enabled = true;
        observations.Clear();
        var retry = ActionParticipationSessionEngine.Restore(initial, catalog);
        await runtime.AdvanceParticipationAsync(retry, entry, ending: false);
        Assert.Equal(new[] { "人数前", "人数后", "零秒反应", "首次决策" }, observations.Select(frame => frame.Phase));
        Assert.Equal(7, observations[0].OutnumberedStacks);
        Assert.Equal(1, observations[1].OutnumberedStacks);
        var entered = retry.Export();
        Assert.Equal(CombatExpeditionPhase.Combat, entered.Expedition!.Phase);
        var expected = retry.NextVisibleBoundaryUtc;
        // 不立即重建的话，快照里 0.02 秒到期的旧人数 Buff 会错误地成为下一可见边界。
        Assert.True(expected > entry.AddMilliseconds(20));
        var mismatched = entered with { Expedition = StaleCheckpoint(entered.Expedition) };
        observations.Clear();
        consumer.Enabled = false;
        var reader = ActionParticipationSessionEngine.Restore(mismatched, catalog);
        Assert.Equal(expected, reader.NextVisibleBoundaryUtc);
        var normalized = reader.Export();
        Assert.Equal((entered.Sequence, entered.AdvancedAtUnixSeconds, entered.Expedition.BattleElapsedSeconds),
            (normalized.Sequence, normalized.AdvancedAtUnixSeconds, normalized.Expedition!.BattleElapsedSeconds));
        Assert.DoesNotContain(normalized.Expedition.PlayerState!.Buffs!, b => b.BuffId == DuelKing);
        Assert.Equal(CombatTraitRules.BattleLifetimeSeconds, Assert.Single(normalized.Expedition.PlayerState.Buffs!, b => b.BuffId == Outnumbered).ExpiresAtSeconds);
        Assert.Empty(observations);

        // 同一检查点通过正式续算入口时，零时长也不能绕过遭遇消费者或重新开场。
        var blocked = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.AdvanceParticipationAsync(mismatched, [], entry, ending: false).AsTask());
        Assert.Equal("存活人数反应 Tag 未被消费。", blocked.Message);
        Assert.Empty(runtime.World.GetAllComponents<ParticipationSessionComponent>());
        Assert.Empty(runtime.World.GetAllComponents<CombatEncounterComponent>());

        observations.Clear();
        consumer.Enabled = true;
        var expectedSettlements = reader.AdvanceTo(entry);
        var resumed = await runtime.AdvanceParticipationAsync(mismatched, [], entry, ending: false);
        Assert.Equal(new[] { "人数前", "人数后" }, observations.Select(frame => frame.Phase));
        Assert.Equal((7d, 3d), (observations[0].OutnumberedStacks, observations[0].DuelKingStacks));
        Assert.Equal((1d, 0d), (observations[1].OutnumberedStacks, observations[1].DuelKingStacks));
        Assert.Equal(JsonSerializer.Serialize(expectedSettlements, PersistenceJson.Options),
            JsonSerializer.Serialize(resumed.Settlements, PersistenceJson.Options));
        Assert.Equal(JsonSerializer.Serialize(reader.Export(), PersistenceJson.Options),
            JsonSerializer.Serialize(resumed.Engine.Export(), PersistenceJson.Options));
    }

    private static PlayerAggregate NewPlayer(GameDataCatalog catalog, bool hasListener)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "入场人数验证", From, catalog.Fingerprint);
        player.World.NodeId = NodeId;
        player.Progression.RealmLevel = 60;
        player.Progression.AwakenTrait(CombatTraitRules.UnseenTraitId);
        if (hasListener) player.Progression.AwakenTrait(CombatTraitRules.OutnumberedTraitId);
        player.Progression.SetTraits(hasListener
            ? [CombatTraitRules.OutnumberedTraitId, CombatTraitRules.UnseenTraitId]
            : [CombatTraitRules.UnseenTraitId]);
        player.Progression.TiliValue = 240;
        player.Progression.TiliUpdatedAtUnixSeconds = From.ToUnixTimeSeconds();
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        return player;
    }

    private static CombatExpeditionState StaleCheckpoint(CombatExpeditionState expedition) => expedition with
    {
        PlayerState = expedition.PlayerState! with
        {
            Buffs = [new(Outnumbered, 0.02, 7, "过时人数"), new(DuelKing, 0.03, 3, "无资格人数")]
        }
    };

    private static string[] Checksums(PlayerAggregateState state)
        => SectionCodec.EncodeAggregateFull(state, state.LastSimulatedAt).Select(part => part.Checksum).ToArray();

    private static CombatAliveCountsChangedSystem CountsConsumer(YuoWorld world)
        => Assert.Single(world.GetAllSystem.OfType<CombatAliveCountsChangedSystem>());

    private static List<Frame> Watch(YuoWorld world)
    {
        var observations = new List<Frame>();
        Assert.Single(world.GetAllSystem.OfType<CountsBeforeProbe>()).Frames = observations;
        Assert.Single(world.GetAllSystem.OfType<CountsAfterProbe>()).Frames = observations;
        Assert.Single(world.GetAllSystem.OfType<StartProbe>()).Frames = observations;
        return observations;
    }

    internal sealed record Frame(string Phase, double At, double OutnumberedStacks, double DuelKingStacks, double UnseenStacks)
    {
        internal static Frame Capture(string phase, CombatEncounterState encounter) => new(phase, encounter.ElapsedSeconds,
            encounter.Player.BuffStacks(Outnumbered), encounter.Player.BuffStacks(DuelKing),
            encounter.Player.BuffStacks(CombatTraitRules.UnseenBuffId));
    }

    [SystemOrder(90)]
    internal sealed class CountsBeforeProbe : YuoSystem<CombatAliveCountsInboxComponent>, ICombatAliveCountsChanged
    {
        internal List<Frame>? Frames;
        public override void Run(CombatAliveCountsInboxComponent inbox) => Frames?.Add(Frame.Capture("人数前", inbox.Encounter!));
    }

    [SystemOrder(110)]
    internal sealed class CountsAfterProbe : YuoSystem<CombatAliveCountsInboxComponent>, ICombatAliveCountsChanged
    {
        internal List<Frame>? Frames;
        public override void Run(CombatAliveCountsInboxComponent inbox) => Frames?.Add(Frame.Capture("人数后", inbox.Encounter!));
    }

    [SystemOrder(90)]
    internal sealed class StartProbe : YuoSystem<CombatEncounterComponent>, ICombatPveBattleStartPhase, ICombatPveInitialActionPhase
    {
        internal List<Frame>? Frames;
        public override void Run(CombatEncounterComponent host) => Frames?.Add(Frame.Capture(
            RunType == typeof(ICombatPveBattleStartPhase) ? "零秒反应" : "首次决策", host.State));
    }
}
