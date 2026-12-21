using Domain.Combat;
using Domain.Player;
using Domain.Simulation;

namespace DaoHua.Ecs;

/// <summary>战内和战外共用的金丹提取、回补与法宝供灵规则。调用方拥有推进时钟。</summary>
internal static class FabaoResources
{
    internal static void Enter(IPlayerResourceContext player, CombatantState unit)
    {
        var member = Member(player);
        unit.MaxJindanMana = member?.MaxJindanMana ?? FabaoRules.MaxJindanMana(player, unit.Stats.MaxManapoints);
        unit.JindanMana = Math.Min(player.Resources.JindanMana, unit.MaxJindanMana);
        unit.FabaoMana = player.Resources.FabaoMana;
        var itemId = member?.FabaoItemId ?? player.Loadout.FabaoItemId;
        var enabled = member?.FabaoEnabled ?? player.Loadout.FabaoEnabled;
        if (unit.FabaoItemId != itemId || !enabled) FabaoCombat.Stop(unit);
        unit.FabaoItemId = itemId;
        unit.FabaoEnabled = enabled;
        unit.JindanThreshold = member?.JindanThreshold ?? player.Loadout.JindanThreshold;
        unit.FabaoThreshold = member?.FabaoThreshold ?? player.Loadout.FabaoThreshold;
    }

    /// <summary>搜寻结束同刻的资源结算晚于首招排定，回填零秒单位，防止落盘覆盖余额。</summary>
    internal static void SyncEntry(IPlayerResourceContext player, CombatEncounterState? battle)
    {
        if (battle is not { ElapsedSeconds: <= 1e-12 } || battle.Player.MaxJindanMana <= 0) return;
        battle.Player.Manapoints = player.Resources.Manapoints;
        battle.Player.JindanMana = player.Resources.JindanMana;
        battle.Player.FabaoMana = player.Resources.FabaoMana;
    }

    internal static void Exit(IPlayerResourceContext player, CombatantState unit)
    {
        player.Resources.JindanMana = unit.JindanMana;
        player.Resources.FabaoMana = unit.FabaoMana;
    }

    internal static (double Mana, double Reserve) Recover(double mana, double maximum, double regen,
        double reserve, double capacity, double threshold)
    {
        var normal = Math.Min(maximum, mana + regen);
        reserve = Math.Min(reserve, capacity);
        if (regen <= 0 || capacity <= 0) return (normal, reserve);
        // 以回复前的自身比例判定，只可动用上拍结束时已经存在的余额。
        var draw = mana * 100 < maximum * threshold
            ? Math.Min(Math.Min(4 * regen, reserve), maximum - normal) : 0;
        return (normal + draw, Math.Min(capacity, reserve - draw + regen));
    }

    internal static void Recover(CombatantState unit, double regen)
    {
        (unit.Manapoints, unit.JindanMana) = Recover(unit.Manapoints, unit.Stats.MaxManapoints,
            regen, unit.JindanMana, unit.MaxJindanMana, unit.JindanThreshold);
    }

    internal static double Transfer(double mana, double maximum, double stored, string itemId, double threshold)
    {
        if (threshold < 0 || mana <= 0 || mana * 100 < maximum * threshold || string.IsNullOrEmpty(itemId)) return 0;
        var capacity = FabaoRules.MaxMana(itemId);
        return Math.Max(0, Math.Min(mana, Math.Min(capacity * 0.05, capacity - stored)));
    }

    internal static void Charge(CombatantState unit)
    {
        if (!unit.IsAlive) return;
        var cost = Transfer(unit.Manapoints, unit.Stats.MaxManapoints, unit.FabaoMana, unit.FabaoItemId, unit.FabaoThreshold);
        if (cost <= 0) return;
        unit.Manapoints -= cost;
        unit.FabaoMana += cost;
        FabaoCombat.OnManaSpent(unit, cost);
    }

    internal static double NextChargeIn(IPlayerResourceContext player)
    {
        var resources = player.Resources;
        if (resources.Hitpoints <= 0) return double.PositiveInfinity;
        var member = Member(player);
        var amount = Transfer(resources.Manapoints, member?.Stats.MaxManapoints ?? resources.MaxManapoints,
            resources.FabaoMana, member?.FabaoItemId ?? player.Loadout.FabaoItemId, member?.FabaoThreshold ?? player.Loadout.FabaoThreshold);
        if (amount <= 0) return double.PositiveInfinity;
        var carry = resources.RegenCarrySeconds;
        return Math.Floor(carry + 1e-9) + 1 - carry;
    }

    internal static ActionParticipantSnapshot? Member(IPlayerResourceContext player)
    {
        if (player.Actions.Count == 0 || player.Actions[0].Participation?.Spec is not { } spec
            || player.Actions[0].Expedition is not { SelfIndex: var index } || (uint)index >= (uint)spec.Members.Count) return null;
        return spec.Members[index];
    }
}
