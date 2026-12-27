using Domain.Combat;

namespace DaoHua.Ecs.Systems;

/// <summary>
/// 尚未装配 World 的远征快照与实时战斗共用同一份时钟需求。
/// 这里只回答是否需要唤醒，不能据此挑选响应者、调用效果或把无周期的反击阵盘加入五秒波。
/// </summary>
internal static class CombatPeriodicClock
{
    // 只有维持费或自然攻击需要五秒网格。全局失血驱动的血祭不在此列。
    private static readonly string[] FiveSecondFormations =
        ["formation.tianlei", "formation.xuesha", "formation.gengjin", "formation.fentian", "formation.zhenyue"];

    internal static bool IsFiveSecondFormation(string? id)
        => Array.IndexOf(FiveSecondFormations, id) >= 0;

    internal static bool NeedsFormationTick(CombatantState unit)
    {
        if (unit.Buffs.Count == 0 && unit.ExternalBuffStacks is null) return false;
        // 必须走单位本身的层数查询，包含来源后缀和战外注入的阵盘。
        foreach (var id in FiveSecondFormations)
            if (unit.BuffStacks(id) > 0) return true;
        return false;
    }

    internal static void IncludeTraits(IReadOnlyList<string>? traits, ref bool recovery, ref bool second)
    {
        recovery = recovery || CombatTraitRules.ContainsTrait(traits, CombatTraitRules.XueqihuadunTraitId);
        second = second || CombatTraitRules.ContainsTrait(traits, CombatTraitRules.YangjianshuTraitId);
    }

    internal static bool HasPendingStarfall(bool alive, bool triggered, double elapsed, EquipmentPassives passives)
        => alive && !triggered && elapsed < CombatEquipmentRules.XingyunTriggerAtSeconds - 1e-9
            && (passives & EquipmentPassives.Xingyun) != 0;

    internal static double NextGrid(double elapsed, double period)
        => (Math.Floor(elapsed / period) + 1) * period;
}
