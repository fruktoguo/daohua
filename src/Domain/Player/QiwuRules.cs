using System.Text.Json;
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

    /// <summary>载具仅在穿戴判重时独占一位，配表和预设仍使用奇物槽名。</summary>
    public static bool IsVehicle(JsonElement definition)
        => definition.TryGetProperty("slot", out var slot) && slot.ValueEquals(Slot)
            && definition.GetProperty("flatStats").TryGetProperty("travelSpeedPoints", out _);

    public static QiwuPoints Resolve(IPlayerResourceContext player, GameDataCatalog gameData)
        => Resolve(player.Progression.RealmLevel, player.Loadout.Equipment, gameData);

    internal static QiwuPoints Resolve(int level, IReadOnlyList<PlayerEquipmentSlot> equipment, GameDataCatalog gameData)
    {
        if (level < UnlockLevel) return default;
        QiwuPoints points = default;
        bool vehicle = false, ordinary = false;
        for (var i = 0; i < equipment.Count; i++)
        {
            var entry = equipment[i];
            if (!gameData.RawEquipments.TryGetValue(entry.ItemId, out var item)
                || !item.TryGetProperty("slot", out var slot) || !slot.ValueEquals(Slot)
                || level < item.GetProperty("level").GetInt32()) continue;
            var stats = item.GetProperty("flatStats");
            var scale = Math.Pow(1.05, entry.EnhancementLevel);
            if (IsVehicle(item))
            {
                if (vehicle) continue;
                vehicle = true;
                points = points with
                {
                    TravelSpeedPoints = JsonRead.Number(stats, "travelSpeedPoints") * scale,
                    SearchSpeedPoints = JsonRead.Number(stats, "searchSpeedPoints") * scale
                };
            }
            else
            {
                if (ordinary) continue;
                ordinary = true;
                points = points with
                {
                    ConsumableCooldownReductionPoints = JsonRead.Number(stats, "consumableCooldownReductionPoints") * scale,
                    ConsumableEffectPoints = JsonRead.Number(stats, "consumableEffectPoints") * scale,
                    ConsumableSavePoints = JsonRead.Number(stats, "consumableSavePoints") * scale
                };
            }
            if (vehicle && ordinary) break;
        }
        return points;
    }

    /// <summary>按有效装配从物品原始效果重算墙钟增益。保留层数和到期时刻，不对上次结果重复放大。</summary>
    internal static bool RefreshActiveEffects(IPlayerResourceContext player, GameDataCatalog gameData)
    {
        var buffs = player.Buffs;
        var active = buffs.Active;
        if (active.Count == 0) return false;
        var points = Resolve(player, gameData).ConsumableEffectPoints;
        if (buffs.AppliedQiwu == (active.Version, points)) return false;
        var changed = false;
        for (var i = 0; i < active.Count; i++)
        {
            var current = active[i];
            var updated = ResolveActiveEffect(current, gameData, points);
            if (ReferenceEquals(current, updated)) continue;
            active[i] = updated;
            changed = true;
        }
        buffs.AppliedQiwu = (active.Version, points);
        if (changed) player.MarkDirty(PlayerSectionKind.Buffs);
        return changed;
    }

    /// <summary>从来源物品解析指定增益，供装备变更写回和组队只读投影共用。</summary>
    internal static ActiveBuff ResolveActiveEffect(ActiveBuff current, GameDataCatalog gameData, double points)
    {
        if (current.SourceItemId is not { } id || !gameData.RawItems.TryGetValue(id, out var item)
            || !item.TryGetProperty("consumable", out var consumable)
            || !consumable.TryGetProperty("buffs", out var specs)) return current;
        foreach (var spec in specs.EnumerateArray())
        {
            if (!spec.GetProperty("buffId").ValueEquals(current.BuffId)) continue;
            var effects = BuffEffectParser.ParseSustained(spec, points);
            return (current.Effects ?? []).SequenceEqual(effects ?? []) ? current : current with { Effects = effects };
        }
        return current;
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
