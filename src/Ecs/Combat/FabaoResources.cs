using Domain.Combat;
using Domain.Player;
using Domain.GameData;
using Domain.Simulation;

namespace DaoHua.Ecs;

/// <summary>战内和战外共用的金丹提取、回补与法宝供灵规则。调用方拥有推进时钟。</summary>
internal static class FabaoResources
{
    internal static void Enter(IPlayerResourceContext player, CombatantState unit, GameDataCatalog catalog)
    {
        var member = Member(player);
        unit.MaxJindanMana = member?.MaxJindanMana ?? FabaoRules.MaxJindanMana(player, unit.Stats.MaxManapoints);
        unit.JindanMana = Math.Min(player.Resources.JindanMana, unit.MaxJindanMana);
        var itemId = member?.FabaoItemId ?? player.Loadout.FabaoItemId;
        var enabled = member?.FabaoEnabled ?? player.Loadout.FabaoEnabled;
        var enhancement = member?.FabaoEnhancementLevel ?? player.Loadout.FabaoEnhancementLevel;
        if (unit.FabaoItemId != itemId || unit.FabaoEnhancementLevel != enhancement || !enabled) FabaoCombat.Stop(unit);
        unit.FabaoEnhancementLevel = enhancement;
        unit.ResolvedFabaoCapacity = FabaoRules.MaxMana(itemId, enhancement, catalog);
        unit.FabaoMana = itemId.Length == 0 ? player.Resources.FabaoMana : Math.Min(player.Resources.FabaoMana, unit.MaxFabaoMana);
        if (unit.FabaoMana != player.Resources.FabaoMana)
        {
            player.Resources.FabaoMana = unit.FabaoMana;
            player.MarkDirty(PlayerSectionKind.Combat);
        }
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

    internal static double Transfer(IPlayerResourceContext player, ActionParticipantSnapshot? member, double mana,
        double maximum, GameDataCatalog catalog)
    {
        var capacity = FabaoRules.MaxMana(member?.FabaoItemId ?? player.Loadout.FabaoItemId,
            member?.FabaoEnhancementLevel ?? player.Loadout.FabaoEnhancementLevel, catalog);
        return Transfer(mana, maximum, player.Resources.FabaoMana, capacity, member?.FabaoThreshold ?? player.Loadout.FabaoThreshold);
    }

    private static double Transfer(double mana, double maximum, double stored, double capacity, double threshold)
    {
        if (threshold < 0 || mana <= 0 || mana * 100 < maximum * threshold || stored >= capacity) return 0;
        // 强化后的容量含小数，第二十拍按剩余缺口扣款，避免浮点尾差延迟满灵发动。
        var remaining = capacity - stored;
        return Math.Min(mana, remaining <= capacity * (0.05 + 1e-12) ? remaining : capacity * 0.05);
    }

    internal static void Charge(CombatantState unit)
    {
        if (!unit.IsAlive) return;
        var cost = Transfer(unit.Manapoints, unit.Stats.MaxManapoints, unit.FabaoMana, unit.MaxFabaoMana, unit.FabaoThreshold);
        if (cost <= 0) return;
        unit.Manapoints -= cost;
        unit.FabaoMana += cost;
        FabaoCombat.OnManaSpent(unit, cost);
    }

    internal static double NextChargeIn(IPlayerResourceContext player, GameDataCatalog catalog)
    {
        var resources = player.Resources;
        if (resources.Hitpoints <= 0) return double.PositiveInfinity;
        var member = Member(player);
        var amount = Transfer(player, member, resources.Manapoints, member?.Stats.MaxManapoints ?? resources.MaxManapoints, catalog);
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
