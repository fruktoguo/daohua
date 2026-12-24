using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.World;

namespace Domain.Simulation;

/// <summary>
/// 计时行动耗时计算纯领域规则：强化按目标等级取 5+t 动态时长，化灵按目标物品等级取
/// 5 + 0.3×(物品等级−1) 动态时长，其余取配表静态时长；
/// 节点建筑速度乘区独立除法，技艺等级速度乘区（每级 +5%）与已装备技艺工具
/// techniqueBonus.speedRatio 并入同一除数（duration /= 1 + 0.05×L + Σ工具加成），
/// 保持同点加算语义与确定性。
/// </summary>
public static class TimedActionDurationRules
{
    /// <summary>纯参数内核：计算加速与独立耗时乘区结算后的单轮实际耗时（秒）。</summary>
    public static double CalculateCore(
        double baseDuration,
        ActionKind kind,
        string? technique,
        BuildingEffectSet? buildingEffects,
        IReadOnlyDictionary<string, double>? techniqueExperiences,
        IReadOnlyList<PlayerEquipmentSlot>? equipment,
        GameDataCatalog? gameData,
        int? enhancementTargetLevel = null,
        LinggenValues linggen = default,
        double consumableSpeedRatio = 0,
        double traitSpeedRatio = 0,
        double durationMultiplier = 1.0)
    {
        var duration = baseDuration;
        if (kind == ActionKind.Enhancement && enhancementTargetLevel is not null)
        {
            var target = enhancementTargetLevel.Value;
            duration = target >= 1 && target <= EnhancementRules.MaxLevel
                ? EnhancementRules.DurationSeconds(target)
                : 0;
        }

        var buildingSpeed = buildingEffects?.SpeedRatioFor(kind, technique) ?? 0;
        if (buildingSpeed > 0) duration /= 1 + buildingSpeed;

        if (technique is not null && TechniqueCatalog.IsKnown(technique))
        {
            var exp = techniqueExperiences is not null && techniqueExperiences.TryGetValue(technique, out var storedExp)
                ? storedExp : 0;
            var level = TechniqueCatalog.LevelFor(exp, gameData?.RealmProgression);
            duration /= 1 + TechniqueCatalog.SpeedBonusRatio(level)
                + TechniqueCatalog.EquippedToolSpeedRatio(equipment, technique, gameData)
                + HeavenGateRules.ResolveTechniqueSpeedRatio(linggen, technique)
                + consumableSpeedRatio
                + traitSpeedRatio;
        }

        if (durationMultiplier > 0 && Math.Abs(durationMultiplier - 1.0) > 1e-12)
            duration *= durationMultiplier;

        return duration;
    }

    /// <summary>根据运行时玩家资源上下文计算单轮实际耗时（秒）；优先采用本轮已锁定的技艺特质快照。</summary>
    public static double Calculate(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        AssetWallet? assets,
        IReadOnlyDictionary<AssetKey, double>? deltas = null,
        IReadOnlyList<PlayerEquipmentSlot>? candidateEquipment = null,
        IReadOnlyList<AutoUseSlotState>? candidateAutoUse = null,
        IReadOnlyDictionary<string, int>? candidateTechniqueTraits = null)
    {
        int? targetLevel = null;
        if (definition.Kind == ActionKind.Enhancement && !SecretArtRules.IsSecretArtAction(definition.Id.Value))
        {
            var holdings = EnhancementEffectiveBalances(assets, deltas);
            var targetCap = EnhancementRules.MaxLevel;
            var preferredLevel = EnhancementRules.InitialLevel(action.Intent);
            if (action.Intent.Parameters is not null)
            {
                if (action.Intent.Parameters.TryGetValue(EnhancementRules.TargetLevelParameter, out var targetParam)
                    && double.IsFinite(targetParam) && targetParam > 0)
                    targetCap = Math.Min(EnhancementRules.MaxLevel, (int)Math.Floor(targetParam));
            }
            var current = action.EnhancementCurrentLevel
                ?? (action.Intent.TargetItemId is { } targetText
                    ? EnhancementRules.CurrentLevel(player.Loadout, new ItemId(targetText), holdings, targetCap, preferredLevel, player.Actions, action.Id, player.PlayerId)
                    : -1);
            targetLevel = current >= 0 ? current + 1 : null;
        }

        var consumableSpeed = EffectiveConsumableSpeedRatio(candidateAutoUse ?? player.Settings.AutoUseSlots, definition, gameData,
            player.Progression.RealmLevel, candidateEquipment ?? player.Loadout.Equipment);
        var effectiveTraits = candidateTechniqueTraits
            ?? action.LockedTechniqueTraits
            ?? CombatTraitRules.CaptureTechniqueTraits(player.Progression.TraitIds, player.Progression.UnlockedTraits);
        var traitSpeed = CombatTraitRules.ResolveTechniqueSpeedRatio(effectiveTraits, definition.Technique);
        var durationMultiplier = CombatTraitRules.ResolveCraftingDurationMultiplier(
            effectiveTraits, definition.Technique, definition.FoundationCostRatio, definition.IsGanwuCostRecipe);
        return CalculateCore(
            ResolveBaseDuration(definition, action.Intent.TargetItemId, gameData),
            definition.Kind,
            definition.Technique,
            player.World.EffectiveNodeBuildingEffects,
            player.Loadout.TechniqueExperiences,
            candidateEquipment ?? player.Loadout.Equipment,
            gameData,
            targetLevel,
            player.Progression.HeavenGate.EffectiveValues,
            consumableSpeed,
            traitSpeed,
            durationMultiplier);
    }

    /// <summary>根据导出的玩家状态快照计算单轮实际耗时（秒，供协议序列化与快照投影使用）。</summary>
    public static double Calculate(
        PlayerAggregateState state,
        QueuedActionState action,
        ActionDefinition definition,
        GameDataCatalog? gameData)
    {
        int? targetLevel = null;
        if (definition.Kind == ActionKind.Enhancement && !SecretArtRules.IsSecretArtAction(definition.Id.Value))
        {
            var current = action.EnhancementCurrentLevel
                ?? (action.Intent.Parameters is not null && action.Intent.Parameters.TryGetValue(EnhancementRules.InitialLevelParameter, out var initialParam) && double.IsFinite(initialParam)
                    ? (int)Math.Floor(initialParam)
                    : 0);
            targetLevel = current >= 0 && current < EnhancementRules.MaxLevel ? current + 1 : null;
        }

        var consumableSpeed = EffectiveConsumableSpeedRatio(state.Settings.AutoUseSlots, definition, gameData,
            state.Progression.RealmLevel, state.Loadout.Equipment);
        var effectiveTraits = action.LockedTechniqueTraits
            ?? CombatTraitRules.CaptureTechniqueTraits(state.Progression.TraitIds, state.Progression.UnlockedTraits);
        var traitSpeed = CombatTraitRules.ResolveTechniqueSpeedRatio(effectiveTraits, definition.Technique);
        var durationMultiplier = CombatTraitRules.ResolveCraftingDurationMultiplier(
            effectiveTraits, definition.Technique, definition.FoundationCostRatio, definition.IsGanwuCostRecipe);
        return CalculateCore(
            ResolveBaseDuration(definition, action.Intent.TargetItemId, gameData),
            definition.Kind,
            definition.Technique,
            state.World.EffectiveNodeBuildingEffects,
            state.Loadout.TechniqueExperiences,
            state.Loadout.Equipment,
            gameData,
            targetLevel,
            state.Progression.HeavenGateEntered ? state.Progression.HeavenGateConfirmed ?? LinggenValues.Empty : LinggenValues.Empty,
            consumableSpeed,
            traitSpeed,
            durationMultiplier);
    }

    /// <summary>
    /// 解析行动单轮基础耗时：化灵与分解均按目标物品配表显式 level 动态取 5 + 0.3×(等级−1)，
    /// 其余行动（含强化 5+t 分支之外的秘法操作）沿用配表静态时长。
    /// </summary>
    private static double ResolveBaseDuration(ActionDefinition definition, string? targetItemId, GameDataCatalog? gameData)
    {
        if (gameData is not null && targetItemId is { } targetId)
        {
            if (definition.Id.Value == SecretArtRules.LiquefyActionId)
                return SecretArtRules.LiquefyDurationSeconds(CraftingRecipeRules.ResolveItemLevel(targetId, gameData));
            if (definition.Id.Value == SecretArtRules.DisassembleActionId)
                return SecretArtRules.DisassembleDurationSeconds(CraftingRecipeRules.ResolveItemLevel(targetId, gameData));
        }
        return definition.DurationSeconds;
    }

    /// <summary>
    /// 获取玩家自动栏中当前生效的持续消耗品所提供的通用技艺行动速度加成比率。
    /// 匹配当次行动所属的自动使用栏，且消耗品仍有剩余生效时间（RemainingDurationSeconds > 0）。
    /// </summary>
    public static double EffectiveConsumableSpeedRatio(
        IReadOnlyList<AutoUseSlotState>? slots,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        int realmLevel, IReadOnlyList<PlayerEquipmentSlot> equipment)
    {
        if (slots is null || slots.Count == 0 || gameData is null) return 0;
        var bar = AutoUseBar.For(definition);
        if (bar is null) return 0;
        var ratio = 0d;
        for (var i = 0; i < slots.Count; i++)
        {
            var slot = slots[i];
            if (!slot.Enabled || slot.ItemId is null || slot.RemainingDurationSeconds <= 0) continue;
            if (!string.Equals(slot.ActionType, bar, StringComparison.OrdinalIgnoreCase)) continue;
            if (!gameData.Items.TryGetValue(new ItemId(slot.ItemId), out var item) || item.Consumable is null) continue;
            if (item.Consumable.TechniqueSpeedRatio > 0)
                ratio += item.Consumable.TechniqueSpeedRatio;
        }
        return ratio > 0 ? ratio * (1 + QiwuRules.Resolve(realmLevel, equipment, gameData).ConsumableEffectPoints / 100) : 0;
    }

    private static Dictionary<AssetKey, double> EnhancementEffectiveBalances(
        AssetWallet? assets,
        IReadOnlyDictionary<AssetKey, double>? deltas)
    {
        var merged = new Dictionary<AssetKey, double>();
        if (assets is not null)
            foreach (var balance in assets.Balances)
                merged[balance.Asset] = balance.Quantity;
        if (deltas is not null)
            foreach (var (asset, quantity) in deltas)
                merged[asset] = merged.GetValueOrDefault(asset) + quantity;
        return merged;
    }
}
