using Domain.Simulation;

namespace Domain.Player;

/// <summary>金丹与法宝的容量、装配门槛和自定义百分比。空槽无供灵容量，但角色余额仍保留。</summary>
public static class FabaoRules
{
    public const int UnlockLevel = JindanRules.JindanRealmLevel + 1;
    public const double Capacity = 10_000;

    public static bool IsFabao(string itemId) => itemId is
        "item.fabao-bihuozhao" or "item.fabao-sanshengjing" or "item.fabao-xuanbingzhu" or "item.fabao-shixuefan"
        or "item.fabao-wanjianxia" or "item.fabao-zijinhulu" or "item.fabao-dangmoling" or "item.fabao-fantianyin";

    public static double MaxMana(string itemId) => IsFabao(itemId) ? Capacity : 0;

    public static double MaxJindanMana(IPlayerResourceContext player, double maxMana)
        => MaxJindanMana(player.Progression.RealmLevel, player.Progression.Jindan.ActiveGrade, maxMana);

    public static double MaxJindanMana(PlayerProgressionState progression, double maxMana)
        => MaxJindanMana(progression.RealmLevel,
            JindanRules.ResolveActiveGrade(progression.JindanActivePathId, progression.JindanPathGrades), maxMana);

    private static double MaxJindanMana(int level, int grade, double maxMana)
        => level >= UnlockLevel && grade > 0 ? maxMana * (1 + (grade - 1) * 0.25) : 0;

    public static bool IsValidThreshold(double threshold) => threshold is -1 or >= 0 and <= 100;

    public static bool IsValidConfiguration(string itemId, double jindanThreshold, double fabaoThreshold)
        => (itemId == "" || IsFabao(itemId)) && IsValidThreshold(jindanThreshold) && IsValidThreshold(fabaoThreshold);
}

public sealed partial class PlayerLoadoutState
{
    public string FabaoItemId { get; private set; } = "";
    public double JindanThreshold { get; private set; } = 50;
    public double FabaoThreshold { get; private set; } = 60;
    public bool FabaoEnabled { get; private set; } = true;
    internal long FabaoVersion { get; private set; }

    internal bool SetFabao(string itemId, double jindanThreshold, double fabaoThreshold, bool enabled)
    {
        if (FabaoItemId == itemId && JindanThreshold == jindanThreshold && FabaoThreshold == fabaoThreshold && FabaoEnabled == enabled)
            return false;
        FabaoItemId = itemId;
        JindanThreshold = jindanThreshold;
        FabaoThreshold = fabaoThreshold;
        FabaoEnabled = enabled;
        FabaoVersion = checked(FabaoVersion + 1);
        return true;
    }
}

public sealed partial class PlayerAggregate
{
    /// <summary>钱包由命令边界校验；换宝与卸下只改选择，不移动角色共用的储灵。</summary>
    public void ConfigureFabao(string fabaoItemId, double jindanThreshold, double fabaoThreshold, bool fabaoEnabled)
    {
        if (!FabaoRules.IsValidConfiguration(fabaoItemId, jindanThreshold, fabaoThreshold))
            throw new DomainException(DomainErrorCode.InvalidArgument, "法宝或灵力条件无效。");
        if (fabaoItemId.Length != 0 && Progression.RealmLevel < FabaoRules.UnlockLevel)
            throw new DomainException(DomainErrorCode.Conflict, "金丹一层方可装备法宝。");
        if (Loadout.SetFabao(fabaoItemId, jindanThreshold, fabaoThreshold, fabaoEnabled))
            Touch(PlayerSectionKind.Loadout);
    }
}
