using System.Text.Json;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Common;
using Domain.Combat;
using Domain.GameData;

namespace DaoHua.Ecs;

/// <summary>
/// 无外部随机副作用的确定性战斗推进引擎。
/// 相同的初始属性与时间推进必得完全一致的伤害和事件序列，供客户端预测回放与服务端权威核验。
/// </summary>
public static class DeterministicCombatEngine
{
    /// <summary>单次推进最多产出的战斗事件上限，防止攻速异常引发死循环</summary>
    public const int MaxEventsPerAdvance = Systems.CombatEventAdvanceSystem.MaxEventsPerAdvance;

    /// <summary>初始化 1v1 基础属性战斗遭遇并完成双方开场动作决策。</summary>
    public static CombatEncounterState Start(string encounterId, long seed, CombatantStats player, CombatantStats enemy,
        double playerRespawnSeconds = 0)
        => Systems.CombatEventAdvanceSystem.Start(encounterId, seed, player, enemy, playerRespawnSeconds);

    /// <summary>初始化单玩家对阵多敌方模板的战斗遭遇并完成开场动作决策。</summary>
    public static CombatEncounterState Start(string encounterId, long seed, CombatantStats player,
        IReadOnlyList<CombatantTemplate> enemies, double playerRespawnSeconds = 0)
        => Systems.CombatEventAdvanceSystem.Start(encounterId, seed, player, enemies, playerRespawnSeconds);

    /// <summary>初始化含技能模板的单玩家对阵多敌方战斗遭遇并完成开场动作决策。</summary>
    public static CombatEncounterState Start(string encounterId, long seed, CombatantTemplate player,
        IReadOnlyList<CombatantTemplate> enemies, double playerRespawnSeconds = 0)
        => Systems.CombatEventAdvanceSystem.Start(encounterId, seed, player, enemies, playerRespawnSeconds);

    /// <summary>初始化包含多友方盟友的组队战斗遭遇并完成全员开场动作决策。</summary>
    public static CombatEncounterState StartAllied(string encounterId, long seed,
        IReadOnlyList<CombatantTemplate> allies, int selfIndex,
        IReadOnlyList<CombatantTemplate> enemies, double playerRespawnSeconds = 0)
        => Systems.CombatEventAdvanceSystem.StartAllied(encounterId, seed, allies, selfIndex, enemies, playerRespawnSeconds);

    /// <summary>查询遭遇在 targetSeconds 内的下一个自然战斗边界（秒）。</summary>
    public static double NextBoundarySeconds(CombatEncounterState encounter, double targetSeconds)
        => Systems.CombatEventAdvanceSystem.NextBoundarySeconds(encounter, targetSeconds);

    /// <summary>推进单个自然战斗边界并返回本边界产出的事件与结果。</summary>
    public static CombatAdvanceResult AdvanceOneBoundary(CombatEncounterState encounter, double targetSeconds,
        ICombatPhaseDispatcher? dispatcher = null, CombatEncounterComponent? host = null)
        => Systems.CombatEventAdvanceSystem.AdvanceOneBoundary(encounter, targetSeconds, dispatcher, host);

    /// <summary>沿自然边界连续推进战斗直至到达 targetSeconds 或战斗结束。</summary>
    public static CombatAdvanceResult AdvanceTo(CombatEncounterState encounter, double targetSeconds,
        ICombatPhaseDispatcher? dispatcher = null, CombatEncounterComponent? host = null)
        => Systems.CombatEventAdvanceSystem.AdvanceTo(encounter, targetSeconds, dispatcher, host);

    /// <summary>按存活敌人有效威胁权重抽取玩家攻击目标；全零威胁退化为等概率。</summary>
    /// <param name="encounter">遭遇战状态。</param>
    /// <param name="side">攻击方随机侧位（盟友按成员序固定分配，成员 0 沿用单人位 0）。</param>
    /// <param name="attackerCount">攻击方出手计数（确定性抽样的计数维度）。</param>
    /// <param name="channel">随机通道号（与其他判定隔离的抽样流）。</param>
    /// <returns>被选中的存活敌人；无存活敌人返回 null。</returns>
    public static CombatantState? SelectEnemyTarget(CombatEncounterState encounter, ulong side, double attackerCount, ulong channel)
        => SelectTarget(encounter.Enemies, encounter.Seed, side, attackerCount, channel);

    /// <summary>不可重复命中的多目标抽取：动态缩减概率池（Sequential Elimination）。</summary>
    /// <param name="encounter">遭遇战状态。</param>
    /// <param name="maxTargets">最多抽取目标数。</param>
    /// <param name="attackerCount">攻击方出手计数（确定性抽样的计数维度）。</param>
    /// <param name="channel">随机通道号；多目标逐位递增以隔离抽样流。</param>
    /// <returns>按抽取顺序排列的不重复存活敌人。</returns>
    public static IReadOnlyList<CombatantState> SelectEnemyTargets(CombatEncounterState encounter, ulong side, int maxTargets, double attackerCount, ulong channel)
        => SelectTargets(encounter.Enemies, maxTargets, encounter.Seed, side, attackerCount, channel, encounter: encounter);

    /// <summary>按有效威胁权重从任意存活目标列表抽取单个目标；全零威胁或忽略威胁时退化为等概率。</summary>
    /// <remarks>
    /// 免分配原地扫描：不物化存活列表，按 opponents 出现顺序执行轮盘抽样与均匀索引定位。
    /// </remarks>
    internal static CombatantState? SelectTarget(IReadOnlyList<CombatantState> opponents, long seed,
        ulong side, double count, ulong channel, bool ignoreThreat = false, CombatEncounterState? encounter = null)
    {
        var aliveCount = 0;
        var total = 0d;
        CombatantState? first = null;
        for (var i = 0; i < opponents.Count; i++)
        {
            var unit = opponents[i];
            if (!CombatDamageSettlement.IsTargetAlive(encounter, unit)) continue;
            first ??= unit;
            aliveCount++;
            total += unit.EffectiveThreat;
        }
        if (aliveCount == 0) return null;
        if (aliveCount == 1) return first;
        var roll = Roll(seed, side, count, channel);
        if (ignoreThreat || total <= 1e-12)
            return PickAliveAt(opponents, (int)Math.Min(aliveCount - 1, (long)(roll * aliveCount)), encounter);
        var ticket = roll * total;
        CombatantState? last = null;
        for (var i = 0; i < opponents.Count; i++)
        {
            var unit = opponents[i];
            if (!CombatDamageSettlement.IsTargetAlive(encounter, unit)) continue;
            last = unit;
            if (ticket < unit.EffectiveThreat) return unit;
            ticket -= unit.EffectiveThreat;
        }
        // 兜底返回最后一个存活单位：浮点累减误差使 ticket 始终非负时可达。
        return last;
    }

    /// <summary>不可重复命中的多目标抽取：动态缩减概率池（Sequential Elimination）。</summary>
    /// <remarks>
    /// 免分配原地扫描：每轮跳过已命中单位（引用比较），随机通道按 channel + result.Count 递增以隔离各次抽样流。
    /// </remarks>
    internal static IReadOnlyList<CombatantState> SelectTargets(IReadOnlyList<CombatantState> opponents, int maxTargets,
        long seed, ulong side, double count, ulong channel, bool ignoreThreatOnPrimary = false,
        CombatEncounterState? encounter = null)
    {
        var result = new List<CombatantState>(Math.Min(maxTargets, opponents.Count));
        while (result.Count < maxTargets)
        {
            var roll = Roll(seed, side, count, channel + (ulong)result.Count);
            var total = 0d;
            var aliveRemaining = 0;
            for (var i = 0; i < opponents.Count; i++)
            {
                var unit = opponents[i];
                if (!CombatDamageSettlement.IsTargetAlive(encounter, unit) || IsAlreadyPicked(result, unit)) continue;
                aliveRemaining++;
                total += unit.EffectiveThreat;
            }
            if (aliveRemaining == 0) break;
            CombatantState? chosen;
            if ((ignoreThreatOnPrimary && result.Count == 0) || total <= 1e-12)
            {
                chosen = PickAliveAt(opponents, result,
                    (int)Math.Min(aliveRemaining - 1, (long)(roll * aliveRemaining)), encounter);
            }
            else
            {
                var ticket = roll * total;
                chosen = null;
                for (var i = 0; i < opponents.Count; i++)
                {
                    var unit = opponents[i];
                    if (!CombatDamageSettlement.IsTargetAlive(encounter, unit) || IsAlreadyPicked(result, unit)) continue;
                    chosen = unit;
                    if (ticket < unit.EffectiveThreat) break;
                    ticket -= unit.EffectiveThreat;
                }
            }
            // aliveRemaining ≥ 1 保证 chosen 非空：均匀索引 wanted < aliveRemaining，轮盘至少记录首个候选。
            result.Add(chosen!);
        }
        return result;
    }

    /// <summary>返回血量比例最低的存活友方：按出现顺序严格较小者胜出，平局保留先见者，NaN 走 double.CompareTo 语义。</summary>
    internal static CombatantState? LowestHitpointsRatioAlly(IReadOnlyList<CombatantState> allies)
    {
        CombatantState? best = null;
        var bestRatio = double.PositiveInfinity;
        for (var i = 0; i < allies.Count; i++)
        {
            var unit = allies[i];
            if (!unit.IsAlive) continue;
            var ratio = unit.Hitpoints / unit.Stats.MaxHitpoints;
            if (best is null || ratio.CompareTo(bestRatio) < 0) { best = unit; bestRatio = ratio; }
        }
        return best;
    }

    /// <summary>判断单位列表中是否存在存活单位（无分配短路扫描）。</summary>
    internal static bool AnyAlive(IReadOnlyList<CombatantState> units)
    {
        for (var i = 0; i < units.Count; i++)
            if (units[i].IsAlive) return true;
        return false;
    }

    /// <summary>已命中集合查询：Sequential Elimination 候选数 ≤ 8，引用比较线性扫描无分配。</summary>
    private static bool IsAlreadyPicked(List<CombatantState> picked, CombatantState unit)
    {
        for (var i = 0; i < picked.Count; i++)
            if (ReferenceEquals(picked[i], unit)) return true;
        return false;
    }

    /// <summary>存活单位中第 wanted 个（出现顺序）；与物化数组下标语义一致。</summary>
    private static CombatantState? PickAliveAt(IReadOnlyList<CombatantState> opponents, int wanted,
        CombatEncounterState? encounter = null)
        => PickAliveAt(opponents, null, wanted, encounter);

    /// <summary>在未命中单位中取第 wanted 个存活项；wanted 恒小于存活数，遍历必命中。</summary>
    private static CombatantState? PickAliveAt(IReadOnlyList<CombatantState> opponents,
        List<CombatantState>? picked, int wanted, CombatEncounterState? encounter = null)
    {
        var seen = 0;
        for (var i = 0; i < opponents.Count; i++)
        {
            var unit = opponents[i];
            if (!CombatDamageSettlement.IsTargetAlive(encounter, unit)
                || (picked is not null && IsAlreadyPicked(picked, unit))) continue;
            if (seen++ == wanted) return unit;
        }
        return null;
    }

    /// <summary>遭遇创建及恢复入场时共用出手 System 的动作决策。</summary>
    internal static void DecideInitialActions(CombatEncounterState encounter)
        => Systems.CombatActSystem.DecideInitialActions(encounter);


    /// <summary>
    /// 第一层抗性减伤（总纲 §7.7.1）：攻击者等级决定基数，每份基准抗性增加一倍等效生命。
    /// </summary>
    internal static double ApplyCategoryResistance(double rawDamage, double resistance, double resistanceBase)
        => rawDamage <= 0 ? 0 : rawDamage * (resistanceBase / (resistanceBase + resistance));

    /// <summary>
    /// 闪避 vs 命中根号慢尾对抗概率（总纲 §7.7.3 第 1 条）：
    /// r = E / (2A + 100)，P_miss = r³ / (1 + 0.5r²√r + r³)，E &lt;= 0 时为 0；命中判定为 roll &gt;= P_miss。
    /// 数学等价倒数稳定式固定操作次序——防 r³ 极端溢出 Infinity/Infinity = NaN，全程无 pow，
    /// sqrt 为 IEEE-754 正确舍入；与前端模拟器 calculateEvadeChance 严格同操作次序，位级一致。
    /// </summary>
    public static double CalculateEvadeChance(double evasion, double accuracy)
    {
        if (evasion <= 0) return 0;
        var hitTerm = 2.0 * accuracy + 100.0;
        var r = evasion / hitTerm;
        var sqrtR = Math.Sqrt(r);
        var invR3 = 1.0 / (r * r * r);
        var denom = (1.0 + 0.5 / sqrtR) + invR3;
        return 1.0 / denom;
    }

    /// <summary>填写本次命中结果并返回战报使用的承伤类别；攻击面板保留原类别，供增伤与同次群攻复用。</summary>
    internal static CombatDamageKind ResolveHit(CombatHitContext context)
    {
        var encounter = context.Encounter;
        var target = PoJingCombat.Defender(encounter, context.Target);
        var side = context.Side;
        var abilityId = context.AbilityId;
        var attack = context.AttackStats;
        var incomingKind = CombatTraitRules.IncomingDamageKind(target, attack.DamageKind);
        // 战内 Buff 折叠：攻方攻击力/命中/暴击与守方双抗按层数实时生效，判定与结算同读一份面板。
        var attackEffective = context.Attacker.EffectiveStats;
        var defense = target.EffectiveStats;
        var contestRoll = Roll(encounter.Seed, side, context.Count, 0);
        var broken = attackEffective.BreakPower > defense.ParryResolve
            && contestRoll < attackEffective.BreakPower / (attackEffective.BreakPower + defense.ParryResolve + 100);
        var parried = defense.ParryResolve > attackEffective.BreakPower
            && contestRoll < defense.ParryResolve / (defense.ParryResolve + attackEffective.BreakPower + 100);
        var accuracy = attackEffective.Accuracy * (broken ? 2 : 1) * (context.DoubleAccuracy ? 2 : 1);
        // 力劈只折算命中属性；仍参与经验与闪避对抗，落空不产生暴击。
        var lipihuashan = abilityId == "ability.lipihuashan";
        if (lipihuashan) accuracy *= 0.5;
        var evasion = defense.Evasion * (parried ? 2 : 1);
        // 战斗经验对抗修正（总纲 §7.7.6）：作用于两侧等效输入，不占随机通道，不改暴击/破招判定与伤害链。
        (accuracy, evasion) = ApplyCombatExperienceContest(accuracy, evasion, attack.CombatExperience, defense.CombatExperience);
        var hit = context.CannotEvade || Roll(encounter.Seed, side, context.Count, 1) >= CalculateEvadeChance(evasion, accuracy);
        if (context.ZeroDirectDamage)
        {
            // 零直伤施加型技能（如「灼心」）：完整结算破招/化解与命中检定，跳过暴击、面板直伤与固定伤害加成。
            context.Hit = hit;
            context.Critical = false;
            context.Broken = broken;
            context.Parried = parried;
            context.RawDamage = 0;
            context.Damage = 0;
            return incomingKind;
        }
        var criticalPoints = attackEffective.Critical * (broken ? 2 : 1);
        var critical = hit && (lipihuashan || Roll(encounter.Seed, side, context.Count, 2)
            < criticalPoints / (criticalPoints + defense.CriticalResistance + 100));
        var resistance = incomingKind == CombatDamageKind.Physical ? defense.Defense : defense.MagicResistance;
        resistance *= parried ? 2 : 1;
        // 不朽道途天劫磨炼：劫云攻击无视玩家 50% 有效护甲与法抗。
        var trial = encounter.TribulationTrial;
        if (trial is not null && trial.EnemyDefensePenetrationRatio > 0
            && context.Attacker.Side == CombatSide.SideB && target.Side == CombatSide.SideA)
        {
            resistance *= Math.Max(0, 1.0 - trial.EnemyDefensePenetrationRatio);
        }
        // 原始威力口径（总纲 §7.7.1）：普攻 = AttackPower ×(1+普攻增幅点数/100)；
        // 技能命中的 AttackPower 已在出手构造时并入技能增幅与倍率，此处不再二次乘算。
        // 技能命中沿用出手时构造的 AttackPower（已含倍率），仅叠加战内 Buff 的攻击力加成。
        var rawDamage = abilityId is null
            ? (attackEffective.AttackPower + (context.Attacker.SummonSourceId == "item.fabao-sanshengjing" ? attackEffective.SpellAttack * 0.5 : 0))
                * PercentValue.Multiplier(attackEffective.BasicAttackBonusPoints, PercentCurveMode.Linear)
            : context.FinalSkillPower ? attack.AttackPower
                : attack.AttackPower + context.Attacker.BuffTotal(BuffEffectChannel.AttackPower);
        context.RawDamage = rawDamage;
        // 第一层：大类抗性减伤，使用出手方的境界基数。
        var damage = hit ? ApplyCategoryResistance(rawDamage, resistance, attack.ResistanceBase) : 0;
        // 第二层：攻方分类增伤（Linear 点数逐项乘算）：大类增伤 × 五行增伤 × 总增伤。
        damage *= PercentValue.Multiplier(
            attack.DamageKind == CombatDamageKind.Physical ? attack.PhysicalDamageBonusPoints : attack.SpellDamageBonusPoints,
            PercentCurveMode.Linear);
        if (attack.Element != CombatElement.None)
            damage *= PercentValue.Multiplier(attack.Element switch
            {
                CombatElement.Metal => attack.MetalDamageBonusPoints,
                CombatElement.Wood => attack.WoodDamageBonusPoints,
                CombatElement.Water => attackEffective.WaterDamageBonusPoints,
                CombatElement.Fire => attack.FireDamageBonusPoints,
                CombatElement.Earth => attack.EarthDamageBonusPoints,
                _ => 0
            }, PercentCurveMode.Linear);
        // 总增伤 = 面板点数 + 战内 Buff 增伤点数（同 Linear 乘区合并，如破阵子战阵增益）。
        damage *= PercentValue.Multiplier(
            attack.TotalDamageBonusPoints + context.Attacker.BuffTotal(BuffEffectChannel.DamageBonusPoints), PercentCurveMode.Linear);
        // 第三层：守方分类减伤（NonLinear 点数逐项收敛）：大类减伤 × 对应五行减伤。
        damage *= PercentValue.Multiplier(
            incomingKind == CombatDamageKind.Physical ? defense.PhysicalDamageReductionPoints : defense.SpellDamageReductionPoints,
            PercentCurveMode.NonLinear);
        if (attack.Element != CombatElement.None)
            damage *= PercentValue.Multiplier(attack.Element switch
            {
                CombatElement.Metal => defense.MetalDamageReductionPoints,
                CombatElement.Wood => defense.WoodDamageReductionPoints,
                CombatElement.Water => defense.WaterDamageReductionPoints,
                CombatElement.Fire => defense.FireDamageReductionPoints,
                CombatElement.Earth => defense.EarthDamageReductionPoints,
                _ => 0
            }, PercentCurveMode.NonLinear);
        // 暴击倍率 = 1 + 暴击伤害点数/100（Linear：基础 50 点即 150%）。
        if (critical) damage *= PercentValue.Multiplier(attack.CriticalDamagePoints + context.Attacker.BuffTotal(BuffEffectChannel.CriticalDamagePoints), PercentCurveMode.Linear);
        // 末位收口：总减伤（免伤点数）NonLinear——面板、临时与战内 Buff 免伤同乘区合并。
        damage *= PercentValue.Multiplier(
            defense.DamageAbsorptionPoints + target.BonusAbsorptionPoints + target.BuffTotal(BuffEffectChannel.DamageAbsorptionPoints),
            PercentCurveMode.NonLinear);
        // 消耗层数类终伤独立倍率（如「天罡断岳」先吃天罡自身增伤，再按消耗层数额外乘算）。
        if (context.PostFinalDamageMultiplier != 1.0)
            damage *= context.PostFinalDamageMultiplier;
        // 守方受击易伤通道（三阶九霄「雷印」每层 +20%、千刃磨炼「碎云」每层普攻 +2%）。
        if (hit && target.Buffs.Count > 0)
        {
            var takenBonus = target.BuffTotal(BuffEffectChannel.DamageTakenBonusPoints);
            if (abilityId is null)
                takenBonus += target.BuffTotal(BuffEffectChannel.BasicAttackDamageTakenBonusPoints);
            if (takenBonus != 0)
                damage *= PercentValue.Multiplier(takenBonus, PercentCurveMode.Linear);
        }
        // 金丹九重天劫 15 道途磨炼终伤修正（常规战斗 trial 恒为 null 零开销）。
        if (hit && trial is not null)
        {
            if (context.Attacker.Side == CombatSide.SideA && target.Side == CombatSide.SideB)
            {
                if (abilityId is null && trial.NonActiveSkillDamageTakenRatio != 1.0)
                    damage *= trial.NonActiveSkillDamageTakenRatio;
                if (abilityId is not null && trial.ActiveSkillAndConsumableDamageTakenRatio != 1.0)
                    damage *= trial.ActiveSkillAndConsumableDamageTakenRatio;
                if (critical && trial.CritDamageTakenRatio != 1.0)
                    damage *= trial.CritDamageTakenRatio;
                else if (!critical && trial.NonCritDamageTakenRatio != 1.0)
                    damage *= trial.NonCritDamageTakenRatio;
            }
            else if (context.Attacker.Side == CombatSide.SideB && target.Side == CombatSide.SideA)
            {
                if (trial.LowManaDamageTakenMultiplier != 1.0 && target.Stats.MaxManapoints > 0
                    && target.Manapoints < target.Stats.MaxManapoints * 0.10
                    && context.Attacker.Manapoints > 1e-9)
                    damage *= trial.LowManaDamageTakenMultiplier;
            }
        }
        // 第六层：固定伤害增减修正（总纲 §7.7.1：命中时末位固定点数直加直减，不吃抗性与百分比，最低截断为 0）。
        if (hit)
        {
            var fixedBonus = attack.FixedDamageBonus
                + (attack.DamageKind == CombatDamageKind.Physical ? attack.FixedPhysicalDamageBonus : attack.FixedSpellDamageBonus);
            var fixedReduction = defense.FixedDamageReduction
                + (incomingKind == CombatDamageKind.Physical ? defense.FixedPhysicalDamageReduction : defense.FixedSpellDamageReduction);
            damage = Math.Max(0, damage + fixedBonus - fixedReduction);
        }
        context.Hit = hit;
        context.Critical = critical;
        context.Broken = broken;
        context.Parried = parried;
        context.Damage = damage;
        context.Damage = Math.Max(0, context.Damage);
        return incomingKind;
    }

    /// <summary>
    /// 计算即时打击消耗品的抗性减伤前原始威力（总纲 §7.7.1 / §20.1.3 / §20.2）：
    /// 物品打击非玩家自身技能，不吃技能增幅；归属符箓（<c>talisman</c>）的打击额外乘入
    /// <see cref="CombatantStats.TalismanDamageBonusPoints"/>（Linear 曲线，符箓技艺每级 +1 点）。
    /// </summary>
    internal static double ResolveConsumableStrikePower(
        Domain.GameData.ItemDefinition item,
        Domain.GameData.ConsumableStrike strike,
        CombatantStats casterStats)
    {
        var basePower = strike.ManaDamageRatio * casterStats.MaxManapoints
            + strike.HitpointDamageRatio * casterStats.MaxHitpoints
            + strike.SpellAttackRatio * casterStats.SpellAttack
            + strike.PhysicalAttackRatio * casterStats.AttackPower
            + strike.FlatDamage;
        basePower *= CombatConsumables.Multiplier(casterStats.ConsumableEffectPoints);
        if (!string.Equals(item.DisplaySubCategory, Domain.GameData.TechniqueCatalog.Talisman, StringComparison.Ordinal))
            return basePower;
        return basePower * PercentValue.Multiplier(casterStats.TalismanDamageBonusPoints, PercentCurveMode.Linear);
    }

    /// <summary>怒焰符按符箓伤害与奇物增效两乘区计算燃烧层数，最终向下取整，保底 1 层。</summary>
    internal static double ResolveConsumableRanhunStacks(
        Domain.GameData.ItemDefinition item,
        Domain.GameData.ConsumableStrike strike,
        CombatantStats casterStats)
    {
        if (strike.RanhunBaseStacks <= 0 && strike.RanhunSpellAttackRatio <= 0) return 0;
        var rawStacks = Math.Max(0, casterStats.SpellAttack) * strike.RanhunSpellAttackRatio + strike.RanhunBaseStacks;
        if (string.Equals(item.DisplaySubCategory, Domain.GameData.TechniqueCatalog.Talisman, StringComparison.Ordinal))
            rawStacks *= PercentValue.Multiplier(casterStats.TalismanDamageBonusPoints, PercentCurveMode.Linear);
        rawStacks *= CombatConsumables.Multiplier(casterStats.ConsumableEffectPoints);
        return Math.Max(1, Math.Floor(rawStacks + 1e-9));
    }

    /// <summary>符箓先结算「符法·疾」，所有消耗品再按独立的奇物回转点数缩短冷却。</summary>
    internal static double ResolveConsumableCooldownSeconds(
        Domain.GameData.ItemDefinition item,
        Domain.GameData.ConsumableDefinition consumable,
        IReadOnlyList<string>? traits,
        IReadOnlyDictionary<string, int>? traitLevels = null,
        double cooldownPoints = 0)
    {
        var seconds = consumable.CooldownSeconds;
        if (string.Equals(item.DisplaySubCategory, Domain.GameData.TechniqueCatalog.Talisman, StringComparison.Ordinal))
        {
            var speedPoints = CombatTraitRules.TalismanCooldownSpeedPoints(traits, traitLevels);
            seconds *= PercentValue.Multiplier(speedPoints, PercentCurveMode.NonLinear);
        }
        return seconds * PercentValue.Multiplier(cooldownPoints, PercentCurveMode.NonLinear);
    }

    /// <summary>计算消耗品实际灵力消耗（归属符箓且携带「符法·疾」时灵力消耗提升 300% 即 ×4.0）。</summary>
    internal static double ResolveConsumableManaCost(
        Domain.GameData.ItemDefinition item,
        double baseManaCostRatio,
        CombatantStats casterStats)
    {
        if (baseManaCostRatio <= 0) return 0;
        var mult = string.Equals(item.DisplaySubCategory, Domain.GameData.TechniqueCatalog.Talisman, StringComparison.Ordinal)
            ? CombatTraitRules.TalismanManaCostMultiplier(casterStats.Traits)
            : 1.0;
        return baseManaCostRatio * mult * casterStats.MaxManapoints;
    }

    /// <summary>
    /// 计算消耗品实际气血消耗（按当前气血而非上限折算）：血剑符类打击以精血为祭，
    /// 「符法·疾」灵力消耗惩罚不波及本通道。
    /// </summary>
    internal static double ResolveConsumableHitpointCost(double baseHitpointCostRatio, double currentHitpoints)
        => baseHitpointCostRatio > 0 ? baseHitpointCostRatio * currentHitpoints : 0;

    /// <summary>
    /// 计算单位当前战时有效生命自动回复（每 5 秒回复量，与战内 5 秒回复跳字严格同口径）：
    /// (Stats.HpRegen + ΣBuff.HpRegen) × (1 + ΣBuff.HpRegenPostRatio)，下限截断为 0。
    /// 脱战场景中 Stats.HpRegen 已由 PlayerAttributeResolver 聚合外置 Buff，同一公式完全自洽。
    /// </summary>
    internal static double ResolveEffectiveHpRegen(CombatantState unit)
    {
        double hp = unit.Stats.HpRegen;
        double hpPost = 0;
        var buffs = unit.Buffs;
        for (var i = 0; i < buffs.Count; i++)
        {
            var buff = buffs[i];
            var effects = buff.Effects;
            if (effects is null || effects.Count == 0) continue;
            var stacks = buff.Stacks;
            for (var j = 0; j < effects.Count; j++)
            {
                var effect = effects[j];
                if (effect.Channel == BuffEffectChannel.HpRegen)
                    hp += effect.Value * stacks;
                else if (effect.Channel == BuffEffectChannel.HpRegenPostRatio)
                    hpPost += effect.Value * stacks;
            }
        }
        return Math.Max(0, hp * (1 + hpPost));
    }

    /// <summary>
    /// 计算受疗方因「业火」等减疗状态受到的治疗效果倍率（NonLinear 收敛：100/(100+点数)，永不归零）。
    /// 无减疗状态时零开销返回 1.0。
    /// </summary>
    internal static double HealingReceivedMultiplier(CombatantState? recipient)
    {
        if (recipient is null || recipient.Buffs.Count == 0) return 1.0;
        var reduction = recipient.BuffTotal(BuffEffectChannel.HealingReceivedReductionPoints);
        return reduction > 0 ? 100.0 / (100.0 + reduction) : 1.0;
    }

    /// <summary>
    /// 计算即时消耗品的单次气血瞬回量：固定回复 hitpointRestore 加上按战时有效生命自动回复倍率折算、
    /// 并受当前有效治疗加成（healingBonusPoints，Linear 乘区）与受疗方减疗（业火 NonLinear）修正的瞬回量。
    /// </summary>
    internal static double ResolveConsumableHitpointRestore(
        double flatRestore,
        double regenRatio,
        CombatantState? caster)
    {
        var total = flatRestore;
        if (regenRatio > 0 && caster is not null)
        {
            var effectiveHpRegen = ResolveEffectiveHpRegen(caster);
            var healingMult = PercentValue.Multiplier(
                caster.EffectiveStats.Effects.HealingBonusPoints,
                PercentCurveMode.Linear);
            total += effectiveHpRegen * regenRatio * healingMult;
        }
        total *= HealingReceivedMultiplier(caster);
        return Math.Max(0, total);
    }

    /// <summary>
    /// 判定直伤符箓是否命中（总纲 §20.2）：执行纯命中/闪避对抗（含战斗经验对抗修正），
    /// 不参与破招/化解，走独立确定性随机通道 26。
    /// </summary>
    internal static bool RollTalismanHit(long seed, ulong side, double rollIndex, CombatantState caster, CombatantState target)
    {
        var attackEff = caster.EffectiveStats;
        var defenseEff = target.EffectiveStats;
        var (accuracy, evasion) = ApplyCombatExperienceContest(
            attackEff.Accuracy, defenseEff.Evasion, caster.Stats.CombatExperience, target.Stats.CombatExperience);
        return Roll(seed, side, rollIndex, 26) >= CalculateEvadeChance(evasion, accuracy);
    }

    /// <summary>判定直伤符箓是否触发暴击（仅携带「符法·破阵」时开启，走独立通道 25）。</summary>
    internal static bool RollTalismanCrit(long seed, ulong side, double rollIndex, CombatantState caster, CombatantState target)
    {
        if (!CombatTraitRules.CanTalismanCrit(caster.Stats.Traits)) return false;
        var attackEff = caster.EffectiveStats;
        var defenseEff = target.EffectiveStats;
        if (attackEff.Critical <= 0) return false;
        return Roll(seed, side, rollIndex, 25)
            < attackEff.Critical / (attackEff.Critical + defenseEff.CriticalResistance + 100);
    }

    /// <summary>
    /// 雷击符/血剑符/阵盘类打击伤害（总纲 §20.2）：本方法本身无命中/破招/格挡掷点
    /// （直伤符箓调用前需先经 <see cref="RollTalismanHit"/> 完成命中/闪避检定；天雷/血煞阵盘反击与装备被动直接调用）；
    /// 携带「符法·破阵」触发暴击时乘入暴伤乘区；固定走大类抗性减伤 → 攻方 Linear 增伤 → 守方 NonLinear 减伤 → 暴击 → 免伤收口。
    /// </summary>
    internal static double ResolveStrikeDamage(
        CombatantStats attack, CombatantState target, bool critical = false, bool isTalismanOrFormation = false,
        CombatEncounterState? encounter = null, CombatantState? attacker = null)
        => ResolveStrikeDamage(attack, target, out _, critical, isTalismanOrFormation, encounter, attacker);

    /// <summary>按目标结算衍生打击，战报与减伤共用同一承伤类别，增伤仍按攻击原类别。</summary>
    internal static double ResolveStrikeDamage(
        CombatantStats attack, CombatantState target, out CombatDamageKind incomingKind,
        bool critical = false, bool isTalismanOrFormation = false,
        CombatEncounterState? encounter = null, CombatantState? attacker = null)
    {
        target = PoJingCombat.Defender(encounter, target);
        var defense = target.EffectiveStats;
        incomingKind = CombatTraitRules.IncomingDamageKind(target, attack.DamageKind);
        var resistance = incomingKind == CombatDamageKind.Physical ? defense.Defense : defense.MagicResistance;
        if (encounter?.TribulationTrial is { EnemyDefensePenetrationRatio: > 0 } penTrial
            && attacker?.Side == CombatSide.SideB && target.Side == CombatSide.SideA)
        {
            resistance *= Math.Max(0, 1.0 - penTrial.EnemyDefensePenetrationRatio);
        }
        var rawDamage = attack.AttackPower;
        // 第一层：大类抗性境界基准减伤（与 ResolveHit 同一辅助入口）。
        var damage = ApplyCategoryResistance(rawDamage, resistance, attack.ResistanceBase);
        // 第二层：攻方分类增伤（Linear）：大类 × 五行 × 总增伤。
        damage *= PercentValue.Multiplier(
            attack.DamageKind == CombatDamageKind.Physical ? attack.PhysicalDamageBonusPoints : attack.SpellDamageBonusPoints,
            PercentCurveMode.Linear);
        if (attack.Element != CombatElement.None)
            damage *= PercentValue.Multiplier(attack.Element switch
            {
                CombatElement.Metal => attack.MetalDamageBonusPoints,
                CombatElement.Wood => attack.WoodDamageBonusPoints,
                CombatElement.Water => attack.WaterDamageBonusPoints,
                CombatElement.Fire => attack.FireDamageBonusPoints,
                CombatElement.Earth => attack.EarthDamageBonusPoints,
                _ => 0
            }, PercentCurveMode.Linear);
        damage *= PercentValue.Multiplier(attack.TotalDamageBonusPoints, PercentCurveMode.Linear);
        // 第三层：守方分类减伤（NonLinear）：大类 × 对应五行。
        damage *= PercentValue.Multiplier(
            incomingKind == CombatDamageKind.Physical ? defense.PhysicalDamageReductionPoints : defense.SpellDamageReductionPoints,
            PercentCurveMode.NonLinear);
        if (attack.Element != CombatElement.None)
            damage *= PercentValue.Multiplier(attack.Element switch
            {
                CombatElement.Metal => defense.MetalDamageReductionPoints,
                CombatElement.Wood => defense.WoodDamageReductionPoints,
                CombatElement.Water => defense.WaterDamageReductionPoints,
                CombatElement.Fire => defense.FireDamageReductionPoints,
                CombatElement.Earth => defense.EarthDamageReductionPoints,
                _ => 0
            }, PercentCurveMode.NonLinear);
        if (critical)
            damage *= PercentValue.Multiplier(attack.CriticalDamagePoints, PercentCurveMode.Linear);
        // 末位收口：总减伤（免伤点数）NonLinear。
        damage *= PercentValue.Multiplier(
            defense.DamageAbsorptionPoints + target.BonusAbsorptionPoints + target.BuffTotal(BuffEffectChannel.DamageAbsorptionPoints),
            PercentCurveMode.NonLinear);
        // 符箓与阵盘专属减伤（独立 NonLinear 乘区，如「归虚」100 点 = 额外 50% 符阵减伤）。
        if (isTalismanOrFormation)
        {
            var talismanFormationRed = target.BuffTotal(BuffEffectChannel.TalismanFormationDamageReductionPoints);
            if (talismanFormationRed != 0)
                damage *= PercentValue.Multiplier(talismanFormationRed, PercentCurveMode.NonLinear);
        }
        // 守方受击易伤通道（三阶九霄「雷印」）。
        if (target.Buffs.Count > 0)
        {
            var takenBonus = target.BuffTotal(BuffEffectChannel.DamageTakenBonusPoints);
            if (takenBonus != 0)
                damage *= PercentValue.Multiplier(takenBonus, PercentCurveMode.Linear);
        }
        // 金丹天劫磨炼修正（常规战斗 encounter?.TribulationTrial 为 null 零开销）。
        if (encounter?.TribulationTrial is { } trial)
        {
            if (target.Side == CombatSide.SideB)
            {
                if (trial.NonActiveSkillDamageTakenRatio != 1.0)
                    damage *= trial.NonActiveSkillDamageTakenRatio;
                if (isTalismanOrFormation && trial.ActiveSkillAndConsumableDamageTakenRatio != 1.0)
                    damage *= trial.ActiveSkillAndConsumableDamageTakenRatio;
                if (critical && trial.CritDamageTakenRatio != 1.0)
                    damage *= trial.CritDamageTakenRatio;
                else if (!critical && trial.NonCritDamageTakenRatio != 1.0)
                    damage *= trial.NonCritDamageTakenRatio;
            }
            else if (target.Side == CombatSide.SideA)
            {
                if (trial.LowManaDamageTakenMultiplier != 1.0 && target.Stats.MaxManapoints > 0
                    && target.Manapoints < target.Stats.MaxManapoints * 0.10
                    && encounter.Enemies.Count > 0 && encounter.Enemies[0].Manapoints > 1e-9)
                    damage *= trial.LowManaDamageTakenMultiplier;
            }
        }
        // 第六层：固定伤害增减修正（总纲 §7.7.1）。
        var fixedBonus = attack.FixedDamageBonus
            + (attack.DamageKind == CombatDamageKind.Physical ? attack.FixedPhysicalDamageBonus : attack.FixedSpellDamageBonus);
        var fixedReduction = defense.FixedDamageReduction
            + (incomingKind == CombatDamageKind.Physical ? defense.FixedPhysicalDamageReduction : defense.FixedSpellDamageReduction);
        return Math.Max(0, damage + fixedBonus - fixedReduction);
    }

    /// <summary>
    /// 战斗经验对抗修正（总纲 §7.7.6）：经验比值 r=clamp(aCE/max(bCE,ε), 0.1, 10)，
    /// 占优方等效按 /8 斜率增益封顶 ×2，劣势方等效按 /16 斜率衰减托底 ×0.5；
    /// 双方战斗经验均 ≤0 时中立不修正。只作用于命中/闪避等效输入，随机序列不变。
    /// </summary>
    public static (double Accuracy, double Evasion) ApplyCombatExperienceContest(
        double accuracy, double evasion, double attackerCombatExperience, double defenderCombatExperience)
    {
        if (attackerCombatExperience <= 0 && defenderCombatExperience <= 0) return (accuracy, evasion);
        var r = Math.Clamp(attackerCombatExperience / Math.Max(defenderCombatExperience, double.Epsilon), 0.1, 10);
        if (r >= 1)
            return (accuracy * Math.Min(2, 1 + (r - 1) / 8), evasion * Math.Max(0.5, 1 - (r - 1) / 16));
        var s = 1 / r;
        return (accuracy * Math.Max(0.5, 1 - (s - 1) / 16), evasion * Math.Min(2, 1 + (s - 1) / 8));
    }

    /// <summary>从技能 JSON 节点读取字符串字段；缺失或非字符串返回 null。</summary>
    internal static string? AbilityText(JsonElement value, string key)
        => value.TryGetProperty(key, out var property) && property.ValueKind == JsonValueKind.String ? property.GetString() : null;

    /// <summary>从技能 JSON 节点读取数值字段；缺失或非数字返回 0。</summary>
    internal static double AbilityNumber(JsonElement value, string key)
        => value.TryGetProperty(key, out var property) && property.TryGetDouble(out var number) ? number : 0;

    /// <summary>从技能 JSON 节点读取布尔真值标记；仅显式 true 返回 true。</summary>
    internal static bool AbilityFlag(JsonElement value, string key)
        => value.TryGetProperty(key, out var property) && property.ValueKind == JsonValueKind.True;

    /// <summary>解析技能五行属性，缺省或非法文本回退为 <see cref="CombatElement.None"/>。</summary>
    internal static CombatElement AbilityElement(JsonElement ability)
        => Enum.TryParse<CombatElement>(AbilityText(ability, "element") ?? "none", true, out var element) ? element : CombatElement.None;

    /// <summary>按确定性种子、阵营侧位、行动计数与通道号生成 [0, 1) 伪随机数。</summary>
    internal static double Roll(long seed, ulong side, double attackCount, ulong channel)
        => DeterministicRoll.Next(seed, side, attackCount, channel);

}
