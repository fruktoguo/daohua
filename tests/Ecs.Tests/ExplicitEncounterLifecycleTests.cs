using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace Ecs.Tests;

/// <summary>显式遭遇的同步所有权和开场发布边界，不把测试入口扩成推进路径。</summary>
[Collection("ECS telemetry")]
public sealed class ExplicitEncounterLifecycleTests
{
    private const string Encounter = "encounter.qi-beast";
    private static readonly DateTimeOffset At = new(2026, 11, 20, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task PrimaryTargetTracksASummonAddedAfterEncounterCreation()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, At);
        var id = CreatePlayer(runtime, catalog);
        var hostId = runtime.CreateEncounter(id, Encounter, seed: 15);
        var host = runtime.World.GetEntity(hostId)!.GetComponent<CombatEncounterComponent>()!;
        var enemy = host.State.Enemies[0];
        await runtime.Fiber.PostAsync(_ => FabaoSummons.Summon(host.State, enemy, "ability.huanchaojia"));
        await runtime.RunPlayerOnceAsync(id, At.AddMilliseconds(10));
        var guard = Assert.Single(enemy.Summons!);
        Assert.Same(guard, host.State.PrimaryEnemy);
        Assert.Equal(guard.EntityId, host.PrimaryTargetEntityId);
    }

    [Fact]
    public void RejectedRestoreKeepsPublishedEncounterAndRejectsForeignIdentity()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, At);
        var player = CreatePlayer(runtime, catalog);
        var hostId = runtime.CreateEncounter(player, Encounter, seed: 11);
        var host = runtime.World.GetEntity(hostId)!;
        var state = runtime.ExportSnapshot(player).State;
        var invalid = state with { Combat = state.Combat with { MaxHitpoints = 0 } };
        Assert.Throws<DomainException>(() => runtime.RestorePlayer(player, invalid, []));
        Assert.Same(host, runtime.World.GetEntity(hostId));
        Assert.Throws<DomainException>(() => runtime.RestorePlayer(player, state with { AccountId = AccountId.New() }, []));
        Assert.Throws<DomainException>(() => runtime.RestorePlayer(player, state with { CreatedAt = At.AddDays(-1) }, []));
        Assert.Same(host, runtime.World.GetEntity(hostId));
        Assert.NotNull(host.GetComponent<CombatEncounterComponent>()!.State.TriggerSink);
    }

    [Fact]
    public async Task ExplicitCreateDoesNotConsumeAnotherPlayersMessageOnTheSameShard()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, At);
        var player = CreatePlayer(runtime, catalog);
        var peer = CreatePlayer(runtime, catalog);
        var fiber = runtime.GetFiber(player);
        Assert.Same(fiber, runtime.GetFiber(peer));
        var peerEntity = runtime.ExportSnapshot(peer).EntityId;
        var consumed = false;
        await fiber.PostAsync(owner => { consumed = owner.World.GetEntity(peerEntity) is not null; });
        Assert.Equal(1, fiber.PendingMessageCount);

        var id = runtime.CreateEncounter(player, Encounter, seed: 11);

        Assert.False(consumed);
        Assert.Equal(1, fiber.PendingMessageCount);
        Assert.NotNull(fiber.World.GetEntity(id)?.GetComponent<CombatEncounterComponent>());
        await fiber.DrainMailboxAsync();
        Assert.True(consumed);
        Assert.Equal(0, fiber.PendingMessageCount);
    }

    [Fact]
    public async Task CancellingCombatHeadReleasesPostActionWorkFromThePersistentPlayer()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, At);
        var id = CreatePlayer(runtime, catalog);
        var fiber = runtime.GetFiber(id);
        var player = fiber.World.GetEntity(runtime.ExportSnapshot(id).EntityId)!;
        var hostId = runtime.CreateEncounter(id, Encounter, seed: 15);
        var encounter = fiber.World.GetEntity(hostId)!.GetComponent<CombatEncounterComponent>()!.State;
        await fiber.PostAsync(_ =>
        {
            FabaoSummons.Summon(encounter, encounter.Player, "ability.huanchaojia");
            FabaoSummons.Summon(encounter, encounter.Enemies[0], "ability.zhaoyingya");
            player.GetOrAddStructComponent<XuyiDamageComponent>();
            player.GetOrAddStructComponent<JianjueDamageComponent>();
            encounter.Player.SetBuff(new(CombatEquipmentRules.CantianJueyiBuffId, CombatTraitRules.BattleLifetimeSeconds,
                1, "参天决意", ResetOnWave: true));
            List<CombatEvent>? events = null;
            CombatPostActionTags.ActionCompleted(encounter, encounter.Player, encounter.Enemies, ref events);
        });
        await fiber.DrainMailboxAsync();
        Assert.Null(Assert.IsType<CombatPostActionInboxComponent>(player.GetComponent<CombatPostActionInboxComponent>()).Completion);
        var summons = new[] { Assert.Single(encounter.Player.Summons!), Assert.Single(encounter.Enemies[0].Summons!) };
        var summonIds = summons.Select(unit => unit.EntityId).ToArray();
        Assert.All(summonIds, id => Assert.NotNull(fiber.World.GetEntity(id)));

        Assert.True(runtime.RemoveAction(id, Assert.Single(runtime.ExportSnapshot(id).State.Actions).Id));
        Assert.Same(player, fiber.World.GetEntity(player.ID));
        Assert.Null(player.GetComponent<CombatPostActionInboxComponent>());
        Assert.False(player.HasStructComponent<XuyiDamageComponent>());
        Assert.False(player.HasStructComponent<JianjueDamageComponent>());
        Assert.Null(fiber.World.GetEntity(hostId));
        Assert.Null(encounter.TriggerSink);
        Assert.False(encounter.HasAnyAttachedEntity);
        Assert.All(summonIds, id => Assert.Null(fiber.World.GetEntity(id)));
    }

    [Fact]
    public async Task ExplicitCreateSucceedsSynchronouslyFromItsOwnFiber()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, At);
        var player = CreatePlayer(runtime, catalog);
        var fiber = runtime.GetFiber(player);
        long created = 0;
        Exception? failure = null;
        await fiber.PostAsync(owner =>
        {
            failure = Record.Exception(() =>
            {
                Assert.Same(owner, YuoFiber.Current);
                created = runtime.CreateEncounter(player, Encounter, seed: 12);
                Assert.Same(owner, YuoFiber.Current);
            });
        });
        await fiber.DrainMailboxAsync();

        Assert.Null(failure);
        Assert.NotNull(fiber.World.GetEntity(created)?.GetComponent<CombatEncounterComponent>());
        Assert.Equal(0, fiber.PendingMessageCount);
    }

    [Theory]
    [InlineData(typeof(CombatGrantHasteSystem), "单位特质播种缺少回执：Haste。")]
    [InlineData(typeof(CombatQieyingOpeningSystem), "战斗时机 ICombatRosterOpening 消费不全：CombatQieyingOpeningSystem。")]
    [InlineData(typeof(CombatRosterUnitsOpeningSystem), "战斗时机 ICombatRosterOpening 消费不全：CombatRosterUnitsOpeningSystem。")]
    [InlineData(typeof(CombatQingmingOpeningSystem), "战斗时机 ICombatUnitOpening 消费不全：Qingming。")]
    public void SharedOpeningCannotHideMissingSibling(Type consumer, string expected)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, At);
        var player = CreatePlayer(runtime, catalog);
        var world = runtime.GetWorld(player);
        Assert.Single(world.GetAllSystem, system => system.GetType() == consumer).Enabled = false;
        var error = Assert.Throws<InvalidOperationException>(() => runtime.CreateEncounter(player, Encounter, seed: 12));
        Assert.Equal(expected, error.Message);
        Assert.Empty(world.GetAllComponents<CombatEncounterComponent>());
        Assert.Empty(world.GetAllComponents<CombatInitialTraitsInboxComponent>());
        Assert.Empty(world.GetAllComponents<CombatBuffInboxComponent>());
    }

    [Fact]
    public async Task FailedRosterInitializationDetachesPlayerInboxesBeforeRetry()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, At);
        var id = CreatePlayer(runtime, catalog);
        var world = runtime.GetWorld(id);
        var consumer = Assert.Single(world.GetAllSystem.OfType<CombatInitialTraitsSystem>());
        consumer.Enabled = false;
        var target = At.AddSeconds(40);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunPlayerOnceAsync(id, target).AsTask());
        Assert.Equal("原始特质初始化 Tag 未被消费。", error.Message);
        Assert.Empty(world.GetAllComponents<CombatInitialTraitsInboxComponent>());
        Assert.Empty(world.GetAllComponents<CombatBuffInboxComponent>());
        Assert.Equal(At, runtime.ExportSnapshot(id).State.LastSimulatedAt);
        consumer.Enabled = true;
        await runtime.RunPlayerOnceAsync(id, target);
        Assert.Equal(target, runtime.ExportSnapshot(id).State.LastSimulatedAt);
    }

    [Fact]
    public void DisposingShardUnbindsPublishedEncounter()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, At);
        var id = CreatePlayer(runtime, catalog);
        var hostId = runtime.CreateEncounter(id, Encounter, seed: 11);
        var state = runtime.GetWorld(id).GetEntity(hostId)!.GetComponent<CombatEncounterComponent>()!.State;
        Assert.NotNull(state.TriggerSink);
        Assert.True(state.HasAnyAttachedEntity);
        runtime.Dispose();
        Assert.Null(state.TriggerSink);
        Assert.False(state.HasAnyAttachedEntity);
        Assert.Equal(0, runtime.PlayerCount);
    }

    [Theory]
    [InlineData(typeof(CombatPveBattleStartSystem), nameof(ICombatPveBattleStartPhase))]
    [InlineData(typeof(CombatPveInitialActionSystem), nameof(ICombatPveInitialActionPhase))]
    public void FailedExplicitReplacementKeepsPublishedEncounterAndTriggerSurface(Type consumer, string tag)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, At);
        var playerId = CreatePlayer(runtime, catalog);
        var world = runtime.GetWorld(playerId);
        var player = world.GetEntity(runtime.ExportSnapshot(playerId).EntityId)!;
        var oldId = runtime.CreateEncounter(playerId, Encounter, seed: 11);
        var oldEntity = world.GetEntity(oldId)!;
        var oldHost = oldEntity.GetComponent<CombatEncounterComponent>()!;
        var oldState = oldHost.State;
        var oldEnemies = oldHost.EnemyEntityIds.ToArray();
        var combat = player.GetComponent<PlayerCombatComponent>()!;
        var oldUnit = Assert.IsType<CombatantComponent>(player.GetComponent<CombatantComponent>());
        var oldSkill = Assert.IsType<SkillStateComponent>(player.GetComponent<SkillStateComponent>());
        var oldBuffs = Assert.IsType<BuffComponent>(player.GetComponent<BuffComponent>());
        var oldInbox = Assert.IsType<CombatTriggerInboxComponent>(player.GetComponent<CombatTriggerInboxComponent>());
        var traitSystem = Assert.Single(world.GetAllSystem.OfType<RanhunOnHitSystem>());
        Assert.True(player.HasStructComponent<RanhunOnHitComponent>());
        Assert.Contains(player, traitSystem.Entities);
        var oldQueue = player.GetComponent<PlayerActionQueueComponent>()!.Actions[0];
        var oldExpedition = oldQueue.Expedition;
        Assert.Equal(oldId, combat.EncounterEntityId);
        Assert.NotNull(oldExpedition);
        var originalEntities = world.Entities.Keys.Order().ToArray();
        var system = Assert.Single(world.GetAllSystem, item => item.GetType() == consumer);
        var probe = Assert.Single(world.GetAllSystem.OfType<ExplicitOpeningProbeSystem>());
        probe.WatchSeed = 13;

        system.Enabled = false;
        var error = Assert.Throws<InvalidOperationException>(() => runtime.CreateEncounter(playerId, Encounter, seed: 13));
        Assert.Equal($"战斗相位 {tag} 未被消费。", error.Message);
        Assert.Same(oldEntity, world.GetEntity(oldId));
        Assert.Equal(oldId, combat.EncounterEntityId);
        Assert.Same(oldState, combat.Encounter);
        Assert.Same(oldUnit, player.GetComponent<CombatantComponent>());
        Assert.Same(oldState.Player, oldUnit.State);
        Assert.Same(oldSkill, player.GetComponent<SkillStateComponent>());
        Assert.Same(oldBuffs, player.GetComponent<BuffComponent>());
        Assert.Same(oldInbox, player.GetComponent<CombatTriggerInboxComponent>());
        Assert.Null(oldInbox.Trigger);
        Assert.True(player.HasStructComponent<RanhunOnHitComponent>());
        Assert.Contains(player, traitSystem.Entities);
        Assert.Same(oldExpedition, oldQueue.Expedition);
        Assert.Equal(originalEntities, world.Entities.Keys.Order());

        system.Enabled = true;
        probe.Seen.Clear();
        var freshId = runtime.CreateEncounter(playerId, Encounter, seed: 13);
        var fresh = world.GetEntity(freshId)!.GetComponent<CombatEncounterComponent>()!;
        Assert.Equal(new[] { typeof(ICombatPveBattleStartPhase), typeof(ICombatPveInitialActionPhase) },
            probe.Seen.Select(sample => sample.Tag));
        Assert.All(probe.Seen, sample =>
        {
            Assert.Equal(oldId, sample.PublishedEncounter);
            Assert.Same(oldState.Player, sample.PublishedUnit);
            Assert.Same(fresh.State.Player, sample.CandidateUnit);
            Assert.True(sample.HasCandidateInbox);
        });
        Assert.Null(world.GetEntity(oldId));
        Assert.All(oldEnemies, oldEnemy => Assert.Null(world.GetEntity(oldEnemy)));
        Assert.Null(oldState.TriggerSink);
        Assert.False(oldState.HasAnyAttachedEntity);
        Assert.Equal(freshId, combat.EncounterEntityId);
        Assert.Same(fresh.State, combat.Encounter);
        Assert.Same(fresh.State.Player, player.GetComponent<CombatantComponent>()!.State);
        Assert.Equal(player.ID, fresh.State.Player.EntityId);
        Assert.NotNull(player.GetComponent<CombatTriggerInboxComponent>());
        Assert.True(player.HasStructComponent<RanhunOnHitComponent>());
        Assert.Contains(player, traitSystem.Entities);
        Assert.Equal(13, oldQueue.Expedition!.Seed);
        Assert.Equal(originalEntities.Length - oldEnemies.Length + fresh.EnemyEntityIds.Count, world.Entities.Count);
    }

    [Fact]
    public void CancelingCombatHeadRemovesTriggerMarkersFromTheLivePlayer()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, At);
        var playerId = CreatePlayer(runtime, catalog, withElei: true);
        var world = runtime.GetWorld(playerId);
        var before = runtime.ExportSnapshot(playerId);
        var player = world.GetEntity(before.EntityId)!;
        var encounterId = runtime.CreateEncounter(playerId, Encounter, seed: 11);
        var formation = Assert.Single(world.GetAllSystem.OfType<CombatTianleiCounterstrikeSystem>());
        Assert.False(player.HasStructComponent<TianleiCounterstrikeComponent>());
        var unit = player.GetComponent<CombatantComponent>()!.State!;
        unit.SetBuff(new CombatBuffState("formation.tianlei", 300, 1));
        CombatTriggerSurface.Sync(player, unit);
        Assert.True(player.HasStructComponent<TianleiCounterstrikeComponent>());
        Assert.True(player.TryGetStructComponent<TianleiCounterstrikeComponent>(out _));
        Assert.Contains(player, formation.Entities);
        Assert.False(player.HasStructComponent<XueshaCounterstrikeComponent>());
        Assert.False(player.HasStructComponent<ZhenyueCounterstrikeComponent>());
        Assert.True(player.TryGetStructComponent<RanhunOnHitComponent>(out _));
        var gear = Assert.Single(world.GetAllSystem.OfType<EquipmentReactionSystem>());
        Assert.True(player.TryGetStructComponent<EquipmentReactionComponent>(out _));
        Assert.Contains(player, gear.Entities);

        // 与正式 action.remove 取消队首相同：移出遭遇，但不销毁常驻玩家实体。
        runtime.MutatePlayer(playerId, state => state.RemoveAction(before.State.Actions[0].Id), destroyEncounters: true);

        Assert.Null(world.GetEntity(encounterId));
        Assert.Same(player, world.GetEntity(runtime.ExportSnapshot(playerId).EntityId));
        Assert.False(player.IsDisposed);
        Assert.False(player.HasStructComponent<TianleiCounterstrikeComponent>());
        Assert.False(player.TryGetStructComponent<TianleiCounterstrikeComponent>(out _));
        Assert.DoesNotContain(player, formation.Entities);
        Assert.False(player.HasStructComponent<RanhunOnHitComponent>());
        Assert.False(player.TryGetStructComponent<RanhunOnHitComponent>(out _));
        Assert.False(player.TryGetStructComponent<EquipmentReactionComponent>(out _));
        Assert.DoesNotContain(player, gear.Entities);
    }

    private static Guid CreatePlayer(EcsGameRuntime runtime, GameDataCatalog catalog, bool withElei = false)
    {
        var aggregate = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "显式入战回归", At, catalog.Fingerprint);
        aggregate.Progression.RealmLevel = 30;
        aggregate.Progression.UnlockedTraits[CombatTraitRules.RanhunTraitId] = new(CombatTraitRules.RanhunTraitId, 1, 0);
        aggregate.Progression.SetTraits([CombatTraitRules.RanhunTraitId]);
        if (withElei)
        {
            const string pendant = CombatEquipmentRules.ChanghuPendantId;
            aggregate.Loadout.EquippedItemIds.Add(new ItemId(pendant));
            aggregate.Loadout.Equipment.Add(new PlayerEquipmentSlot(pendant, 10));
        }
        aggregate.TravelTo("node.shuyu-brook");
        aggregate.Enqueue(new(new("combat.hunt-qi-beast"), 1), At, catalog.Actions);
        return runtime.CreatePlayer(aggregate);
    }

    public sealed record OpeningSample(Type Tag, long PublishedEncounter, CombatantState? PublishedUnit,
        CombatantState? CandidateUnit, bool HasCandidateInbox);

    [SystemOrder(200)]
    public sealed class ExplicitOpeningProbeSystem : YuoSystem<CombatEncounterComponent>, ICombatPveBattleStartPhase, ICombatPveInitialActionPhase
    {
        public long? WatchSeed { get; set; }
        public List<OpeningSample> Seen { get; } = [];

        public override void Run(CombatEncounterComponent host)
        {
            if (host.Seed != WatchSeed) return;
            var world = host.Entity.World;
            var player = world.GetEntity(host.PlayerEntityId)!;
            var unit = world.GetEntity(host.State.Player.EntityId);
            Seen.Add(new(RunType, player.GetComponent<PlayerCombatComponent>()!.EncounterEntityId,
                player.GetComponent<CombatantComponent>()?.State, unit?.GetComponent<CombatantComponent>()?.State,
                unit?.GetComponent<CombatTriggerInboxComponent>() is not null));
        }
    }
}
