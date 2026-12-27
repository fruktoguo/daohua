using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class CombatReactionRuntimeTests
{
    private static readonly DateTimeOffset From = new(2026, 11, 29, 0, 0, 0, TimeSpan.Zero);
    private const string DuelKingBuff = "buff.dantiaowang";
    private const string ChainStrike = "ability.chain-strike";
    private const string Tiangang = "ability.tiangang-duanyue";

    [Fact]
    public async Task DuelFlushesBothLethalActionsOnceBeforePostWaveDecision()
    {
        var stats = CombatantStats.Create(100, 2_000, 0, 1, accuracy: 1_000_000) with
        {
            Traits = [CombatTraitRules.DuelKingTraitId]
        };
        var left = DuelTagFixture.Make(101, stats);
        var right = DuelTagFixture.Make(102, stats);
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog, From);
        var owner = runtime.CreatePlayer(PlayerAggregate.Create(left.PlayerId, AccountId.New(), "人数特质", From, runtime.GameData.Fingerprint));
        var world = runtime.GetWorld(owner);
        var fiber = runtime.GetFiber(owner);
        var frames = new List<ReactionFrame>();
        Assert.Single(world.GetAllSystem.OfType<ReactionWaveActorProbe>()).Frames = frames;
        Assert.Single(world.GetAllSystem.OfType<ReactionWaveEncounterProbe>()).Frames = frames;

        var script = await runtime.ResolveSelectedDuelAsync(owner, [left], [right], seed: 22);
        Assert.Equal(CombatOutcome.Draw, script.Outcome);
        var wave = frames.Where(frame => frame.At > 0).ToArray();
        Assert.Equal(["actor", "actor", "counts", "decision"], wave.Select(frame => frame.Phase));
        Assert.All(wave, frame => Assert.Same(fiber, frame.Fiber));
        Assert.Single(wave.Select(frame => frame.At).Distinct());
        // 真实同刻互杀：两个出手消费者都仍读到波初单挑王；两处死亡合为一次人数通知。
        Assert.All(wave.Take(2), frame => Assert.Equal((1d, 1d), (frame.Left, frame.Right)));
        Assert.All(wave.Skip(2), frame => Assert.Equal((0d, 0d), (frame.Left, frame.Right)));

        var consumer = Assert.Single(world.GetAllSystem.OfType<CombatAliveCountsChangedSystem>());
        consumer.Enabled = false;
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.ResolveSelectedDuelAsync(owner, [left], [right], seed: 22).AsTask());
        Assert.Equal("存活人数反应 Tag 未被消费。", error.Message);
    }

    [Fact]
    public async Task ParticipationMissedComboGrantsOneTiangangAndRestoresThroughSharedWorld()
    {
        var (catalog, spec) = CreateChannelingParty();
        using var runtime = new EcsGameRuntime(catalog, From);
        // 真正的会话分片入口不要求首成员在线，也不装配真实成员实体。
        var (group, _) = await runtime.CreateParticipationAsync(spec, []);
        var before = group.Export();
        var entry = From.AddSeconds(before.Expedition!.PhaseDurationSeconds);
        var first = entry.AddSeconds(1.25);
        await runtime.AdvanceParticipationAsync(group, first, ending: false);
        var checkpoint = group.Export();
        var battle = Assert.IsType<CombatExpeditionState>(checkpoint.Expedition);
        Assert.Equal(CombatExpeditionPhase.Combat, battle.Phase);
        var strikes = Assert.IsAssignableFrom<IReadOnlyList<CombatEvent>>(battle.RecentEvents).Where(e => e.AbilityId == ChainStrike).ToArray();
        Assert.Equal(3, strikes.Length);
        Assert.Single(strikes.Select(e => e.TargetId).Distinct());
        Assert.All(strikes, e => { Assert.False(e.Hit); Assert.Equal(0, e.Damage); });
        var granted = Assert.Single(TiangangBuffs(battle));
        Assert.Equal(1, granted.Stacks);
        Assert.Equal(6, granted.ExpiresAtSeconds);

        var restored = ActionParticipationSessionEngine.Restore(
            JsonSerializer.Deserialize<ActionParticipationSessionDocument>(JsonSerializer.Serialize(checkpoint, PersistenceJson.Options), PersistenceJson.Options)!, catalog);
        // 下一次攻击在 t=3，此前只重新装配、不续时、不加层。
        await runtime.AdvanceParticipationAsync(restored, entry.AddSeconds(2), ending: false);
        var restoredBuff = Assert.Single(TiangangBuffs(restored.Export().Expedition!));
        Assert.Equal((granted.Stacks, granted.ExpiresAtSeconds, granted.SourceUnitId),
            (restoredBuff.Stacks, restoredBuff.ExpiresAtSeconds, restoredBuff.SourceUnitId));
        var final = entry.AddSeconds(3.25);
        await runtime.AdvanceParticipationAsync(group, final, ending: false);
        // 同样的恢复时间边界再推进，保持同一时钟、叠层来源及原期限。
        await runtime.AdvanceParticipationAsync(restored, final, ending: false);
        static (double Stacks, double Expires, string? Source)[] BuffState(ActionParticipationSessionEngine engine) =>
            TiangangBuffs(engine.Export().Expedition!).Select(buff => (buff.Stacks, buff.ExpiresAtSeconds, buff.SourceUnitId)).ToArray();
        Assert.Equal(BuffState(group), BuffState(restored));
        Assert.Equal(2, BuffState(restored).Sum(buff => buff.Stacks));

        // 从原开打前检查点重跑同一真实攻击，禁用实际天罡消费者；若有内联旁路则不会报错。
        var consumer = Assert.Single(runtime.World.GetAllSystem.OfType<CombatChannelingAttackedSystem>());
        consumer.Enabled = false;
        var missing = ActionParticipationSessionEngine.Restore(before, catalog);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.AdvanceParticipationAsync(missing, first, ending: false).AsTask());
        Assert.Equal("吟唱受袭反应 Tag 未被消费。", error.Message);
    }

    [Fact]
    public async Task PlayerDungeonBindsLiveCountConsumerOnItsOwnEncounter()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, From);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "人数试炼", From, catalog.Fingerprint);
        player.World.NodeId = "node.cloud-peak";
        player.Progression.RealmLevel = 60;
        player.Progression.AwakenTrait(CombatTraitRules.OutnumberedTraitId);
        player.Progression.SetTraits([CombatTraitRules.OutnumberedTraitId]);
        player.Progression.TiliValue = 240;
        player.Progression.TiliUpdatedAtUnixSeconds = From.ToUnixTimeSeconds();
        player.Loadout.Equipment.Add(new("equipment.wuyin-spirit-sword", 20));
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Enqueue(new(new ActionId("dungeon.qingyun-secret-gorge"), 1), From, catalog.Actions);
        var owner = runtime.CreatePlayer(player);
        var consumer = Assert.Single(runtime.GetWorld(owner).GetAllSystem.OfType<CombatAliveCountsChangedSystem>());
        consumer.Enabled = false;
        var target = From.AddSeconds(25);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunPlayerOnceAsync(owner, target).AsTask());
        Assert.Equal("存活人数反应 Tag 未被消费。", error.Message);
        Assert.Equal(From, runtime.ExportSnapshot(owner).State.LastSimulatedAt);
        consumer.Enabled = true;
        await runtime.RunPlayerOnceAsync(owner, target);
        Assert.True(runtime.ExportSnapshot(owner).State.Progression.NormalKills > 0);
    }

    [Fact]
    public async Task DungeonSeedsTraitsBeforeCarriedBuffOverrideAndDoesNotReplayThemOnLoad()
    {
        var catalog = DuelTagFixture.Catalog;
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "构造特质试炼", From, catalog.Fingerprint);
        player.World.NodeId = "node.cloud-peak";
        player.Progression.RealmLevel = 60;
        player.Progression.AwakenTrait(CombatTraitRules.UnseenTraitId);
        player.Progression.AwakenTrait(CombatTraitRules.FirstSightTraitId);
        player.Progression.SetTraits([CombatTraitRules.UnseenTraitId, CombatTraitRules.FirstSightTraitId]);
        player.Progression.TiliValue = 240;
        player.Progression.TiliUpdatedAtUnixSeconds = From.ToUnixTimeSeconds();
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        // 与固有隐身同 ID，但不同层数；先播种再注入才能保留携带载荷。
        player.Combat.Buffs = new([new(CombatTraitRules.UnseenBuffId, RemainingSeconds: 21, Stacks: 2, Name: "随波隐身")]);
        player.Enqueue(new(new ActionId("dungeon.qingyun-secret-gorge"), 1), From, catalog.Actions);
        var entry = From.AddSeconds(DungeonDefinition.InitialSearchSeconds);
        PlayerAggregateState checkpoint;
        using (var runtime = new EcsGameRuntime(catalog, From))
        {
            var owner = runtime.CreatePlayer(player);
            var systems = runtime.World.GetAllSystem;
            var consumer = Assert.Single(systems.OfType<CombatInitialTraitsSystem>());
            consumer.Enabled = false;
            var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunPlayerOnceAsync(owner, entry).AsTask());
            Assert.Equal("原始特质初始化 Tag 未被消费。", error.Message);
            Assert.Equal(240, runtime.ExportSnapshot(owner).State.Progression.TiliValue);
            consumer.Enabled = true;
            var before = new List<(double Unseen, double FirstSight)>();
            var after = new List<(double Unseen, double FirstSight)>();
            Assert.Single(systems.OfType<OpeningTraitsBeforeProbe>()).States = before;
            Assert.Single(systems.OfType<OpeningTraitsAfterProbe>()).States = after;
            await runtime.RunPlayerOnceAsync(owner, entry);
            Assert.Equal((0d, 0d), Assert.Single(before));
            Assert.Equal((1d, 1d), Assert.Single(after));
            checkpoint = runtime.ExportSnapshot(owner).State;
        }
        var view = Assert.Single(checkpoint.Actions).Expedition!;
        Assert.Equal(0, view.BattleElapsedSeconds);
        var carried = Assert.Single(view.PlayerState!.Buffs!, buff => buff.BuffId == CombatTraitRules.UnseenBuffId);
        Assert.Equal(2, carried.Stacks);
        Assert.Equal("随波隐身", carried.Name);

        using var resumed = new EcsGameRuntime(catalog, entry);
        var restoredOwner = resumed.CreatePlayer(checkpoint);
        Assert.Single(resumed.World.GetAllSystem.OfType<CombatInitialTraitsSystem>()).Enabled = false;
        await resumed.RunPlayerOnceAsync(restoredOwner, entry.AddMilliseconds(100));
        var restored = Assert.Single(resumed.ExportSnapshot(restoredOwner).State.Actions).Expedition!;
        Assert.Equal(0.1, restored.BattleElapsedSeconds, 8);
        var hidden = Assert.Single(restored.PlayerState!.Buffs!, buff => buff.BuffId == CombatTraitRules.UnseenBuffId);
        Assert.Equal((carried.Stacks, carried.ExpiresAtSeconds, carried.Name), (hidden.Stacks, hidden.ExpiresAtSeconds, hidden.Name));
    }

    [Fact]
    public async Task StaticLeechMembershipFollowsRefresh_ThornsStaysForBattleBuffs_UntilExit()
    {
        using var manager = new YuoFiberManager();
        var fiber = manager.CreateFiber("hit-marker-layout", setWorldAsDefault: false);
        var check = fiber.CallAsync((owner, _) =>
        {
            var world = owner.World;
            var entity = new YuoEntity(world);
            var stats = CombatantStats.Create(100, 10, 0, 1);
            var unit = new CombatantState("layout", stats, []);
            var combatant = entity.AddComponent<CombatantComponent>();
            combatant.State = unit;
            CombatTriggerSurface.Attach(entity, unit);
            var thorns = Assert.Single(world.GetAllSystem.OfType<ThornsSystem>());
            Assert.IsAssignableFrom<YuoHybridSystem2C1S<CombatantComponent, CombatTriggerInboxComponent, ThornsComponent>>(thorns);
            var leech = Assert.Single(world.GetAllSystem.OfType<OnHitLeechSystem>());
            var inbox = entity.GetComponent<CombatTriggerInboxComponent>()!;
            CheckMarkers(leechEnabled: false);
            unit.RefreshStats(stats with { Effects = new(HpDrainPoints: 100) });
            CombatTriggerSurface.Sync(entity, unit);
            CheckMarkers(leechEnabled: true);
            unit.RefreshStats(stats);
            CombatTriggerSurface.Sync(entity, unit);
            CheckMarkers(leechEnabled: false);

            unit.RefreshStats(stats with { Effects = new(HpDrainPoints: 100) });
            CombatTriggerSurface.Sync(entity, unit);
            entity.Dispose();
            Assert.DoesNotContain(entity, thorns.Entities);
            Assert.DoesNotContain(entity, leech.Entities);
            Assert.False(entity.HasStructComponent<ThornsComponent>());
            Assert.False(entity.HasStructComponent<OnHitLeechComponent>());
            return ValueTask.FromResult(true);

            void CheckMarkers(bool leechEnabled)
            {
                // 负岳一类 Buff 可在战中突然给反伤，不能随静态面板标签移除监听；汲取仍按静态面板挂摘。
                Assert.True(entity.HasStructComponent<ThornsComponent>());
                Assert.Contains(entity, thorns.Entities);
                Assert.True((inbox.Expected(unit, CombatReactionSide.Target) & thorns.Bit) != 0);
                Assert.Equal(leechEnabled, entity.HasStructComponent<OnHitLeechComponent>());
                Assert.Equal(leechEnabled, leech.Entities.Contains(entity));
                Assert.Equal(leechEnabled, (inbox.Expected(unit, CombatReactionSide.Attacker) & leech.Bit) != 0);
                Assert.Same(unit, entity.GetComponent<CombatantComponent>()!.State);
            }
        });
        await fiber.DrainMailboxAsync();
        Assert.True(await check);
    }

    [Fact]
    public async Task OnHitInboxRestoresTheOuterPayloadWhenARealTagSubscriberThrows()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog, From);
        var owner = runtime.CreatePlayer(PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "命中信箱", From, runtime.GameData.Fingerprint));
        var fiber = runtime.GetFiber(owner);
        var task = fiber.CallAsync((current, _) =>
        {
            Assert.True(YuoWorld.CloseSystemTry);
            var world = current.World;
            var stats = CombatantStats.Create(100, 10, 0, 1);
            var state = CombatEventAdvanceSystem.Start("throwing-hit", 17, stats, stats);
            using var mounted = new DuelTagBattle(current, state);
            var entity = world.GetEntity(state.Player.EntityId)!;
            var inbox = entity.GetComponent<CombatTriggerInboxComponent>()!;
            var hit = new CombatHitContext
            {
                Encounter = state, Attacker = state.Player, Target = state.Enemies[0],
                AttackStats = stats, Side = 0, Count = 1, AtSeconds = 1
            };
            var trigger = new PendingCombatTrigger(CombatTriggerKind.OnHit, state.Player.EntityId, state.Player, hit,
                [new CombatEvent(1, state.Player.Id, state.Enemies[0].Id, 0, false, CombatDamageKind.Physical, 100)], 0);
            var outer = trigger with { MainEventIndex = 1 };
            inbox.Trigger = outer;
            var outerPending = Assert.Single(world.GetAllSystem.OfType<ThornsSystem>()).Bit;
            Assert.NotEqual(0UL, outerPending);
            inbox.Pending = outerPending;
            state.PendingTriggers.Add(trigger);
            var failing = Assert.Single(world.GetAllSystem.OfType<ReactionHitThrowingProbe>());
            var interruption = new InvalidOperationException("测试命中回调失败");
            var restored = false;
            failing.Dispatch = currentInbox =>
            {
                if (failing.RunType == typeof(IOnHitTrigger))
                {
                    Assert.Same(trigger, currentInbox.Trigger);
                    Assert.Equal(0UL, currentInbox.Pending);
                    throw interruption;
                }
                Assert.Equal(typeof(IReactionHitOuterProbe), failing.RunType);
                var thrown = Assert.Throws<InvalidOperationException>(() => state.TriggerSink!.Drain(state));
                Assert.Same(interruption, thrown);
                // 在外层同步 Tag 和遭遇 Dispose 之前检验，不能让下次派发或释放掩盖污染。
                Assert.Equal(typeof(IReactionHitOuterProbe), failing.RunType);
                Assert.Same(outer, currentInbox.Trigger);
                Assert.Equal(outerPending, currentInbox.Pending);
                restored = true;
            };
            YuoWorld.RunSystem<IReactionHitOuterProbe>(entity);
            Assert.True(restored);
            return ValueTask.FromResult(true);
        });
        await fiber.DrainMailboxAsync();
        Assert.True(await task);
    }

    private static IEnumerable<CombatBuffState> TiangangBuffs(CombatExpeditionState expedition)
        => new[] { expedition.PlayerState! }.Concat(expedition.Allies!.Select(ally => ally.State))
            .SelectMany(unit => unit.Buffs ?? []).Where(buff => buff.BuffId == CombatTraitRules.TiangangBuffId);

    private static (GameDataCatalog Catalog, ActionParticipationSpec Spec) CreateChannelingParty()
    {
        var abilities = DuelTagFixture.Catalog.Abilities;
        var enemy = new CombatMonsterDefinition("enemy.reaction-test", "会三段连环的妖兽", 1, 1, CombatMonsterRank.Minion,
            CombatantStats.Create(50_000, 10, 0, 2, accuracy: 1) with { MaxManapoints = 500 },
            [], [new SkillSlot(abilities[ChainStrike], 1, [])]);
        var encounter = new CombatEncounterDefinition("encounter.reaction-test", "吟唱受袭测试", 1, 1, 1, 1, 1, 180,
            [new CombatSpawnDefinition(enemy.Id, 1, 1)], [], [], 0);
        var actionId = new ActionId("combat.reaction-test");
        var actions = new ActionCatalog([new(actionId, "会话受袭", ActionKind.Combat, 0,
            new Dictionary<ItemId, double>(), [], ExecutionKind: ActionExecutionKind.CombatEncounter, CombatEncounterId: encounter.Id)]);
        var catalog = new GameDataCatalog("reactions", "reactions", actions, abilities: abilities,
            expectedAttributes: DuelTagFixture.Catalog.ExpectedAttributes,
            combatMonsters: new Dictionary<string, CombatMonsterDefinition> { [enemy.Id] = enemy },
            combatEncounters: new Dictionary<string, CombatEncounterDefinition> { [encounter.Id] = encounter });
        var stats = CombatantStats.Create(10_000, 100, 0, 100) with { Evasion = 1_000_000, MaxManapoints = 5_000 };
        var members = new[] { "00000000-0000-4000-8000-000000000101", "00000000-0000-4000-8000-000000000102" }
            .Select(id => new ActionParticipantSnapshot(id, "天罡队员", 1, 0, 0, stats.MaxHitpoints, stats.MaxManapoints,
                stats, [new SkillSlot(abilities[Tiangang], 1, [])])).ToArray();
        var spec = new ActionParticipationSpec("reactions", encounter.Id, "node.test", 97, 0, From.ToUnixTimeSeconds(), members)
        {
            ActionId = actionId
        };
        return (catalog, spec);
    }

    internal sealed record ReactionFrame(string Phase, double At, double Left, double Right, YuoFiber? Fiber)
    {
        internal static ReactionFrame Capture(string phase, CombatEncounterState encounter)
            => new(phase, encounter.ElapsedSeconds, encounter.SideA[0].BuffStacks(DuelKingBuff),
                encounter.SideB[0].BuffStacks(DuelKingBuff), YuoFiber.Current);
    }

    [SystemOrder(1000)]
    internal sealed class ReactionWaveActorProbe : YuoSystem<DuelActorComponent>, IDuelResolveAction
    {
        internal List<ReactionFrame>? Frames;
        public override void Run(DuelActorComponent actor) => Frames?.Add(ReactionFrame.Capture("actor", actor.ResolveBattle().Encounter));
    }

    [SystemOrder(1000)]
    internal sealed class ReactionWaveEncounterProbe : YuoSystem<DuelBattleComponent>, ICombatAliveCountsChanged, IDuelNextDecision
    {
        internal List<ReactionFrame>? Frames;
        public override void Run(DuelBattleComponent battle) => Frames?.Add(ReactionFrame.Capture(
            RunType == typeof(ICombatAliveCountsChanged) ? "counts" : "decision", battle.Encounter));
    }

    private static (double Unseen, double FirstSight) OpeningTraitsOf(CombatInitialTraitsInboxComponent inbox)
        => (inbox.Encounter!.Player.BuffStacks(CombatTraitRules.UnseenBuffId), inbox.Encounter.Player.BuffStacks("buff.chujian"));

    [SystemOrder(50)]
    internal sealed class OpeningTraitsBeforeProbe : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatInitializeRosterTraits
    {
        internal List<(double Unseen, double FirstSight)>? States;
        public override void Run(CombatInitialTraitsInboxComponent inbox) => States?.Add(OpeningTraitsOf(inbox));
    }

    [SystemOrder(150)]
    internal sealed class OpeningTraitsAfterProbe : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatInitializeRosterTraits
    {
        internal List<(double Unseen, double FirstSight)>? States;
        public override void Run(CombatInitialTraitsInboxComponent inbox) => States?.Add(OpeningTraitsOf(inbox));
    }

    internal interface IReactionHitOuterProbe : ISystemTag;

    [SystemOrder(1000)]
    internal sealed class ReactionHitThrowingProbe : YuoSystem<CombatTriggerInboxComponent>, IOnHitTrigger, IReactionHitOuterProbe
    {
        internal Action<CombatTriggerInboxComponent>? Dispatch;
        public override void Run(CombatTriggerInboxComponent inbox) => Dispatch?.Invoke(inbox);
    }
}
