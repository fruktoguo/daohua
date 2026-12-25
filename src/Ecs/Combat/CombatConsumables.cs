using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using DaoHua.Ecs.Systems;

namespace DaoHua.Ecs;

/// <summary>按实际施放者结算一次；持续效果只读本周期激活时的点数。</summary>
internal static class CombatConsumables
{
    internal static bool TriggersFormations(CombatantStats stats, ItemDefinition item)
        => (stats.EquipmentPassives & EquipmentPassives.FuyinZhuzhen) != 0
            && item.DisplaySubCategory == TechniqueCatalog.Talisman;

    /// <summary>单人和组队成功用符后引动一次，最后统一处理阵法造成的击杀。</summary>
    internal static void TriggerPveFormations(CombatEncounterState battle, CombatantState caster,
        IReadOnlyList<CombatantState>? targets)
    {
        List<CombatEvent>? events = null;
        CombatTriggerActiveFormationsSystem.TriggerActiveFormations(battle, caster, targets, ref events);
        if (events is not null) (battle.DerivedEvents ??= []).AddRange(events);
        CombatActSystem.InterruptDeadUnits(battle);
        CombatOutcomeSystem.ResolveConsumableClear(battle);
    }

    internal static double Multiplier(double points) => PercentValue.Multiplier(points, PercentCurveMode.Linear);

    /// <summary>战内每槽成功使用一件。以战斗自然时刻和槽位隔离随机流，不推进攻击、掉落随机序列。</summary>
    internal static bool Saved(CombatEncounterState battle, CombatantState caster, int slotIndex, string itemId)
    {
        var points = caster.Stats.ConsumableSavePoints;
        if (points <= 0) return false;
        var side = CombatActSystem.SymmetricUnitSide(battle.Seed, caster.Side, caster.SideIndex);
        var channel = DeterministicSequence.HashText(itemId) ^ (ulong)slotIndex;
        return DeterministicRoll.Next(battle.Seed, side, Math.Round(battle.ElapsedSeconds, 7), channel) < points / 100;
    }

    internal static double FormationMultiplier(CombatantState caster, string buffId)
    {
        // 各阵盘独立充能，不能用 BuffTotal 把其他阵的快照点数也算进来。
        for (var i = 0; i < caster.Buffs.Count; i++)
        {
            var buff = caster.Buffs[i];
            if (buff.BuffId == buffId) return Multiplier(buff.EffectValue(BuffEffectChannel.FormationEffectPoints));
        }
        return 1;
    }
}
