using Domain.Simulation;

namespace Domain.Player;

/// <summary>当前奇物独立提供的功能点数，不含境界、灵根等其他来源。</summary>
public readonly record struct QiwuPoints(double TravelSpeedPoints, double SearchSpeedPoints,
    double ConsumableCooldownReductionPoints, double ConsumableEffectPoints, double ConsumableSavePoints);

/// <summary>奇物与其他装备共用强化曲线；战外读取无需构建完整角色面板。</summary>
public static class QiwuRules
{
    public const int UnlockLevel = 19;
    public const string Slot = "qiwu";
    internal const string ItemPrefix = "equipment.qiwu-";

    public static QiwuPoints Resolve(IPlayerResourceContext player, GameDataCatalog gameData)
        => Resolve(player.Progression.RealmLevel, player.Loadout.Equipment, gameData);

    internal static QiwuPoints Resolve(int level, IReadOnlyList<PlayerEquipmentSlot> equipment, GameDataCatalog gameData)
    {
        if (level < UnlockLevel) return default;
        for (var i = 0; i < equipment.Count; i++)
        {
            var entry = equipment[i];
            if (!entry.ItemId.StartsWith(ItemPrefix, StringComparison.Ordinal)
                || !gameData.RawEquipments.TryGetValue(entry.ItemId, out var item)
                || !item.GetProperty("slot").ValueEquals(Slot)
                || level < item.GetProperty("level").GetInt32()) continue;
            var stats = item.GetProperty("flatStats");
            var scale = Math.Pow(1.05, entry.EnhancementLevel);
            return new(JsonRead.Number(stats, "travelSpeedPoints") * scale,
                JsonRead.Number(stats, "searchSpeedPoints") * scale,
                JsonRead.Number(stats, "consumableCooldownReductionPoints") * scale,
                JsonRead.Number(stats, "consumableEffectPoints") * scale,
                JsonRead.Number(stats, "consumableSavePoints") * scale);
        }
        return default;
    }

    /// <summary>仅缩放正向幅度；开关、消耗、次数、抵挡上限与阵法定格点数保持原值。</summary>
    public static BuffEffect ScaleEffect(BuffEffect effect, double effectPoints)
    {
        if (effectPoints <= 0 || effect.Value <= 0 || effect.Channel is
            BuffEffectChannel.FreezeUnitClock or BuffEffectChannel.PauseAction or BuffEffectChannel.DecayStacksPerSecond
            or BuffEffectChannel.NextHitDamageBlockMaxHpRatio or BuffEffectChannel.MaxHpDecayPerSecondRatio
            or BuffEffectChannel.MaxMpDrainPerSecondRatio or BuffEffectChannel.FormationEffectPoints) return effect;
        var value = effect.Value * (1 + effectPoints / 100);
        return effect with { Value = effect.Channel == BuffEffectChannel.NextHitDamageBlockRatio ? Math.Min(1, value) : value };
    }
}
