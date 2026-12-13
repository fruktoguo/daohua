using System.Text.Json;
using Domain.Combat;
using Domain.GameData;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 触发条件求值引擎门禁：
/// 1. 5 大对象（自身/目标/友方/敌方/战场）求值与作用域矩阵校验；
/// 2. 群体大盘与极值（总生命/总灵力百分比、最低/最高生命百分比、规模数量）；
/// 3. 单体身份与群体存在性（玩家/精英/妖王/召唤物）；
/// 4. 战斗时钟与出厂默认触发条件推导。
/// </summary>
public sealed class SkillTriggerEvaluatorTests
{
    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement.Clone();

    private static CombatantStats CreateStats(double maxHp = 100, double maxMana = 100)
        => new(maxHp, 10, 10, 2.0) { MaxManapoints = maxMana };

    [Fact]
    public void TriggerBuffCatalog_FollowsActualGrantsAndSynthesizedIds()
    {
        var data = GameDataCatalog.Parse(["""
            [
              {
                "id":"ability.trigger-test", "name":"测试技能", "category":"spell",
                "damageRatio":1, "cooldownMilliseconds":1000,
                "onHitBuff":{"buffId":"buff.overridden","durationSeconds":3},
                "onHitBuffs":[{"name":"技能附加状态","durationSeconds":3}]
              },
              {
                "id":"ability.trigger-test-heal", "name":"测试治疗", "category":"spell", "targetType":"self",
                "effectType":"heal", "flatHealing":1, "cooldownMilliseconds":1000,
                "buff":{"buffId":"buff.unreachable-heal","durationSeconds":3}
              },
              {
                "id":"ability.trigger-test-ratio-heal", "name":"比例治疗", "category":"spell", "targetType":"self",
                "healingRatio":0.8, "cooldownMilliseconds":1000,
                "channelingAttackedBuffs":[{"buffId":"buff.channel-guard","name":"吟唱护体","durationSeconds":3}],
                "buff":{"buffId":"buff.unreachable-ratio-heal","durationSeconds":3}
              },
              {
                "id":"item.trigger-test-talisman", "name":"测试符",
                "consumable":{"usableInActionTypes":["combat"],"strike":{
                  "manaCostRatio":0.1,"flatDamage":1,"onHitBuff":{"name":"符箓附加状态","durationSeconds":3}
                }}
              },
              {
                "id":"item.trigger-test-pill", "name":"测试丹",
                "consumable":{"usableInActionTypes":["combat"],"buffs":[
                  {"buffId":"buff.trigger-test-pill","name":"测试丹·增益","durationSeconds":3}
                ]}
              }
            ]
            """u8.ToArray()]);

        Assert.Equal("技能附加状态", data.TriggerBuffs["ability-buff:ability.trigger-test"]);
        Assert.Equal("符箓附加状态", data.TriggerBuffs["ability-buff:item.trigger-test-talisman"]);
        Assert.Equal("测试丹·增益", data.TriggerBuffs["buff.trigger-test-pill"]);
        Assert.Equal("吟唱护体", data.TriggerBuffs["buff.channel-guard"]);
        Assert.DoesNotContain("buff.overridden", data.TriggerBuffIds);
        Assert.DoesNotContain("buff.unreachable-heal", data.TriggerBuffIds);
        Assert.DoesNotContain("buff.unreachable-ratio-heal", data.TriggerBuffIds);

        var embedded = GameDataCatalog.LoadEmbedded();
        Assert.Equal("玄元丹·固元", embedded.TriggerBuffs["buff.xuanyuan"]);
        Assert.Equal("培元丹·归海", embedded.TriggerBuffs["buff.peiyuan"]);
        Assert.DoesNotContain("item.jiuzhuan-pill", embedded.TriggerBuffIds);
    }

    [Fact]
    public void MonsterSkillSlots_RejectInternalAbilityWithReservedShieldId()
    {
        var embedded = GameDataCatalog.LoadEmbedded();
        var error = Assert.Throws<Domain.Common.DomainException>(() => new GameDataCatalog(
            "test", "vocabulary", ActionCatalog.Default,
            monsters: new Dictionary<string, JsonElement>
            {
                ["enemy.test"] = Json("""{"skills":[{"abilityId":"ability.test-internal"}]}""")
            },
            baseAttributes: embedded.BaseAttributes, expectedAttributes: embedded.ExpectedAttributes,
            abilities: new Dictionary<string, JsonElement>
            {
                ["ability.test-internal"] = Json("""{"discipline":"internal","buff":{"buffId":"status.shield"}}""")
            }));
        Assert.Contains("不能将内功", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void BattleElapsedSeconds_EvaluatesCorrectly()
    {
        var caster = new CombatantState("player", CreateStats());
        var trigger = Json("""{"dependency":"battle","condition":"elapsed-seconds","comparator":"greater-than-equal","value":10.0}""");

        Assert.True(SkillTriggerEvaluator.MatchesAll([trigger], caster, null, [caster], [], 15.0));
        Assert.False(SkillTriggerEvaluator.MatchesAll([trigger], caster, null, [caster], [], 5.0));
    }

    [Fact]
    public void AlliesAggregateConditions_EvaluateCorrectly()
    {
        var caster = new CombatantState("player", CreateStats(100, 100)) { Hitpoints = 80, Manapoints = 60 };
        var ally2 = new CombatantState("ally:1", CreateStats(100, 100)) { Hitpoints = 40, Manapoints = 20 };
        var allies = new[] { caster, ally2 };

        // lowest-hp-percentage < 75% -> ally2 is 40% < 75% -> true
        var lowHpTrigger = Json("""{"dependency":"allies","condition":"lowest-hp-percentage","comparator":"less-than","value":75.0}""");
        Assert.True(SkillTriggerEvaluator.MatchesAll([lowHpTrigger], caster, null, allies, []));

        // total-hp-percentage: (80 + 40) / 200 = 60%
        var totalHpTrigger = Json("""{"dependency":"allies","condition":"total-hp-percentage","comparator":"less-than-equal","value":60.0}""");
        Assert.True(SkillTriggerEvaluator.MatchesAll([totalHpTrigger], caster, null, allies, []));

        var totalHpStrictLess = Json("""{"dependency":"allies","condition":"total-hp-percentage","comparator":"less-than","value":60.0}""");
        Assert.False(SkillTriggerEvaluator.MatchesAll([totalHpStrictLess], caster, null, allies, []));

        // total-mana-percentage: (60 + 20) / 200 = 40%
        var totalManaTrigger = Json("""{"dependency":"allies","condition":"total-mana-percentage","comparator":"greater-than-equal","value":40.0}""");
        Assert.True(SkillTriggerEvaluator.MatchesAll([totalManaTrigger], caster, null, allies, []));
    }

    [Fact]
    public void EntityTagConditions_EvaluateCorrectly()
    {
        var caster = new CombatantState("player", CreateStats());
        var bossEnemy = new CombatantState("enemy:0", CreateStats(1000, 500))
        {
            Rank = CombatMonsterRank.Boss
        };
        var minionEnemy = new CombatantState("enemy:1", CreateStats(100, 50))
        {
            Rank = CombatMonsterRank.Minion,
            Kind = CombatantKind.Summon
        };
        var enemies = new[] { bossEnemy, minionEnemy };

        // 目标是妖王
        var targetIsBoss = Json("""{"dependency":"target-enemy","condition":"is-boss","comparator":"is-active"}""");
        Assert.True(SkillTriggerEvaluator.MatchesAll([targetIsBoss], caster, bossEnemy, [caster], enemies));
        Assert.False(SkillTriggerEvaluator.MatchesAll([targetIsBoss], caster, minionEnemy, [caster], enemies));

        // 目标是召唤物
        var targetIsSummon = Json("""{"dependency":"target-enemy","condition":"is-summon","comparator":"is-active"}""");
        Assert.True(SkillTriggerEvaluator.MatchesAll([targetIsSummon], caster, minionEnemy, [caster], enemies));
        Assert.False(SkillTriggerEvaluator.MatchesAll([targetIsSummon], caster, bossEnemy, [caster], enemies));

        // 敌方存在妖王
        var enemyHasBoss = Json("""{"dependency":"enemies","condition":"has-boss","comparator":"is-active"}""");
        Assert.True(SkillTriggerEvaluator.MatchesAll([enemyHasBoss], caster, bossEnemy, [caster], enemies));

        // 敌方存在召唤物
        var enemyHasSummon = Json("""{"dependency":"enemies","condition":"has-summon","comparator":"is-active"}""");
        Assert.True(SkillTriggerEvaluator.MatchesAll([enemyHasSummon], caster, bossEnemy, [caster], enemies));

        // 敌方不存在玩家
        var enemyHasPlayer = Json("""{"dependency":"enemies","condition":"has-player","comparator":"is-active"}""");
        Assert.False(SkillTriggerEvaluator.MatchesAll([enemyHasPlayer], caster, bossEnemy, [caster], enemies));
    }

    [Fact]
    public void InferDefaultTriggers_BehavesAccordingToRules()
    {
        // 伤害技能：目标生命 > 1
        var damageAbility = Json("""
            {"id":"ability.test.dmg","name":"测试伤害","damageRatio":1.5,"flatDamage":10,"castMilliseconds":1000,"cooldownMilliseconds":5000}
            """);
        var dmgTriggers = SkillSlot.InferDefaultTriggers(damageAbility);
        Assert.Single(dmgTriggers);
        Assert.Equal("target-enemy", dmgTriggers[0].GetProperty("dependency").GetString());
        Assert.Equal("current-hp", dmgTriggers[0].GetProperty("condition").GetString());
        Assert.Equal("greater-than", dmgTriggers[0].GetProperty("comparator").GetString());
        Assert.Equal(1.0, dmgTriggers[0].GetProperty("value").GetDouble());

        // 治疗技能：友方最低生命百分比 < 75%
        var healAbility = Json("""
            {"id":"ability.test.heal","name":"测试治疗","effectType":"heal","healingRatio":0.6,"castMilliseconds":1000,"cooldownMilliseconds":5000}
            """);
        var healTriggers = SkillSlot.InferDefaultTriggers(healAbility);
        Assert.Single(healTriggers);
        Assert.Equal("allies", healTriggers[0].GetProperty("dependency").GetString());
        Assert.Equal("lowest-hp-percentage", healTriggers[0].GetProperty("condition").GetString());
        Assert.Equal("less-than", healTriggers[0].GetProperty("comparator").GetString());
        Assert.Equal(75.0, healTriggers[0].GetProperty("value").GetDouble());

        // Buff技能：目标身上无该Buff (层数 == 0)
        var buffAbility = Json("""
            {"id":"ability.test.buff","name":"测试增益","damageRatio":0,"flatDamage":0,"buff":{"buffId":"buff.test","name":"护体"},"castMilliseconds":1000,"cooldownMilliseconds":5000}
            """);
        var buffTriggers = SkillSlot.InferDefaultTriggers(buffAbility);
        Assert.Single(buffTriggers);
        Assert.Equal("self", buffTriggers[0].GetProperty("dependency").GetString());
        Assert.Equal("buff-stacks", buffTriggers[0].GetProperty("condition").GetString());
        Assert.Equal("equal", buffTriggers[0].GetProperty("comparator").GetString());
        Assert.Equal(0.0, buffTriggers[0].GetProperty("value").GetDouble());
        Assert.Equal("buff.test", buffTriggers[0].GetProperty("buffId").GetString());
    }

    [Fact]
    public void EmptyUnitSetTotalPercentages_EvaluateToFalse()
    {
        var caster = new CombatantState("player", CreateStats());
        var totalHpLe = Json("""{"dependency":"enemies","condition":"total-hp-percentage","comparator":"less-than-equal","value":50.0}""");
        var totalMpLe = Json("""{"dependency":"enemies","condition":"total-mana-percentage","comparator":"less-than-equal","value":50.0}""");
        Assert.False(SkillTriggerEvaluator.MatchesAll([totalHpLe], caster, null, [caster], []));
        Assert.False(SkillTriggerEvaluator.MatchesAll([totalMpLe], caster, null, [caster], []));
    }

    /// <summary>ally-highest-hp 与 enemy-highest-hp 按生命值百分比筛选目标，与 lowest-hp 口径对称。</summary>
    [Fact]
    public void HighestHpDependency_SelectsByHpPercentageRatherThanAbsoluteValue()
    {
        // A 绝对血量更高（150 vs 90）但百分比更低（15% vs 90%）；B 绝对血量更低但百分比最高（90%）。
        var allyHighAbsLowPct = new CombatantState("player", CreateStats(1000)) { Hitpoints = 150 };
        var allyLowAbsHighPct = new CombatantState("ally:1", CreateStats(100)) { Hitpoints = 90 };
        var enemyHighAbsLowPct = new CombatantState("enemy:0", CreateStats(1000)) { Hitpoints = 200 };
        var enemyLowAbsHighPct = new CombatantState("enemy:1", CreateStats(100)) { Hitpoints = 85 };

        var allies = new[] { allyHighAbsLowPct, allyLowAbsHighPct };
        var enemies = new[] { enemyHighAbsLowPct, enemyLowAbsHighPct };

        var allyHighestPctOver50 = Json("""{"dependency":"ally-highest-hp","condition":"current-hp-percentage","comparator":"greater-than","value":50.0}""");
        var allyHighestAbsOver100 = Json("""{"dependency":"ally-highest-hp","condition":"current-hp","comparator":"greater-than","value":100.0}""");
        Assert.True(SkillTriggerEvaluator.MatchesAll([allyHighestPctOver50], allyHighAbsLowPct, null, allies, enemies));
        Assert.False(SkillTriggerEvaluator.MatchesAll([allyHighestAbsOver100], allyHighAbsLowPct, null, allies, enemies));

        var enemyHighestPctOver50 = Json("""{"dependency":"enemy-highest-hp","condition":"current-hp-percentage","comparator":"greater-than","value":50.0}""");
        var enemyHighestAbsOver100 = Json("""{"dependency":"enemy-highest-hp","condition":"current-hp","comparator":"greater-than","value":100.0}""");
        Assert.True(SkillTriggerEvaluator.MatchesAll([enemyHighestPctOver50], allyHighAbsLowPct, null, allies, enemies));
        Assert.False(SkillTriggerEvaluator.MatchesAll([enemyHighestAbsOver100], allyHighAbsLowPct, null, allies, enemies));
    }

    /// <summary>PVP 双阵营对称遭遇（CreateSymmetric）双方单位默认均为玩家；组队非召唤物队友为玩家，怪物与召唤物保持非玩家。</summary>
    [Fact]
    public void DuelAndPartyCombatants_ExposeIsPlayerSymmetrically()
    {
        var duelEncounter = CombatEncounterState.CreateSymmetric("duel", 1,
            [new CombatantTemplate(CreateStats())],
            [new CombatantTemplate(CreateStats())]);
        Assert.True(duelEncounter.IsSymmetric);
        Assert.True(duelEncounter.SideA[0].IsPlayer);
        Assert.True(duelEncounter.SideB[0].IsPlayer);
        Assert.Equal(CombatSide.SideA, duelEncounter.SideA[0].Side);
        Assert.Equal(CombatSide.SideB, duelEncounter.SideB[0].Side);

        var targetIsPlayer = Json("""{"dependency":"target-enemy","condition":"is-player","comparator":"is-active"}""");
        var enemiesHasPlayer = Json("""{"dependency":"enemies","condition":"has-player","comparator":"is-active"}""");
        Assert.True(SkillTriggerEvaluator.MatchesAll([targetIsPlayer], duelEncounter.SideA[0], duelEncounter.SideB[0],
            duelEncounter.SideA, duelEncounter.SideB));
        Assert.True(SkillTriggerEvaluator.MatchesAll([enemiesHasPlayer], duelEncounter.SideA[0], duelEncounter.SideB[0],
            duelEncounter.SideA, duelEncounter.SideB));
        Assert.True(SkillTriggerEvaluator.MatchesAll([targetIsPlayer], duelEncounter.SideB[0], duelEncounter.SideA[0],
            duelEncounter.SideB, duelEncounter.SideA));
        Assert.True(SkillTriggerEvaluator.MatchesAll([enemiesHasPlayer], duelEncounter.SideB[0], duelEncounter.SideA[0],
            duelEncounter.SideB, duelEncounter.SideA));

        var partyEncounter = CombatEncounterState.CreateAllied("party", 2,
            [
                new CombatantTemplate(CreateStats()),
                new CombatantTemplate(CreateStats()),
                new CombatantTemplate(CreateStats(), IsSummon: true)
            ],
            selfIndex: 0,
            [new CombatantTemplate(CreateStats(), DefinitionId: "enemy.test", Rank: CombatMonsterRank.Minion)]);
        Assert.False(partyEncounter.IsSymmetric);
        Assert.True(partyEncounter.PlayerAllies[0].IsPlayer);
        Assert.True(partyEncounter.PlayerAllies[1].IsPlayer);
        Assert.False(partyEncounter.PlayerAllies[2].IsPlayer);
        Assert.True(partyEncounter.PlayerAllies[2].IsSummon);
        Assert.False(partyEncounter.Enemies[0].IsPlayer);
        Assert.True(partyEncounter.Enemies[0].IsMonster);
    }

    [Fact]
    public void ValidateAndCopyTrigger_RequiresExplicitFiniteValueAndWhitelistsFields()
    {
        var knownBuffs = new HashSet<string>(StringComparer.Ordinal) { "buff.zhixue" };
        Assert.Throws<Domain.Common.DomainException>(() => SkillTriggerEvaluator.ValidateTrigger(
            Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than"}"""), knownBuffs));
        Assert.Throws<Domain.Common.DomainException>(() => SkillTriggerEvaluator.ValidateTrigger(
            Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than","value":"50"}"""), knownBuffs));

        var dirtyNumeric = Json("""{"dependency":"self","condition":"buff-stacks","comparator":"greater-than","value":2,"buffId":"buff.zhixue","abilityId":999,"extra":"drop"}""");
        SkillTriggerEvaluator.ValidateTrigger(dirtyNumeric, knownBuffs);
        var cleanNumeric = SkillTriggerEvaluator.CopyValidatedTrigger(dirtyNumeric);
        Assert.Equal(2, cleanNumeric.GetProperty("value").GetDouble());
        Assert.Equal("buff.zhixue", cleanNumeric.GetProperty("buffId").GetString());
        Assert.False(cleanNumeric.TryGetProperty("abilityId", out _));
        Assert.False(cleanNumeric.TryGetProperty("extra", out _));

        var dirtyBool = Json("""{"dependency":"self","condition":"is-boss","comparator":"is-active","value":123,"buffId":456,"extra":true}""");
        SkillTriggerEvaluator.ValidateTrigger(dirtyBool, knownBuffs);
        var cleanBool = SkillTriggerEvaluator.CopyValidatedTrigger(dirtyBool);
        Assert.Equal(0, cleanBool.GetProperty("value").GetDouble());
        Assert.False(cleanBool.TryGetProperty("buffId", out _));
        Assert.False(cleanBool.TryGetProperty("extra", out _));
    }

    [Fact]
    public void CastingRemainingSeconds_ValidationAndCopyBoundaries()
    {
        var knownBuffs = new HashSet<string>(StringComparer.Ordinal);
        // 合法：self / target-enemy / target + 5 种数值比较符 + 非负有限值
        var validSelf = Json("""{"dependency":"self","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":1.5,"logic":"or","extra":"drop"}""");
        var validTarget = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"greater-than","value":0,"logic":"and"}""");
        var validAlias = Json("""{"dependency":"target","condition":"casting-remaining-seconds","comparator":"equal","value":2.25}""");
        SkillTriggerEvaluator.ValidateTrigger(validSelf, knownBuffs);
        SkillTriggerEvaluator.ValidateTrigger(validTarget, knownBuffs);
        SkillTriggerEvaluator.ValidateTrigger(validAlias, knownBuffs);

        // 复制清洗：首条强制剥离 logic，非首条仅 "or" 落盘
        var firstClean = SkillTriggerEvaluator.CopyValidatedTrigger(validSelf, isFirst: true);
        Assert.Equal(1.5, firstClean.GetProperty("value").GetDouble());
        Assert.False(firstClean.TryGetProperty("logic", out _));
        Assert.False(firstClean.TryGetProperty("extra", out _));

        var secondOrClean = SkillTriggerEvaluator.CopyValidatedTrigger(validSelf, isFirst: false);
        Assert.Equal("or", secondOrClean.GetProperty("logic").GetString());

        var secondAndClean = SkillTriggerEvaluator.CopyValidatedTrigger(validTarget, isFirst: false);
        Assert.False(secondAndClean.TryGetProperty("logic", out _));

        // 非法作用域 / 比较符 / 负数阈值 / 缺失阈值 / 非法 logic
        Assert.Throws<Domain.Common.DomainException>(() => SkillTriggerEvaluator.ValidateTrigger(
            Json("""{"dependency":"enemy","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":1}"""), knownBuffs));
        Assert.Throws<Domain.Common.DomainException>(() => SkillTriggerEvaluator.ValidateTrigger(
            Json("""{"dependency":"battle","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":1}"""), knownBuffs));
        Assert.Throws<Domain.Common.DomainException>(() => SkillTriggerEvaluator.ValidateTrigger(
            Json("""{"dependency":"ally-lowest-hp","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":1}"""), knownBuffs));
        Assert.Throws<Domain.Common.DomainException>(() => SkillTriggerEvaluator.ValidateTrigger(
            Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"is-active","value":1}"""), knownBuffs));
        Assert.Throws<Domain.Common.DomainException>(() => SkillTriggerEvaluator.ValidateTrigger(
            Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"is-inactive-hold-basic","value":1}"""), knownBuffs));
        Assert.Throws<Domain.Common.DomainException>(() => SkillTriggerEvaluator.ValidateTrigger(
            Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":-0.1}"""), knownBuffs));
        Assert.Throws<Domain.Common.DomainException>(() => SkillTriggerEvaluator.ValidateTrigger(
            Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"less-than-equal"}"""), knownBuffs));
        Assert.Throws<Domain.Common.DomainException>(() => SkillTriggerEvaluator.ValidateTrigger(
            Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":50,"logic":"xor"}"""), knownBuffs));
    }

    [Fact]
    public void CastingRemainingSeconds_EvaluatesNormalCastChannelAndStrictFalseWhenIdle()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var tiangang = catalog.Abilities["ability.tiangang-duanyue"];
        var leijie = catalog.Abilities["ability.leijie"];
        var instant = Json("""{"id":"ability.test-instant","name":"瞬发","castMilliseconds":0,"cooldownMilliseconds":1000}""");
        var internalAbility = Json("""{"id":"ability.test-internal","name":"内功","discipline":"internal","castMilliseconds":3000}""");

        var caster = new CombatantState("player", CreateStats(1000, 1000));
        var target = new CombatantState("enemy:0", CreateStats(1000, 1000),
            [new SkillSlot(tiangang, Triggers: []), new SkillSlot(leijie, Triggers: []), new SkillSlot(instant, Triggers: []), new SkillSlot(internalAbility, Triggers: [])]);
        var allies = new[] { caster };
        var enemies = new[] { target };

        var le15 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":1.5}""");
        var lt15 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"less-than","value":1.5}""");
        var eq15 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"equal","value":1.5}""");
        var ge15 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"greater-than-equal","value":1.5}""");
        var gt15 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"greater-than","value":1.5}""");
        var le10 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":10.0}""");
        var eq0 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"equal","value":0.0}""");

        // 1. 普通吟唱技能：NextAttackAtSeconds = 5.0，elapsed = 3.5 -> 剩余 1.5s
        target.PendingSkillIndex = 0;
        target.NextAttackAtSeconds = 5.0;
        target.PendingActionDurationSeconds = 4.0;
        Assert.Equal(1.5, SkillTriggerEvaluator.ReadCastingRemainingSeconds(target, 3.5, castingVisible: true), 6);
        Assert.True(SkillTriggerEvaluator.MatchesAll([le15], caster, target, allies, enemies, 3.5));
        Assert.False(SkillTriggerEvaluator.MatchesAll([lt15], caster, target, allies, enemies, 3.5));
        Assert.True(SkillTriggerEvaluator.MatchesAll([eq15], caster, target, allies, enemies, 3.5));
        Assert.True(SkillTriggerEvaluator.MatchesAll([ge15], caster, target, allies, enemies, 3.5));
        Assert.False(SkillTriggerEvaluator.MatchesAll([gt15], caster, target, allies, enemies, 3.5));
        Assert.True(SkillTriggerEvaluator.MatchesAll([lt15], caster, target, allies, enemies, 3.51));
        Assert.True(SkillTriggerEvaluator.MatchesAll([gt15], caster, target, allies, enemies, 3.49));

        // 2. 引导技能（雷劫 10 跳）：通过 buff.leijie 层数表示剩余跳数 4，单跳 0.5s，当前跳剩 0.3s -> 总剩 0.3 + 3*0.5 = 1.8s
        target.PendingSkillIndex = 1;
        target.SetBuff(new CombatBuffState("buff.leijie", ExpiresAtSeconds: 100, Stacks: 4, Name: "雷劫"));
        target.PendingActionDurationSeconds = 0.5;
        target.NextAttackAtSeconds = 10.3;
        Assert.Equal(1.8, SkillTriggerEvaluator.ReadCastingRemainingSeconds(target, 10.0, castingVisible: true), 6);
        Assert.False(SkillTriggerEvaluator.MatchesAll([le15], caster, target, allies, enemies, 10.0));
        // 推进到下一跳（剩余 3 跳，当前跳剩 0.5s -> 总剩 1.5s）
        target.SetBuff(new CombatBuffState("buff.leijie", ExpiresAtSeconds: 100, Stacks: 3, Name: "雷劫"));
        target.NextAttackAtSeconds = 10.8;
        Assert.Equal(1.5, SkillTriggerEvaluator.ReadCastingRemainingSeconds(target, 10.3, castingVisible: true), 6);
        Assert.True(SkillTriggerEvaluator.MatchesAll([le15], caster, target, allies, enemies, 10.3));

        // 3. 严格红线：普攻、瞬发、内功、阵亡、无目标、非战斗态(castingVisible=false) 一律返回 false（含 <= 10 与 = 0）
        void AssertAllComparatorsFalse(CombatantState? observed, double elapsed, bool visible = true)
        {
            Assert.False(SkillTriggerEvaluator.MatchesAll([le10], caster, observed, allies, enemies, elapsed, visible));
            Assert.False(SkillTriggerEvaluator.MatchesAll([lt15], caster, observed, allies, enemies, elapsed, visible));
            Assert.False(SkillTriggerEvaluator.MatchesAll([eq0], caster, observed, allies, enemies, elapsed, visible));
            Assert.False(SkillTriggerEvaluator.MatchesAll([ge15], caster, observed, allies, enemies, elapsed, visible));
            Assert.False(SkillTriggerEvaluator.MatchesAll([gt15], caster, observed, allies, enemies, elapsed, visible));
        }

        // 普攻 (PendingSkillIndex = -1)
        target.PendingSkillIndex = -1;
        target.ReplaceBuffs(null);
        AssertAllComparatorsFalse(target, 3.5);

        // 瞬发技能 (castMilliseconds = 0)
        target.PendingSkillIndex = 2;
        AssertAllComparatorsFalse(target, 3.5);

        // 内功技能
        target.PendingSkillIndex = 3;
        AssertAllComparatorsFalse(target, 3.5);

        // 合法吟唱但目标阵亡
        target.PendingSkillIndex = 0;
        target.Hitpoints = 0;
        AssertAllComparatorsFalse(target, 3.5);

        // 合法吟唱存活但非战斗态（castingVisible = false）
        target.Hitpoints = 500;
        AssertAllComparatorsFalse(target, 3.5, visible: false);

        // 无目标
        AssertAllComparatorsFalse(null, 3.5);

        // 显式投影覆盖（消耗品边界评估场景）：NaN 时严禁误触发，有限值按投影判定
        var projectedIdle = new CombatantState("enemy:proj", CreateStats(1000, 1000)) { ProjectedCastingRemainingSeconds = double.NaN };
        AssertAllComparatorsFalse(projectedIdle, 3.5);
        var projectedActive = new CombatantState("enemy:proj2", CreateStats(1000, 1000)) { ProjectedCastingRemainingSeconds = 1.2 };
        Assert.True(SkillTriggerEvaluator.MatchesAll([le15], caster, projectedActive, allies, [projectedActive], 3.5));
    }

    [Fact]
    public void LogicAndOrPrecedenceAndShortCircuit_EvaluatesDnfCorrectly()
    {
        var caster = new CombatantState("player", CreateStats(100, 100)) { Hitpoints = 40, Manapoints = 80 };
        var allies = new[] { caster };
        // T: hp <= 50 (40 <= 50), F: hp > 60 (40 > 60), T2: mp >= 70 (80 >= 70), F2: mp < 50 (80 < 50)
        var t1 = Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":50}""");
        var f1 = Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"greater-than","value":60}""");
        var t2And = Json("""{"dependency":"self","condition":"current-mana-percentage","comparator":"greater-than-equal","value":70,"logic":"and"}""");
        var f2And = Json("""{"dependency":"self","condition":"current-mana-percentage","comparator":"less-than","value":50,"logic":"and"}""");
        var t2Or = Json("""{"dependency":"self","condition":"current-mana-percentage","comparator":"greater-than-equal","value":70,"logic":"or"}""");
        var f2Or = Json("""{"dependency":"self","condition":"current-mana-percentage","comparator":"less-than","value":50,"logic":"or"}""");

        // AND 高于 OR：
        // (F && T) || T -> true
        Assert.True(SkillTriggerEvaluator.MatchesAll([f1, t2And, t2Or], caster, null, allies, []));
        // T || (F && F) -> true（首组为真立即短路）
        Assert.True(SkillTriggerEvaluator.MatchesAll([t1, f2Or, f2And], caster, null, allies, []));
        // F || (T && F) -> false（首组假，第二组因末尾 F 而假）
        Assert.False(SkillTriggerEvaluator.MatchesAll([f1, t2Or, f2And], caster, null, allies, []));
        // (F && F) || (T && T) -> true
        Assert.True(SkillTriggerEvaluator.MatchesAll([f1, f2And, t2Or, t2And], caster, null, allies, []));
        // (T && F) || (F && T) -> false
        Assert.False(SkillTriggerEvaluator.MatchesAll([t1, f2And, f2Or, t2And], caster, null, allies, []));
        // F || F || T -> true
        Assert.True(SkillTriggerEvaluator.MatchesAll([f1, f2Or, t2Or], caster, null, allies, []));
        // 首条若误带 logic:"or" 仍作为首组起点正常求值
        Assert.True(SkillTriggerEvaluator.MatchesAll([t2Or, t2And], caster, null, allies, []));
        Assert.False(SkillTriggerEvaluator.MatchesAll([f2Or, t2And], caster, null, allies, []));
    }

    [Fact]
    public void CastingRemainingSeconds_WakeSecondsAndWakeMask()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var tiangang = catalog.Abilities["ability.tiangang-duanyue"];
        var leijie = catalog.Abilities["ability.leijie"];
        var caster = new CombatantState("player", CreateStats(1000, 1000));
        var target = new CombatantState("enemy:0", CreateStats(1000, 1000),
            [new SkillSlot(tiangang, Triggers: []), new SkillSlot(leijie, Triggers: [])]);

        var le15 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":1.5}""");
        var lt15 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"less-than","value":1.5}""");
        var eq15 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"equal","value":1.5}""");
        var ge15 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"greater-than-equal","value":1.5}""");

        // 1. 普通读条：NextAttack = 6.0，elapsed = 3.0 -> 剩余 3.0s
        target.PendingSkillIndex = 0;
        target.NextAttackAtSeconds = 6.0;
        target.PendingActionDurationSeconds = 4.0;
        Assert.Equal(4.5, SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([le15], caster, target, 3.0, castingVisible: true), 5);
        Assert.Equal(4.5 + 1e-6, SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([lt15], caster, target, 3.0, castingVisible: true), 5);
        Assert.Equal(4.5, SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([eq15], caster, target, 3.0, castingVisible: true), 5);
        Assert.True(double.IsPositiveInfinity(SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([ge15], caster, target, 3.0, castingVisible: true)));
        // 已经满足 <= 1.5 时不再插额外唤醒点
        Assert.True(double.IsPositiveInfinity(SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([le15], caster, target, 4.6, castingVisible: true)));

        // 2. 引导技能：剩余 4 跳（buff.leijie=4），每跳 0.5s，当前跳还剩 0.3s（总剩 1.8s）
        target.PendingSkillIndex = 1;
        target.SetBuff(new CombatBuffState("buff.leijie", ExpiresAtSeconds: 100, Stacks: 4, Name: "雷劫"));
        target.PendingActionDurationSeconds = 0.5;
        target.NextAttackAtSeconds = 10.3;
        var le16 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":1.6}""");
        var le12 = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":1.2}""");
        // 落在当前跳内（需再走 0.2s < 0.3s）-> 10.2
        Assert.Equal(10.2, SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([le16], caster, target, 10.0, castingVisible: true), 5);
        // 跨越当前跳（需再走 0.6s > 0.3s）-> +∞，等待下一跳自然重算
        Assert.True(double.IsPositiveInfinity(SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([le12], caster, target, 10.0, castingVisible: true)));

        // 3. WakeMask 正确订阅 Casting | Alive | Buff + BattleFact.Elapsed + RequiresLiveSkillCheck
        var mask = TriggerWakePlanner.ResolveMask([le15], selfInEnemies: false);
        Assert.Equal(UnitChannel.None, mask.Self);
        Assert.True((mask.Facts & BattleFact.Elapsed) != 0);
        Assert.True((mask.EnemySide & (UnitChannel.Casting | UnitChannel.Alive | UnitChannel.Buff)) == (UnitChannel.Casting | UnitChannel.Alive | UnitChannel.Buff));
        Assert.True(mask.RequiresLiveSkillCheck);
    }
}
