using Domain.Simulation;

namespace Domain.Player;

/// <summary>金丹与法宝的容量、装配门槛和自定义百分比。空槽无供灵容量，但角色余额仍保留。</summary>
public static class FabaoRules
{
    public const int UnlockLevel = JindanRules.JindanRealmLevel + 1;

    public static bool IsFabao(string itemId) => itemId is
        "item.fabao-bihuozhao" or "item.fabao-sanshengjing" or "item.fabao-xuanbingzhu" or "item.fabao-shixuefan"
        or "item.fabao-wanjianxia" or "item.fabao-zijinhulu" or "item.fabao-dangmoling" or "item.fabao-fantianyin";

    /// <summary>取法宝自身等级的期望玩家灵力；强化只改变容量，不参与效果结算。</summary>
    public static double MaxMana(string itemId, int enhancementLevel, GameDataCatalog? catalog = null)
    {
        if (itemId.Length == 0) return 0;
        catalog ??= GameDataCatalog.LoadEmbedded();
        var level = catalog.Items[new ItemId(itemId)].Level;
        return catalog.ExpectedAttributes!.At(level).Mp * Math.Pow(1.05, enhancementLevel);
    }

    public static double ClampBalance(double stored, string itemId, int enhancementLevel, GameDataCatalog? catalog = null)
        => stored == 0 || itemId.Length == 0 ? stored : Math.Min(stored, MaxMana(itemId, enhancementLevel, catalog));

    public static double MaxJindanMana(IPlayerResourceContext player, double maxMana)
        => MaxJindanMana(player.Progression.RealmLevel, player.Progression.Jindan.ActiveGrade, maxMana);

    public static double MaxJindanMana(PlayerProgressionState progression, double maxMana)
        => MaxJindanMana(progression.RealmLevel,
            JindanRules.ResolveActiveGrade(progression.JindanActivePathId, progression.JindanPathGrades), maxMana);

    private static double MaxJindanMana(int level, int grade, double maxMana)
        => level >= UnlockLevel && grade > 0 ? maxMana * (1 + (grade - 1) * 0.25) * (level >= YuanshenRules.YuanyingLevel ? 2 : 1) : 0;

    public static bool IsValidThreshold(double threshold) => threshold is -1 or >= 0 and <= 100;

    public static bool IsValidConfiguration(string itemId, double jindanThreshold, double fabaoThreshold, int fabaoEnhancementLevel = 0)
        => (itemId == "" ? fabaoEnhancementLevel == 0 : IsFabao(itemId) && fabaoEnhancementLevel is >= 0 and <= EnhancementRules.MaxLevel)
            && IsValidThreshold(jindanThreshold) && IsValidThreshold(fabaoThreshold);
}

public sealed partial class PlayerLoadoutState
{
    public string FabaoItemId { get; private set; } = "";
    public int FabaoEnhancementLevel { get; private set; }
    public double JindanThreshold { get; private set; } = 50;
    public double FabaoThreshold { get; private set; } = 60;
    public bool FabaoEnabled { get; private set; } = true;
    internal long FabaoVersion { get; private set; }

    internal bool SetFabao(string itemId, double jindanThreshold, double fabaoThreshold, bool enabled, int fabaoEnhancementLevel = 0)
    {
        if (FabaoItemId == itemId && FabaoEnhancementLevel == fabaoEnhancementLevel
            && JindanThreshold == jindanThreshold && FabaoThreshold == fabaoThreshold && FabaoEnabled == enabled)
            return false;
        FabaoItemId = itemId;
        FabaoEnhancementLevel = fabaoEnhancementLevel;
        JindanThreshold = jindanThreshold;
        FabaoThreshold = fabaoThreshold;
        FabaoEnabled = enabled;
        FabaoVersion = checked(FabaoVersion + 1);
        return true;
    }
}

public sealed partial class PlayerAggregate
{
    /// <summary>钱包由命令边界校验；空槽保留余额，装配较小容量时截断溢出。</summary>
    public void ConfigureFabao(string fabaoItemId, double jindanThreshold, double fabaoThreshold, bool fabaoEnabled,
        int fabaoEnhancementLevel = 0, GameDataCatalog? catalog = null)
    {
        if (!FabaoRules.IsValidConfiguration(fabaoItemId, jindanThreshold, fabaoThreshold, fabaoEnhancementLevel))
            throw new DomainException(DomainErrorCode.InvalidArgument, "法宝或灵力条件无效。");
        if (fabaoItemId.Length != 0 && Progression.RealmLevel < FabaoRules.UnlockLevel)
            throw new DomainException(DomainErrorCode.Conflict, "金丹一层方可装备法宝。");
        if (!Loadout.SetFabao(fabaoItemId, jindanThreshold, fabaoThreshold, fabaoEnabled, fabaoEnhancementLevel)) return;
        if (Actions.Count == 0 || Actions[0] is { Participation: null, FrozenLoadout: null })
        {
            var stored = FabaoRules.ClampBalance(Resources.FabaoMana, fabaoItemId, fabaoEnhancementLevel, catalog);
            if (stored != Resources.FabaoMana)
            {
                Resources.FabaoMana = stored;
                MarkDirty(PlayerSectionKind.Combat);
            }
        }
        Touch(PlayerSectionKind.Loadout);
    }
}
