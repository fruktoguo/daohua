using System.Text.Json;
using Domain.Combat;
using static DaoHua.Ecs.DeterministicCombatEngine;

namespace DaoHua.Ecs;

/// <summary>战斗流派的速度、攻基和击杀收益计算，供正式出手及其只读投影复用。</summary>
internal static class CombatBuildTraits
{
    /// <summary>快引导只改基础 CD 大于零的功法，慢引导覆盖全战斗行动。</summary>
    internal static double ActionSpeedPoints(CombatantState unit, double baseCooldownMs)
        => CombatTraitRules.ResolveBattleActionSpeed(unit.EffectiveStats.ActionSpeedPoints,
            unit.Stats.Traits, unit.Stats.TraitLevels, baseCooldownMs);

    /// <summary>只修改技能冷却点数；原有刷新、道具冷却与预计吟唱完成时刻不变。</summary>
    internal static double CooldownPoints(CombatantState unit, double baseCooldownMs)
    {
        var points = unit.Stats.CooldownReductionPoints;
        if (baseCooldownMs <= 0) return points;
        var traits = unit.Stats.Traits;
        if (CombatTraitRules.ContainsTrait(traits, CombatTraitRules.WoBuDaoLeTraitId)) return points - 100;
        if (CombatTraitRules.ContainsTrait(traits, CombatTraitRules.BieTingzhiYindaoTraitId))
            return points + 200 * CombatTraitRules.LevelScale(unit, CombatTraitRules.BieTingzhiYindaoTraitId);
        return points;
    }

    /// <summary>本跳/本段实际读条时长；投影可使用原始时长作为瞬发判定。</summary>
    internal static double CastSeconds(CombatantState unit, JsonElement ability, double baseCooldownMs)
        => AbilityNumber(ability, "castMilliseconds") / 1000d
            * PercentValue.Multiplier(ActionSpeedPoints(unit, baseCooldownMs), PercentCurveMode.NonLinear);

    /// <summary>普攻结合攻速和全战斗行动速度，互不重叠。</summary>
    internal static double BasicAttackSeconds(CombatantState unit) => unit.Stats.AttackIntervalSeconds
        * PercentValue.Multiplier(unit.Stats.AttackSpeedPoints + unit.BuffTotal(BuffEffectChannel.AttackSpeedPoints), PercentCurveMode.NonLinear)
        * PercentValue.Multiplier(ActionSpeedPoints(unit, 0), PercentCurveMode.NonLinear);

    /// <summary>读原始容量而非改速后的时间；周期引导每跳均读同一整段时长。</summary>
    internal static double ChantDamageMultiplier(CombatantState unit, JsonElement ability = default)
    {
        const string id = CombatTraitRules.DaoguanZhiwangTraitId;
        if (!CombatTraitRules.ContainsTrait(unit.Stats.Traits, id)) return 1.0;
        var seconds = ability.ValueKind == JsonValueKind.Undefined
            ? unit.Stats.AttackIntervalSeconds
            : AbilityNumber(ability, "castMilliseconds") / 1000d * (CombatBuffSpec.ReadChannel(ability)?.Ticks ?? 1);
        return 1.0 + 0.10 * CombatTraitRules.LevelScale(unit, id) * seconds;
    }

}
