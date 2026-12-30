namespace Domain.Player;

public sealed partial class PlayerLoadoutState
{
    internal const int EquipmentStatOrderUnlockLevel = JindanRules.JindanRealmLevel + 1;
    private static readonly string[] DefaultOrder =
    [
        "physicalAttack", "accuracy", "criticalChance", "break", "spellAttack", "physicalArmor",
        "spellResistance", "maxHitpoints", "maxManapoints", "evasion", "criticalAvoidance", "parry"
    ];

    private string[] _equipmentStatOrder = DefaultOrder;

    /// <summary>当前全身共用的基础属性顺位，可由显式配装覆盖。返回副本，避免外部修改绕过装备修订号。</summary>
    public string[] EquipmentStatOrder => [.. _equipmentStatOrder];

    internal bool MatchesStatOrder(string[] order) => _equipmentStatOrder.AsSpan().SequenceEqual(order);

    internal static bool IsValidStatOrder(string[]? order)
        => order is not null && order.Length == DefaultOrder.Length && DefaultOrder.All(key => order.Contains(key, StringComparer.Ordinal));

    internal bool SetEquipmentStatOrder(string[] order)
    {
        if (!IsValidStatOrder(order))
            throw new DomainException(DomainErrorCode.InvalidArgument, "炼化顺位必须包含全部十二项基础属性，且不能重复。");
        if (MatchesStatOrder(order)) return false;
        _equipmentStatOrder = [.. order];
        // 装备列表和顺位共用修订号，装配导出、聚合面板、ECS 战斗缓存及回滚检查点同步失效。
        Equipment.NoteMutation();
        return true;
    }

    internal static double RankedDefenseScale(string key) => key is "physicalArmor" or "maxHitpoints" ? 2 : 1;

    internal static double RankedFlatWeight(string key) => key switch
    {
        "maxHitpoints" => 12,
        "maxManapoints" => 7,
        "spellAttack" or "physicalArmor" or "spellResistance" => 2,
        _ => 1
    };
}

public sealed partial class PlayerAggregate
{
    /// <summary>金丹一层起可调整全身顺位，未冻结战斗装配时同步资源上限与面板。</summary>
    public void ConfigureEquipmentStatOrder(string[] order, GameDataCatalog catalog)
    {
        if (Progression.RealmLevel < PlayerLoadoutState.EquipmentStatOrderUnlockLevel)
            throw new DomainException(DomainErrorCode.Conflict, "金丹一层方可炼化装备。");
        if (!Loadout.SetEquipmentStatOrder(order)) return;
        // 不得按编辑中的顺位提前截断本场冻结的生命、灵力或金丹余额。
        if (Actions.Count == 0 || Actions[0] is { FrozenLoadout: null, Participation: null })
            PlayerAttributeResolver.Apply(this, catalog);
        Touch(PlayerSectionKind.Loadout);
    }
}
