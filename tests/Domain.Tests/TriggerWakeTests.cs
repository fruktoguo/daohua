using System.Text.Json;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 触发条件→依赖事实注册表（TASK-20261112-15）的词表全量覆盖与唤醒语义门禁：
/// 每条合法（对象, 条件）对必须映射为选择性订阅而非全量兜底；词表外输入必须兜底全量，
/// 杜绝「漏注册即永不唤醒」。映射正确性以 SkillTriggerEvaluator 读取的可变输入为准。
/// </summary>
public sealed class TriggerWakeTests
{
    private static JsonElement Trigger(string dependency, string condition, string comparator = "less-than",
        double value = 50, string? buffId = null)
    {
        var json = "{\"dependency\":\"" + dependency + "\",\"condition\":\"" + condition
            + "\",\"comparator\":\"" + comparator + "\","
            + (buffId is null ? "\"value\":" + value : "\"buffId\":\"" + buffId + "\"") + "}";
        return JsonDocument.Parse(json).RootElement.Clone();
    }

    /// <summary>求值器词表内全部合法（单体对象, 单体条件）对必须映射为选择性订阅。</summary>
    [Fact]
    public void UnitDependencyConditions_AllResolveSelective()
    {
        string[] units = ["self", "target", "target-enemy", "ally-lowest-hp", "ally-highest-hp",
            "enemy-lowest-hp", "enemy-highest-hp"];
        string[] numeric = ["current-hp", "missing-hp", "current-hp-percentage", "missing-hp-percentage",
            "current-mana", "missing-mana", "current-mana-percentage", "missing-mana-percentage", "buff-stacks"];
        string[] boolean = ["is-player", "is-elite", "is-boss", "is-summon",
            "stun-status", "blind-status", "silence-status"];
        foreach (var dep in units)
        {
            foreach (var cond in numeric)
            {
                var mask = TriggerWakePlanner.ResolveMask([Trigger(dep, cond, buffId: cond == "buff-stacks" ? "b1" : null)], false);
                Assert.False(mask.Facts == (BattleFact)0xFF, $"{dep}/{cond} 词表内条件不得兜底全量");
            }
            foreach (var cond in boolean)
            {
                var mask = TriggerWakePlanner.ResolveMask(
                    [Trigger(dep, cond, "is-active")], false);
                Assert.False(mask.Facts == (BattleFact)0xFF, $"{dep}/{cond} 词表内条件不得兜底全量");
            }
        }
    }

    /// <summary>集合对象词表内全部条件必须映射为选择性订阅（含集合事实位）。</summary>
    [Fact]
    public void SetDependencyConditions_AllResolveSelectiveWithSetFact()
    {
        string[] deps = ["ally", "allies", "enemy", "enemies"];
        string[] conditions = ["alive-count", "dead-count", "total-count", "total-hp-percentage",
            "total-mana-percentage", "lowest-hp-percentage", "highest-hp-percentage",
            "has-player", "has-elite", "has-boss", "has-summon"];
        foreach (var dep in deps)
            foreach (var cond in conditions)
            {
                var mask = TriggerWakePlanner.ResolveMask(
                    [Trigger(dep, cond, cond.StartsWith("has-") ? "is-active" : "less-than")], false);
                var expectedList = dep is "ally" or "allies" ? BattleFact.AllyList : BattleFact.EnemyList;
                Assert.True((mask.Facts & expectedList) != 0,
                    $"{dep}/{cond} 必须订阅集合事实位");
                Assert.False(mask.Facts == (BattleFact)0xFF, $"{dep}/{cond} 词表内条件不得兜底全量");
            }
    }

    /// <summary>battle/elapsed-seconds 订阅时钟事实位（每边界恒置位，等价旧全扫语义）。</summary>
    [Fact]
    public void BattleElapsedCondition_SubscribesElapsed()
    {
        var mask = TriggerWakePlanner.ResolveMask([Trigger("battle", "elapsed-seconds", "greater-than-equal", 3)], false);
        Assert.Equal(BattleFact.Elapsed, mask.Facts);
        Assert.True(mask.IsEmpty == false);
    }

    /// <summary>词表外/非法输入必须兜底全量订阅（永不漏唤醒）。</summary>
    [Fact]
    public void UnknownConditions_FallBackToFull()
    {
        var badDep = TriggerWakePlanner.ResolveMask([Trigger("mystery", "current-hp")], false);
        Assert.True(badDep.WakesOn(CombatFactDelta.Full, 0));
        var badCond = TriggerWakePlanner.ResolveMask([Trigger("self", "moon-phase")], false);
        Assert.Equal((UnitChannel)0xFF, badCond.Self == 0 ? badCond.AllySide : badCond.Self | badCond.AllySide | badCond.EnemySide);
        Assert.Equal((BattleFact)0xFF, badCond.Facts);
        var nonObject = JsonDocument.Parse("\"oops\"").RootElement;
        var mask = TriggerWakePlanner.ResolveMask([nonObject], false);
        Assert.Equal((BattleFact)0xFF, mask.Facts);
    }

    /// <summary>自身血量变化只唤醒订阅血量/集合的槽，不唤醒纯灵力订阅的槽。</summary>
    [Fact]
    public void WakeDelta_SelectivelyWakesSubscribedSlots()
    {
        var hpMask = TriggerWakePlanner.ResolveMask([Trigger("self", "current-hp-percentage")], false);
        var manaMask = TriggerWakePlanner.ResolveMask([Trigger("self", "current-mana-percentage")], false);
        var eliteMask = TriggerWakePlanner.ResolveMask([Trigger("enemy", "has-elite", "is-active")], false);
        var delta = new CombatFactDelta
        {
            Allies = [UnitChannel.Hp],
            Enemies = [UnitChannel.None],
            AllyUnion = UnitChannel.Hp,
            EnemyUnion = UnitChannel.None,
            Facts = BattleFact.Elapsed,
        };
        Assert.True(hpMask.WakesOn(delta, 0));
        Assert.False(manaMask.WakesOn(delta, 0));
        Assert.False(eliteMask.WakesOn(delta, 0));
    }

    /// <summary>集火目标条件对敌方存活翻转与威胁变化敏感，对友方灵力变化无感。</summary>
    [Fact]
    public void TargetEnemyCondition_WakesOnEnemyThreatAndAlive()
    {
        var mask = TriggerWakePlanner.ResolveMask([Trigger("target-enemy", "current-hp-percentage")], false);
        var threatDelta = new CombatFactDelta
        {
            Allies = [UnitChannel.None], Enemies = [UnitChannel.Threat],
            AllyUnion = UnitChannel.None, EnemyUnion = UnitChannel.Threat,
        };
        var manaDelta = new CombatFactDelta
        {
            Allies = [UnitChannel.Mana], Enemies = [UnitChannel.None],
            AllyUnion = UnitChannel.Mana, EnemyUnion = UnitChannel.None,
        };
        Assert.True(mask.WakesOn(threatDelta, 0));
        Assert.False(mask.WakesOn(manaDelta, 0));
        Assert.True((mask.Facts & BattleFact.EnemyList) != 0);
    }

    [Fact]
    public void LiveShieldState_WakesOnGainAndBreakWithoutABuffChange()
    {
        var stats = CombatantStats.Create(1_000, 50, 10, 1);
        var encounter = CombatEncounterState.CreateAllied("wake.shield", 51,
            [new CombatantTemplate(stats)], 0, [new CombatantTemplate(stats)]);
        var target = encounter.Enemies[0];
        var tracker = new CombatFactTracker(encounter);
        var shield = Trigger("target-enemy", "buff-stacks", "greater-than", buffId: "status.shield");
        var shieldMask = TriggerWakePlanner.ResolveMask([shield], false);
        var buffMask = TriggerWakePlanner.ResolveMask([Trigger("target-enemy", "buff-stacks", buffId: "buff.xuanyuan")], false);
        bool IsMatch() => SkillTriggerEvaluator.MatchesAll([shield], encounter.Player, target, encounter.PlayerAllies, encounter.Enemies);

        Assert.False(IsMatch());
        target.Shield = 25;
        var gained = tracker.Advance(encounter);
        Assert.True(shieldMask.WakesOn(gained, 0));
        Assert.False(buffMask.WakesOn(gained, 0));
        Assert.True(IsMatch());
        Assert.Empty(target.Buffs);

        target.Shield = 0;
        Assert.True(shieldMask.WakesOn(tracker.Advance(encounter), 0));
        Assert.False(IsMatch());
    }

    [Theory]
    [InlineData(0, 25, 1)]
    [InlineData(25, 0, 0)]
    public void ShieldCondition_SkillDecisionReadsSameBoundaryValueBeforeWakeFold(
        double initialShield, double settledShield, double requiredPresence)
    {
        var stats = CombatantStats.Create(1_000, 50, 10, 1);
        var ability = JsonSerializer.SerializeToElement(new { id = "ability.test", castMilliseconds = 1000 });
        var trigger = JsonSerializer.SerializeToElement(new
        {
            dependency = "target-enemy", condition = "buff-stacks", comparator = "equal",
            buffId = "status.shield", value = requiredPresence
        });
        var slot = new SkillSlot(ability, 1, [trigger]);
        var encounter = CombatEncounterState.CreateAllied("wake.shield.decision", 51,
            [new CombatantTemplate(stats, [slot])], 0, [new CombatantTemplate(stats)]);
        var caster = encounter.Player;
        var target = encounter.Enemies[0];
        target.Shield = initialShield;
        _ = new CombatFactTracker(encounter);
        CombatActSystem.DecideNextAction(encounter, caster, encounter.PlayerAllies, encounter.Enemies, target);
        Assert.Equal(-1, caster.PendingSkillIndex);

        // 结算已更新盾值，但同刻的边界收尾还没有折叠事实增量。
        target.Shield = settledShield;
        CombatActSystem.DecideNextAction(encounter, caster, encounter.PlayerAllies, encounter.Enemies, target);
        Assert.Equal(0, caster.PendingSkillIndex);
    }

    /// <summary>敌方施放方的订阅位折算到遭遇绝对侧：enemy caster 的 ally 依赖落在 EnemySide。</summary>
    [Fact]
    public void EnemyCasterMask_SwapsSides()
    {
        var mask = TriggerWakePlanner.ResolveMask([Trigger("ally", "alive-count", "greater-than-equal", 1)], true);
        Assert.True(mask.SelfInEnemies);
        Assert.True((mask.Facts & BattleFact.EnemyList) != 0);
        Assert.True(mask.EnemySide != 0);
    }

    /// <summary>追踪器逐边界 diff：血量翻转产生 Hp 增量，无变化边界产空增量。</summary>
    [Fact]
    public void FactTracker_DiffsHpAndEmptyBoundaries()
    {
        var stats = CombatantStats.Create(5_000, 50, 10, 1.0);
        var encounter = CombatEncounterState.CreateAllied("wake.test", 42,
            [new CombatantTemplate(stats)], 0, [new CombatantTemplate(stats)]);
        var tracker = new CombatFactTracker(encounter);
        // 无变化边界：只有时钟事实。
        var d0 = tracker.Advance(encounter);
        Assert.Equal(BattleFact.Elapsed, d0.Facts);
        Assert.Equal(UnitChannel.None, d0.AllyUnion);
        // 血量翻转：产生 Hp 通道增量。
        encounter.PlayerAllies[0].Hitpoints = 2_000;
        var d1 = tracker.Advance(encounter);
        Assert.True((d1.Allies![0] & UnitChannel.Hp) != 0);
        Assert.True((d1.AllyUnion & UnitChannel.Hp) != 0);
        Assert.True((d1.EnemyUnion & UnitChannel.Hp) == 0);
    }

    [Fact]
    public void FactTrackerReusesOnlyUnchangedBuffsAndDetectsFrozenTimers()
    {
        var stats = CombatantStats.Create(500, 10, 0, 1);
        var encounter = CombatEncounterState.Create("wake.frozen", 17, new(stats), [new(stats)]);
        var unit = encounter.Player;
        unit.AddBuff(new("buff.clock", 12, 2));
        unit.AddBuff(new("buff.freeze", 4, 1, Effects: [new(BuffEffectChannel.FreezeUnitClock, 1)]));
        var tracker = new CombatFactTracker(encounter);
        Assert.Equal(UnitChannel.None, tracker.Advance(encounter).AllyUnion);
        unit.ShiftTimersForTimeFreeze(1, 2);
        Assert.Equal(14, unit.Buffs.Single(b => b.BuffId == "buff.clock").ExpiresAtSeconds);
        Assert.Equal(4, unit.Buffs.Single(b => b.BuffId == "buff.freeze").ExpiresAtSeconds);
        Assert.Equal(UnitChannel.Buff, tracker.Advance(encounter).AllyUnion);
        Assert.Equal(UnitChannel.None, tracker.Advance(encounter).AllyUnion);
        unit.SetBuff(new("buff.clock", 14, 2));
        // 即使发生过写入，也由实值差量决定唤醒，不可只比较修订号。
        Assert.Equal(UnitChannel.None, tracker.Advance(encounter).AllyUnion);
        unit.Hitpoints--;
        Assert.Equal(UnitChannel.Hp, tracker.Advance(encounter).AllyUnion);
    }

    /// <summary>常驻 Buff（double.MaxValue / +Infinity）必须排除出过期时间戳求合，避免溢出 +Infinity 或吞没限时 Buff 续期变化。</summary>
    [Fact]
    public void FactTracker_PermanentBuffDoesNotOverflowOrSwallowTimedBuffChanges()
    {
        var stats = CombatantStats.Create(5_000, 50, 10, 1.0);
        var encounter = CombatEncounterState.CreateAllied("wake.perm", 43,
            [new CombatantTemplate(stats)], 0, [new CombatantTemplate(stats)]);
        encounter.PlayerAllies[0].AddBuff(new CombatBuffState("formation.perm1", double.MaxValue, 1, "永驻阵一"));
        encounter.PlayerAllies[0].AddBuff(new CombatBuffState("formation.perm2", double.MaxValue, 1, "永驻阵二"));
        encounter.PlayerAllies[0].AddBuff(new CombatBuffState("buff.timed", 10.0, 1, "限时增益"));

        var tracker = new CombatFactTracker(encounter);
        // 仅刷新限时 Buff 到期时间（同层数、同总数）：若被 MaxValue 吞没会漏置 UnitChannel.Buff
        encounter.PlayerAllies[0].SetBuff(new CombatBuffState("buff.timed", 15.0, 1, "限时增益"));
        var d1 = tracker.Advance(encounter);
        Assert.True((d1.Allies![0] & UnitChannel.Buff) != 0);
        Assert.True((d1.AllyUnion & UnitChannel.Buff) != 0);

        // 增删常驻 Buff 亦必须立即置位 UnitChannel.Buff
        encounter.PlayerAllies[0].RemoveBuffsWhere(b => b.BuffId == "formation.perm2");
        var d2 = tracker.Advance(encounter);
        Assert.True((d2.Allies![0] & UnitChannel.Buff) != 0);
    }

    /// <summary>
    /// 同数量、同层数、同为常驻的 Buff 原地替换（如 1 层常驻 buff.woyaodashige 替换为 1 层常驻 buff.dantiaowang）
    /// 必须通过条目级 BuffSignature 唤醒 UnitChannel.Buff，且仅调换 Buff 顺序时签名保持顺序无关不误唤醒。
    /// </summary>
    [Fact]
    public void FactTracker_SameCountPermanentBuffReplacement_WakesBuffChannel_AndOrderIsInvariant()
    {
        var stats = CombatantStats.Create(5_000, 50, 10, 1.0);
        var encounter = CombatEncounterState.CreateAllied("wake.perm.replace", 44,
            [new CombatantTemplate(stats)], 0, [new CombatantTemplate(stats)]);
        var self = encounter.PlayerAllies[0];
        self.AddBuff(new CombatBuffState("buff.woyaodashige", double.MaxValue, 1, "我要打十个"));

        var mask = TriggerWakePlanner.ResolveMask(
            [Trigger("self", "buff-stacks", "greater-than-equal", value: 1, buffId: "buff.dantiaowang")], false);
        var tracker = new CombatFactTracker(encounter);

        self.RemoveBuffsWhere(b => b.BuffId == "buff.woyaodashige");
        self.AddBuff(new CombatBuffState("buff.dantiaowang", double.MaxValue, 1, "单挑王"));
        var replaced = tracker.Advance(encounter);
        Assert.True((replaced.Allies![0] & UnitChannel.Buff) != 0);
        Assert.True(mask.WakesOn(replaced, 0));

        // 再加入一条限时 Buff 后仅交换两条 Buff 的存储顺序：顺序无关聚合不得误报 UnitChannel.Buff。
        self.AddBuff(new CombatBuffState("buff.xuanyuan", 12.5, 2, "玄元"));
        _ = tracker.Advance(encounter);
        self.RemoveBuffsWhere(_ => true);
        self.AddBuff(new CombatBuffState("buff.xuanyuan", 12.5, 2, "玄元"));
        self.AddBuff(new CombatBuffState("buff.dantiaowang", double.MaxValue, 1, "单挑王"));
        var reordered = tracker.Advance(encounter);
        Assert.Equal(UnitChannel.None, reordered.Allies![0] & UnitChannel.Buff);
    }
}
