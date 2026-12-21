using System.Text.Json;
using Domain.Common;

namespace Domain.Combat;

/// <summary>
/// 技能触发条件的唯一求值器与校验权威：玩家远征、怪物技能槽与斗法镜像共用同一套
/// dependency/condition/comparator 词汇与求值语义，杜绝同一行为按单位身份分叉。
/// 运行时求值对非法输入一律返回 false 且绝不抛异常（校验期已拒绝，运行期安全兜底）；
/// 校验入口负责在装载/配表解析期拒绝词表外的输入。
/// </summary>
public static class SkillTriggerEvaluator
{
    /// <summary>单条技能/消耗品的触发条件条数上限：服务端装载期、命令期与前端编辑器共用此单一常量。</summary>
    public const int MaxTriggersPerList = 4;

    /// <summary>在状态选择器中观察实时护盾余额的保留标识，不会授予 Buff。</summary>
    internal const string ShieldStatusId = "status.shield";

    /// <summary>观察指定主动技能的真实吟唱。</summary>
    internal const string CastingAbilityCondition = "casting-ability";
    /// <summary>观察自身或目标当前正在施放/引导主动技能的剩余读条时间（秒）。</summary>
    public const string CastingRemainingSecondsCondition = "casting-remaining-seconds";
    private const string HoldBasicComparator = "is-inactive-hold-basic";

    /// <summary>数值等值比较容差：气血/灵力百分比由除法的浮点结果参与比较，
    /// 精确 `==` 在连续量上永不成立，故 equal 一律按本容差判定。前端模拟器必须同值对齐。</summary>
    public const double EqualTolerance = 1e-6;

    /// <summary>判断单条条件是否以「或（OR）」连接到前一条条件；缺省或非 "or" 一律视为「且（AND）」。</summary>
    internal static bool IsOrLogic(JsonElement trigger)
        => trigger.ValueKind == JsonValueKind.Object
            && string.Equals(JsonRead.Text(trigger, "logic"), "or", StringComparison.Ordinal);

    /// <summary>
    /// 求值触发条件列表：遵循标准布尔优先级——「且（AND）」优先于「或（OR）」（按 "or" 切分为若干 AND 组，
    /// 组内全满足才算该组成立，任一组成立即放行，组内与组间双短路）。空表视为恒可用。
    /// </summary>
    /// <param name="triggers">触发条件 JSON 列表。</param>
    /// <param name="caster">施放方战斗单位。</param>
    /// <param name="primaryTarget">当前集火目标（target-enemy 依赖的解析对象，可空）。</param>
    /// <param name="allies">施放方全体友军。</param>
    /// <param name="opponents">敌方全体单位。</param>
    /// <param name="elapsedSeconds">当前战斗时钟秒数。</param>
    /// <param name="castingVisible">是否仍处于进行中的战斗；终局不暴露残留施放槽。</param>
    public static bool MatchesAll(IReadOnlyList<JsonElement> triggers, CombatantState caster,
        CombatantState? primaryTarget, IReadOnlyList<CombatantState> allies, IReadOnlyList<CombatantState> opponents,
        double elapsedSeconds = 0, bool castingVisible = true)
    {
        if (triggers.Count == 0) return true;
        var groupMatched = true;
        for (var i = 0; i < triggers.Count; i++)
        {
            var trigger = triggers[i];
            if (i > 0 && IsOrLogic(trigger))
            {
                if (groupMatched) return true;
                groupMatched = true;
            }
            if (!groupMatched) continue;
            groupMatched = Matches(trigger, caster, primaryTarget, allies, opponents, elapsedSeconds, castingVisible);
        }
        return groupMatched;
    }

    /// <summary>校验功法/神通配表的可执行性：必须具备有效效果、正施放周期、合法伤害类别与目标类型。</summary>
    /// <param name="ability">功法配表 JSON；非法时抛出 InvalidArgument。</param>
    public static void ValidateAbility(JsonElement ability)
    {
        // discipline 划分内功心法（internal）与神通术法（spell）；缺省视为术法。
        var discipline = JsonRead.Text(ability, "discipline") ?? "spell";
        if (discipline is not ("internal" or "spell"))
            throw new DomainException(DomainErrorCode.InvalidArgument, "功法类别（discipline）必须为 internal 或 spell。");

        if (discipline == "internal")
        {
            if (ability.TryGetProperty("attackConversion", out _))
                throw new DomainException(DomainErrorCode.InvalidArgument, "内功不得配置双极转换。");
            // 内功心法为常驻心法基座（总纲 §5.3）：不参与施放管线，不配置施放/CD/蓝耗/触发器。
            if (ability.TryGetProperty("manaCost", out _) || ability.TryGetProperty("manaCostFactor", out _))
                throw new DomainException(DomainErrorCode.InvalidArgument, "内功心法不得配置 manaCost 或 manaCostFactor。");
            if (ability.TryGetProperty("rootExpEfficiencyPerLevel", out var effProp)
                && (effProp.ValueKind != JsonValueKind.Number || !effProp.TryGetDouble(out var eff) || !double.IsFinite(eff) || eff < 0))
                throw new DomainException(DomainErrorCode.InvalidArgument, "内功参悟效率必须为非负数。");
            if (ability.TryGetProperty("rootExpMultipliers", out var multsProp))
            {
                if (multsProp.ValueKind != JsonValueKind.Object)
                    throw new DomainException(DomainErrorCode.InvalidArgument, "内功六维乘率必须为对象。");
                foreach (var prop in multsProp.EnumerateObject())
                {
                    if (!Enum.TryParse<CoreAspectKind>(prop.Name, true, out _))
                        throw new DomainException(DomainErrorCode.InvalidArgument, $"内功六维乘率维度无效: {prop.Name}");
                    if (!prop.Value.TryGetDouble(out var mult) || mult < 0)
                        throw new DomainException(DomainErrorCode.InvalidArgument, $"内功维度 {prop.Name} 乘率必须为非负数。");
                }
            }
            if (ability.TryGetProperty("cultivationExpBonusPoints", out var cultProp)
                && (!cultProp.TryGetDouble(out var cultBonus) || !double.IsFinite(cultBonus)))
                throw new DomainException(DomainErrorCode.InvalidArgument, "内功修为增减点必须为有限数值。");
            if (ability.TryGetProperty("passiveEfficiencyPerLevel", out var passEffProp)
                && (!passEffProp.TryGetDouble(out var passEff) || passEff < 0 || !double.IsFinite(passEff)))
                throw new DomainException(DomainErrorCode.InvalidArgument, "内功被动面板成长效率必须为非负有限数。");
            if (ability.TryGetProperty("passive", out var passiveProp))
            {
                if (passiveProp.ValueKind != JsonValueKind.Object)
                    throw new DomainException(DomainErrorCode.InvalidArgument, "内功常驻被动必须为对象。");
                foreach (var prop in passiveProp.EnumerateObject())
                {
                    if (!prop.Value.TryGetDouble(out var val) || !double.IsFinite(val))
                        throw new DomainException(DomainErrorCode.InvalidArgument, $"内功常驻属性 {prop.Name} 必须为有限数值。");
                }
            }
            return;
        }

        var healing = JsonRead.Text(ability, "effectType") == "heal";
        var ratio = JsonRead.Number(ability, healing ? "healingRatio" : "damageRatio");
        var flat = JsonRead.Number(ability, healing ? "flatHealing" : "flatDamage");
        var cast = JsonRead.Number(ability, "castMilliseconds");
        var cooldown = JsonRead.Number(ability, "cooldownMilliseconds");
        var target = JsonRead.Text(ability, "targetType");
        var supportive = target is "self" or "lowestHitpointsAlly" or "allAllies";
        // Buff 规格：分别收集 主 Buff（buffs[]/buff）、命中附加（onHitBuffs[]/onHitBuff）与自我增益（selfBuffs[]/selfBuff）。
        var buffElements = CollectAbilityBuffElements(ability, "buff", "buffs");
        var onHitBuffElements = CollectAbilityBuffElements(ability, "onHitBuff", "onHitBuffs");
        var selfBuffElements = CollectAbilityBuffElements(ability, "selfBuff", "selfBuffs");
        var channelingBuffElements = CollectAbilityBuffElements(ability, "channelingAttackedBuff", "channelingAttackedBuffs");
        var hasBuff = buffElements.Count > 0;
        var shieldMaxHpRatio = JsonRead.Number(ability, "shieldMaxHpRatio");
        var hpCostMaxHpRatio = JsonRead.Number(ability, "hpCostMaxHpRatio");
        var maxHpDamageRatio = JsonRead.Number(ability, "maxHpDamageRatio");
        var shieldDamageRatio = JsonRead.Number(ability, "shieldDamageRatio");
        var consumeBuffExtra = JsonRead.Number(ability, "consumeBuffExtraDamagePerStack");
        var ranhunBase = JsonRead.Number(ability, "ranhunBaseStacks");
        var ranhunRatio = JsonRead.Number(ability, "ranhunSpellAttackRatio");
        var convertsAttack = ability.TryGetProperty("attackConversion", out _);
        if (convertsAttack && (AttackConversionRules.Read(ability) is null || target != "self"
            || healing || ratio != 0 || flat != 0 || hasBuff || shieldMaxHpRatio > 0
            || maxHpDamageRatio > 0 || shieldDamageRatio > 0 || ranhunBase > 0 || ranhunRatio > 0
            || onHitBuffElements.Count > 0 || selfBuffElements.Count > 0 || channelingBuffElements.Count > 0
            || ability.TryGetProperty("channel", out _)))
            throw new DomainException(DomainErrorCode.InvalidArgument, "双极转换仅支持阴或阳自身支援，不能混配其他效果。");
        // 召唤与术攻护盾由支援结算按功法标识处理，不需要混配威胁值或最大气血自盾。
        var specialSupportTarget = JsonRead.Text(ability, "id") switch
        {
            "ability.huanchaojia" or "ability.zhaoyingya" => "self",
            "ability.guilanyin" => "lowestHitpointsAlly",
            _ => null
        };
        var hasOffensiveEffect = ranhunBase > 0 || ranhunRatio > 0 || onHitBuffElements.Count > 0
            || maxHpDamageRatio > 0 || shieldDamageRatio > 0;
        if (specialSupportTarget is not null && (target != specialSupportTarget || healing || ratio + flat > 0 || hasOffensiveEffect))
            throw new DomainException(DomainErrorCode.InvalidArgument, "召唤或归澜印的支援目标无效，或混配了进攻与治疗效果。");
        var hasEffect = ratio + flat > 0 || healing || specialSupportTarget is not null
            || convertsAttack
            || (!supportive && hasOffensiveEffect)
            || supportive && (JsonRead.Number(ability, "threatGain") > 0 || JsonRead.Number(ability, "threatPoints") > 0 || hasBuff || shieldMaxHpRatio > 0);
        if (ratio < 0 || flat < 0 || ranhunBase < 0 || ranhunRatio < 0
            || shieldMaxHpRatio < 0 || hpCostMaxHpRatio < 0 || hpCostMaxHpRatio >= 1
            || maxHpDamageRatio < 0 || shieldDamageRatio < 0 || consumeBuffExtra < 0
            || !hasEffect || cast < 0 || cooldown < 0 || cast + cooldown <= 0
            || JsonRead.Number(ability, "manaCost") < 0
            || JsonRead.Number(ability, "manaCostFactor") < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能未配置可执行效果或有效施放周期。");
        if (JsonRead.Text(ability, "category") is not ("physical" or "spell")
            || !Enum.TryParse<CombatElement>(JsonRead.Text(ability, "element") ?? "none", true, out _))
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能伤害类别或五行属性无效。");
        if (healing ? target is not (null or "self" or "lowestHitpointsAlly" or "allAllies")
            : target is not (null or "targetEnemy" or "allEnemies" or "randomAllUnits" or "self" or "allAllies" or "lowestHitpointsAlly"))
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能目标没有可执行效果。");
        // 全场随机友伤倍率（§7.8.2-3）、引导（§7.8.4）与吞噬（§7.8.5）参数校验。
        var friendlyRatio = JsonRead.Number(ability, "friendlyDamageRatio");
        if (!double.IsFinite(friendlyRatio) || friendlyRatio < 0
            || ability.TryGetProperty("friendlyDamageRatio", out _) && target != "randomAllUnits")
            throw new DomainException(DomainErrorCode.InvalidArgument, "友伤倍率仅限全场随机技能且必须为非负有限数。");
        if (ability.TryGetProperty("channel", out _)
            && (CombatBuffSpec.ReadChannel(ability) is null || cast <= 0 || healing))
            throw new DomainException(DomainErrorCode.InvalidArgument, "引导技能必须声明 ticks ≥ 2 与 buffId，且单跳间隔为正的非治疗技能。");
        if (ability.TryGetProperty("devourBuffId", out _)
            && (string.IsNullOrWhiteSpace(JsonRead.Text(ability, "devourBuffId")) || target != "self" || !hasBuff
                || !double.IsFinite(JsonRead.Number(ability, "devourStackRatio")) || JsonRead.Number(ability, "devourStackRatio") <= 0))
            throw new DomainException(DomainErrorCode.InvalidArgument, "吞噬技能必须为自身增益技能并声明正的 devourStackRatio。");
        // 战内 Buff 必须携带正持续时长与有限效果量，否则授予即过期或语义不清。
        foreach (var spec in buffElements) ValidateAbilityBuff(spec);
        foreach (var spec in onHitBuffElements) ValidateAbilityBuff(spec);
        foreach (var spec in selfBuffElements) ValidateAbilityBuff(spec);
        foreach (var spec in channelingBuffElements) ValidateAbilityBuff(spec);
        if (ability.TryGetProperty("defaultTriggers", out var triggers) && triggers.ValueKind == JsonValueKind.Array)
            foreach (var trigger in triggers.EnumerateArray()) ValidateTrigger(trigger, allowBasicAttackHold: true);
    }

    private static List<JsonElement> CollectAbilityBuffElements(JsonElement ability, string singleKey, string arrayKey)
    {
        var result = new List<JsonElement>();
        if (ability.ValueKind != JsonValueKind.Object) return result;
        if (ability.TryGetProperty(arrayKey, out var array) && array.ValueKind == JsonValueKind.Array)
        {
            foreach (var entry in array.EnumerateArray())
            {
                if (entry.ValueKind != JsonValueKind.Object)
                    throw new DomainException(DomainErrorCode.InvalidArgument, $"技能 {arrayKey} 列表元素必须为对象。");
                result.Add(entry);
            }
        }
        else if (ability.TryGetProperty(singleKey, out var single) && single.ValueKind == JsonValueKind.Object)
        {
            result.Add(single);
        }
        return result;
    }

    /// <summary>
    /// 校验单条技能 Buff 规格：时长、数值有限性与叠层/层数派生词表。
    /// buffs[] 与单 buff 共用本校验，杜绝多 Buff 形态绕过既有约束。
    /// </summary>
    private static void ValidateAbilityBuff(JsonElement buffElement)
    {
        var duration = JsonRead.Number(buffElement, "durationSeconds");
        // 数值效果键词表由注册表派生（总纲 §7.9.5.3）：命中通道 ConfigKey 的键一律要求有限数字。
        foreach (var property in buffElement.EnumerateObject())
        {
            if (!BuffEffectRegistry.TryGetByConfigKey(property.Name, out _)) continue;
            JsonRead.Number(buffElement, property.Name);
        }
        JsonRead.Number(buffElement, "maxStacks");
        if (JsonRead.Number(buffElement, "baseStacks") < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能 Buff 的 baseStacks 不能为负数。");
        var missingPerStack = JsonRead.Number(buffElement, "missingHitpointsPerStack");
        if (missingPerStack < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能 Buff 的 missingHitpointsPerStack 不能为负数。");
        var resistancePerStack = JsonRead.Number(buffElement, "resistancePerStack");
        if (resistancePerStack < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能 Buff 的 resistancePerStack 不能为负数。");
        var resistanceStackRatio = JsonRead.Number(buffElement, "resistanceStackRatio");
        if (resistanceStackRatio < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能 Buff 的 resistanceStackRatio 不能为负数。");
        var spellAttackPercent = JsonRead.Number(buffElement, "spellAttackStackPercent");
        if (spellAttackPercent < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能 Buff 的 spellAttackStackPercent 不能为负数。");
        var stackPolicy = JsonRead.Text(buffElement, "stackPolicy");
        if (stackPolicy is not (null or "capped" or "perCaster" or "maxKeep" or "replace"))
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能 Buff 的 stackPolicy 无效。");
        // resetOnWave / noLevelGrowth / skipIfHasYixing 只接受布尔字面量。
        foreach (var boolKey in new[] { "resetOnWave", "noLevelGrowth", "skipIfHasYixing" })
        {
            if (buffElement.TryGetProperty(boolKey, out var flag)
                && flag.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                throw new DomainException(DomainErrorCode.InvalidArgument, $"技能 Buff 的 {boolKey} 必须为布尔值。");
        }
        // 层数由已损气血派生的 Buff 满血时为 0 层，属合法惰性态。
        if (duration <= 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能 Buff 必须配置正持续时长。");
    }

    /// <summary>单体对象依赖词表：自身 / 本轮锁定目标 / 友敌双方经成员选择解析出的单体（含历史兼容）。</summary>
    private static bool IsUnitDependency(string? dependency) => dependency is "self" or "target-enemy" or "target"
        or "ally-lowest-hp" or "ally-highest-hp" or "enemy-lowest-hp" or "enemy-highest-hp";

    /// <summary>集合对象依赖词表：友方/敌方全体单位构成的集合（群体聚合条件的作用域）。</summary>
    private static bool IsSetDependency(string? dependency) => dependency is "ally" or "enemy" or "allies" or "enemies";

    /// <summary>全局战场依赖词表。</summary>
    private static bool IsBattleDependency(string? dependency) => dependency is "battle";

    /// <summary>集合对象数值聚合条件词表：存活/阵亡/总数、总生命/总灵力百分比、最低/最高生命百分比。</summary>
    private static bool IsNumericSetCondition(string? condition) => condition is "alive-count" or "dead-count" or "total-count"
        or "total-hp-percentage" or "total-mana-percentage" or "lowest-hp-percentage" or "highest-hp-percentage";

    /// <summary>集合对象布尔/存在性条件词表（is-active 有 / is-inactive 无）。</summary>
    private static bool IsBoolSetCondition(string? condition) => condition is "has-player" or "has-elite" or "has-boss" or "has-summon";

    /// <summary>单体数值条件词表。</summary>
    private static bool IsNumericUnitCondition(string? condition) => condition is "current-hp" or "missing-hp"
        or "current-hp-percentage" or "missing-hp-percentage" or "current-mana" or "missing-mana"
        or "current-mana-percentage" or "missing-mana-percentage" or "buff-stacks"
        or "debuff-count" or "debuff-stacks";

    /// <summary>单体 Boolean 条件词表（身份与状态，is-active 是 / is-inactive 否）。</summary>
    private static bool IsBoolUnitCondition(string? condition) => condition is "is-player" or "is-elite" or "is-boss" or "is-summon"
        or "stun-status" or "blind-status" or "silence-status";

    /// <summary>战场数值条件词表。</summary>
    private static bool IsBattleCondition(string? condition) => condition is "elapsed-seconds";

    internal static bool CanObserveCasting(JsonElement ability) =>
        JsonRead.Text(ability, "discipline") != "internal" && JsonRead.Number(ability, "castMilliseconds") > 0;

    /// <summary>从真实施放槽读正时长技能；冷却、瞬发动作和普通攻击都不是可观察的吟唱。</summary>
    internal static string? ReadPendingCastingAbilityId(IReadOnlyList<SkillSlot> skills, int pendingIndex)
    {
        if ((uint)pendingIndex >= (uint)skills.Count) return null;
        var ability = skills[pendingIndex].Ability;
        return CanObserveCasting(ability) ? JsonRead.Text(ability, "id") : null;
    }

    /// <summary>
    /// 读取被观察单位当前正在施放/引导主动技能距离整段结束的剩余读条时间（秒）。
    /// 未在施放、普攻、瞬发、内功、阵亡、脱战或战斗终局一律返回 NaN（任何比较符均严格判定为 false）。
    /// </summary>
    public static double ReadCastingRemainingSeconds(CombatantState observed, double elapsedSeconds, bool castingVisible)
    {
        if (!castingVisible || !observed.IsAlive) return double.NaN;
        if (observed.ProjectedCastingRemainingSeconds is { } projected)
            return double.IsFinite(projected) && projected >= 0 ? projected : double.NaN;
        return ComputeCastingRemainingSeconds(
            observed.Skills,
            observed.PendingSkillIndex,
            observed.NextAttackAtSeconds,
            observed.PendingActionDurationSeconds,
            observed.Buffs,
            observed.EffectiveStats.ActionSpeedPoints,
            elapsedSeconds);
    }

    /// <summary>
    /// 按槽位与引导状态计算距离整段吟唱/引导结束的剩余总秒数；非可观察读条返回 NaN。
    /// 普通技能 = max(0, nextAttackAtSeconds - elapsedSeconds)；
    /// 引导技能 = 当前跳剩余 + max(0, 剩余引导层数 - 1) × 单跳间隔。
    /// </summary>
    public static double ComputeCastingRemainingSeconds(
        IReadOnlyList<SkillSlot> skills,
        int pendingIndex,
        double nextAttackAtSeconds,
        double pendingActionDurationSeconds,
        IReadOnlyList<CombatBuffState>? buffs,
        double actionSpeedPoints,
        double elapsedSeconds)
    {
        if ((uint)pendingIndex >= (uint)skills.Count) return double.NaN;
        var ability = skills[pendingIndex].Ability;
        if (!CanObserveCasting(ability)) return double.NaN;
        if (!double.IsFinite(nextAttackAtSeconds) || !double.IsFinite(elapsedSeconds)) return double.NaN;
        var currentRemaining = Math.Max(0d, nextAttackAtSeconds - elapsedSeconds);
        if (CombatBuffSpec.ReadChannel(ability) is { } channel && buffs is { Count: > 0 })
        {
            var remainingTicks = 0d;
            for (var i = 0; i < buffs.Count; i++)
                if (buffs[i].BuffId == channel.BuffId)
                    remainingTicks += buffs[i].Stacks;
            if (remainingTicks > 1d)
            {
                var tickSeconds = pendingActionDurationSeconds > 0
                    ? pendingActionDurationSeconds
                    : Math.Max(1e-9, JsonRead.Number(ability, "castMilliseconds") / 1000d
                        * PercentValue.Multiplier(actionSpeedPoints, PercentCurveMode.NonLinear));
                return currentRemaining + (remainingTicks - 1d) * tickSeconds;
            }
        }
        return currentRemaining;
    }

    /// <summary>判断条件列表是否包含剩余读条时间条件（供消耗品唤醒底座 O(1) 快速剪枝）。</summary>
    public static bool HasCastingRemainingCondition(IReadOnlyList<JsonElement> triggers)
    {
        for (var i = 0; i < triggers.Count; i++)
            if (triggers[i].ValueKind == JsonValueKind.Object
                && JsonRead.Text(triggers[i], "condition") == CastingRemainingSecondsCondition)
                return true;
        return false;
    }

    /// <summary>
    /// 计算条件列表中所有剩余读条时间（&lt;= / &lt; / =）规则在当前这一跳读条区间内最早的阈值跨越唤醒时刻（战斗时钟秒）；
    /// 无待跨越点或未在读条时返回 +∞。仅消耗品调度使用，绝不改变技能出手与随机流。
    /// </summary>
    public static double NextCastingRemainingWakeSeconds(
        IReadOnlyList<JsonElement> triggers,
        CombatantState caster,
        CombatantState? primaryTarget,
        double elapsedSeconds,
        bool castingVisible)
    {
        if (!castingVisible || triggers.Count == 0) return double.PositiveInfinity;
        var next = double.PositiveInfinity;
        for (var i = 0; i < triggers.Count; i++)
        {
            var trigger = triggers[i];
            if (trigger.ValueKind != JsonValueKind.Object) continue;
            if (JsonRead.Text(trigger, "condition") != CastingRemainingSecondsCondition) continue;
            var dependency = JsonRead.Text(trigger, "dependency") ?? "self";
            var observed = dependency switch
            {
                "self" => caster,
                "target-enemy" or "target" => primaryTarget,
                _ => null
            };
            if (observed is not { IsAlive: true } || observed.IsTimeFrozen) continue;
            var remaining = ReadCastingRemainingSeconds(observed, elapsedSeconds, castingVisible: true);
            if (!double.IsFinite(remaining) || remaining <= 0) continue;
            var threshold = JsonRead.Number(trigger, "value");
            if (!double.IsFinite(threshold) || threshold < 0) continue;
            var endAt = elapsedSeconds + remaining;
            var tickEnd = observed.NextAttackAtSeconds;
            double candidate;
            switch (JsonRead.Text(trigger, "comparator"))
            {
                case "less-than-equal":
                    if (remaining <= threshold || threshold <= 1e-9) continue;
                    // 微偏 +1e-9 确保浮点减法后 endAt - wakeAt <= threshold 必然成立，且下次不再重复排。
                    candidate = Math.Min(endAt - 1e-9, endAt - threshold + 1e-9);
                    break;
                case "less-than":
                    if (remaining < threshold || threshold <= 1e-6) continue;
                    candidate = Math.Min(endAt - 1e-9, endAt - threshold + 1e-6);
                    break;
                case "equal":
                    if (remaining <= threshold + EqualTolerance || threshold <= 1e-9) continue;
                    candidate = endAt - threshold;
                    break;
                default:
                    continue;
            }
            // 仅当跨越时刻严格落在当前这一跳读条区间内时截停；引导后续跳点由自然边界先抵达后再重算。
            if (candidate > elapsedSeconds + 1e-9 && candidate < tickEnd - 1e-9 && candidate < next)
                next = candidate;
        }
        return next;
    }

    /// <summary>编译装配主动技能公开声明的停普攻条件，不受槽位可用性影响。</summary>
    internal static string[] ResolveBasicAttackHolds(IReadOnlyList<SkillSlot> skills)
    {
        List<string>? ids = null;
        foreach (var slot in skills)
            if (slot.Triggers is { } triggers)
                foreach (var rule in triggers)
                    if (JsonRead.Text(rule, "condition") == CastingAbilityCondition
                        && JsonRead.Text(rule, "dependency") is ("target" or "target-enemy")
                        && JsonRead.Text(rule, "comparator") == HoldBasicComparator
                        && JsonRead.Text(rule, "abilityId") is { Length: > 0 } id)
                        (ids ??= []).Add(id);
        return ids?.ToArray() ?? [];
    }

    /// <summary>
    /// 校验单条触发条件配表：对象-类型-比对三元组必须按作用域矩阵自洽。
    /// 单体对象仅可用单体数值或身份条件；集合对象仅可用群体大盘/极值/数量或存在性条件；
    /// 战场对象仅可用战场时钟条件。布尔条件仅接受活性比对，数值条件接受大小等于比对。
    /// </summary>
    /// <param name="trigger">触发条件 JSON；非法时抛出 InvalidArgument。</param>
    /// <param name="knownBuffIds">可选 Buff 词表：非 null 时 buff-stacks 的 buffId 必须命中。</param>
    /// <param name="knownCastingAbilityIds">目录完成装载后校验被观察技能。</param>
    /// <param name="allowBasicAttackHold">仅主动技能装配及默认规则可声明停普攻。</param>
    public static void ValidateTrigger(JsonElement trigger, IReadOnlySet<string>? knownBuffIds = null,
        IReadOnlySet<string>? knownCastingAbilityIds = null, bool allowBasicAttackHold = false)
    {
        if (trigger.ValueKind != JsonValueKind.Object)
            throw new DomainException(DomainErrorCode.InvalidArgument, "触发条件对象无效。");
        if (trigger.TryGetProperty("logic", out var rawLogic) && rawLogic.ValueKind != JsonValueKind.Null)
        {
            if (rawLogic.ValueKind != JsonValueKind.String || rawLogic.GetString() is not ("and" or "or"))
                throw new DomainException(DomainErrorCode.InvalidArgument, "触发条件逻辑连接符必须为 and 或 or。");
        }
        var dependency = JsonRead.Text(trigger, "dependency");
        if (!IsUnitDependency(dependency) && !IsSetDependency(dependency) && !IsBattleDependency(dependency))
            throw new DomainException(DomainErrorCode.InvalidArgument, "触发条件对象无效。");

        var condition = JsonRead.Text(trigger, "condition");
        var comparator = JsonRead.Text(trigger, "comparator");
        if (condition == CastingAbilityCondition)
        {
            if (dependency is not ("self" or "target-enemy" or "target"))
                throw new DomainException(DomainErrorCode.InvalidArgument, "施放条件只可观察自身或目标。");
            if (comparator is not ("is-active" or "is-inactive")
                && !(comparator == HoldBasicComparator && allowBasicAttackHold && dependency != "self"))
                throw new DomainException(DomainErrorCode.InvalidArgument, "仅主动技能的目标施放条件可配置停普攻。");
            var abilityId = JsonRead.Text(trigger, "abilityId");
            if (string.IsNullOrWhiteSpace(abilityId) || (knownCastingAbilityIds is not null && !knownCastingAbilityIds.Contains(abilityId)))
                throw new DomainException(DomainErrorCode.InvalidArgument, "施放条件必须选择有读条的主动技能。");
            return;
        }
        if (condition == CastingRemainingSecondsCondition)
        {
            if (dependency is not ("self" or "target-enemy" or "target"))
                throw new DomainException(DomainErrorCode.InvalidArgument, "剩余读条时间条件只可观察自身或目标。");
            if (comparator is not ("greater-than-equal" or "less-than-equal" or "greater-than" or "less-than" or "equal"))
                throw new DomainException(DomainErrorCode.InvalidArgument, "触发条件比对方式与类型不匹配。");
            if (!trigger.TryGetProperty("value", out var rawRemVal)
                || rawRemVal.ValueKind != JsonValueKind.Number
                || !rawRemVal.TryGetDouble(out var remVal)
                || !double.IsFinite(remVal)
                || remVal < 0)
                throw new DomainException(DomainErrorCode.InvalidArgument, "触发条件阈值无效。");
            return;
        }
        bool conditionValid;
        bool isBool;

        if (IsBattleDependency(dependency))
        {
            conditionValid = IsBattleCondition(condition);
            isBool = false;
        }
        else if (IsSetDependency(dependency))
        {
            conditionValid = IsNumericSetCondition(condition) || IsBoolSetCondition(condition);
            isBool = IsBoolSetCondition(condition);
        }
        else
        {
            conditionValid = IsNumericUnitCondition(condition) || IsBoolUnitCondition(condition);
            isBool = IsBoolUnitCondition(condition);
        }

        if (!conditionValid)
            throw new DomainException(DomainErrorCode.InvalidArgument, "触发条件类型对所选对象不可用。");

        var comparatorValid = isBool
            ? comparator is "is-active" or "is-inactive"
            : comparator is "greater-than-equal" or "less-than-equal" or "greater-than" or "less-than" or "equal";
        if (!comparatorValid)
            throw new DomainException(DomainErrorCode.InvalidArgument, "触发条件比对方式与类型不匹配。");

        if (!isBool && (!trigger.TryGetProperty("value", out var rawVal)
                || rawVal.ValueKind != JsonValueKind.Number
                || !rawVal.TryGetDouble(out var numVal)
                || !double.IsFinite(numVal)
                || numVal < 0))
            throw new DomainException(DomainErrorCode.InvalidArgument, "触发条件阈值无效。");

        if (condition != "buff-stacks") return;
        var buffId = JsonRead.Text(trigger, "buffId");
        if (string.IsNullOrWhiteSpace(buffId))
            throw new DomainException(DomainErrorCode.InvalidArgument, "状态层数条件必须指定具体状态。");
        if (knownBuffIds is not null && !knownBuffIds.Contains(buffId))
            throw new DomainException(DomainErrorCode.InvalidArgument, $"触发条件引用了不存在的状态：{buffId}。");
    }

    /// <summary>校验触发条件列表：条数不超过 <see cref="MaxTriggersPerList"/>，逐条过 <see cref="ValidateTrigger"/>。
    /// 空表合法（显式无条件语义）。</summary>
    /// <param name="triggers">触发条件 JSON 数组。</param>
    /// <param name="knownBuffIds">可选 Buff 词表，语义同 <see cref="ValidateTrigger"/>。</param>
    /// <param name="knownCastingAbilityIds">可选吟唱技能目录。</param>
    /// <param name="allowBasicAttackHold">是否为可声明停普攻的主动技能。</param>
    public static void ValidateTriggerList(JsonElement triggers, IReadOnlySet<string>? knownBuffIds = null,
        IReadOnlySet<string>? knownCastingAbilityIds = null, bool allowBasicAttackHold = false)
    {
        if (triggers.ValueKind != JsonValueKind.Array)
            throw new DomainException(DomainErrorCode.InvalidArgument, "触发条件必须是数组。");
        if (triggers.GetArrayLength() > MaxTriggersPerList)
            throw new DomainException(DomainErrorCode.InvalidArgument,
                $"触发条件最多 {MaxTriggersPerList} 条。");
        foreach (var trigger in triggers.EnumerateArray())
            ValidateTrigger(trigger, knownBuffIds, knownCastingAbilityIds, allowBasicAttackHold);
    }

    /// <summary>按字段白名单重序列化已校验规则，只保存实际使用的字段，消除任意冗余 JSON 属性注入与导入配装类型异常。
    /// 首条条件与缺省/and 连接符不写入 logic 字段以保持旧载荷零膨胀，仅非首条 "or" 保留 logic="or"。</summary>
    public static JsonElement CopyValidatedTrigger(JsonElement trigger, bool isFirst = false)
    {
        var dependency = JsonRead.Text(trigger, "dependency");
        var condition = JsonRead.Text(trigger, "condition");
        var comparator = JsonRead.Text(trigger, "comparator");
        var keepOr = !isFirst && IsOrLogic(trigger);
        if (condition == CastingAbilityCondition)
        {
            var abilityId = JsonRead.Text(trigger, "abilityId");
            return keepOr
                ? JsonSerializer.SerializeToElement(new
                {
                    dependency,
                    condition = CastingAbilityCondition,
                    comparator,
                    value = 0,
                    abilityId,
                    logic = "or"
                })
                : JsonSerializer.SerializeToElement(new
                {
                    dependency,
                    condition = CastingAbilityCondition,
                    comparator,
                    value = 0,
                    abilityId
                });
        }
        var value = comparator is "is-active" or "is-inactive"
            ? 0d
            : (trigger.TryGetProperty("value", out var rawVal) && rawVal.ValueKind == JsonValueKind.Number
                && rawVal.TryGetDouble(out var numVal) && double.IsFinite(numVal) && numVal >= 0 ? numVal : 0d);
        if (condition == "buff-stacks")
        {
            var buffId = JsonRead.Text(trigger, "buffId");
            return keepOr
                ? JsonSerializer.SerializeToElement(new
                {
                    dependency,
                    condition,
                    comparator,
                    value,
                    buffId,
                    logic = "or"
                })
                : JsonSerializer.SerializeToElement(new
                {
                    dependency,
                    condition,
                    comparator,
                    value,
                    buffId
                });
        }
        return keepOr
            ? JsonSerializer.SerializeToElement(new
            {
                dependency,
                condition,
                comparator,
                value,
                logic = "or"
            })
            : JsonSerializer.SerializeToElement(new
            {
                dependency,
                condition,
                comparator,
                value
            });
    }

    private static bool Matches(JsonElement trigger, CombatantState caster,
        CombatantState? primaryTarget, IReadOnlyList<CombatantState> allies, IReadOnlyList<CombatantState> opponents,
        double elapsedSeconds, bool castingVisible)
    {
        if (trigger.ValueKind != JsonValueKind.Object) return false;
        var dependency = JsonRead.Text(trigger, "dependency") ?? "self";
        var condition = JsonRead.Text(trigger, "condition");
        if (condition == CastingAbilityCondition)
        {
            var observed = dependency switch
            {
                "self" => caster,
                "target-enemy" or "target" => primaryTarget,
                _ => null
            };
            if (observed is not { IsAlive: true } || JsonRead.Text(trigger, "abilityId") is not { Length: > 0 } abilityId)
                return false;
            var active = castingVisible && abilityId == (observed.ProjectedCastingAbilityId
                ?? ReadPendingCastingAbilityId(observed.Skills, observed.PendingSkillIndex));
            return JsonRead.Text(trigger, "comparator") switch
            {
                "is-active" => active,
                "is-inactive" => !active,
                HoldBasicComparator when dependency != "self" => !active,
                _ => false
            };
        }
        if (condition == CastingRemainingSecondsCondition)
        {
            var observed = dependency switch
            {
                "self" => caster,
                "target-enemy" or "target" => primaryTarget,
                _ => null
            };
            if (observed is null) return false;
            var remaining = ReadCastingRemainingSeconds(observed, elapsedSeconds, castingVisible);
            if (!double.IsFinite(remaining)) return false;
            var remThreshold = JsonRead.Number(trigger, "value");
            return JsonRead.Text(trigger, "comparator") switch
            {
                "greater-than-equal" => remaining >= remThreshold,
                "less-than-equal" => remaining <= remThreshold,
                "greater-than" => remaining > remThreshold,
                "less-than" => remaining < remThreshold,
                "equal" => Math.Abs(remaining - remThreshold) <= EqualTolerance,
                _ => false
            };
        }
        double value;

        if (IsBattleDependency(dependency))
        {
            value = condition switch
            {
                "elapsed-seconds" => elapsedSeconds,
                _ => double.NaN
            };
        }
        else if (IsSetDependency(dependency))
        {
            var set = dependency is "ally" or "allies" ? allies : opponents;
            if (IsBoolSetCondition(condition))
            {
                var matched = condition switch
                {
                    "has-player" => AnyAlive(set, static u => u.IsPlayer),
                    "has-elite" => AnyAlive(set, static u => u.Rank == Domain.GameData.CombatMonsterRank.Elite),
                    "has-boss" => AnyAlive(set, static u => u.Rank == Domain.GameData.CombatMonsterRank.Boss),
                    "has-summon" => AnyAlive(set, static u => u.IsSummon),
                    _ => false
                };
                value = matched ? 1d : 0d;
            }
            else
            {
                value = condition switch
                {
                    "alive-count" => CountAlive(set),
                    "dead-count" => set.Count - CountAlive(set),
                    "total-count" => set.Count,
                    "total-hp-percentage" => TotalHpPercentage(set),
                    "total-mana-percentage" => TotalManaPercentage(set),
                    "lowest-hp-percentage" => MinAliveHpPercentage(set),
                    "highest-hp-percentage" => MaxAliveHpPercentage(set),
                    _ => double.NaN
                };
            }
        }
        else
        {
            var unit = ResolveDependency(dependency, caster, primaryTarget, allies, opponents);
            if (unit is null) return false;

            if (IsBoolUnitCondition(condition))
            {
                var matched = condition switch
                {
                    "is-player" => unit.IsPlayer,
                    "is-elite" => unit.Rank == Domain.GameData.CombatMonsterRank.Elite,
                    "is-boss" => unit.Rank == Domain.GameData.CombatMonsterRank.Boss,
                    "is-summon" => unit.IsSummon,
                    "stun-status" or "blind-status" or "silence-status" => false,
                    _ => false
                };
                value = matched ? 1d : 0d;
            }
            else
            {
                value = ReadCondition(trigger, unit);
            }
        }

        if (!double.IsFinite(value)) return false;
        var threshold = JsonRead.Number(trigger, "value");
        return JsonRead.Text(trigger, "comparator") switch
        {
            "greater-than-equal" => value >= threshold,
            "less-than-equal" => value <= threshold,
            "greater-than" => value > threshold,
            "less-than" => value < threshold,
            "equal" => Math.Abs(value - threshold) <= EqualTolerance,
            "is-active" => value > 0,
            "is-inactive" => value <= 0,
            _ => false
        };
    }

    private static int CountAlive(IReadOnlyList<CombatantState> units)
    {
        var count = 0;
        for (var i = 0; i < units.Count; i++)
            if (units[i].IsAlive) count++;
        return count;
    }

    private static bool AnyAlive(IReadOnlyList<CombatantState> units, Func<CombatantState, bool> predicate)
    {
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (unit.IsAlive && predicate(unit)) return true;
        }
        return false;
    }

    private static double TotalHpPercentage(IReadOnlyList<CombatantState> units)
    {
        if (units.Count == 0) return double.NaN;
        double sumHp = 0;
        double sumMaxHp = 0;
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            sumHp += Math.Max(0, unit.Hitpoints);
            sumMaxHp += Math.Max(0, unit.Stats.MaxHitpoints);
        }
        return sumMaxHp > 0 ? (sumHp / sumMaxHp) * 100d : 0d;
    }

    private static double TotalManaPercentage(IReadOnlyList<CombatantState> units)
    {
        if (units.Count == 0) return double.NaN;
        double sumMp = 0;
        double sumMaxMp = 0;
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            sumMp += Math.Max(0, unit.Manapoints);
            sumMaxMp += Math.Max(0, unit.Stats.MaxManapoints);
        }
        return sumMaxMp > 0 ? (sumMp / sumMaxMp) * 100d : 0d;
    }

    private static double MinAliveHpPercentage(IReadOnlyList<CombatantState> units)
    {
        var min = double.PositiveInfinity;
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (!unit.IsAlive) continue;
            var maxHp = unit.Stats.MaxHitpoints;
            var pct = maxHp > 0 ? (unit.Hitpoints / maxHp) * 100d : 0d;
            if (pct < min) min = pct;
        }
        return double.IsPositiveInfinity(min) ? double.NaN : min;
    }

    private static double MaxAliveHpPercentage(IReadOnlyList<CombatantState> units)
    {
        var max = double.NegativeInfinity;
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (!unit.IsAlive) continue;
            var maxHp = unit.Stats.MaxHitpoints;
            var pct = maxHp > 0 ? (unit.Hitpoints / maxHp) * 100d : 0d;
            if (pct > max) max = pct;
        }
        return double.IsNegativeInfinity(max) ? double.NaN : max;
    }

    /// <summary>
    /// 依赖按真实语义解析到具体战斗单位；依赖目标不存在（如 target-enemy 无集火对象）
    /// 或词表外依赖一律返回 null，由调用方判定为条件不满足。
    /// </summary>
    private static double HpRatio(CombatantState unit) =>
        unit.Stats.MaxHitpoints > 0 ? unit.Hitpoints / unit.Stats.MaxHitpoints : 0d;

    private static CombatantState? ResolveDependency(string dependency, CombatantState caster,
        CombatantState? primaryTarget, IReadOnlyList<CombatantState> allies, IReadOnlyList<CombatantState> opponents)
        => dependency switch
        {
            "self" => caster,
            "target" or "target-enemy" => primaryTarget is { IsAlive: true } ? primaryTarget : null,
            "ally-lowest-hp" => MinAliveBy(allies, HpRatio),
            "ally-highest-hp" => MaxAliveBy(allies, HpRatio),
            "enemy-lowest-hp" => MinAliveBy(opponents, HpRatio),
            "enemy-highest-hp" => MaxAliveBy(opponents, HpRatio),
            _ => null
        };

    /// <summary>存活单位中 key 最小者：复刻 MinBy 语义——按列表序扫描、严格小于才替换（平局保留先见者），
    /// 空集返回 null；double.CompareTo 保证 NaN 键的比较序与原 Comparer&lt;double&gt;.Default 一致。</summary>
    private static CombatantState? MinAliveBy(IReadOnlyList<CombatantState> units, Func<CombatantState, double> key)
    {
        CombatantState? best = null;
        var bestKey = 0d;
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (!unit.IsAlive) continue;
            var k = key(unit);
            if (best is null || k.CompareTo(bestKey) < 0) { best = unit; bestKey = k; }
        }
        return best;
    }

    /// <summary>存活单位中 key 最大者：复刻 MaxBy 语义——严格大于才替换（平局保留先见者），空集返回 null。</summary>
    private static CombatantState? MaxAliveBy(IReadOnlyList<CombatantState> units, Func<CombatantState, double> key)
    {
        CombatantState? best = null;
        var bestKey = 0d;
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (!unit.IsAlive) continue;
            var k = key(unit);
            if (best is null || k.CompareTo(bestKey) > 0) { best = unit; bestKey = k; }
        }
        return best;
    }

    private static double ReadCondition(JsonElement trigger, CombatantState unit)
    {
        var maxHp = unit.Stats.MaxHitpoints;
        var maxMana = unit.Stats.MaxManapoints;
        return JsonRead.Text(trigger, "condition") switch
        {
            "current-hp" => unit.Hitpoints,
            "missing-hp" => maxHp - unit.Hitpoints,
            "current-hp-percentage" => unit.Hitpoints / maxHp * 100,
            "missing-hp-percentage" => (maxHp - unit.Hitpoints) / maxHp * 100,
            "current-mana" => unit.Manapoints,
            "missing-mana" => maxMana - unit.Manapoints,
            // 最大灵力为 0 的单位按满灵力口径处理（百分比 0 已消耗），杜绝 0/0 产生 NaN。
            "current-mana-percentage" => maxMana > 0 ? unit.Manapoints / maxMana * 100 : 0,
            "missing-mana-percentage" => maxMana > 0 ? (maxMana - unit.Manapoints) / maxMana * 100 : 0,
            // Buff 层数经单位注入的 Buff 视图求值（战内 Buff + 宿主注入的战外视图）。
            "buff-stacks" => ReadBuffStacks(unit, JsonRead.Text(trigger, "buffId")),
            // 可驱散负面状态种类数与总层数（走 CombatDebuffRules.IsDebuff，自动排除天象环境与规则状态）。
            "debuff-count" => unit.CountDistinctDebuffKinds(),
            "debuff-stacks" => unit.CountTotalDebuffStacks(),
            // 控制类状态条件为预留词表：当前战斗模型无眩晕/致盲/沉默实现，恒按 0 层处理。
            "stun-status" or "blind-status" or "silence-status" => 0d,
            _ => double.NaN
        };
    }

    private static double ReadBuffStacks(CombatantState unit, string? buffId)
        => buffId == ShieldStatusId ? (unit.Shield > 0 ? 1d : 0d) : unit.BuffStacks(buffId);
}
