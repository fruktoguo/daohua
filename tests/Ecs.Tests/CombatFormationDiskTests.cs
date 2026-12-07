using DaoHua.Ecs;
using Domain.Combat;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 三大阵盘（天雷阵盘、血煞阵盘、迷踪阵盘）效果与机制不变量门禁。
/// </summary>
public sealed class CombatFormationDiskTests
{
    private static (CombatEncounterState Encounter, CombatantState Player, CombatantState Enemy) CreateEncounter(
        CombatantStats playerStats, CombatantStats enemyStats)
    {
        var encounter = CombatEncounterState.Create(
            "test-encounter",
            42,
            new CombatantTemplate(playerStats),
            [new CombatantTemplate(enemyStats)]);
        return (encounter, encounter.Player, encounter.Enemies[0]);
    }

    [Fact]
    public void TianleiFormation_TriggersOnEnemyHit_ConsumesMana_AndHasOneSecondCooldown()
    {
        // 玩家：SpellAttack = 100, MaxManapoints = 200, 满蓝
        var playerStats = CombatantStats.Create(1000, 20, 10, 2.0) with
        {
            SpellAttack = 100,
            MaxManapoints = 200
        };
        // 敌人：气血 1000，法抗 0
        var enemyStats = CombatantStats.Create(1000, 10, 0, 2.0) with { MagicResistance = 0 };

        var (encounter, player, enemy) = CreateEncounter(playerStats, enemyStats);
        player.Manapoints = 200;
        player.AddBuff(new CombatBuffState("formation.tianlei", 300, 1));

        // 构造命中上下文：敌人受到 50 点普通伤害
        var context = new CombatHitContext
        {
            Encounter = encounter,
            Attacker = player,
            Target = enemy,
            AttackStats = player.EffectiveStats,
            Side = 0,
            Count = 2,
            AtSeconds = 1.0,
            Hit = true,
            Damage = 50,
            RawDamage = 50
        };

        // 第一次派发阵盘反击（第 1 秒）
        CombatTriggerMath.FormationReactiveStrike(context);

        // 验证：
        // 1. 产生衍生事件
        Assert.NotNull(context.DerivedEvents);
        Assert.Single(context.DerivedEvents);
        var derived = context.DerivedEvents[0];
        Assert.Equal("item.tianlei-formation-disk", derived.AbilityId);
        Assert.Equal(CombatDamageKind.Spell, derived.DamageKind);

        // 2. 扣除 1% 最大法力值 (200 * 0.01 = 2)
        Assert.Equal(198, player.Manapoints);

        // 3. 伤害：使用者 50% * 100 + 10 = 60 点木系法伤，经 0 法抗重击阻尼减伤收口
        var expectedDamage = CombatResistanceTestMath.Damage(60, 0);
        Assert.Equal(expectedDamage, derived.Damage, 5);
        Assert.Equal(1000 - expectedDamage, enemy.Hitpoints, 5);

        // 4. 验证 1.0 秒内置冷却：在第 1.5 秒再次命中敌人，不应再次触发
        var context2 = new CombatHitContext
        {
            Encounter = encounter,
            Attacker = player,
            Target = enemy,
            AttackStats = player.EffectiveStats,
            Side = 0,
            Count = 6,
            AtSeconds = 1.5, // 距上次仅 0.5s，在 1.0s ICD 内
            Hit = true,
            Damage = 50,
            RawDamage = 50
        };
        CombatTriggerMath.FormationReactiveStrike(context2);
        Assert.Null(context2.DerivedEvents); // 未触发
        Assert.Equal(198, player.Manapoints); // 法力未多扣

        // 5. 在第 2.1 秒再次命中敌人（已过 1.0s），应再次触发
        var context3 = new CombatHitContext
        {
            Encounter = encounter,
            Attacker = player,
            Target = enemy,
            AttackStats = player.EffectiveStats,
            Side = 0,
            Count = 6,
            AtSeconds = 2.1,
            Hit = true,
            Damage = 50,
            RawDamage = 50
        };
        CombatTriggerMath.FormationReactiveStrike(context3);
        Assert.NotNull(context3.DerivedEvents);
        Assert.Equal(196, player.Manapoints); // 再次扣 2 点蓝
    }

    [Fact]
    public void XueshaFormation_DealsTenPercentMaxHpPhysicalDamage_AndLeechesOneHundredPercent()
    {
        // 玩家：MaxHitpoints = 800，当前 400（半血）
        var playerStats = CombatantStats.Create(800, 20, 10, 2.0);
        // 敌人：气血 1000，护甲 0
        var enemyStats = CombatantStats.Create(1000, 10, 0, 2.0) with { Defense = 0 };

        var (encounter, player, enemy) = CreateEncounter(playerStats, enemyStats);
        player.Hitpoints = 400;
        player.AddBuff(new CombatBuffState("formation.xuesha", 300, 1));

        var context = new CombatHitContext
        {
            Encounter = encounter,
            Attacker = player,
            Target = enemy,
            AttackStats = player.EffectiveStats,
            Side = 0,
            Count = 2,
            AtSeconds = 1.0,
            Hit = true,
            Damage = 30,
            RawDamage = 30
        };

        CombatTriggerMath.FormationReactiveStrike(context);

        // 验证：伤害与自疗分帧发出（伤害打敌方、自疗归施放者，与气血汲取同口径）
        Assert.NotNull(context.DerivedEvents);
        Assert.Equal(2, context.DerivedEvents.Count);
        var strike = context.DerivedEvents[0];
        var healFrame = context.DerivedEvents[1];
        Assert.Equal("item.xuesha-formation-disk", strike.AbilityId);
        Assert.Equal(CombatDamageKind.Physical, strike.DamageKind);
        Assert.Equal(player.Id, strike.AttackerId);
        Assert.Equal(enemy.Id, strike.TargetId);
        Assert.Equal(0, strike.Healing, 5);

        // 伤害：使用者 10% * 800 = 80 点物理伤害（无五行），经 0 物防重击阻尼减伤收口
        var expectedDamage = CombatResistanceTestMath.Damage(80, 0);
        Assert.Equal(expectedDamage, strike.Damage, 5);
        Assert.Equal(1000 - expectedDamage, enemy.Hitpoints, 5);

        // 100% 吸血治疗：使用者气血从 400 + expectedDamage，且治疗帧 TargetId 指向使用者自身
        Assert.Equal(400 + expectedDamage, player.Hitpoints, 5);
        Assert.Equal("item.xuesha-formation-disk", healFrame.AbilityId);
        Assert.Equal(player.Id, healFrame.AttackerId);
        Assert.Equal(player.Id, healFrame.TargetId);
        Assert.Equal(0, healFrame.Damage, 5);
        Assert.Equal(expectedDamage, healFrame.Healing, 5);
        Assert.Equal(player.Hitpoints, healFrame.TargetHitpointsAfter, 5);
    }

    [Theory]
    [InlineData("formation.tianlei", "item.tianlei-formation-disk")]
    [InlineData("formation.xuesha", "item.xuesha-formation-disk")]
    public void FormationCooldown_RestoresWithinWindowThenAllowsTheNextEligibleHit(string buffId, string abilityId)
    {
        var player = new CombatantTemplate(CombatantStats.Create(1000, 20, 10, 2) with { MaxManapoints = 200 });
        var enemy = new CombatantTemplate(CombatantStats.Create(1000, 10, 0, 2));
        var continuous = CombatEncounterState.Create("formation-restore", 42, player, [enemy]);
        continuous.Player.Hitpoints = 400;
        continuous.Player.AddBuff(new CombatBuffState(buffId, 300, 1));
        var initialEvents = Strike(continuous, 0, 2).DerivedEvents!;
        Assert.NotEmpty(initialEvents);
        Assert.All(initialEvents, ev => Assert.Equal(abilityId, ev.AbilityId));

        static CombatantSnapshot RoundTrip(CombatantState unit)
            => System.Text.Json.JsonSerializer.Deserialize<CombatantSnapshot>(
                System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(CombatEncounterState.Snapshot(unit), Domain.Persistence.PersistenceJson.Options),
                Domain.Persistence.PersistenceJson.Options)!;

        var resumed = CombatEncounterState.Restore("formation-restore", 42, player, RoundTrip(continuous.Player),
            [enemy], [RoundTrip(continuous.Enemies[0])], 0, CombatOutcome.Running);
        // Count=6 会掷中首个触发通道；冷却中的两个分支都不得消费这次随机判定。
        var ongoingHit = Strike(continuous, 0.5, 6);
        var restoredHit = Strike(resumed, 0.5, 6);
        Assert.Null(ongoingHit.DerivedEvents);
        Assert.Null(restoredHit.DerivedEvents);
        Assert.Equal(ongoingHit.NextRoll(), restoredHit.NextRoll());

        var expected = Strike(continuous, 1, 6).DerivedEvents!;
        Assert.NotEmpty(expected);
        Assert.Equal(expected, Strike(resumed, 1, 6).DerivedEvents!);
        Assert.Equal(continuous.Player.Hitpoints, resumed.Player.Hitpoints);
        Assert.Equal(continuous.Player.Manapoints, resumed.Player.Manapoints);
        Assert.Equal(continuous.Enemies[0].Hitpoints, resumed.Enemies[0].Hitpoints);

        static CombatHitContext Strike(CombatEncounterState encounter, double atSeconds, int count)
        {
            var context = new CombatHitContext
            {
                Encounter = encounter, Attacker = encounter.Player, Target = encounter.Enemies[0],
                AttackStats = encounter.Player.EffectiveStats, Side = 0, Count = count, AtSeconds = atSeconds,
                Hit = true, Damage = 50, RawDamage = 50
            };
            CombatTriggerMath.FormationReactiveStrike(context);
            return context;
        }
    }

    [Fact]
    public void TianleiFormation_DoesNotTrigger_WhenManaIsInsufficient()
    {
        var playerStats = CombatantStats.Create(1000, 20, 10, 2.0) with
        {
            SpellAttack = 100,
            MaxManapoints = 200
        };
        var enemyStats = CombatantStats.Create(1000, 10, 0, 2.0);

        var (encounter, player, enemy) = CreateEncounter(playerStats, enemyStats);
        player.Manapoints = 1.0; // 1% 需要 2.0，当前仅 1.0，不足
        player.AddBuff(new CombatBuffState("formation.tianlei", 300, 1));

        var context = new CombatHitContext
        {
            Encounter = encounter,
            Attacker = player,
            Target = enemy,
            AttackStats = player.EffectiveStats,
            Side = 0,
            Count = 2,
            AtSeconds = 1.0,
            Hit = true,
            Damage = 50,
            RawDamage = 50
        };

        CombatTriggerMath.FormationReactiveStrike(context);

        // 法力不足，不触发雷击
        Assert.Null(context.DerivedEvents);
        Assert.Equal(1.0, player.Manapoints);
    }

    [Fact]
    public void GengjinAndFentianPeriodicFormations_TriggerAtFiveSecondGrid_AndScaleWithFormationBonus()
    {
        var playerStats = CombatantStats.Create(5000, 200, 100, 99.0) with
        {
            SpellAttack = 300,
            MaxManapoints = 1000,
            FormationDamageBonusPoints = 50 // +50% 阵法增伤
        };
        var enemy1 = CombatantStats.Create(5000, 10, 0, 99.0) with { Defense = 0, MagicResistance = 0 };
        var enemy2 = CombatantStats.Create(5000, 10, 0, 99.0) with { Defense = 0, MagicResistance = 0 };
        var encounter = CombatEncounterState.Create(
            "periodic-formation-test",
            77,
            new CombatantTemplate(playerStats),
            [new CombatantTemplate(enemy1), new CombatantTemplate(enemy2)]);
        var player = encounter.Player;
        player.Manapoints = 1000;
        encounter.Enemies[1].Threat = encounter.Enemies[0].Threat + 500; // 让敌人 2 为最高威胁目标
        player.AddBuff(new CombatBuffState("formation.gengjin", 300, 1));
        player.AddBuff(new CombatBuffState("formation.fentian", 300, 1));

        var result = DeterministicCombatEngine.AdvanceTo(encounter, 5.0);

        // 庚金 2% (20) + 焚天 4% (40) = 60 蓝消耗
        Assert.Equal(940, player.Manapoints, 5);
        // 庚金只打最高威胁敌人 2：(200 * 1.8 + 25) * 1.5 = 577.5
        var gengjinEv = Assert.Single(result.Events, e => e.AbilityId == "item.gengjin-formation-disk");
        Assert.Equal(encounter.Enemies[1].Id, gengjinEv.TargetId);
        Assert.Equal(CombatResistanceTestMath.Damage(577.5, 0), gengjinEv.Damage, 5);
        // 焚天打全体 2 名敌人：(300 * 1.2 + 1000 * 0.1) * 1.5 = 690
        var fentianEvs = result.Events.Where(e => e.AbilityId == "item.fentian-formation-disk").ToList();
        Assert.Equal(2, fentianEvs.Count);
        foreach (var ev in fentianEvs)
            Assert.Equal(CombatResistanceTestMath.Damage(690.0, 0), ev.Damage, 5);
    }

    [Fact]
    public void ZhenyueFormation_GrantsPeriodicShield_AndCountersOnHitWithDefenseAndMres()
    {
        var playerStats = CombatantStats.Create(2000, 10, 200, 99.0) with
        {
            MagicResistance = 150,
            MaxManapoints = 500,
            FormationDamageBonusPoints = 100 // +100% 阵法增伤
        };
        var enemyStats = CombatantStats.Create(3000, 10, 0, 99.0) with { Defense = 0, MagicResistance = 0 };
        var (encounter, player, enemy) = CreateEncounter(playerStats, enemyStats);
        player.Manapoints = 500;
        player.AddBuff(new CombatBuffState("formation.zhenyue", 300, 1));

        // 1. 推进到 5s：消耗 2% 蓝 (10) 获得 5% MaxHP 护盾 (100)
        DeterministicCombatEngine.AdvanceTo(encounter, 5.0);
        Assert.Equal(490, player.Manapoints, 5);
        Assert.Equal(100, player.Shield, 5);

        // 2. 玩家受击时触发镇岳反震：(200 * 0.6 + 150 * 0.4) * 2.0 = 360 土系物理
        var hitContext = new CombatHitContext
        {
            Encounter = encounter,
            Attacker = enemy,
            Target = player,
            AttackStats = enemy.EffectiveStats,
            Side = 1,
            Count = 1,
            AtSeconds = 6.0,
            Hit = true,
            Damage = 50,
            RawDamage = 50
        };
        CombatTriggerMath.FormationReactiveStrike(hitContext);
        var counter = Assert.Single(hitContext.DerivedEvents!);
        Assert.Equal("item.zhenyue-formation-disk", counter.AbilityId);
        Assert.Equal(enemy.Id, counter.TargetId);
        Assert.Equal(CombatResistanceTestMath.Damage(360.0, 0), counter.Damage, 5);

        // 3. 1s 内置冷却：6.5s 再受击不重复反震
        var hitContext2 = new CombatHitContext
        {
            Encounter = encounter,
            Attacker = enemy,
            Target = player,
            AttackStats = enemy.EffectiveStats,
            Side = 1,
            Count = 2,
            AtSeconds = 6.5,
            Hit = true,
            Damage = 50,
            RawDamage = 50
        };
        CombatTriggerMath.FormationReactiveStrike(hitContext2);
        Assert.Null(hitContext2.DerivedEvents);
    }

    [Fact]
    public void XuandunTalisman_GrantsShieldInDuel_AndBloodSwordTalismanIsLevelOne()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var jian = catalog.Items[new Domain.Common.ItemId("item.jian-talisman")];
        Assert.Equal(1, jian.Level);
        Assert.Equal(1, jian.Tier);
        Assert.Equal(180, jian.SellPrice);
        Assert.Equal(0, jian.Consumable!.Strike!.FlatDamage);

        var xuandun = catalog.Items[new Domain.Common.ItemId("item.xuandun-talisman")];
        Assert.Equal(30, xuandun.Level);
        Assert.Equal(0.2, xuandun.Consumable!.ShieldMaxHpRatio, 6);

        var selfStats = CombatantStats.Create(2000, 10, 50, 99.0) with { MaxManapoints = 500 };
        var foeStats = CombatantStats.Create(2000, 10, 50, 99.0);
        var initiator = new DuelCombatant(
            Domain.Common.PlayerId.New(), "甲", 100, selfStats, [], [], [],
            ConsumableSlots: [new DuelConsumableSlotSnapshot(0, Domain.Player.AutoUseSlotState.SlotGroupGeneral, "item.xuandun-talisman", 0, 0)],
            ItemBalances: new Dictionary<string, double> { ["item.xuandun-talisman"] = 1 });
        var defender = new DuelCombatant(Domain.Common.PlayerId.New(), "乙", 100, foeStats, [], [], []);
        var script = DuelScriptEngine.Resolve(initiator, defender, 101, DuelSettings.Default, catalog);
        var shieldEvent = Assert.Single(script.Events, e => e.AbilityId == "item.xuandun-talisman");
        Assert.Equal(400, shieldEvent.AttackerShieldAfter, 5);
        Assert.Equal(450, shieldEvent.AttackerManapointsAfter, 5);
        Assert.NotNull(script.InitiatorRecord?.Actions);
        Assert.NotNull(script.InitiatorRecord.Defs);
        Assert.Contains(script.InitiatorRecord.Actions, act =>
            act.Kind == DuelRecordActionKind.Item
            && act.DefIndex is { } di
            && script.InitiatorRecord.Defs[di] == "item.xuandun-talisman");
    }
}
