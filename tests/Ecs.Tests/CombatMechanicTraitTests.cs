using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace Ecs.Tests;

/// <summary>机制特质的结算边界、隔离与常驻 ECS 宿主一致性及恢复确定性回归。</summary>
[Collection("ECS telemetry")]
public sealed class CombatMechanicTraitTests
{
    private static CombatantStats Stats(double hp = 1000, double attack = 10, double interval = 100)
        => CombatantStats.Create(hp, attack, 0, interval) with { Accuracy = 0, Evasion = 0 };

    [Fact]
    public void TraitCatalog_RegistersRequestedGradesAndCosts()
    {
        foreach (var (id, quality, cost) in new[]
        {
            ("trait.chujian", 3, 8), ("trait.yusuzebuda", 4, 10), ("trait.woyaodashige", 4, 12),
            ("trait.dantiaowang", 5, 16), ("trait.xuyi", 6, 25), ("trait.ranhun", 5, 16),
            ("trait.bukandaowo", 3, 8), ("trait.liweifanfou", 3, 8), ("trait.jianyuxin", 5, 12),
            ("trait.huoshen", 5, 12), ("trait.shiyingzhuangjia", 5, 12)
        })
        {
            var definition = CombatTraitRules.AllTraits[id];
            Assert.Equal(quality, definition.Quality);
            Assert.Equal(cost, definition.Cost);
        }

        var ratiosLv1 = new Dictionary<string, double>();
        var pointsLv1 = new Dictionary<string, double>();
        CombatTraitRules.AccumulateModifiers([CombatTraitRules.JianyuxinTraitId], ratiosLv1, pointsLv1);
        Assert.Equal(0.05, ratiosLv1["physicalAttack"], 12);
        Assert.Equal(0.05, ratiosLv1["spellAttack"], 12);

        var ratiosLv3 = new Dictionary<string, double>();
        var pointsLv3 = new Dictionary<string, double>();
        CombatTraitRules.AccumulateModifiers(
            [CombatTraitRules.JianyuxinTraitId],
            new Dictionary<string, int> { [CombatTraitRules.JianyuxinTraitId] = 3 },
            ratiosLv3,
            pointsLv3);
        Assert.Equal(0.055, ratiosLv3["physicalAttack"], 12);
        Assert.Equal(0.055, ratiosLv3["spellAttack"], 12);
    }

    [Fact]
    public void BattleStartBuffs_GrowPositiveValuesAndExpireWithoutRefreshing()
    {
        var stats = Stats(interval: 1) with
        {
            Evasion = 20, Traits = ["trait.chujian", "trait.yusuzebuda"],
            TraitLevels = new Dictionary<string, int> { ["trait.chujian"] = 3, ["trait.yusuzebuda"] = 3 }
        };
        var battle = CombatEventAdvanceSystem.Start("start", 1, stats, Stats());
        Assert.Equal(152, battle.Player.EffectiveStats.Evasion, 8);
        Assert.Equal(110, battle.Player.EffectiveStats.ActionSpeedPoints, 8);
        Assert.Equal(-100, battle.Player.BuffTotal(BuffEffectChannel.DamageBonusPoints));
        Assert.Equal(-100, battle.Player.EffectiveStats.Effects.HealingBonusPoints);
        Assert.Equal(1 / 2.1, battle.Player.NextAttackAtSeconds, 8);
        CombatEventAdvanceSystem.AdvanceTo(battle, 2);
        Assert.DoesNotContain(battle.Player.Buffs, buff => buff.BuffId == "buff.chujian");
        Assert.Equal(20, battle.Player.EffectiveStats.Evasion);
    }

    [Fact]
    public void Haste_LeavesOneHitpointThenAllowsNextHitToKill()
    {
        var battle = CombatEventAdvanceSystem.Start("haste", 1,
            Stats(attack: 1000, interval: 1) with { Traits = ["trait.yusuzebuda"] }, Stats(hp: 10));
        var first = CombatEventAdvanceSystem.AdvanceTo(battle, 0.5);
        Assert.Equal(1, battle.Enemies[0].Hitpoints);
        Assert.Equal(9, Assert.Single(first.Events).Damage);
        var second = CombatEventAdvanceSystem.AdvanceTo(battle, 1);
        Assert.False(battle.Enemies[0].IsAlive);
        Assert.Equal(CombatOutcome.PlayerWon, second.Outcome);
    }

    [Fact]
    public void BuffChannels_ModifySkillCastingAndHealingInTheExistingPointPool()
    {
        var ability = JsonDocument.Parse("""{"id":"ability.test-heal","category":"spell","effectType":"heal","healingRatio":1,"castMilliseconds":1000,"cooldownMilliseconds":10000,"targetType":"self"}""").RootElement.Clone();
        var stats = Stats(interval: 1) with
        {
            SpellAttack = 100, Traits = ["trait.yusuzebuda"],
            Effects = new CombatEffectProfile(HealingBonusPoints: 50)
        };
        var battle = CombatEventAdvanceSystem.Start("heal", 1, new CombatantTemplate(stats, [new SkillSlot(ability, Triggers: [])]), [new(Stats())]);
        battle.Player.Hitpoints = 500;
        Assert.Equal(0.5, battle.Player.NextAttackAtSeconds);
        var result = CombatEventAdvanceSystem.AdvanceTo(battle, 0.5);
        Assert.Equal(100 / 1.5, Assert.Single(result.Events).Healing, 8);
    }

    [Fact]
    public void ConditionalBuffs_TrackAliveUnitsOnBothSidesAndRevival()
    {
        var stats = Stats() with { Traits = ["trait.woyaodashige", "trait.dantiaowang"] };
        var battle = CombatEncounterState.CreateAllied("counts", 1, [new(stats), new(Stats())], 0, [new(Stats()), new(Stats()), new(Stats())]);
        Assert.Equal(2, battle.Player.BuffStacks("buff.woyaodashige"));
        Assert.Equal(20, battle.Player.BuffTotal(BuffEffectChannel.DamageBonusPoints));
        CombatDamageSettlement.Apply(battle, battle.Player, battle.Enemies[0], 2000);
        Assert.Equal(1, battle.Player.BuffStacks("buff.woyaodashige"));
        CombatDamageSettlement.Apply(battle, battle.Player, battle.Enemies[1], 2000);
        Assert.Equal(0, battle.Player.BuffStacks("buff.woyaodashige"));
        Assert.Equal(0, battle.Player.BuffStacks("buff.dantiaowang"));
        CombatDamageSettlement.Apply(battle, battle.Enemies[2], battle.PlayerAllies[1], 2000);
        Assert.Equal(1, battle.Player.BuffStacks("buff.dantiaowang"));
        Assert.Equal(70, battle.Player.EffectiveStats.CriticalDamagePoints);
        Assert.Equal(20, battle.Player.EffectiveStats.ActionSpeedPoints);
        var phase = new DaoHua.Ecs.Combat.CombatPhaseContext { Encounter = battle, Ally = battle.PlayerAllies[1], AllyIndex = 1 };
        CombatAllyRespawnSystem.Apply(phase);
        Assert.Equal(0, battle.Player.BuffStacks("buff.dantiaowang"));
        Assert.Equal(50, battle.Player.EffectiveStats.CriticalDamagePoints);
    }

    [Fact]
    public void AliveCountListeners_OnlyBindEquippedTraitsAndDoNotPollIds()
    {
        var active = new CountingTraits(CombatTraitRules.DuelKingTraitId);
        var passive = new CountingTraits("trait.tianshengmanli");
        var battle = CombatEncounterState.CreateAllied("listeners", 1,
            [new(Stats() with { Traits = active }), new(Stats() with { Traits = passive })], 0,
            [new(Stats() with { Traits = passive }), new(Stats())]);
        // 入战会复制装配集合；计数探针必须接在实际定格输入上，才能发现事件路径重新枚举。
        battle.Player.RestoreTraits(new CombatTraitState(active));
        battle.PlayerAllies[1].RestoreTraits(new CombatTraitState(passive));
        battle.Enemies[0].RestoreTraits(new CombatTraitState(passive));
        battle.InitializeTraitListeners();
        Assert.Equal(1, battle.TraitListeners.AliveCountListenerCount);
        var activeReads = active.Reads;
        var passiveReads = passive.Reads;

        battle.Enemies[0].Hitpoints = 0;
        battle.NotifyAliveCountsChanged();
        battle.PlayerAllies[1].Hitpoints = 0;
        battle.NotifyAliveCountsChanged();

        Assert.Equal(1, battle.Player.BuffStacks("buff.dantiaowang"));
        Assert.Equal(activeReads, active.Reads);
        Assert.Equal(passiveReads, passive.Reads);
        Assert.Empty(battle.Enemies[1].Buffs);
    }

    [Fact]
    public void ConditionalListeners_KeepEntryEquipmentAndLevelUntilNextBattle()
    {
        var stats = Stats();
        var equipped = stats with
        {
            Traits = [CombatTraitRules.DuelKingTraitId, CombatTraitRules.OutnumberedTraitId],
            TraitLevels = new Dictionary<string, int> { [CombatTraitRules.DuelKingTraitId] = 3 }
        };
        var battle = CombatEventAdvanceSystem.Start("equipment-listeners", 1, equipped, stats);
        var nextAction = battle.Player.NextAttackAtSeconds;
        Assert.Equal(2, battle.TraitListeners.AliveCountListenerCount);
        Assert.Equal(22, battle.Player.EffectiveStats.ActionSpeedPoints, 8);
        battle.Player.RefreshStats(equipped with
        {
            TraitLevels = new Dictionary<string, int> { [CombatTraitRules.DuelKingTraitId] = 5 }
        });
        battle.NotifyAliveCountsChanged();
        Assert.Equal(22, battle.Player.EffectiveStats.ActionSpeedPoints, 8);
        battle.Player.RefreshStats(stats);
        battle.NotifyAliveCountsChanged();
        Assert.Equal(2, battle.TraitListeners.AliveCountListenerCount);
        Assert.Equal(22, battle.Player.EffectiveStats.ActionSpeedPoints, 8);
        Assert.Equal(nextAction, battle.Player.NextAttackAtSeconds);

        var nextBattle = CombatEventAdvanceSystem.Start("next-equipment-listeners", 2, stats, stats);
        nextBattle.Player.RefreshStats(equipped);
        nextBattle.NotifyAliveCountsChanged();
        Assert.Equal(0, nextBattle.TraitListeners.AliveCountListenerCount);
        Assert.Empty(nextBattle.Player.TraitState.Ids);
        Assert.Equal(0, nextBattle.Player.EffectiveStats.ActionSpeedPoints);
        var equippedNextBattle = CombatEventAdvanceSystem.Start("equipped-next-battle", 3, equipped, stats);
        Assert.Equal(22, equippedNextBattle.Player.EffectiveStats.ActionSpeedPoints, 8);
    }

    [Fact]
    public void ConditionalListeners_RestoreEntryBindingsDespiteEquipmentChanges()
    {
        var stats = Stats(interval: 1);
        var player = new CombatantTemplate(stats with
        {
            Traits = [CombatTraitRules.DuelKingTraitId, CombatTraitRules.OutnumberedTraitId]
        });
        CombatantTemplate[] enemies = [new(stats), new(stats)];
        var original = CombatEventAdvanceSystem.Start("restore-listeners", 7, player, enemies);
        CombatEventAdvanceSystem.AdvanceTo(original, 0.5);
        var playerSnapshot = JsonSerializer.Deserialize<CombatantSnapshot>(
            JsonSerializer.Serialize(CombatEncounterState.Snapshot(original.Player)))!;
        var enemySnapshots = original.Enemies.Select(CombatEncounterState.Snapshot).ToArray();
        var restored = CombatEncounterState.Restore("restore-listeners", 7, new(stats), playerSnapshot,
            enemies, enemySnapshots, 0.5, CombatOutcome.Running);
        Assert.Equal(2, restored.TraitListeners.AliveCountListenerCount);
        Assert.Equal(1, restored.Player.BuffStacks("buff.woyaodashige"));

        var expected = CombatEventAdvanceSystem.AdvanceTo(original, 3);
        var actual = CombatEventAdvanceSystem.AdvanceTo(restored, 3);
        Assert.Equal(expected.Events, actual.Events);
        Assert.Equal(JsonSerializer.Serialize(CombatEncounterState.Snapshot(original.Player)),
            JsonSerializer.Serialize(CombatEncounterState.Snapshot(restored.Player)));

    }

    /// <summary>记录特质集合读取次数，防止人数事件重新轮询已装配或无关特质的资格。</summary>
    private sealed class CountingTraits(params string[] ids) : IReadOnlyList<string>
    {
        public int Reads { get; private set; }
        public int Count => ids.Length;
        public string this[int index] { get { Reads++; return ids[index]; } }
        public IEnumerator<string> GetEnumerator()
        {
            for (var i = 0; i < ids.Length; i++) yield return this[i];
        }
        System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => GetEnumerator();
    }

    [Fact]
    public void Xuyi_AccumulatesActualLossWithLevelGrowth()
    {
        var battle = CombatEncounterState.Create("accumulate", 1, new(Stats(hp: 100) with
        {
            Traits = ["trait.xuyi"], TraitLevels = new Dictionary<string, int> { ["trait.xuyi"] = 3 }
        }), [new(Stats())]);
        battle.Player.Hitpoints = 50;
        CombatDamageSettlement.Apply(battle, battle.Enemies[0], battle.Player, 40);
        Assert.Equal(44, battle.Player.BuffStacks("buff.xuyi"), 8);
        battle.Player.Hitpoints = 100;
        CombatDamageSettlement.Apply(battle, battle.Enemies[0], battle.Player, 60);
        Assert.Equal(110, battle.Player.BuffStacks("buff.xuyi"), 8);
    }

    [Fact]
    public void BuffStacks_AlwaysIntegerForXuyiFractionalLossWaveAndDirectMutations()
    {
        // 1. 蓄意受击浮点实际扣血向下取整：Lv.2(×1.05) 扣 25.33 -> floor(26.5965)=26；极小伤害 0.4 -> floor(0.42)=0 不叠层
        var battle = CombatEncounterState.Create("xuyi-int", 1, new(Stats(hp: 500) with
        {
            Traits = ["trait.xuyi"], TraitLevels = new Dictionary<string, int> { ["trait.xuyi"] = 2 }
        }), [new(Stats())]);
        CombatDamageSettlement.Apply(battle, battle.Enemies[0], battle.Player, 25.33);
        Assert.Equal(26, battle.Player.BuffStacks("buff.xuyi"));
        CombatDamageSettlement.Apply(battle, battle.Enemies[0], battle.Player, 0.4);
        Assert.Equal(26, battle.Player.BuffStacks("buff.xuyi"));

        // 2. 同刻波次下蓄意逐次取整与非波次一致，绝不保留小数层数
        var waveBattle = CombatEncounterState.Create("xuyi-wave-int", 1, new(Stats(hp: 500) with
        {
            Traits = ["trait.xuyi"], TraitLevels = new Dictionary<string, int> { ["trait.xuyi"] = 2 }
        }), [new(Stats())]);
        var wave = new SimultaneousCombatWave(0);
        waveBattle.ActiveWave = wave;
        CombatDamageSettlement.Apply(waveBattle, waveBattle.Enemies[0], waveBattle.Player, 25.33);
        CombatDamageSettlement.Apply(waveBattle, waveBattle.Enemies[0], waveBattle.Player, 0.4);
        List<CombatEvent>? events = null;
        wave.Commit(waveBattle, ref events);
        waveBattle.ActiveWave = null;
        Assert.Equal(26, waveBattle.Player.BuffStacks("buff.xuyi"));

        // 3. SetBuff / AddBuff / ReplaceBuffs / AddRanhunStacks 写入门面统一整数化兜底
        battle.Player.SetBuff(new CombatBuffState("buff.test.set", 10, 7.89, "测试"));
        Assert.Equal(7, battle.Player.BuffStacks("buff.test.set"));
        battle.Player.AddBuff(new CombatBuffState("buff.test.add", 10, 3.99, "测试2"));
        Assert.Equal(3, battle.Player.BuffStacks("buff.test.add"));
        battle.Player.ReplaceBuffs([new CombatBuffState("buff.test.rep", 10, 12.6, "测试3")]);
        Assert.Equal(12, battle.Player.BuffStacks("buff.test.rep"));
        CombatTraitReactions.AddRanhunStacks(battle.Enemies[0], battle.Player, 4.75, 1, battle);
        Assert.Equal(4, battle.Player.BuffStacks(CombatTraitRules.RanhunBuffId));
    }

    [Fact]
    public void Xuyi_UsesStrictThresholdTruePrimaryAndPhysicalSplashWithoutRecursion()
    {
        var battle = CombatEventAdvanceSystem.Start("burst", 1,
            Stats(hp: 100, attack: 0, interval: 1) with { Traits = ["trait.xuyi"] },
            [new(Stats() with { Defense = 100, Traits = ["trait.xuyi"] }), new(Stats() with { Defense = 100, Traits = ["trait.xuyi"] })]);
        battle.StatsBook = new CombatUnitStatsBook();
        battle.Player.SetBuff(new("buff.xuyi", double.MaxValue, 100, ResetOnWave: true));
        Assert.DoesNotContain(CombatEventAdvanceSystem.AdvanceTo(battle, 1).Events, e => e.AbilityId == "trait.xuyi");
        battle.Player.SetBuff(new("buff.xuyi", double.MaxValue, 101, ResetOnWave: true));
        var bursts = CombatEventAdvanceSystem.AdvanceTo(battle, 2).Events.Where(e => e.AbilityId == "trait.xuyi").ToArray();
        Assert.Equal(2, bursts.Length);
        Assert.Equal(CombatDamageKind.True, bursts[0].DamageKind);
        Assert.Equal(101, bursts[0].Damage);
        Assert.Equal(CombatDamageKind.Physical, bursts[1].DamageKind);
        Assert.Equal(CombatResistanceTestMath.Damage(101, 100), bursts[1].Damage, 8);
        Assert.Equal(0, battle.Player.BuffStacks("buff.xuyi"));
        Assert.All(battle.Enemies, enemy => Assert.Equal(0, enemy.BuffStacks("buff.xuyi")));
        Assert.Equal(101, battle.StatsBook.Entry("player").DamageDealtTrue);
    }

    [Fact]
    public void Ranhun_RoundsDownStacksRefreshesAndCannotProcOnZeroOrDeadTargets()
    {
        var battle = CombatEncounterState.Create("burn", 1, new(Stats() with { Traits = ["trait.ranhun"] }), [new(Stats())]);
        var target = battle.Enemies[0];
        CombatTraitReactions.ApplyRanhun(battle.Player, target, CombatElement.Fire, 0, 0);
        Assert.Empty(target.Buffs);
        CombatTraitReactions.ApplyRanhun(battle.Player, target, CombatElement.Fire, 25, 0.5);
        CombatTraitReactions.ApplyRanhun(battle.Player, target, CombatElement.Fire, 149, 1.5);
        var buff = Assert.Single(target.Buffs);
        Assert.Equal(3, buff.Stacks);
        Assert.Equal(6.5, buff.ExpiresAtSeconds);
        Assert.Equal("player", buff.SourceUnitId);
        target.Hitpoints = 0;
        CombatTraitReactions.ApplyRanhun(battle.Player, target, CombatElement.Fire, 200, 2);
        Assert.Equal(buff, Assert.Single(target.Buffs));
    }

    [Fact]
    public void Ranhun_TicksThroughExpiryWithoutSelfStackingAndRestoresDeterministically()
    {
        var player = new CombatantTemplate(Stats() with { Traits = ["trait.ranhun", "trait.yusuzebuda"] });
        var enemy = new CombatantTemplate(Stats());
        var original = CombatEventAdvanceSystem.Start("restore", 9, player, [enemy]);
        original.Player.NextAttackAtSeconds = 100;
        CombatTraitReactions.ApplyRanhun(original.Player, original.Enemies[0], CombatElement.Fire, 100, 0);
        var early = CombatEventAdvanceSystem.AdvanceTo(original, 2.4);
        var playerSnapshot = JsonSerializer.Deserialize<CombatantSnapshot>(JsonSerializer.Serialize(CombatEncounterState.Snapshot(original.Player)))!;
        var enemySnapshot = JsonSerializer.Deserialize<CombatantSnapshot>(JsonSerializer.Serialize(CombatEncounterState.Snapshot(original.Enemies[0])))!;
        var restored = CombatEncounterState.Restore("restore", 9, player, playerSnapshot, [enemy], [enemySnapshot], 2.4, original.Outcome, original.Sequence);
        Assert.Equal("player", Assert.Single(restored.Enemies[0].Buffs).SourceUnitId);
        var expected = CombatEventAdvanceSystem.AdvanceTo(original, 6);
        var actual = CombatEventAdvanceSystem.AdvanceTo(restored, 6);
        Assert.Equal(expected.Events, actual.Events);
        Assert.Equal(original.Enemies[0].Hitpoints, restored.Enemies[0].Hitpoints);
        Assert.Equal(5, early.Events.Count + actual.Events.Count);
        Assert.Empty(restored.Enemies[0].Buffs);
        // 两层威力 2，零抗性重击阻尼减伤后再受 -100 点增伤折半；不会自叠层。
        Assert.All(early.Events.Concat(actual.Events), e => Assert.Equal(CombatResistanceTestMath.Damage(2, 0) / 2, e.Damage, 8));
    }

    [Fact]
    public async Task DirectFireHit_UsesActualLossAndDiscoversTheEntityReaction()
    {
        CombatEncounterState Create()
        {
            var result = CombatEventAdvanceSystem.Start("parity", 7,
                Stats(hp: 100, attack: 500, interval: 1) with { Element = CombatElement.Fire, Traits = ["trait.ranhun", "trait.xuyi", "trait.yusuzebuda"] },
                [new(Stats(hp: 10000)), new(Stats(hp: 10000))]);
            result.Player.SetBuff(new("buff.xuyi", double.MaxValue, 101, ResetOnWave: true));
            return result;
        }
        var isolated = Create();
        var ecs = Create();
        var expected = CombatEventAdvanceSystem.AdvanceTo(isolated, 3);
        var actual = await AdvanceHosted(ecs, 3);
        Assert.Null(isolated.TriggerSink);
        Assert.False(isolated.HasAnyAttachedEntity);
        Assert.Contains(expected.Events, e => e.AbilityId == "trait.xuyi");
        Assert.Contains(expected.Events, e => e.AbilityId == "trait.ranhun");
        Assert.Equal(expected.Events, actual.Events);
        Assert.Equal(JsonSerializer.Serialize(isolated.Enemies.Select(CombatEncounterState.Snapshot)), JsonSerializer.Serialize(ecs.Enemies.Select(CombatEncounterState.Snapshot)));
        // 校验真实 ECS 命中反应系统：禁用 TraitReactionSystem 后必报消费不全异常，且 CombatTriggerSurface 正确挂接 TraitReactionComponent。
        EcsWorldShard.EnterCloseSystemTry();
        try
        {
            var disabledError = await Assert.ThrowsAsync<InvalidOperationException>(() => AdvanceHosted(Create(), 3, world =>
            {
                var traitSystem = Assert.Single(world.GetAllSystem.OfType<TraitReactionSystem>());
                Assert.NotEmpty(traitSystem.Entities);
                traitSystem.Enabled = false;
            }));
            Assert.Contains(nameof(TraitReactionSystem), disabledError.Message);
        }
        finally { EcsWorldShard.ExitCloseSystemTry(); }
    }

    [Fact]
    public async Task EnemyNextActionUsesDecisionRollAfterItsCurrentHit()
    {
        var damaged = new CombatantStats(400, 20, 0, 1, Accuracy: 1000) { MaxManapoints = 100 };
        var full = new CombatantStats(40_000, 10, 0, 1, Accuracy: 1000) { MaxManapoints = 100 };
        var enemy = new CombatantStats(10_000, 80, 0, 1, Accuracy: 1000)
            { MaxManapoints = 100, Effects = new(MpDrainPoints: 100) };
        var gate = TriggerJson("target-enemy", "current-hp-percentage", "less-than-equal", 75);
        var slash = Domain.GameData.GameDataCatalog.LoadEmbedded().Abilities["ability.heavy-slash"];
        var battle = CombatEncounterState.CreateAllied("enemy-decision", 4, [new(damaged), new(full)], 0,
            [new(enemy, [new SkillSlot(slash, Triggers: [gate])])]);
        battle.Player.Hitpoints = 200;
        battle.Player.Threat = 100;
        battle.PlayerAllies[1].Threat = 100;
        var foe = Assert.Single(battle.Enemies);
        foe.Manapoints = 0;
        CombatActSystem.DecideInitialActions(battle);
        Assert.Equal(-1, foe.PendingSkillIndex);

        var result = await AdvanceHosted(battle, 1);
        var strike = Assert.Single(result.Events, entry => entry.AttackerId == foe.Id);
        Assert.Equal(battle.Player.Id, strike.TargetId);
        // 基线种子 4 的下次决策命中低血目标；错误复用当前出手随机通道时会选满血盟友。
        Assert.Equal(0, foe.PendingSkillIndex);
        Assert.Equal(2, foe.NextAttackAtSeconds, 8);
        Assert.Equal(Assert.IsType<double>(strike.AttackerManapointsAfter) - 15, foe.Manapoints, 8);
    }

    [Fact]
    public async Task OpponentsFormationUsesUnconditionalTargetMarkerAndActualTag()
    {
        const string formation = "formation.tianlei";
        const string item = "item.tianlei-formation-disk";
        var attacker = Stats(hp: 1000, attack: 50, interval: 1) with
            { Accuracy = 1000, SpellAttack = 80, MaxManapoints = 200 };
        var defender = Stats(hp: 100_000, interval: 100);
        CombatEncounterState Start()
        {
            var encounter = CombatEventAdvanceSystem.Start("formation-tag", 17, attacker, defender);
            encounter.Player.SetBuff(new CombatBuffState(formation, 300, 1));
            return encounter;
        }

        var enabled = Start();
        Assert.Equal(0, enabled.Enemies[0].BuffStacks(formation));
        var result = await AdvanceHosted(enabled, 30);
        Assert.Contains(result.Events, frame => frame.AbilityId == item && frame.AttackerId == enabled.Player.Id
            && frame.TargetId == enabled.Enemies[0].Id && frame.Damage > 0);

        // 与正式分片使用同一异常直抛租约，避免外围相位把原始缺失消费者包装成未回执。
        EcsWorldShard.EnterCloseSystemTry();
        try
        {
            var error = await Assert.ThrowsAsync<InvalidOperationException>(() => AdvanceHosted(Start(), 30, world =>
                Assert.Single(world.GetAllSystem.OfType<FormationReactiveStrikeSystem>()).Enabled = false));
            Assert.Contains(nameof(FormationReactiveStrikeSystem), error.Message);
        }
        finally { EcsWorldShard.ExitCloseSystemTry(); }
    }

    private static async Task<CombatAdvanceResult> AdvanceHosted(CombatEncounterState state, double target,
        Action<YuoWorld>? configure = null)
    {
        using var fibers = new YuoFiberManager();
        var fiber = fibers.CreateFiber("trait-parity", setWorldAsDefault: false);
        var work = fiber.CallAsync((owner, _) =>
        {
            var world = owner.World;
            foreach (var unit in state.PlayerAllies.Concat(state.Enemies))
            {
                var entity = new YuoEntity(world);
                entity.AddComponent<CombatantComponent>().State = unit;
                CombatTriggerSurface.Attach(entity, unit);
            }
            var host = new YuoEntity(world).AddComponent<CombatEncounterComponent>();
            host.State = state;
            state.TriggerSink = new EcsCombatTriggerSink(host);
            configure?.Invoke(world);
            return ValueTask.FromResult(CombatEventAdvanceSystem.AdvanceTo(state, target,
                EcsCombatPhaseDispatcher.Instance, host));
        });
        await fiber.DrainMailboxAsync();
        return await work;
    }

    private static JsonElement TriggerJson(string dependency, string condition, string comparator, double value, string? buffId = null) =>
        JsonDocument.Parse(
            $$"""{"dependency":"{{dependency}}","condition":"{{condition}}","comparator":"{{comparator}}","value":{{value}}{{(buffId is null ? "" : $",\"buffId\":\"{buffId}\"")}}}""")
            .RootElement.Clone();

    [Fact]
    public void Yueqian_GrantsTeamYixingRefreshesDurationAndConsumesOncePerDamageSkillCast()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var yueqian = catalog.Abilities["ability.yueqian"];
        var zhanyu = catalog.Abilities["ability.zhanyu"];

        // 1. 盟友施放「跃迁」：3s 后全体友方获得 5s「移形」（3 层固定次数、×2 闪避）与「行进速率」（20 层、每层 +1 行动速度点）。
        var yixingGateTrigger = TriggerJson("self", "buff-stacks", "greater-than-equal", 1, CombatTraitRules.YixingBuffId);
        var slowAllyStats = Stats(attack: 100, interval: 1.6) with { Evasion = 10, MaxManapoints = 5_000, Accuracy = 1000 };
        var casterStats = Stats(attack: 10, interval: 100) with { Evasion = 15, MaxManapoints = 5_000 };
        var enemyStats = Stats(hp: 50_000, attack: 0, interval: 100);

        var alliedBattle = CombatEventAdvanceSystem.StartAllied(
            "yueqian-team-wake", 7,
            [
                new(slowAllyStats, [new SkillSlot(zhanyu, Triggers: [yixingGateTrigger])]),
                new(casterStats, [new SkillSlot(yueqian, Triggers: [])])
            ],
            selfIndex: 0,
            [new(enemyStats), new(enemyStats)]);

        // 0s 时 player 未拥有移形，进入 1.6s 普攻等待；3s 时 ally:1 完成跃迁并通过 Buff 变更唤醒缓存判定。
        Assert.Equal(1.6, alliedBattle.Player.NextAttackAtSeconds, 8);
        CombatEventAdvanceSystem.AdvanceTo(alliedBattle, 3.0);

        var playerYixing = Assert.Single(alliedBattle.Player.Buffs, b => b.BuffId == CombatTraitRules.YixingBuffId);
        var allyYixing = Assert.Single(alliedBattle.PlayerAllies[1].Buffs, b => b.BuffId == CombatTraitRules.YixingBuffId);
        Assert.Equal(3, playerYixing.Stacks);
        Assert.Equal(3, allyYixing.Stacks);
        Assert.Equal(8.0, playerYixing.ExpiresAtSeconds, 8);
        Assert.Equal(20.0, alliedBattle.Player.EffectiveStats.Evasion, 8);
        Assert.Equal(30.0, alliedBattle.PlayerAllies[1].EffectiveStats.Evasion, 8);
        Assert.Equal(20.0, alliedBattle.Player.BuffStacks("buff.xingjin-sulv"), 8);
        Assert.Equal(20.0, alliedBattle.Player.EffectiveStats.ActionSpeedPoints, 8);
        Assert.Equal(20.0, alliedBattle.PlayerAllies[1].EffectiveStats.ActionSpeedPoints, 8);

        // 3.2s 普攻落刀决策被唤醒：player 立即起手斩玉；行进速率使 0.5s 吟唱缩短为约 0.417s，随后触发切态「踏云」打全体 2 敌，且仅消耗 1 层移形。
        var followUp = CombatEventAdvanceSystem.AdvanceTo(alliedBattle, 3.8);
        var tayunHits = followUp.Events.Where(e => e.AbilityId == "ability.zhanyu").ToArray();
        Assert.Equal(2, tayunHits.Length);
        Assert.All(tayunHits, e => Assert.Equal("踏云", e.AbilityNameOverride));
        Assert.Equal(2, alliedBattle.Player.BuffStacks(CombatTraitRules.YixingBuffId));
        Assert.Equal(20.0, alliedBattle.Player.EffectiveStats.Evasion, 8);

        // 2. 叠层刷新持续时间但保持固定 2× 闪避；普攻与治疗不消耗也不吃 2× 命中；多段伤害只消耗 1 层且 2× 命中等价于双倍面板命中。
        var healSkill = JsonDocument.Parse("""{"id":"ability.test-heal-yixing","category":"spell","effectType":"heal","healingRatio":1,"castMilliseconds":500,"cooldownMilliseconds":50000,"targetType":"self"}""").RootElement.Clone();
        var multiHitSkill = JsonDocument.Parse("""{"id":"ability.test-multihit-yixing","category":"physical","damageRatio":1,"hitCount":3,"castMilliseconds":500,"cooldownMilliseconds":50000,"targetType":"enemy"}""").RootElement.Clone();

        var dummyYixing = new CombatBuffState(CombatTraitRules.YixingBuffId, 100.0, 2, "移形", ResetOnWave: true,
            Effects: [new BuffEffect(BuffEffectChannel.EvasionPostRatio, 1.0)]);

        // 对比 A（Accuracy=50 + 移形 vs Accuracy=100 无移形）在多段打击下的命中等价性
        var withYixing = CombatEventAdvanceSystem.Start("acc-yixing", 42,
            new CombatantTemplate(Stats(attack: 100, interval: 100) with { Accuracy = 50, Evasion = 10, MaxManapoints = 500 }, [new SkillSlot(multiHitSkill, Triggers: [])]),
            [new(Stats(hp: 10_000, interval: 100) with { Evasion = 200 })]);
        withYixing.Player.SetBuff(dummyYixing);
        Assert.Equal(20.0, withYixing.Player.EffectiveStats.Evasion, 8);

        var doubledAccNoYixing = CombatEventAdvanceSystem.Start("acc-double", 42,
            new CombatantTemplate(Stats(attack: 100, interval: 100) with { Accuracy = 100, Evasion = 10, MaxManapoints = 500 }, [new SkillSlot(multiHitSkill, Triggers: [])]),
            [new(Stats(hp: 10_000, interval: 100) with { Evasion = 200 })]);

        var yixingHits = CombatEventAdvanceSystem.AdvanceTo(withYixing, 0.6).Events;
        var baselineHits = CombatEventAdvanceSystem.AdvanceTo(doubledAccNoYixing, 0.6).Events;
        Assert.Equal(3, yixingHits.Count);
        Assert.Equal(baselineHits.Select(e => e.Hit), yixingHits.Select(e => e.Hit));
        // 3 段全部命中/结算后，移形 2 层只消耗 1 层 -> 剩余 1 层
        Assert.Equal(1, Assert.Single(withYixing.Player.Buffs, b => b.BuffId == CombatTraitRules.YixingBuffId).Stacks);

        // 普攻与治疗不消耗移形
        var healAndBasic = CombatEventAdvanceSystem.Start("heal-basic-no-consume", 9,
            new CombatantTemplate(Stats(attack: 50, interval: 1.0) with { SpellAttack = 50, MaxManapoints = 500 }, [new SkillSlot(healSkill, Triggers: [])]),
            [new(Stats(hp: 50_000, interval: 100))]);
        healAndBasic.Player.Hitpoints = 500;
        healAndBasic.Player.SetBuff(dummyYixing);
        var mixedEvents = CombatEventAdvanceSystem.AdvanceTo(healAndBasic, 2.0).Events;
        Assert.Contains(mixedEvents, e => e.AbilityId == "ability.test-heal-yixing");
        Assert.Contains(mixedEvents, e => e.AbilityId is null);
        Assert.Equal(2, Assert.Single(healAndBasic.Player.Buffs, b => b.BuffId == CombatTraitRules.YixingBuffId).Stacks);

        // 再用跃迁叠层并验证持续时间刷新且仍为 2× 闪避
        var refreshBattle = CombatEventAdvanceSystem.Start("yueqian-refresh", 11,
            new CombatantTemplate(Stats(interval: 100) with { Evasion = 10, MaxManapoints = 5_000 }, [new SkillSlot(yueqian, Triggers: [])]),
            [new(Stats(hp: 10_000, interval: 100))]);
        refreshBattle.Player.SetBuff(new CombatBuffState(CombatTraitRules.YixingBuffId, 4.0, 1, "移形", ResetOnWave: true,
            Effects: [new BuffEffect(BuffEffectChannel.EvasionPostRatio, 1.0)]));
        CombatEventAdvanceSystem.AdvanceTo(refreshBattle, 3.1);
        var refreshed = Assert.Single(refreshBattle.Player.Buffs, b => b.BuffId == CombatTraitRules.YixingBuffId);
        Assert.Equal(4, refreshed.Stacks);
        Assert.Equal(8.0, refreshed.ExpiresAtSeconds, 8);
        Assert.Equal(20.0, refreshBattle.Player.EffectiveStats.Evasion, 8);
        Assert.Equal(20.0, refreshBattle.Player.BuffStacks("buff.xingjin-sulv"), 8);
        Assert.Equal(20.0, refreshBattle.Player.EffectiveStats.ActionSpeedPoints, 8);

        // 3. 行进速率采用通用技能成长：最终总层数向上取整，每层效果值恒为 1 点；移形作为固定次数豁免成长。
        foreach (var (level, expectedSpeedStacks) in new[] { (1, 20.0), (2, 21.0), (3, 21.0), (4, 22.0), (5, 22.0) })
        {
            var growthBattle = CombatEventAdvanceSystem.Start($"yueqian-growth-{level}", 11,
                new CombatantTemplate(casterStats, [new SkillSlot(yueqian, Level: level, Triggers: [])]),
                [new(enemyStats)]);
            CombatEventAdvanceSystem.AdvanceTo(growthBattle, 3.1);
            Assert.Equal(3.0, growthBattle.Player.BuffStacks(CombatTraitRules.YixingBuffId), 8);
            Assert.Equal(expectedSpeedStacks, growthBattle.Player.BuffStacks("buff.xingjin-sulv"), 8);
            Assert.Equal(expectedSpeedStacks, growthBattle.Player.EffectiveStats.ActionSpeedPoints, 8);
        }

        // 技能增幅作为同一通用乘区进入总层数：Lv1 +50% 时 ceil(20 × 1.5) = 30，移形仍为 3 层。
        var skillBonusBattle = CombatEventAdvanceSystem.Start("yueqian-skill-bonus", 11,
            new CombatantTemplate(casterStats with { SkillBonusPoints = 50 }, [new SkillSlot(yueqian, Level: 1, Triggers: [])]),
            [new(enemyStats)]);
        CombatEventAdvanceSystem.AdvanceTo(skillBonusBattle, 3.1);
        Assert.Equal(3.0, skillBonusBattle.Player.BuffStacks(CombatTraitRules.YixingBuffId), 8);
        Assert.Equal(30.0, skillBonusBattle.Player.BuffStacks("buff.xingjin-sulv"), 8);
        Assert.Equal(30.0, skillBonusBattle.Player.EffectiveStats.ActionSpeedPoints, 8);
    }

    [Fact]
    public void Zhanyu_MorphsIntoTayunAoEUnderYixingAndPreservesAbilityIdWithNameOverride()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var zhanyu = catalog.Abilities["ability.zhanyu"];
        var stats = Stats(attack: 100, interval: 100) with { Accuracy = 1_000_000, MaxManapoints = 5_000 };
        var e1 = new CombatantTemplate(Stats(hp: 5_000, interval: 100));
        var e2 = new CombatantTemplate(Stats(hp: 5_000, interval: 100));

        // 无移形：单攻主目标，AbilityNameOverride 为空
        var plain = CombatEventAdvanceSystem.Start("zhanyu-plain", 5,
            new CombatantTemplate(stats, [new SkillSlot(zhanyu, Triggers: [])]), [e1, e2]);
        var plainEvents = CombatEventAdvanceSystem.AdvanceTo(plain, 0.6).Events;
        var plainHit = Assert.Single(plainEvents);
        Assert.Equal("ability.zhanyu", plainHit.AbilityId);
        Assert.Null(plainHit.AbilityNameOverride);
        Assert.Equal(CombatDamageKind.Physical, plainHit.DamageKind);
        Assert.Equal("metal", JsonRead.Text(zhanyu, "element"));

        // 有移形：切态「踏云」群攻全体存活敌人，消耗 1 层，保留 AbilityId 且携带 AbilityNameOverride
        var morphed = CombatEventAdvanceSystem.Start("zhanyu-tayun", 5,
            new CombatantTemplate(stats, [new SkillSlot(zhanyu, Triggers: [])]), [e1, e2]);
        morphed.Player.SetBuff(new CombatBuffState(CombatTraitRules.YixingBuffId, 10.0, 2, "移形", ResetOnWave: true,
            Effects: [new BuffEffect(BuffEffectChannel.EvasionPostRatio, 1.0)]));
        var morphEvents = CombatEventAdvanceSystem.AdvanceTo(morphed, 0.6).Events;
        Assert.Equal(2, morphEvents.Count);
        Assert.Equal(["enemy:0", "enemy:1"], morphEvents.Select(e => e.TargetId).OrderBy(x => x).ToArray());
        Assert.All(morphEvents, e =>
        {
            Assert.Equal("ability.zhanyu", e.AbilityId);
            Assert.Equal("踏云", e.AbilityNameOverride);
            Assert.Equal(CombatResistanceTestMath.Damage(200, 0), e.Damage, 8);
        });
        Assert.Equal(1, Assert.Single(morphed.Player.Buffs, b => b.BuffId == CombatTraitRules.YixingBuffId).Stacks);

        // 斗法路径同样保留 AbilityId 与 AbilityNameOverride = "踏云"
        var duelInit = new DuelCombatant(PlayerId.New(), "甲", 100, stats, [new SkillSlot(zhanyu, Triggers: [])], [], []);
        var duelDef = new DuelCombatant(PlayerId.New(), "乙", 100, Stats(hp: 5_000, interval: 100),
            [new SkillSlot(catalog.Abilities["ability.yueqian"], Triggers: [])], [], []);
        // 让发起方开战通过跃迁或自带移形验证切态透传（此处直接用 DuelCombatant 携带跃迁 + 斩玉）
        var duelWithYueqian = duelInit with
        {
            Skills =
            [
                new SkillSlot(catalog.Abilities["ability.yueqian"],
                    Triggers: [TriggerJson("self", "buff-stacks", "equal", 0, CombatTraitRules.YixingBuffId)]),
                new SkillSlot(zhanyu, Triggers: [])
            ]
        };
        var duelScript = DuelScriptEngine.Resolve(duelWithYueqian, duelDef, 3, new DuelSettings(MaxDuelSeconds: 10));
        var duelTayun = duelScript.Events.FirstOrDefault(e => e.AttackerIsInitiator && e.AbilityNameOverride == "踏云");
        Assert.NotNull(duelTayun);
        Assert.Equal("ability.zhanyu", duelTayun!.AbilityId);
    }

    [Fact]
    public void Jianyuxin_RandomizesPrimaryTargetIgnoringThreatOnlyWhileHavingYixing()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var zhanyu = catalog.Abilities["ability.zhanyu"];
        var singleSpell = JsonDocument.Parse("""{"id":"ability.test-single","category":"physical","damageRatio":1,"castMilliseconds":500,"cooldownMilliseconds":50000,"targetType":"enemy"}""").RootElement.Clone();
        var aoeWithXuyi = catalog.Abilities["ability.huoyan-fengbao"];

        CombatEncounterState SetupMultiThreat(long seed, bool withYixing, JsonElement skill, bool equipXuyi = false)
        {
            var traits = equipXuyi
                ? new[] { CombatTraitRules.JianyuxinTraitId, CombatTraitRules.XuyiTraitId }
                : new[] { CombatTraitRules.JianyuxinTraitId };
            var playerStats = Stats(hp: 100, attack: 100, interval: 100) with
            {
                SpellAttack = 100,
                Accuracy = 1_000_000,
                MaxManapoints = 5_000,
                Traits = traits
            };
            var enemyTemplate = new CombatantTemplate(Stats(hp: 10_000, interval: 100));
            var battle = CombatEventAdvanceSystem.Start("jianyuxin", seed,
                new CombatantTemplate(playerStats, [new SkillSlot(skill, Triggers: [])]),
                [enemyTemplate, enemyTemplate, enemyTemplate]);
            battle.Enemies[0].Threat = 0;
            battle.Enemies[1].Threat = 1_000_000;
            battle.Enemies[2].Threat = 0;
            if (withYixing)
            {
                battle.Player.SetBuff(new CombatBuffState(CombatTraitRules.YixingBuffId, 10.0, 2, "移形", ResetOnWave: true,
                    Effects: [new BuffEffect(BuffEffectChannel.EvasionPostRatio, 1.0)]));
            }
            if (equipXuyi)
            {
                battle.Player.SetBuff(new CombatBuffState(CombatTraitRules.XuyiBuffId, double.MaxValue, 200, ResetOnWave: true));
            }
            return battle;
        }

        // 无移形时，单体技能跨多颗种子全部锁定高威胁 enemy:1
        for (long seed = 1; seed <= 15; seed++)
        {
            var noYixing = SetupMultiThreat(seed, withYixing: false, singleSpell);
            var hit = Assert.Single(CombatEventAdvanceSystem.AdvanceTo(noYixing, 0.6).Events);
            Assert.Equal("enemy:1", hit.TargetId);
        }

        // 有移形时，单体技能无视仇恨且跳过外层预选 target，跨多种子覆盖非 enemy:1
        var singleTargets = new HashSet<string>();
        for (long seed = 1; seed <= 25; seed++)
        {
            var withYixing = SetupMultiThreat(seed, withYixing: true, singleSpell);
            var hit = Assert.Single(CombatEventAdvanceSystem.AdvanceTo(withYixing, 0.6).Events);
            singleTargets.Add(hit.TargetId);
        }
        Assert.Contains("enemy:0", singleTargets);
        Assert.Contains("enemy:2", singleTargets);

        // 群体技能（如火焰风暴 / 踏云）主目标同样无视仇恨随机，且联动蓄意对随机主目标打出真实伤害
        var xuyiTrueTargets = new HashSet<string>();
        for (long seed = 1; seed <= 25; seed++)
        {
            var aoeNoYixing = SetupMultiThreat(seed, withYixing: false, aoeWithXuyi, equipXuyi: true);
            var noYixingTrue = CombatEventAdvanceSystem.AdvanceTo(aoeNoYixing, 3.1).Events
                .Single(e => e.AbilityId == CombatTraitRules.XuyiTraitId && e.DamageKind == CombatDamageKind.True);
            Assert.Equal("enemy:1", noYixingTrue.TargetId);

            var aoeWithYixing = SetupMultiThreat(seed, withYixing: true, aoeWithXuyi, equipXuyi: true);
            var withYixingTrue = CombatEventAdvanceSystem.AdvanceTo(aoeWithYixing, 3.1).Events
                .Single(e => e.AbilityId == CombatTraitRules.XuyiTraitId && e.DamageKind == CombatDamageKind.True);
            xuyiTrueTargets.Add(withYixingTrue.TargetId);
        }
        Assert.Contains("enemy:0", xuyiTrueTargets);
        Assert.Contains("enemy:2", xuyiTrueTargets);
        Assert.Equal("ability.zhanyu", JsonRead.Text(zhanyu, "id"));
    }

    [Fact]
    public async Task HuoyanFengbao_AppliesRanhunStacksInSharedPoolAndMatchesEcsWorld()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var huoyan = catalog.Abilities["ability.huoyan-fengbao"];
        var yueqian = catalog.Abilities["ability.yueqian"];
        var zhanyu = catalog.Abilities["ability.zhanyu"];

        // 1. 验证层数公式：floor((AP * (1 + skillBonus/100) * 0.20 + 5) * levelGrowth + 1e-9) = floor((100 * 1.5 * 0.20 + 5) * 1.02) = 35 层，并与特质燃魂同池叠加刷新
        var stats = Stats(attack: 100, interval: 100) with
        {
            SpellAttack = 100,
            SkillBonusPoints = 50,
            Accuracy = 1_000_000,
            MaxManapoints = 5_000,
            Traits = [CombatTraitRules.RanhunTraitId]
        };
        var enemy = new CombatantTemplate(Stats(hp: 20_000, interval: 100));
        var battle = CombatEventAdvanceSystem.Start("huoyan-formula", 7,
            new CombatantTemplate(stats, [new SkillSlot(huoyan, Level: 2, Triggers: [])]),
            [enemy, enemy]);
        var castEvents = CombatEventAdvanceSystem.AdvanceTo(battle, 3.1).Events;
        Assert.Equal(2, castEvents.Count);
        foreach (var e in battle.Enemies)
        {
            // 火焰风暴 (35 层) + 特质燃魂（重击阻尼后实伤不足 200，floor(actual × 0.02) = 3 层）= 38 层，到期 3.0 + 5.0 = 8.0s
            var ranhun = Assert.Single(e.Buffs, b => b.BuffId == CombatTraitRules.RanhunBuffId);
            Assert.Equal("燃烧", ranhun.Name);
            Assert.Equal(38, ranhun.Stacks);
            Assert.Equal(8.0, ranhun.ExpiresAtSeconds, 8);
            Assert.Equal("player", ranhun.SourceUnitId);
        }
        // 推进到 4.0s 验证 38 层燃魂每秒火法 DoT 正常生效（含重击阻尼抗性减伤）
        var tickResult = CombatEventAdvanceSystem.AdvanceTo(battle, 4.1);
        var dots = tickResult.Events.Where(e => e.AbilityId == CombatTraitRules.RanhunTraitId).ToArray();
        Assert.Equal(2, dots.Length);
        Assert.All(dots, d => Assert.Equal(CombatResistanceTestMath.Damage(38, 0), d.Damage, 8));

        // 2. 隔离 ECS 宿主与显式 YuoFiberManager ECS World 在「跃迁 + 斩玉(踏云) + 火焰风暴 + 剑与心」复杂战斗下的逐帧一致性
        CombatEncounterState CreateParityEncounter() => CombatEventAdvanceSystem.Start("yixing-ecs-parity", 19,
            new CombatantTemplate(
                Stats(hp: 5000, attack: 120, interval: 100) with
                {
                    SpellAttack = 120,
                    Accuracy = 1000,
                    Evasion = 20,
                    MaxManapoints = 5_000,
                    Traits = [CombatTraitRules.JianyuxinTraitId, CombatTraitRules.RanhunTraitId]
                },
                [
                    new SkillSlot(yueqian, Triggers: [TriggerJson("self", "buff-stacks", "equal", 0, CombatTraitRules.YixingBuffId)]),
                    new SkillSlot(zhanyu, Triggers: []),
                    new SkillSlot(huoyan, Triggers: [])
                ]),
            [new(Stats(hp: 20_000, interval: 2.0)), new(Stats(hp: 20_000, interval: 2.0))]);

        var isolated = CreateParityEncounter();
        var ecs = CreateParityEncounter();
        var expected = CombatEventAdvanceSystem.AdvanceTo(isolated, 12.0);
        var actual = await AdvanceHosted(ecs, 12.0);
        Assert.Null(isolated.TriggerSink);
        Assert.False(isolated.HasAnyAttachedEntity);
        Assert.Equal(expected.Events, actual.Events);
        Assert.Contains(expected.Events, e => e.AbilityId == "ability.zhanyu" && e.AbilityNameOverride == "踏云");
        Assert.Contains(expected.Events, e => e.AbilityId == "ability.huoyan-fengbao");
        Assert.Equal(
            JsonSerializer.Serialize(isolated.Enemies.Select(CombatEncounterState.Snapshot)),
            JsonSerializer.Serialize(ecs.Enemies.Select(CombatEncounterState.Snapshot)));
    }

    [Fact]
    public void Huoshen_ConvertsElementToFireWithoutChangingKindScalesLevelAndTriggersRanhun()
    {
        // 1. 等级缩放：10 点火属性增伤每级 +5%（Lv1=10, Lv2=10.5, Lv3=11）
        foreach (var (level, expectedBonus) in new[] { (1, 10.0), (2, 10.5), (3, 11.0) })
        {
            var ratios = new Dictionary<string, double>(StringComparer.Ordinal);
            var points = new Dictionary<string, double>(StringComparer.Ordinal);
            CombatTraitRules.AccumulateModifiers(
                [CombatTraitRules.HuoshenTraitId],
                new Dictionary<string, int>(StringComparer.Ordinal) { [CombatTraitRules.HuoshenTraitId] = level },
                ratios,
                points);
            Assert.Empty(ratios);
            Assert.Equal(expectedBonus, points["fireDamageBonusPoints"], 8);
        }

        // 2. 普通攻击保留 Physical 大类（照常吃物抗/物理甲），但元素转为 Fire（吃火伤加成与敌方火减伤，并触发燃魂）
        var huoshenBasicStats = Stats(hp: 5000, attack: 100, interval: 1.0) with
        {
            Accuracy = 1_000_000,
            FireDamageBonusPoints = 10,
            Traits = [CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId]
        };
        var armoredAndFireReducedEnemy = CombatantStats.Create(10_000, 10, 100, 100) with
        {
            MagicResistance = 0,
            FireDamageReductionPoints = 100
        };
        var basicBattle = CombatEventAdvanceSystem.Start("huoshen-basic", 1,
            new CombatantTemplate(huoshenBasicStats),
            [new CombatantTemplate(armoredAndFireReducedEnemy)]);
        var basicHit = Assert.Single(CombatEventAdvanceSystem.AdvanceTo(basicBattle, 1.1).Events);
        // 物理 100 经 100 物甲重击阻尼减伤，转火后 ×(1+0.10) ÷(1+1.00)；燃魂向下取整 >= 1 层
        var expectedBasic = CombatResistanceTestMath.Damage(100, 100) * 1.1 / 2.0;
        Assert.Equal(CombatDamageKind.Physical, basicHit.DamageKind);
        Assert.Equal(expectedBasic, basicHit.Damage, 8);
        Assert.Equal(1, basicBattle.Enemies[0].BuffStacks(CombatTraitRules.RanhunBuffId));

        // 3. 木系法术「掌心雷」保留 Spell 大类（吃法抗），但元素由木转为火，触发燃魂而无火神时不触发
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var palmLightning = catalog.Abilities["ability.palm-lightning"];
        var spellEnemy = CombatantStats.Create(10_000, 10, 0, 100) with
        {
            MagicResistance = 100,
            FireDamageReductionPoints = 0
        };
        var casterBase = Stats(hp: 5000, attack: 10, interval: 100) with
        {
            SpellAttack = 100,
            Accuracy = 1_000_000,
            MaxManapoints = 500,
            FireDamageBonusPoints = 10,
            Traits = [CombatTraitRules.RanhunTraitId]
        };
        var noHuoshenSpell = CombatEventAdvanceSystem.Start("no-huoshen-spell", 2,
            new CombatantTemplate(casterBase, [new SkillSlot(palmLightning, Triggers: [])]),
            [new CombatantTemplate(spellEnemy)]);
        var noHuoshenSpellHit = Assert.Single(CombatEventAdvanceSystem.AdvanceTo(noHuoshenSpell, 2.1).Events);
        // 掌心雷 raw = 100*0.7 + 40 = 110，法抗 100 -> 重击阻尼减伤；木系不触发燃魂也不吃火增伤
        var expectedWoodSpell = CombatResistanceTestMath.Damage(110, 100);
        Assert.Equal(CombatDamageKind.Spell, noHuoshenSpellHit.DamageKind);
        Assert.Equal(expectedWoodSpell, noHuoshenSpellHit.Damage, 8);
        Assert.Equal(0, noHuoshenSpell.Enemies[0].BuffStacks(CombatTraitRules.RanhunBuffId));

        var withHuoshenSpell = CombatEventAdvanceSystem.Start("with-huoshen-spell", 2,
            new CombatantTemplate(casterBase with { Traits = [CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId] },
                [new SkillSlot(palmLightning, Triggers: [])]),
            [new CombatantTemplate(spellEnemy)]);
        var withHuoshenSpellHit = Assert.Single(CombatEventAdvanceSystem.AdvanceTo(withHuoshenSpell, 2.1).Events);
        // 掌心雷 110 经法抗 100 后再吃 +10% 火伤，且触发 1 层燃魂
        Assert.Equal(CombatDamageKind.Spell, withHuoshenSpellHit.DamageKind);
        Assert.Equal(expectedWoodSpell * 1.1, withHuoshenSpellHit.Damage, 8);
        Assert.Equal(1, withHuoshenSpell.Enemies[0].BuffStacks(CombatTraitRules.RanhunBuffId));

        // 4. 阵盘反击（天雷原木法、血煞原无属性物理）均转火、吃火增伤并联动燃魂
        var diskEncounter = CombatEncounterState.Create("huoshen-disks", 17,
            new CombatantTemplate(Stats(hp: 2000, attack: 50, interval: 100) with
            {
                SpellAttack = 100,
                MaxManapoints = 200,
                FireDamageBonusPoints = 10,
                Traits = [CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId]
            }),
            [new CombatantTemplate(CombatantStats.Create(10_000, 10, 0, 100) with { MagicResistance = 0 })]);
        diskEncounter.Player.Manapoints = 200;
        diskEncounter.Player.AddBuff(new CombatBuffState("formation.tianlei", 300, 1));
        diskEncounter.Player.AddBuff(new CombatBuffState("formation.xuesha", 300, 1));
        var diskEvents = new List<CombatEvent>();
        for (var count = 0; count < 40; count++)
        {
            diskEncounter.Player.LastTianleiTriggerAtSeconds = -1;
            diskEncounter.Player.LastXueshaTriggerAtSeconds = -1;
            var hitCtx = new CombatHitContext
            {
                Encounter = diskEncounter,
                Attacker = diskEncounter.Player,
                Target = diskEncounter.Enemies[0],
                AttackStats = diskEncounter.Player.EffectiveStats,
                Side = 0,
                Count = count,
                AtSeconds = count + 1.0,
                Hit = true,
                Damage = 10,
                RawDamage = 10
            };
            CombatTriggerMath.FormationReactiveStrike(hitCtx);
            if (hitCtx.DerivedEvents is { Count: > 0 })
                diskEvents.AddRange(hitCtx.DerivedEvents);
            if (diskEvents.Any(e => e.AbilityId == "item.tianlei-formation-disk")
                && diskEvents.Any(e => e.AbilityId == "item.xuesha-formation-disk"))
                break;
        }
        var tianleiHit = diskEvents.First(e => e.AbilityId == "item.tianlei-formation-disk");
        var xueshaHit = diskEvents.First(e => e.AbilityId == "item.xuesha-formation-disk");
        // 天雷/血煞：先走重击阻尼减伤，再吃 +10% 火伤
        Assert.Equal(CombatDamageKind.Spell, tianleiHit.DamageKind);
        Assert.Equal(CombatResistanceTestMath.Damage(60, 0) * 1.1, tianleiHit.Damage, 8);
        Assert.Equal(CombatDamageKind.Physical, xueshaHit.DamageKind);
        Assert.Equal(CombatResistanceTestMath.Damage(200, 0) * 1.1, xueshaHit.Damage, 8);
        Assert.True(diskEncounter.Enemies[0].BuffStacks(CombatTraitRules.RanhunBuffId) > 0);

        // 5. 蓄意爆发：主目标真实伤害跳过火增减伤（固定 200），副目标物理溅射转为火系物理并受火增减伤（重击阻尼减伤后 ×1.1 / 2.0）
        var xuyiEnemy = CombatantStats.Create(10_000, 10, 0, 100) with
        {
            MagicResistance = 0,
            FireDamageReductionPoints = 100
        };
        var xuyiBattle = CombatEventAdvanceSystem.Start("huoshen-xuyi", 3,
            new CombatantTemplate(Stats(hp: 100, attack: 10, interval: 0.5) with
            {
                Accuracy = 1_000_000,
                FireDamageBonusPoints = 10,
                Traits = [CombatTraitRules.HuoshenTraitId, CombatTraitRules.XuyiTraitId]
            }),
            [new CombatantTemplate(xuyiEnemy), new CombatantTemplate(xuyiEnemy)]);
        xuyiBattle.Player.SetBuff(new CombatBuffState(CombatTraitRules.XuyiBuffId, double.MaxValue, 200, ResetOnWave: true));
        var xuyiEvents = CombatEventAdvanceSystem.AdvanceTo(xuyiBattle, 0.6).Events
            .Where(e => e.AbilityId == CombatTraitRules.XuyiTraitId)
            .ToArray();
        var primaryBurst = Assert.Single(xuyiEvents, e => e.DamageKind == CombatDamageKind.True);
        var splashBurst = Assert.Single(xuyiEvents, e => e.DamageKind == CombatDamageKind.Physical);
        Assert.Equal("enemy:0", primaryBurst.TargetId);
        Assert.Equal(200.0, primaryBurst.Damage, 8);
        Assert.Equal("enemy:1", splashBurst.TargetId);
        Assert.Equal(CombatResistanceTestMath.Damage(200, 0) * 1.1 / 2.0, splashBurst.Damage, 8);
    }

    /// <summary>
    /// 单人战斗中进行中切换特质时，雷击符打击的火神转火判定必须沿用入战定格特质，
    /// 与燃魂落账读 liveBattle.Player.Stats.Traits 保持同一口径。
    /// </summary>
    [Fact]
    public void SinglePlayerTalisman_UsesFrozenCombatTraitsWhenPlayerSwapsTraitsMidBattle()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var at = new DateTimeOffset(2026, 11, 27, 0, 0, 0, TimeSpan.Zero);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "符修", at, catalog.Fingerprint);
        player.Progression.RealmLevel = 30;
        player.Progression.UnlockedTraits[CombatTraitRules.HuoshenTraitId] = new(CombatTraitRules.HuoshenTraitId, 1, 0);
        player.Progression.UnlockedTraits[CombatTraitRules.RanhunTraitId] = new(CombatTraitRules.RanhunTraitId, 1, 0);
        // 入战时只带燃魂，不带火神
        player.Progression.SetTraits([CombatTraitRules.RanhunTraitId]);
        var statsBefore = PlayerAttributeResolver.Resolve(player, catalog);
        player.Resources.MaxHitpoints = statsBefore.MaxHitpoints;
        player.Resources.Hitpoints = statsBefore.MaxHitpoints;
        player.Resources.MaxManapoints = statsBefore.MaxManapoints;
        player.Resources.Manapoints = statsBefore.MaxManapoints;

        var monsterId = catalog.CombatMonsters.Keys.First();
        var battle = CombatEventAdvanceSystem.Start("talisman-frozen-traits", 5,
            new CombatantTemplate(statsBefore.ToCombatant(player.Progression.CombatExperience)),
            [new CombatantTemplate(Stats(hp: 20_000, interval: 100), DefinitionId: monsterId)]);
        battle.Enemies[0].DefinitionId = monsterId;
        var action = player.EnqueuePriority(new ActionIntent(new ActionId("combat.hunt-qi-beast"), 1), at, catalog.Actions);
        action.Expedition = new CombatExpeditionState(
            "talisman-frozen-traits", CombatExpeditionPhase.Combat, 0, 0, 5, 0,
            battle.Player.Hitpoints, battle.Player.Manapoints, battle.Player.NextAttackAtSeconds,
            battle.Player.AttackCount, battle.Player.Threat, CombatOutcome.Running, 1,
            [new ExpeditionEnemyState(monsterId, CombatEncounterState.Snapshot(battle.Enemies[0]))])
        {
            PlayerState = CombatEncounterState.Snapshot(battle.Player)
        };
        player.Settings.AutoUseSlots.Add(new AutoUseSlotState(
            Domain.GameData.AutoUseBar.Combat, 0, "item.leiji-talisman", 1, true, Group: AutoUseSlotState.SlotGroupGeneral));

        // 战中临时换上火神：按入战定格规则，本场雷击符仍应保持原木属性，不应被新装的火神转火并触发燃魂。
        player.Progression.SetTraits([CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId]);

        var wallet = new AssetWallet(player.PlayerId);
        wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(new ItemId("item.leiji-talisman")), 1, "test"));
        var events = new SimulationEngine.SimulationEventTail();
        var spent = ActionExecutionRules.ActivateInstantConsumables(
            player, catalog, wallet, at, events, liveState: battle);

        Assert.Single(spent);
        Assert.Equal(0, battle.Enemies[0].BuffStacks(CombatTraitRules.RanhunBuffId));
    }

    [Fact]
    public void WumengSkills_AllFiveMechanicsAndMonsterInvariantsBehaveAsDesigned()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var tianleiPo = catalog.Abilities["ability.tianlei-po"];
        var zhuoxin = catalog.Abilities["ability.zhuoxin"];
        var shunshan = catalog.Abilities["ability.shunshan"];
        var shanguiYao = catalog.Abilities["ability.shangui-yao"];
        var pojun = catalog.Abilities["ability.pojun"];

        // 1. 天雷破：至多命中 2 名存活敌人并施加 5s 麻痹（闪避/化解按反比例软着陆 ×(1/1.2)，行动速度 -10，且均不吃技能等级成长）
        var spellCaster = Stats(hp: 2000, attack: 10, interval: 100) with
        {
            SpellAttack = 100,
            Accuracy = 1_000_000,
            MaxManapoints = 5_000
        };
        var mabiTargetStats = Stats(hp: 10_000, interval: 100) with { Evasion = 50, ParryResolve = 50 };
        var tianleiBattle = CombatEventAdvanceSystem.Start("tianlei-po", 11,
            new CombatantTemplate(spellCaster, [new SkillSlot(tianleiPo, Level: 5, Triggers: [])]),
            [new(mabiTargetStats), new(mabiTargetStats), new(mabiTargetStats)]);
        var tianleiEvents = CombatEventAdvanceSystem.AdvanceTo(tianleiBattle, 2.1).Events;
        Assert.Equal(2, tianleiEvents.Count);
        var paralysed = tianleiBattle.Enemies.Where(e => e.BuffStacks("buff.mabi") > 0).ToArray();
        Assert.Equal(2, paralysed.Length);
        foreach (var e in paralysed)
        {
            Assert.Equal(50.0 / 1.2, e.EffectiveStats.Evasion, 12);
            Assert.Equal(50.0 / 1.2, e.EffectiveStats.ParryResolve, 12);
            Assert.Equal(-10.0, e.EffectiveStats.ActionSpeedPoints, 12);
        }

        // 2. 灼心：零直伤命中检定，即使身上携带固定加伤/物攻 Buff 也绝不打出直伤，仅叠加 50% AP + 10 层燃烧
        var zhuoxinCaster = spellCaster with { FixedSpellDamageBonus = 999, FixedDamageBonus = 999 };
        var zhuoxinBattle = CombatEventAdvanceSystem.Start("zhuoxin", 12,
            new CombatantTemplate(zhuoxinCaster, [new SkillSlot(zhuoxin, Level: 1, Triggers: [])]),
            [new(Stats(hp: 10_000, interval: 100))]);
        zhuoxinBattle.Player.AddBuff(new CombatBuffState("buff.atk", 30, 10, "加攻",
            Effects: [new(BuffEffectChannel.AttackPower, 50)]));
        var zhuoxinHit = Assert.Single(CombatEventAdvanceSystem.AdvanceTo(zhuoxinBattle, 2.1).Events);
        Assert.True(zhuoxinHit.Hit);
        Assert.Equal(0.0, zhuoxinHit.Damage, 12);
        Assert.Equal(10_000.0, zhuoxinBattle.Enemies[0].Hitpoints, 12);
        Assert.Equal(60.0, zhuoxinBattle.Enemies[0].BuffStacks(CombatTraitRules.RanhunBuffId), 12);

        // 3. 瞬闪：起手无移形时打完赋 1 层移形；若起手有移形且击杀目标，消耗移形、立即重置 CD 且不再赋移形，连续出手绝不连环重置
        var swordCaster = Stats(hp: 2000, attack: 100, interval: 100) with
        {
            Accuracy = 1_000_000,
            MaxManapoints = 5_000
        };
        var fragileEnemy = Stats(hp: 150, interval: 100);
        // 3a. 无移形开局打死首怪 -> 赋 1 层移形且进入 24s CD
        var shunshanNoYixing = CombatEventAdvanceSystem.Start("shunshan-no-yixing", 13,
            new CombatantTemplate(swordCaster, [new SkillSlot(shunshan, Level: 1, Triggers: [])]),
            [new(fragileEnemy), new(fragileEnemy)]);
        shunshanNoYixing.Enemies[0].Threat = 1000;
        CombatEventAdvanceSystem.AdvanceTo(shunshanNoYixing, 0.6);
        Assert.Equal(1, shunshanNoYixing.Enemies.Count(e => !e.IsAlive));
        Assert.Equal(1.0, shunshanNoYixing.Player.BuffStacks(CombatTraitRules.YixingBuffId), 12);
        Assert.True(shunshanNoYixing.Player.SkillCooldownUntil![0] > 20.0);

        // 3b. 有移形开局连斩两怪：第一击（0.5s）有移形击杀脆皮怪 -> 移形消耗归 0、CD 重置立刻接第二发吟唱；
        //     第二击（1.0s）已无先导移形，击杀第二只脆皮怪后进入 24s 正常冷却并重新获得 1 层移形（彻底防连刷）。
        var shunshanWithYixing = CombatEventAdvanceSystem.Start("shunshan-reset", 14,
            new CombatantTemplate(swordCaster, [new SkillSlot(shunshan, Level: 1, Triggers: [])]),
            [new(fragileEnemy), new(fragileEnemy), new(Stats(hp: 10_000, interval: 100))]);
        shunshanWithYixing.Enemies[0].Threat = 1000;
        shunshanWithYixing.Enemies[1].Threat = 1000;
        shunshanWithYixing.Enemies[2].Threat = 0;
        shunshanWithYixing.Player.AddBuff(new CombatBuffState(CombatTraitRules.YixingBuffId, 5.0, 1, "移形",
            ResetOnWave: true, Effects: [new(BuffEffectChannel.EvasionPostRatio, 1.0)]));
        CombatEventAdvanceSystem.AdvanceTo(shunshanWithYixing, 0.6);
        Assert.Equal(1, shunshanWithYixing.Enemies.Count(e => !e.IsAlive));
        Assert.Equal(0.0, shunshanWithYixing.Player.BuffStacks(CombatTraitRules.YixingBuffId), 12);
        Assert.Equal(0, shunshanWithYixing.Player.PendingSkillIndex);

        CombatEventAdvanceSystem.AdvanceTo(shunshanWithYixing, 1.1);
        Assert.Equal(2, shunshanWithYixing.Enemies.Count(e => !e.IsAlive));
        Assert.Equal(1.0, shunshanWithYixing.Player.BuffStacks(CombatTraitRules.YixingBuffId), 12);
        Assert.True(shunshanWithYixing.Player.SkillCooldownUntil![0] > 20.0);

        // 4. 山鬼谣：为全体存活友方施加 floor(5 + AP * 0.12) 层甘露（AP=100 -> 17 层）
        var allyTemplate = new CombatantTemplate(spellCaster with { MaxHitpoints = 2000 });
        var shanguiBattle = CombatEventAdvanceSystem.StartAllied("shangui-yao", 15,
            [new CombatantTemplate(spellCaster, [new SkillSlot(shanguiYao, Level: 1, Triggers: [])]), allyTemplate],
            selfIndex: 0,
            [new(Stats(hp: 10_000, interval: 100))]);
        shanguiBattle.PlayerAllies[1].Hitpoints = 1000;
        CombatEventAdvanceSystem.AdvanceTo(shanguiBattle, 3.1);
        Assert.All(shanguiBattle.PlayerAllies, ally => Assert.Equal(17.0, ally.BuffStacks("buff.ganlu"), 12));

        // 5. 破军：1.5s 吟唱落地，赋予 1 层移形与 5 层势不可挡（100 免伤即 50%），并在 2/3/4/5/6s 整秒每秒掉 1 层
        var pojunBattle = CombatEventAdvanceSystem.Start("pojun-decay", 16,
            new CombatantTemplate(swordCaster, [new SkillSlot(pojun, Level: 10, Triggers: [])]),
            [new(Stats(hp: 10_000, interval: 100)), new(Stats(hp: 10_000, interval: 100))]);
        CombatEventAdvanceSystem.AdvanceTo(pojunBattle, 1.6);
        Assert.Equal(1.0, pojunBattle.Player.BuffStacks(CombatTraitRules.YixingBuffId), 12);
        Assert.Equal(5.0, pojunBattle.Player.BuffStacks("buff.shibukedang"), 12);
        Assert.Equal(100.0, pojunBattle.Player.BuffTotal(BuffEffectChannel.DamageAbsorptionPoints), 12);

        CombatEventAdvanceSystem.AdvanceTo(pojunBattle, 2.1);
        Assert.Equal(4.0, pojunBattle.Player.BuffStacks("buff.shibukedang"), 12);
        CombatEventAdvanceSystem.AdvanceTo(pojunBattle, 3.1);
        Assert.Equal(3.0, pojunBattle.Player.BuffStacks("buff.shibukedang"), 12);
        CombatEventAdvanceSystem.AdvanceTo(pojunBattle, 5.1);
        Assert.Equal(1.0, pojunBattle.Player.BuffStacks("buff.shibukedang"), 12);
        CombatEventAdvanceSystem.AdvanceTo(pojunBattle, 6.1);
        Assert.Equal(0.0, pojunBattle.Player.BuffStacks("buff.shibukedang"), 12);

        // 6. 雾梦泽地图与怪物硬约束门禁
        Assert.Contains(catalog.Maps, m => JsonRead.Text(m, "id") == "map.wumeng-marsh");
        Assert.True(catalog.Actions.TryGet(new ActionId("combat.sweep-wumeng-marsh"), out _));
        Assert.True(catalog.Items.ContainsKey(new ItemId("item.dragon-pearl")));
        Assert.Equal(4, JsonRead.Integer(catalog.RawItems["item.dragon-pearl"], "tier"));
        foreach (var enemy in catalog.CombatMonsters.Values.Where(m => m.Rank == Domain.GameData.CombatMonsterRank.Minion))
        {
            Assert.DoesNotContain(enemy.Skills, s => JsonRead.Text(s.Ability, "id") == "ability.zhanyu");
        }
        var boss = catalog.CombatMonsters["enemy.mist-sword-wraith"];
        Assert.Equal(Domain.GameData.CombatMonsterRank.Boss, boss.Rank);
        Assert.Equal(30, boss.Level);
        Assert.Equal(3, catalog.BaseAttributes!.TierAt(boss.Level));
        Assert.Equal(CombatDamageKind.Physical, boss.Stats.DamageKind);
        Assert.DoesNotContain(boss.Skills, s => JsonRead.Text(s.Ability, "id") == "ability.yueqian");
        Assert.DoesNotContain(boss.DropTable, d => d.ItemId.Value is "item.tome.yueqian" or "item.fragment.yueqian");
        Assert.Contains(boss.DropTable, d => d.ItemId.Value == "item.dragon-pearl");
    }

    [Fact]
    public void DirectDamageTalismans_UsePureAccuracyEvasionContest_WhileFormationsAndDebuffTalismansRemainGuaranteed()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();

        // 1. RollTalismanHit：0 闪避必中；高闪避可闪避；不受破招/化解影响；受战斗经验对抗修正影响
        var lowAccStats = Stats(hp: 2000, interval: 100) with
        {
            Accuracy = 50,
            BreakPower = 0,
            CombatExperience = 100
        };
        var midEvaStats = Stats(hp: 2000, interval: 100) with
        {
            Evasion = 150,
            ParryResolve = 0,
            CombatExperience = 100
        };
        var probeBattle1 = CombatEventAdvanceSystem.Start("probe-1", 1,
            new CombatantTemplate(lowAccStats),
            [new CombatantTemplate(Stats(hp: 2000, interval: 100) with { Evasion = 0 }), new CombatantTemplate(midEvaStats)]);
        var probeBattle2 = CombatEventAdvanceSystem.Start("probe-2", 1,
            new CombatantTemplate(lowAccStats with { BreakPower = 100_000 }),
            [new CombatantTemplate(midEvaStats with { ParryResolve = 100_000 })]);
        var probeBattle3 = CombatEventAdvanceSystem.Start("probe-3", 1,
            new CombatantTemplate(lowAccStats with { CombatExperience = 1000 }),
            [new CombatantTemplate(midEvaStats)]);

        var lowAccCaster = probeBattle1.Player;
        var zeroEvaTarget = probeBattle1.Enemies[0];
        var midEvaTarget = probeBattle1.Enemies[1];
        var highBreakCaster = probeBattle2.Player;
        var highParryTarget = probeBattle2.Enemies[0];
        var highExpCaster = probeBattle3.Player;

        var hitsNormal = 0;
        var hitsHighExp = 0;
        for (var i = 0; i < 200; i++)
        {
            Assert.True(DeterministicCombatEngine.RollTalismanHit(12345L, 0UL, i, lowAccCaster, zeroEvaTarget));
            var h = DeterministicCombatEngine.RollTalismanHit(12345L, 0UL, i, lowAccCaster, midEvaTarget);
            // 破招与化解不参与直伤符箓命中判定，结果必须逐次位级一致
            Assert.Equal(h, DeterministicCombatEngine.RollTalismanHit(12345L, 0UL, i, highBreakCaster, highParryTarget));
            if (h) hitsNormal++;
            if (DeterministicCombatEngine.RollTalismanHit(12345L, 0UL, i, highExpCaster, midEvaTarget)) hitsHighExp++;
        }
        Assert.InRange(hitsNormal, 1, 199);
        Assert.True(hitsHighExp > hitsNormal, $"战斗经验占优应提高直伤符箓命中次数：highExp={hitsHighExp}, normal={hitsNormal}");

        // 2. 单人 PVE：面对超高闪避目标，雷击符被闪避（扣符、扣蓝、进冷却、0 伤、不触发火神燃魂、日志记闪避）；
        //    定神符与怒焰符仍不受闪避影响直接生效。
        var at = new DateTimeOffset(2026, 11, 29, 12, 0, 0, TimeSpan.Zero);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "测试修士", at, catalog.Fingerprint);
        player.Progression.RealmLevel = 30;
        player.Progression.UnlockedTraits[CombatTraitRules.HuoshenTraitId] = new(CombatTraitRules.HuoshenTraitId, 1, 0);
        player.Progression.UnlockedTraits[CombatTraitRules.RanhunTraitId] = new(CombatTraitRules.RanhunTraitId, 1, 0);
        player.Progression.SetTraits([CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId]);
        var resolvedMaxMp = PlayerAttributeResolver.Resolve(player, catalog).MaxManapoints;
        player.Resources.MaxManapoints = resolvedMaxMp;
        player.Resources.Manapoints = resolvedMaxMp;
        var casterStats = Stats(hp: 5000, attack: 100, interval: 100) with
        {
            SpellAttack = 120,
            MaxManapoints = resolvedMaxMp,
            Accuracy = 0,
            Traits = [CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId]
        };
        var monsterId = catalog.CombatMonsters.Keys.First();
        var superEvadeEnemy = Stats(hp: 20_000, interval: 100) with { Evasion = 1_000_000_000 };
        var battle = CombatEventAdvanceSystem.Start("talisman-evade-pve", 77,
            new CombatantTemplate(casterStats),
            [new CombatantTemplate(superEvadeEnemy, DefinitionId: monsterId)]);
        battle.Enemies[0].DefinitionId = monsterId;
        var action = player.EnqueuePriority(new ActionIntent(new ActionId("combat.hunt-qi-beast"), 1), at, catalog.Actions);
        action.Expedition = new CombatExpeditionState(
            "talisman-evade-pve", CombatExpeditionPhase.Combat, 0, 0, 77, 0,
            battle.Player.Hitpoints, battle.Player.Manapoints, battle.Player.NextAttackAtSeconds,
            battle.Player.AttackCount, battle.Player.Threat, CombatOutcome.Running, 1,
            [new ExpeditionEnemyState(monsterId, CombatEncounterState.Snapshot(battle.Enemies[0]))])
        {
            PlayerState = CombatEncounterState.Snapshot(battle.Player)
        };
        player.Settings.AutoUseSlots.Add(new AutoUseSlotState(
            Domain.GameData.AutoUseBar.Combat, 0, "item.leiji-talisman", 1, true, Group: AutoUseSlotState.SlotGroupGeneral));
        player.Settings.AutoUseSlots.Add(new AutoUseSlotState(
            Domain.GameData.AutoUseBar.Combat, 1, "item.dingshen-talisman", 1, true, Group: AutoUseSlotState.SlotGroupGeneral));
        player.Settings.AutoUseSlots.Add(new AutoUseSlotState(
            Domain.GameData.AutoUseBar.Combat, 2, "item.nuyan-talisman", 1, true, Group: AutoUseSlotState.SlotGroupGeneral));

        var wallet = new AssetWallet(player.PlayerId);
        wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(new ItemId("item.leiji-talisman")), 1, "test"));
        wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(new ItemId("item.dingshen-talisman")), 1, "test"));
        wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(new ItemId("item.nuyan-talisman")), 1, "test"));
        var events = new SimulationEngine.SimulationEventTail();
        var spent = ActionExecutionRules.ActivateInstantConsumables(player, catalog, wallet, at, events, liveState: battle);

        Assert.Equal(3, spent.Count);
        Assert.Equal(20_000.0, battle.Enemies[0].Hitpoints, 12);
        Assert.Contains(events.View, e => e.Message.Contains("雷击符") && e.Message.Contains("被目标闪避"));
        Assert.True(player.Settings.AutoUseSlots[0].CooldownUntilUnixSeconds > at.ToUnixTimeMilliseconds() / 1000d);
        // 雷击符耗蓝 5% + 定神符 5% + 怒焰符 10% = 20%
        Assert.Equal(resolvedMaxMp * 0.8, player.Resources.Manapoints, 6);
        // 定神符麻痹与怒焰符燃烧均必中生效
        Assert.Equal(5.0, battle.Enemies[0].BuffStacks("buff.mabi"), 12);
        Assert.True(battle.Enemies[0].BuffStacks(CombatTraitRules.RanhunBuffId) > 0);

        // 3. PVP 斗法：超高闪避方闪避直伤血剑符，斗法事件 Hit=false、伤害 0、记录标 Dodge 且仍扣符进冷却；
        //    同时天雷阵盘反击在有效命中后触发依然必中，不受被反击方超高闪避影响。
        var isPlayerTrigger = JsonDocument.Parse("""{"dependency":"target-enemy","condition":"is-player","comparator":"is-active","value":1}""").RootElement.Clone();
        var swordAttacker = new DuelCombatant(
            PlayerId.New(), "持符者", 100,
            Stats(hp: 20_000, attack: 100, interval: 100) with
            {
                Accuracy = 0,
                Critical = 1_000_000,
                MaxManapoints = 1000,
                Traits = [CombatTraitRules.FufapozhenTraitId]
            },
            [], [], [],
            ConsumableSlots: [new DuelConsumableSlotSnapshot(0, AutoUseSlotState.SlotGroupGeneral, "item.jian-talisman", 0, 0)],
            ItemBalances: new Dictionary<string, double> { ["item.jian-talisman"] = 1 },
            ConsumableTriggers: new Dictionary<string, JsonElement[]> { ["item.jian-talisman"] = [isPlayerTrigger] });
        var evasiveDefender = new DuelCombatant(
            PlayerId.New(), "极闪者", 100,
            Stats(hp: 20_000, attack: 10, interval: 100) with { Evasion = 1_000_000_000 },
            [], [], []);
        var duelScript = DuelScriptEngine.Resolve(swordAttacker, evasiveDefender, 99L, DuelSettings.Default, catalog);
        var jianEvent = Assert.Single(duelScript.Events, e => e.AbilityId == "item.jian-talisman");
        Assert.False(jianEvent.Hit);
        Assert.False(jianEvent.Critical);
        Assert.Equal(0.0, jianEvent.Damage, 12);
        Assert.Equal(20_000.0, jianEvent.TargetHitpointsAfter, 12);
        Assert.NotNull(duelScript.InitiatorRecord);
        var jianDefIdx = duelScript.InitiatorRecord!.Defs!.ToList().IndexOf("item.jian-talisman");
        Assert.True(jianDefIdx >= 0);
        Assert.Contains(duelScript.InitiatorRecord.Actions!, a =>
            a.DefIndex == jianDefIdx && a.Effects is not null && a.Effects.Any(ef => (ef.Flags & DuelRecordHitMark.Dodge) != 0));

        // 阵盘必中校验：持有天雷阵盘者超高命中普攻多次命中超高闪避目标，触发天雷阵盘反击时必中造成伤害
        var formationUser = new DuelCombatant(
            PlayerId.New(), "阵修", 100,
            Stats(hp: 50_000, attack: 50, interval: 1.0) with
            {
                SpellAttack = 100,
                Accuracy = 1e15,
                MaxManapoints = 10_000
            },
            [], [], [],
            ConsumableSlots: [new DuelConsumableSlotSnapshot(0, AutoUseSlotState.SlotGroupGeneral, "item.tianlei-formation-disk", 0, 0)],
            ItemBalances: new Dictionary<string, double> { ["item.tianlei-formation-disk"] = 1 });
        var formationTarget = new DuelCombatant(
            PlayerId.New(), "高闪靶", 100,
            Stats(hp: 50_000, attack: 1, interval: 100) with { Evasion = 1_000_000 },
            [], [], []);
        var formationDuel = DuelScriptEngine.Resolve(formationUser, formationTarget, 101L, DuelSettings.Default, catalog);
        var tianleiProcs = formationDuel.Events.Where(e => e.AbilityId == "item.tianlei-formation-disk" && e.AbilityNameOverride != DuelScriptEvent.SustainedActivateMarker).ToArray();
        Assert.NotEmpty(tianleiProcs);
        Assert.All(tianleiProcs, ev =>
        {
            Assert.True(ev.Hit);
            Assert.True(ev.Damage > 0);
        });
    }

    [Fact]
    public void DuelScriptEngine_TimeoutDraw_SettlesWaveEndShieldsForXueqihuadun()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var gangqi = catalog.Abilities["ability.gangqi-huti"];

        // 发起方携带血气化盾 + 罡气护体，应战方先打掉部分气血，直至超时判平后收尾将剩余护盾转为治疗。
        var initiatorStats = Stats(hp: 10_000, attack: 10, interval: 100) with
        {
            MaxManapoints = 500,
            Traits = [CombatTraitRules.XueqihuadunTraitId]
        };
        var defenderStats = Stats(hp: 10_000, attack: 800, interval: 1.0) with
        {
            Accuracy = 1_000_000
        };
        var initiator = new DuelCombatant(
            PlayerId.New(), "盾修", 100, initiatorStats,
            [new SkillSlot(gangqi, 1, Triggers: [])], [], []);
        var defender = new DuelCombatant(
            PlayerId.New(), "对手", 100, defenderStats, [], [], []);

        var script = DuelScriptEngine.Resolve(initiator, defender, seed: 17L, new DuelSettings(MaxDuelSeconds: 2.5), catalog);

        Assert.Equal(CombatOutcome.Draw, script.Outcome);
        var settleEv = Assert.Single(script.Events, e => e.AbilityId == CombatTraitRules.XueqihuadunTraitId);
        Assert.True(settleEv.Healing > 0);
        Assert.Equal(0d, settleEv.TargetShieldAfter, 9);
        var selfStat = Assert.Single(script.InitiatorStats!, s => s.Kind == CombatStatUnitKind.Self);
        Assert.Contains(selfStat.HealingSources ?? [], s => s.SourceKey == CombatTraitRules.XueqihuadunTraitId && s.Amount > 0);
        var traitDefIdx = script.InitiatorRecord!.Defs!.ToList().IndexOf(CombatTraitRules.XueqihuadunTraitId);
        Assert.True(traitDefIdx >= 0);
        Assert.Contains(script.InitiatorRecord.Actions!, a =>
            a.Kind == DuelRecordActionKind.Trait && a.DefIndex == traitDefIdx
            && a.Effects is not null && a.Effects.Any(ef => ef.Kind == DuelRecordEffectKind.Heal && ef.Value > 0));
    }

    [Fact]
    public void PveConsumables_SyncDerivedGangFengStacksAcrossHotAndColdBattle()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var at = new DateTimeOffset(2026, 12, 7, 0, 0, 0, TimeSpan.Zero);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "碎罡测", at, catalog.Fingerprint);
        player.Resources.MaxHitpoints = 1_000;
        player.Resources.Hitpoints = 1_000;
        player.Resources.MaxManapoints = 500;
        player.Resources.Manapoints = 500;

        var gangFeng = new CombatBuffState(
            "buff.gang-feng",
            ExpiresAtSeconds: 30,
            Stacks: 0,
            Name: "罡锋",
            ResetOnWave: true,
            MissingHitpointsPerStack: 5,
            Effects: [new BuffEffect(BuffEffectChannel.Accuracy, 1), new BuffEffect(BuffEffectChannel.Critical, 1)]);

        // 1. 热战斗态：血剑符扣血至 800（已损 200 -> 40 层），随后丹药回血至 950（已损 50 -> 10 层）
        var casterStats = CombatantStats.Create(1_000, 100, 0, 2.0) with { MaxManapoints = 500 };
        var liveBattle = CombatEventAdvanceSystem.Start("suigang-live", 7,
            new CombatantTemplate(casterStats),
            [new CombatantTemplate(CombatantStats.Create(10_000, 10, 0, 2.0))]);
        liveBattle.Player.SetBuff(gangFeng);
        var action = player.EnqueuePriority(new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1), at, catalog.Actions);

        player.Resources.Hitpoints = 800;
        DaoHua.Ecs.Systems.ActionExecutionRules.SyncConsumableResourcesToBattle(player, action, liveBattle);
        Assert.Equal(40d, Assert.Single(liveBattle.Player.Buffs, b => b.BuffId == "buff.gang-feng").Stacks);

        player.Resources.Hitpoints = 950;
        DaoHua.Ecs.Systems.ActionExecutionRules.SyncConsumableResourcesToBattle(player, action, liveBattle);
        Assert.Equal(10d, Assert.Single(liveBattle.Player.Buffs, b => b.BuffId == "buff.gang-feng").Stacks);

        // 2. 冷快照态（liveBattle == null）：Expedition.PlayerState.Buffs 同步重算罡锋层数
        var monsterId = catalog.CombatMonsters.Keys.First();
        action.Expedition = new CombatExpeditionState(
            "encounter.wild-boar", CombatExpeditionPhase.Combat, 1, 10, 7L, 0, 950, 500, 0, 0, 0, CombatOutcome.Running,
            1,
            [new ExpeditionEnemyState(monsterId, new CombatantSnapshot(1_000, 0, 2.0, 0, 0))])
        {
            PlayerState = new CombatantSnapshot(950, 500, 2.0, 0, 0, Buffs: [gangFeng with { Stacks = 10 }])
        };
        player.Resources.Hitpoints = 600;
        DaoHua.Ecs.Systems.ActionExecutionRules.SyncConsumableResourcesToBattle(player, action, liveBattle: null);
        Assert.Equal(80d, Assert.Single(action.Expedition!.PlayerState!.Buffs!, b => b.BuffId == "buff.gang-feng").Stacks);
    }
}
