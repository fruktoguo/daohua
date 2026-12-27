using System.Reflection;
using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Xunit;
using YuoCore.Ecs;

namespace Ecs.Tests;

/// <summary>只给指定单位挂一项生产代码从未见过的能力。普通观察者不登记业务回执。</summary>
[Collection("ECS telemetry")]
public sealed class SystemTagContractTests
{
    private static CombatEncounterState Create(CombatantStats? player = null)
    {
        var stats = CombatantStats.Create(1_000, 10, 0, 1, accuracy: 1_000_000);
        return CombatEncounterState.Create("tag-contract", 42, new(player ?? stats), [new(stats), new(stats)]);
    }

    [Fact]
    public void AllBusinessTagsHaveRegisteredConsumersAndExplicitlyOrderedIndependentSteps()
    {
        var assembly = typeof(EcsGameRuntime).Assembly;
        var types = assembly.GetTypes();
        var tags = types.Where(t => t.IsInterface && typeof(ISystemTag).IsAssignableFrom(t)).ToArray();
        var systems = types.Where(t => !t.IsAbstract && !t.ContainsGenericParameters && typeof(SystemBase).IsAssignableFrom(t)).ToArray();
        Assert.NotEmpty(tags);
        Assert.NotEmpty(systems);
        using var runtime = new EcsGameRuntime();
        var index = runtime.World.GetAllSystemOfTag();
        foreach (var tag in tags)
        {
            var declared = systems.Where(tag.IsAssignableFrom).ToHashSet();
            Assert.True(declared.Count > 0, $"{tag.Name} 没有生产消费者。");
            var registered = index[tag].Where(s => s.GetType().Assembly == assembly).ToArray();
            Assert.Equal(declared.Count, registered.Length);
            Assert.True(declared.SetEquals(registered.Select(s => s.GetType())), $"{tag.Name} 注册与声明不符。");
            Assert.All(registered, system =>
            {
                Assert.True(system.Enabled);
                Assert.False(system is IUpdate, $"{system.SystemName} 同时参加业务派发和帧更新。");
            });

            foreach (var group in registered.GroupBy(s => s.SystemGroupType).Where(g => g.Count() > 1))
            {
                var order = group.Select(system => system.GetType().GetCustomAttribute<SystemOrderAttribute>()?.Order).ToArray();
                Assert.All(order, value => Assert.True(value.HasValue, $"{tag.Name} 的同组步骤缺少明确顺序。"));
                Assert.True(order.Distinct().Count() == order.Length, $"{tag.Name} 的同组步骤顺序重叠。");
                Assert.Equal(order.Order(), order);
            }
        }
        // 一个 System 可以参加多个时机，按类型去重。测试程序集与框架自带 System 均不计入。
        var business = systems.Where(s => tags.Any(t => t.IsAssignableFrom(s))).ToHashSet();
        var frame = systems.Where(typeof(IUpdate).IsAssignableFrom).ToHashSet();
        Assert.Equal(13, frame.Count);
        Assert.Equal(systems.Length, business.Count + frame.Count);
        Assert.True(systems.ToHashSet().SetEquals(runtime.World.GetAllSystem
            .Select(s => s.GetType()).Where(t => t.Assembly == assembly)));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void IsolatedPveUsesTheSameSeedingOpeningAndDecisionTagsOnce(bool party)
    {
        var stats = CombatantStats.Create(1_000, 10, 0, 1) with { Traits = [CombatTraitRules.UnseenTraitId] };
        var actor = new CombatantTemplate(stats);
        List<(Type Tag, string? Unit)> visits = [];
        IsolatedEntryProbe.Visits.Value = visits;
        try
        {
            var battle = party
                ? DeterministicCombatEngine.StartAllied("entry-party", 17, [actor, actor], 1, [actor, actor])
                : DeterministicCombatEngine.Start("entry-solo", 17, actor, [actor]);
            DeterministicCombatEngine.AdvanceTo(battle, 0.5);
            List<(Type Tag, string? Unit)> expected = [(typeof(ICombatInitializeRosterTraits), null)];
            foreach (var unit in battle.PlayerAllies.Concat(battle.Enemies))
            {
                expected.Add((typeof(ICombatSeedUnitTraits), unit.Id));
                Assert.True(unit.BuffStacks(CombatTraitRules.UnseenBuffId) > 0);
            }
            expected.Add((typeof(ICombatPveBattleStartPhase), null));
            expected.Add((typeof(ICombatPveInitialActionPhase), null));
            Assert.Equal(expected, visits);
            Assert.Null(battle.TriggerSink);
            Assert.False(battle.HasAnyAttachedEntity);
        }
        finally { IsolatedEntryProbe.Visits.Value = null; }
    }

    [Fact]
    public void ConsumableSubscriptionsFollowReplacedConditionsWithoutRetainingBattleState()
    {
        var window = new CombatConsumableSubscriptions();
        JsonElement[] hp = [JsonSerializer.SerializeToElement(new { dependency = "self", condition = "current-hp" })];
        JsonElement[] casting = [JsonSerializer.SerializeToElement(new
        {
            dependency = "target-enemy", condition = "casting-remaining-seconds", comparator = "less-than", value = 2
        })];
        var first = window.Resolve(0, 1, hp);
        Assert.Equal(TriggerWakePlanner.ResolveMask(hp, false), first.Mask);
        Assert.False(first.CastingThreshold);
        Assert.Equal(first, window.Resolve(0, 1, hp));
        var replacement = window.Resolve(0, 1, casting);
        Assert.Equal(TriggerWakePlanner.ResolveMask(casting, false), replacement.Mask);
        Assert.True(replacement.CastingThreshold);
        Assert.Equal(first, window.Resolve(2, 3, hp));
        Assert.Equal(replacement, window.Resolve(0, 3, casting));
        Assert.Equal((SlotWakeMask.None, false), window.Resolve(0, 3, []));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(0.25)]
    public void SupplyFollowsItsOwnClockOnceWhenItCoincidesWithRecoveryOrFallsBetweenSeconds(double start)
    {
        var stats = CombatantStats.Create(1_000, 10, 0, 1) with { MaxManapoints = 100 };
        var trial = new PoJingTrial(PoJingTrial.JieYing, "婴体") { OpeningStats = stats, StageStart = start, DanMaxHp = 100 };
        var battle = CombatEncounterState.Create(PoJingTrial.EncounterId, 42, new(stats), [PoJingCombat.Template(trial, [])]);
        battle.PoJing = trial;
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var context = new CombatPhaseContext { Encounter = battle };
            for (var tick = 1; tick <= 5; tick++)
            {
                context.EffectAt = battle.ElapsedSeconds = start + tick;
                EcsCombatPhaseDispatcher.Instance.Dispatch<ICombatBuffTickPhase>(host, context);
                Assert.Equal(tick, battle.PoJing!.SupplyTicks);
                Assert.Equal(100 - tick * 2, battle.Player.Manapoints);
                Assert.Equal(tick * 2, battle.Enemies[0].Manapoints);
            }
            Assert.Null(host.PhaseContext);
            Assert.Null(context.BuffTick.Unit);
        });
    }

    [Theory]
    [InlineData(typeof(CombatSecondChannelsSystem), nameof(ICombatUnitSecondChannelsPhase))]
    [InlineData(typeof(CombatEnvironmentTickSystem), nameof(ICombatUnitSecondChannelsPhase))]
    [InlineData(typeof(CombatSupplyTickSystem), nameof(ICombatBeforePeriodicRecordPhase))]
    [InlineData(typeof(CombatSupplyBoundarySystem), nameof(ICombatBeforeExpiryPhase))]
    [InlineData(typeof(CombatXingyunTickSystem), nameof(ICombatBeforeExpiryPhase))]
    [InlineData(typeof(CombatShengjizhanfangTickSystem), nameof(ICombatAfterDecayPhase))]
    [InlineData(typeof(CombatFormationWaveSystem), nameof(ICombatAfterDecayPhase))]
    [InlineData(typeof(CombatTribulationTickSystem), nameof(ICombatAfterDecayPhase))]
    public void MissingPeriodicStepCannotUseAnotherReceiptOrLeaveItsContext(Type consumer, string tagName)
    {
        var battle = Create();
        battle.Player.AddBuff(new("buff.ganlu", 12, 2, Effects: [new(BuffEffectChannel.HpRegenPerSecond, 1)]));
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var world = host.Entity.World;
            var system = Assert.Single(world.GetAllSystem, s => s.GetType() == consumer);
            var context = new CombatPhaseContext { Encounter = battle, EffectAt = 5 };
            system.Enabled = false;
            try
            {
                var error = Assert.Throws<InvalidOperationException>(() =>
                    EcsCombatPhaseDispatcher.Instance.Dispatch<ICombatBuffTickPhase>(host, context));
                Assert.Contains(tagName, error.Message);
                Assert.Null(host.PhaseContext);
                Assert.False(context.PhaseConsumed);
                Assert.Null(context.BuffTick.Unit);
                Assert.Null(world.GetEntity(battle.Player.EntityId)!.GetComponent<CombatTriggerInboxComponent>()!.Phase);
            }
            finally { system.Enabled = true; }
        });
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ChannelingReceivesOneHostileActionRegardlessOfTheNumberOfBuffs(bool grants)
    {
        var stats = CombatantStats.Create(1_000, 10, 0, 1);
        var ability = JsonSerializer.SerializeToElement(new
        {
            id = "ability.channel",
            channelingAttackedBuffs = (grants ? new[] { "buff.first", "buff.second" } : [])
                .Select(buffId => new { buffId, durationSeconds = 5, baseStacks = 1 })
        });
        var slot = new SkillSlot(ability);
        var battle = CombatEncounterState.Create("channel", 42, new(stats), [new(stats, [slot])]);
        var target = battle.Enemies[0];
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var actor = host.Entity.World.GetEntity(target.EntityId)!;
            var seen = actor.AddComponent<UnitObservation>();
            target.PendingSkillIndex = -1;
            CombatActSystem.NotifyUnitAttacked(battle, battle.Player, target, 1);
            Assert.Empty(seen.Times);
            target.PendingSkillIndex = 0;
            CombatActSystem.NotifyUnitAttacked(battle, battle.Player, target, 2);
            Assert.Equal(typeof(ICombatChannelingAttacked), Assert.Single(seen.Times));
            Assert.Equal(grants ? new[] { "buff.first", "buff.second" } : [], target.Buffs.Select(b => b.BuffId));
            Assert.Null(actor.GetComponent<CombatTriggerInboxComponent>()!.ChannelingAttacked);
        });
        var projected = new CombatantState("enemy:0", stats, [slot]) { PendingSkillIndex = 0 };
        CombatActSystem.NotifyUnitAttacked(null, battle.Player, projected, 2);
        Assert.Equal(target.Buffs, projected.Buffs);
        Assert.Equal(-1, projected.EntityId);
    }

    [Fact]
    public void AliveCountChangesReachTheEncounterWithoutEquippedTraitListeners()
    {
        var battle = Create();
        Assert.False(battle.TraitListeners.HasAliveCountListeners);
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var trace = host.Entity.AddComponent<DamageStageTrace>();
            battle.DeferAliveCountNotifications = true;
            battle.Enemies[0].Hitpoints = 0;
            battle.NotifyAliveCountsChanged();
            battle.Enemies[1].Hitpoints = 0;
            battle.NotifyAliveCountsChanged();
            Assert.Empty(trace.Visits);
            battle.FlushAliveCountNotifications();
            Assert.Equal((typeof(ICombatAliveCountsChanged), (CombatantState?)null), Assert.Single(trace.Visits));
            battle.Enemies[0].Hitpoints = 1;
            battle.NotifyAliveCountsChanged();
            Assert.Equal(2, trace.Visits.Count);
            Assert.Null(host.Entity.GetComponent<CombatAliveCountsInboxComponent>()!.Encounter);
        });
    }

    [Fact]
    public void DrainingTheSameHitQueueFromAResponseCannotReplayTheCurrentStrike()
    {
        var battle = Create();
        var attacker = battle.Enemies[0];
        var hit = new CombatHitContext
        {
            Encounter = battle, Attacker = attacker, Target = battle.Player, AttackStats = attacker.Stats,
            Side = 0, Count = 1, AtSeconds = 1, Hit = true, Damage = 10, RawDamage = 10
        };
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var owner = host.Entity.World.GetEntity(attacker.EntityId)!;
            var seen = owner.AddComponent<UnitObservation>();
            seen.OnEnemyHit = () =>
            {
                // 只尝试重入一次。若退化为从队首重放，测试能直接报告重复，不会无限递归。
                seen.OnEnemyHit = null;
                battle.TriggerSink!.Drain(battle);
            };

            var error = Record.Exception(() => CombatTriggerPipelineTests.DispatchTarget(hit));
            Assert.Equal([typeof(ICombatEnemyHit)], seen.Times);
            Assert.Contains("命中队列", Assert.IsType<InvalidOperationException>(error).Message);
            Assert.Empty(battle.PendingTriggers);
            Assert.Null(owner.GetComponent<CombatTriggerInboxComponent>()!.Trigger);
            CombatTriggerPipelineTests.DispatchTarget(hit);
            Assert.Equal([typeof(ICombatEnemyHit), typeof(ICombatEnemyHit)], seen.Times);
            Assert.Empty(battle.PendingTriggers);
        });
    }

    [Fact]
    public void EnemyHitReachesUnrelatedEquippedAllyAndRestoresNestedFacts()
    {
        var encounter = Create();
        var attacker = encounter.Enemies[0];
        var observer = encounter.Enemies[1];
        var hit = new CombatHitContext
        {
            Encounter = encounter, Attacker = attacker, Target = encounter.Player, AttackStats = attacker.Stats,
            Side = 0, Count = 1, AtSeconds = 1, Hit = true, Damage = 10, RawDamage = 10
        };
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter, host =>
        {
            var owner = host.Entity.World.GetEntity(observer.EntityId)!;
            var inbox = owner.GetComponent<CombatTriggerInboxComponent>()!;
            var seen = owner.AddComponent<UnitObservation>();
            Assert.Equal(0UL, inbox.Expected(observer, CombatReactionSide.EnemyHit));
            seen.OnEnemyHit = () => CombatDamageSettlement.Apply(encounter, attacker, observer, 7);

            CombatTriggerPipelineTests.DispatchTarget(hit);
            Assert.Equal([typeof(ICombatEnemyHit), typeof(ICombatDamageSettled)], seen.Times);
            Assert.Same(hit, seen.RestoredHit);
            Assert.Equal(new CombatDamageSettled(7, 0, 1, 7), Assert.Single(seen.Facts));
            Assert.Null(inbox.Trigger);
            Assert.Null(inbox.Damage.Encounter);
            Assert.Equal(default, inbox.Damage.Facts);
            Assert.Equal(0UL, inbox.Pending);

            owner.RemoveComponent<UnitObservation>();
            CombatTriggerPipelineTests.DispatchTarget(hit);
            Assert.Equal(2, seen.Times.Count);
            Assert.Equal(993, observer.Hitpoints);
        });
        Assert.Null(encounter.TriggerSink);
        Assert.False(encounter.HasAnyAttachedEntity);
        Assert.Empty(encounter.PendingTriggers);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void HitpointLossVisitsOwnersInOrderOnceAndOnlyAtCommit(bool simultaneous)
    {
        var stats = CombatantStats.Create(1000, 10, 0, 1);
        var battle = CombatEncounterState.Create("stages", 42, new(stats with { EquipmentPassives = EquipmentPassives.Mingmie }),
            [new(stats with { EquipmentPassives = EquipmentPassives.Zhenhai }), new(stats)]);
        var source = battle.Player;
        var target = battle.Enemies[0];
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var trace = host.Entity.AddComponent<DamageStageTrace>();
            var world = host.Entity.World;
            foreach (var unit in new[] { source, target, battle.Enemies[1] })
                world.GetEntity(unit.EntityId)!.AddComponent<DamageStageTrace>().Visits = trace.Visits;
            var wave = simultaneous ? new SimultaneousCombatWave(0) : null;
            battle.ActiveWave = wave;
            CombatDamageSettlement.Apply(battle, source, target, 40, basicHit: true);
            battle.ActiveWave = null;
            if (wave is not null)
            {
                Assert.Empty(trace.Visits);
                Assert.Equal(1000, target.Hitpoints);
                List<CombatEvent>? events = null;
                wave.Commit(battle, ref events);
            }
            Assert.Equal(new (Type, CombatantState?)[]
            {
                (typeof(ICombatHitpointsDeducted), target), (typeof(ICombatHitpointsDeducted), source),
                (typeof(ICombatDamageRecorded), target), (typeof(ICombatDamageRecorded), null),
                (typeof(ICombatHealthLossBatch), null)
            }, trace.Visits);
            Assert.Same(source, trace.Recorded.Source);
            Assert.Same(target, trace.Recorded.Target);
            Assert.Same(wave, trace.Recorded.Wave);
            Assert.Equal(40, trace.Recorded.Actual);
            Assert.Equal(40, trace.Batch.Points);
            Assert.Same(simultaneous ? null : target, trace.Batch.Victim);
            Assert.Equal(960, target.Hitpoints);
            Assert.Equal(4, target.BuffStacks(CombatEquipmentRules.ZhenhaiId));
            Assert.Equal(12, source.BuffStacks(CombatEquipmentRules.MingmieId));

            trace.Visits.Clear();
            target.Shield = 10;
            CombatDamageSettlement.Apply(battle, source, target, 10);
            Assert.Empty(trace.Visits);
            CombatDamageSettlement.Apply(battle, source, source, 4, isHealthCost: true);
            Assert.Equal((typeof(ICombatHealthLossBatch), (CombatantState?)null), Assert.Single(trace.Visits));
            Assert.Same(source, trace.Batch.Victim);
            Assert.Equal(4, trace.Batch.Points);
        });
    }

    [Theory]
    [InlineData(typeof(CombatZhenhaiDamageSystem), nameof(CombatZhenhaiDamageSystem))]
    [InlineData(typeof(CombatMingmieDamageSystem), nameof(CombatMingmieDamageSystem))]
    [InlineData(typeof(CombatWaterDamageSystem), nameof(ICombatDamageRecorded))]
    [InlineData(typeof(CombatBannerHealSystem), nameof(ICombatDamageRecorded))]
    [InlineData(typeof(CombatXuejiChargeSystem), nameof(ICombatHealthLossBatch))]
    public void MissingDamageConsumerLeavesNoBorrowedFacts(Type consumer, string evidence)
    {
        var stats = CombatantStats.Create(1000, 10, 0, 1) with
        {
            EquipmentPassives = EquipmentPassives.Mingmie | EquipmentPassives.Zhenhai
        };
        var battle = CombatEncounterState.Create("missing", 42, new(stats), [new(stats)]);
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var world = host.Entity.World;
            var system = Assert.Single(world.GetAllSystem, s => s.GetType() == consumer);
            system.Enabled = false;
            try
            {
                var error = Assert.Throws<InvalidOperationException>(() =>
                    CombatDamageSettlement.Apply(battle, battle.Player, battle.Enemies[0], 40, basicHit: true));
                Assert.Contains(evidence, error.Message);
                foreach (var unit in new[] { battle.Player, battle.Enemies[0] })
                {
                    var inbox = world.GetEntity(unit.EntityId)!.GetComponent<CombatTriggerInboxComponent>()!;
                    Assert.Equal(0UL, inbox.Pending);
                    Assert.Equal(default, inbox.Deduction);
                    Assert.Throws<InvalidOperationException>(() => inbox.Recorded.Input);
                }
                Assert.Throws<InvalidOperationException>(() => host.Recorded.Input);
                Assert.Throws<InvalidOperationException>(() => host.HealthLoss.Input);
            }
            finally { system.Enabled = true; }
        });
    }

    [Fact]
    public void TransientBindingReusesOnlyTheRootAcrossBattlesAndReleasesOnException()
    {
        CombatEventAdvanceSystem.RunInIsolatedWorld(world =>
        {
            var first = Create();
            var second = Create();
            var count = world.Entities.Count;
            var failure = new InvalidOperationException("模拟中止");
            void Interrupt()
            {
                using var session = new TransientCombatBinding(world);
                var initial = session.Bind(first);
                var owner = initial.Entity;
                var firstId = first.Player.EntityId;
                Assert.Same(initial, session.Bind(first));
                Assert.Same(owner, session.Bind(second).Entity);
                Assert.False(first.HasAnyAttachedEntity);
                Assert.Null(first.TriggerSink);
                Assert.Null(world.GetEntity(firstId));
                Assert.True(second.HasAnyAttachedEntity);
                throw failure;
            }
            Assert.Same(failure, Assert.Throws<InvalidOperationException>(Interrupt));
            Assert.False(second.HasAnyAttachedEntity);
            Assert.Null(second.TriggerSink);
            Assert.Empty(second.PendingTriggers);
            Assert.Equal(count, world.Entities.Count);
            using (var retry = new TransientCombatBinding(world))
                Assert.Same(second, retry.Bind(second).State);
            Assert.Equal(count, world.Entities.Count);
            return 0;
        });
    }

    [Fact]
    public void NewDynamicDamageResponseCanJoinAndLeaveWithoutChangingThePublisher()
    {
        var battle = Create();
        var unit = battle.Player;
        var source = battle.Enemies[0];
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var world = host.Entity.World;
            var actor = world.GetEntity(unit.EntityId)!;
            var seen = actor.AddComponent<UnitObservation>();
            var probe = Assert.Single(world.GetAllSystem.OfType<DynamicDamageProbe>());
            CombatDamageSettlement.Apply(battle, source, unit, 3);
            Assert.False(actor.HasStructComponent<DynamicDamageMarker>());
            unit.SetBuff(new(DynamicDamageProbe.Id, 300, 1));
            CombatDamageSettlement.Apply(battle, source, unit, 4);
            Assert.True(actor.HasStructComponent<DynamicDamageMarker>());
            Assert.Equal(4, seen.DynamicLoss);
            probe.Enabled = false;
            try
            {
                var error = Assert.Throws<InvalidOperationException>(() =>
                    CombatDamageSettlement.Apply(battle, source, unit, 5));
                Assert.Contains(nameof(DynamicDamageProbe), error.Message);
            }
            finally { probe.Enabled = true; }
            CombatBuffTags.Remove(battle, unit, DynamicDamageProbe.Id);
            CombatDamageSettlement.Apply(battle, source, unit, 6);
            Assert.False(actor.HasStructComponent<DynamicDamageMarker>());
            Assert.Equal(4, seen.DynamicLoss);
            Assert.Equal(0UL, actor.GetComponent<CombatTriggerInboxComponent>()!.Pending);
        });
    }

    [Fact]
    public void DamageFactsAreIndependentOfTraitAndEquipmentAndSeparateShieldFromHealth()
    {
        var battle = Create();
        var target = battle.Player;
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var actor = host.Entity.World.GetEntity(target.EntityId)!;
            Assert.False(actor.HasStructComponent<XuyiDamageComponent>());
            Assert.False(actor.HasStructComponent<JianjueDamageComponent>());
            var seen = actor.AddComponent<UnitObservation>();
            target.Shield = 15;
            CombatDamageSettlement.Apply(battle, battle.Enemies[0], target, 10);
            CombatDamageSettlement.Apply(battle, battle.Enemies[0], target, 12);
            CombatDamageSettlement.Apply(battle, target, target, 2, accumulateLoss: false);
            CombatDamageSettlement.Apply(battle, battle.Enemies[0], target, 4, rageFollowup: true);
            CombatDamageSettlement.Apply(battle, battle.Enemies[0], target, 0);
            Assert.Equal(new CombatDamageSettled[]
            {
                new(0, 10, 1, 0, OpposingHits: 1), new(7, 5, 1, 7, OpposingHits: 1),
                new(2, 0, 0, 0), new(4, 0, 0, 4, OpposingHits: 1)
            }, seen.Facts);
            Assert.Equal(987, target.Hitpoints);
            Assert.Equal(0, target.Shield);
        });
    }

    [Fact]
    public void WaveKeepsEachEligibleHitAndSplitsImpactAfterLossExactlyOnce()
    {
        var battle = Create(CombatantStats.Create(1_000, 10, 0, 1) with
        {
            Traits = [CombatTraitRules.XuyiTraitId],
            TraitLevels = new Dictionary<string, int> { [CombatTraitRules.XuyiTraitId] = 2 }
        });
        var target = battle.Player;
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var actor = host.Entity.World.GetEntity(target.EntityId)!;
            Assert.True(actor.HasStructComponent<XuyiOnHitComponent>());
            Assert.False(actor.HasStructComponent<RanhunOnHitComponent>());
            var seen = actor.AddComponent<UnitObservation>();
            target.Shield = 2;
            var wave = new SimultaneousCombatWave(0);
            battle.ActiveWave = wave;
            CombatDamageSettlement.Apply(battle, battle.Enemies[0], target, 3.75);
            CombatDamageSettlement.Apply(battle, battle.Enemies[0], target, 2, accumulateLoss: false);
            CombatDamageSettlement.Apply(battle, battle.Enemies[1], target, 1.75);
            Assert.Empty(seen.Facts);
            battle.ActiveWave = null;
            List<CombatEvent>? events = null;
            wave.Commit(battle, ref events);

            Assert.Equal(3, seen.Facts.Count);
            Assert.Equal(new CombatDamageSettled(0, 0, 0, 0, OpposingHits: 3), seen.Facts[0]);
            var loss = seen.Facts[1];
            Assert.Equal((5.5, 0d, 0d, 1.75), (loss.HealthLost, loss.ShieldAbsorbed, loss.ExternalHits, loss.FirstAccumulatingLoss));
            Assert.Equal(1.75, Assert.Single(loss.FurtherAccumulatingLosses!));
            Assert.Equal(new CombatDamageSettled(0, 2, 3, 0), seen.Facts[2]);
            // 逐击向下取整为 1 + 1，合并实伤再取整会变成 3，算入禁积累的一击则会变成 5。
            Assert.Equal(2, target.BuffStacks(CombatTraitRules.XuyiBuffId));
        });
    }

    [Theory]
    [InlineData(49, 1)]
    [InlineData(50, 0)]
    public void OpposingImpactUsesGuardCapBeforeClearButGrantsAfterClear(double oldStacks, double expected)
    {
        var battle = Create(CombatantStats.Create(1_000, 10, 0, 1) with
        {
            Traits = [CombatTraitRules.QingtianZhinuTraitId]
        });
        var unit = battle.Player;
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var owner = host.Entity.World.GetEntity(unit.EntityId)!;
            Assert.True(owner.HasStructComponent<QingtianDamageComponent>());
            var seen = owner.AddComponent<UnitObservation>();
            const string guard = CombatTraitRules.QingtianBuffId;
            unit.SetBuff(new(guard, 300, oldStacks));
            unit.Shield = 50;
            var wave = new SimultaneousCombatWave(0);
            battle.ActiveWave = wave;
            CombatDamageSettlement.Apply(battle, battle.Enemies[0], unit, 10);
            CombatDamageSettlement.Apply(battle, battle.Enemies[0], unit, 5, rageFollowup: true, countOpposingHit: false);
            CombatDamageSettlement.Apply(battle, unit, unit, 3);
            CombatBuffTags.ConsumeOne(battle, unit, guard);
            CombatBuffTags.Remove(battle, unit, guard);
            battle.ActiveWave = null;
            List<CombatEvent>? events = null;
            wave.Commit(battle, ref events);
            Assert.Equal(1, seen.Facts[0].OpposingHits);
            Assert.Equal(oldStacks, seen.Facts[0].StacksBeforeClear![guard]);
            Assert.Equal(expected, unit.BuffStacks(guard));
            Assert.Equal(0, unit.BuffStacks(CombatTraitRules.QingtianRageBuffId));
            Assert.Equal(32, unit.Shield);
            Assert.Equal(1_000, unit.Hitpoints);
        });
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ExtraElementalDamageGoesToSourceWithoutStartingAnotherDirectHit(bool equipped)
    {
        var battle = Create(CombatantStats.Create(1000, 10, 0, 1) with
        {
            Traits = equipped ? [CombatTraitRules.RanhunTraitId] : []
        });
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var actor = host.Entity.World.GetEntity(battle.Player.EntityId)!;
            var target = battle.Enemies[0];
            var sourceSeen = actor.AddComponent<UnitObservation>();
            var targetSeen = host.Entity.World.GetEntity(target.EntityId)!.AddComponent<UnitObservation>();
            var inbox = actor.GetComponent<CombatTriggerInboxComponent>()!;
            CombatExtraElementalDamage.Publish(battle.Player, target, CombatElement.Fire, 0, 1, battle);
            CombatExtraElementalDamage.Publish(battle.Player, target, CombatElement.None, 150, 1, battle);
            Assert.Empty(sourceSeen.Times);
            CombatExtraElementalDamage.Publish(battle.Player, target, CombatElement.Water, 150, 1, battle);
            Assert.Equal(0, target.BuffStacks(CombatTraitRules.RanhunBuffId));
            CombatExtraElementalDamage.Publish(battle.Player, target, CombatElement.Fire, 150, 1, battle);
            Assert.Equal([typeof(ICombatExtraElementalDamage), typeof(ICombatExtraElementalDamage)], sourceSeen.Times);
            Assert.Empty(targetSeen.Times);
            Assert.Empty(battle.PendingTriggers);
            Assert.Equal(equipped ? 3 : 0, target.BuffStacks(CombatTraitRules.RanhunBuffId));
            Assert.Equal(default, inbox.ExtraDamage);
            Assert.Null(inbox.Trigger);
            Assert.Equal(0UL, inbox.Pending);
        });
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void DirectHealingPublishesNominalAmountPerSourceAndKeepsRoundingAcrossCommits(bool equipped)
    {
        const string trait = CombatTraitRules.ShengjiZhanfangTraitId;
        const string buff = CombatTraitRules.ShengjiZhanfangBuffId;
        var battle = Create(CombatantStats.Create(1_000, 10, 0, 1) with { Traits = equipped ? [trait] : [] });
        var unit = battle.Player;
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var actor = host.Entity.World.GetEntity(unit.EntityId)!;
            Assert.Equal(equipped, actor.HasStructComponent<ShengjiHealingComponent>());
            var seen = actor.AddComponent<UnitObservation>();
            var other = host.Entity.World.GetEntity(battle.Enemies[0].EntityId)!.AddComponent<UnitObservation>();
            CombatDirectHealing.Record(battle, unit, 0);
            CombatDirectHealing.Record(battle, unit, 6.5);
            Assert.Equal(equipped ? 6 : 0, unit.BuffStacks(buff));
            var wave = new SimultaneousCombatWave(0);
            battle.ActiveWave = wave;
            CombatDirectHealing.Record(battle, unit, 1.75);
            CombatDirectHealing.Record(battle, unit, 1.75);
            Assert.Single(seen.Heals);
            battle.ActiveWave = null;
            List<CombatEvent>? events = null;
            wave.Commit(battle, ref events);
            Assert.Empty(other.Heals);
            Assert.Equal(1_000, unit.Hitpoints);
            Assert.Equal(equipped ? 8 : 0, unit.BuffStacks(buff));
            Assert.Equal(2, seen.Heals.Count);
            Assert.Equal(6.5, seen.Heals[0].First);
            Assert.Equal(1.75, seen.Heals[1].First);
            Assert.Equal(1.75, Assert.Single(seen.Heals[1].Further!));
            Assert.Equal(default, actor.GetComponent<CombatTriggerInboxComponent>()!.Healing);
        });

        var prior = new CombatBuffState[] { new(buff, 300, 4), new("buff.other", 12, 1) };
        var projected = CombatDirectHealing.ApplySnapshot(prior, unit, 6.5);
        Assert.Equal(4, prior[0].Stacks);
        Assert.Equal(equipped ? 10 : 4, projected![0].Stacks);
        Assert.Equal(prior[1], projected[1]);
        if (!equipped) Assert.Same(prior, projected);
        Assert.Equal(-1, unit.EntityId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void DownedUnitClearsResidualStacksRegardlessOfLoadoutAndCannotGainFromItsWave(bool simultaneous)
    {
        var battle = Create();
        var unit = battle.Player;
        string[] ids = [CombatTraitRules.QingtianBuffId, CombatTraitRules.QingtianRageBuffId, CombatTraitRules.ShengjiZhanfangBuffId];
        foreach (var id in ids) unit.SetBuff(new(id, 300, 5));
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var owner = host.Entity.World.GetEntity(unit.EntityId)!;
            var seen = owner.AddComponent<UnitObservation>();
            var wave = simultaneous ? new SimultaneousCombatWave(0) : null;
            battle.ActiveWave = wave;
            if (simultaneous) CombatDirectHealing.Record(battle, unit, 20);
            CombatDamageSettlement.Apply(battle, battle.Enemies[0], unit, 1_500);
            battle.ActiveWave = null;
            if (wave is not null)
            {
                Assert.Empty(seen.Times);
                List<CombatEvent>? events = null;
                wave.Commit(battle, ref events);
            }
            Assert.False(unit.IsAlive);
            Assert.All(ids, id => Assert.Equal(0, unit.BuffStacks(id)));
            Assert.Equal(typeof(ICombatClearDownedBuffs), Assert.Single(seen.Times));
            Assert.Empty(seen.Heals);
            Assert.Null(owner.GetComponent<CombatTriggerInboxComponent>()!.Downed.Encounter);
        });
    }

    [Fact]
    public void BuffAndItemWritesOnlyReachTheChangedUnit()
    {
        var battle = Create();
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var caster = host.Entity.World.GetEntity(battle.Player.EntityId)!;
            var target = battle.Enemies[1];
            var owner = host.Entity.World.GetEntity(target.EntityId)!;
            var attackerSeen = caster.AddComponent<UnitObservation>();
            var seen = owner.AddComponent<UnitObservation>();
            CombatBuffTags.Set(battle, target, new("buff.probe", 10, 2));
            CombatItemTags.GrantShield(battle, target, 15);
            var damage = CombatItemTags.LandTalisman(battle, battle.Player, target, 20);
            Assert.Equal((20d, 5d), damage);
            Assert.Equal((5d, 0d), CombatItemTags.RestoreMedicine(battle, target, null, 7, 0));
            Assert.Equal(1000, target.Hitpoints);
            Assert.Equal(2, target.BuffStacks("buff.probe"));
            Assert.Empty(attackerSeen.Times);
            Assert.Equal([typeof(ICombatSetBuff), typeof(ICombatGrantItemShield), typeof(ICombatDamageSettled),
                typeof(ICombatLandTalisman), typeof(ICombatRestoreMedicine)], seen.Times);
            var buffInbox = owner.GetComponent<CombatBuffInboxComponent>()!;
            Assert.Null(buffInbox.Write.Target);
            Assert.False(buffInbox.Consumed);
        });
    }

    [Fact]
    public void OpeningActAndNextDecisionRunOnceOnTheirOwnUnitsAndLeaveNoBorrowedPhase()
    {
        var battle = Create();
        CombatEventAdvanceSystem.RunInIsolatedHost(battle, host =>
        {
            var world = host.Entity.World;
            var ally = world.GetEntity(battle.Player.EntityId)!;
            var enemy = world.GetEntity(battle.Enemies[1].EntityId)!;
            var allySeen = ally.AddComponent<UnitObservation>();
            var enemySeen = enemy.AddComponent<UnitObservation>();
            CombatEventAdvanceSystem.StartPve(host);
            CombatEventAdvanceSystem.AdvanceTo(battle, 1, host: host);
            static IEnumerable<Type> Actions(UnitObservation seen)
                => seen.Times.Where(t => t == typeof(ICombatUnitOpening) || t == typeof(ICombatAllyActPhase)
                    || t == typeof(ICombatEnemyActPhase) || t == typeof(ICombatPveNextActionPhase));
            Assert.Equal([typeof(ICombatUnitOpening), typeof(ICombatAllyActPhase), typeof(ICombatPveNextActionPhase)], Actions(allySeen));
            Assert.Equal([typeof(ICombatUnitOpening), typeof(ICombatEnemyActPhase), typeof(ICombatPveNextActionPhase)], Actions(enemySeen));
            Assert.Null(ally.GetComponent<CombatTriggerInboxComponent>()!.Phase);
            Assert.Null(enemy.GetComponent<CombatTriggerInboxComponent>()!.Phase);
            Assert.Null(host.PhaseContext);
        });
    }
}

internal sealed class UnitObservation : YuoComponent
{
    internal readonly List<Type> Times = [];
    internal readonly List<CombatDamageSettled> Facts = [];
    internal readonly List<CombatDirectHealing> Heals = [];
    internal Action? OnEnemyHit;
    internal CombatHitContext? RestoredHit;
    internal double DynamicLoss;
}

[SystemOrder(900)]
internal sealed class UnitObservationSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent, UnitObservation>,
    ICombatEnemyHit, ICombatDamageSettled, ICombatUnitOpening, ICombatAllyActPhase, ICombatEnemyActPhase, ICombatPveNextActionPhase,
    ICombatDirectHealing, ICombatClearDownedBuffs, ICombatChannelingAttacked, ICombatExtraElementalDamage, ICombatSetBuff, ICombatGrantItemShield, ICombatLandTalisman, ICombatRestoreMedicine
{
    public override void Run(CombatantComponent actor, CombatTriggerInboxComponent inbox, UnitObservation seen)
    {
        seen.Times.Add(RunType);
        if (RunType == typeof(ICombatDamageSettled)) seen.Facts.Add(inbox.Damage.Facts);
        if (RunType == typeof(ICombatDirectHealing)) seen.Heals.Add(inbox.Healing);
        if (RunType == typeof(ICombatEnemyHit))
        {
            seen.OnEnemyHit?.Invoke();
            seen.RestoredHit = inbox.Trigger?.Context;
        }
    }
}

internal sealed class DamageStageTrace : YuoComponent
{
    internal List<(Type Tag, CombatantState? Receiver)> Visits = [];
    internal CombatRecordedDamage Recorded;
    internal CombatHealthLossBatch Batch;
}

[SystemOrder(900)]
internal sealed class DamageStageUnitProbe : YuoSystem<CombatantComponent, DamageStageTrace>,
    ICombatHitpointsDeducted, ICombatDamageRecorded
{
    public override void Run(CombatantComponent unit, DamageStageTrace trace) => trace.Visits.Add((RunType, unit.State));
}

[SystemOrder(900)]
internal sealed class DamageStageEncounterProbe : YuoSystem<CombatEncounterComponent, DamageStageTrace>,
    ICombatDamageRecorded, ICombatHealthLossBatch, ICombatAliveCountsChanged
{
    public override void Run(CombatEncounterComponent host, DamageStageTrace trace)
    {
        trace.Visits.Add((RunType, null));
        if (RunType == typeof(ICombatDamageRecorded)) trace.Recorded = host.Recorded.Input;
        else if (RunType == typeof(ICombatHealthLossBatch)) trace.Batch = host.HealthLoss.Input;
    }
}

internal readonly struct DynamicDamageMarker : IYuoStructComponent;

/// <summary>在测试程序集独立声明一项按战中状态挂摘的能力，生产侧不认识此类型和条件。</summary>
[SystemOrder(850)]
internal sealed class DynamicDamageProbe : CombatReactionSystem<DynamicDamageMarker>, ICombatDamageSettled
{
    internal const string Id = "buff.test-dynamic-damage";
    internal override CombatReactionSide Side => CombatReactionSide.HealthLoss;
    internal override bool Dynamic => true;
    internal override bool Applies(CombatantState unit) => unit.BuffStacks(Id) > 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => inbox.Entity.GetComponent<UnitObservation>()!.DynamicLoss += inbox.Damage.Facts.HealthLost;
}

/// <summary>以独立入口的初始信箱为接收条件，记录本次同步调用的顺序。其他测试和其他执行上下文不参与。</summary>
[SystemOrder(40)]
internal sealed class IsolatedEntryProbe : YuoSystem<CombatInitialTraitsInboxComponent>,
    ICombatInitializeRosterTraits, ICombatSeedUnitTraits, ICombatPveBattleStartPhase, ICombatPveInitialActionPhase
{
    internal static readonly AsyncLocal<List<(Type Tag, string? Unit)>?> Visits = new();
    public override void Run(CombatInitialTraitsInboxComponent inbox) => Visits.Value?.Add((RunType, inbox.Unit?.Id));
}
