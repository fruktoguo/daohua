using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
using YuoCore.Ecs;
using static DaoHua.Ecs.Systems.ActionExecutionRules;
using SimulationEventTail = DaoHua.Ecs.SimulationEngine.SimulationEventTail;

namespace DaoHua.Ecs.Systems;

/// <summary>在玩家的自然边界同步复核队首准入，不参加 Update 扫描。</summary>
public interface IAdmitQueuedAction : ISystemTag;

/// <summary>队首准入规则本体：核地点和工作钱包，处理受阻恢复、自动赶路和开轮建账。</summary>
public sealed class ActionAdmissionSystem : YuoSystem<EcsActionExecutionComponent>, IAdmitQueuedAction
{
    /// <summary>在本次同步派发期间借用队首与配表，不跨自然边界持有状态。</summary>
    internal static bool Dispatch(EcsActionExecutionComponent execution, QueuedAction action, ActionDefinition definition)
    {
        if (execution.AdmissionRequest is not null)
            throw new InvalidOperationException("队首准入正在派发。");

        execution.AdmissionRequest = (action, definition);
        try
        {
            YuoWorld.RunSystem<IAdmitQueuedAction>(execution.Entity);
            return execution.AdmissionResult ?? throw new InvalidOperationException("队首准入 Tag 未被消费。");
        }
        finally
        {
            execution.AdmissionRequest = null;
            execution.AdmissionResult = null;
        }
    }

    /// <summary>处理一次待开轮准入或受阻复核；原队首轮转仍经队列变更 Tag。</summary>
    public override void Run(EcsActionExecutionComponent execution)
    {
        var (action, definition) = execution.AdmissionRequest
            ?? throw new InvalidOperationException("队首准入缺少当前派发请求。");
        var mutations = execution.Core;
        execution.AdmissionResult = action.Status == ActionQueueStatus.Blocked
            ? RecheckBlocked(execution.Player, action, definition, execution.Catalog, execution.WorkingWallet,
                execution.Cursor, mutations.Deltas, ref mutations.EventTail, execution)
            : TryStart(execution.Player, action, definition, execution.Catalog, execution.WorkingWallet,
                execution.Cursor, mutations.Deltas, ref mutations.EventTail, execution: execution);
    }

    /// <summary>受阻队首先复核准入（含濒死复苏归一气血）；仍受阻才执行一次出队或轮转。
    /// true 表示本轮已处理（恢复/移除/轮转），false 表示条件未满足保持停泊。</summary>
    internal static bool RecheckBlocked(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events,
        EcsActionExecutionComponent? execution = null)
    {
        // 濒死复苏：阵亡不回血口径下 hp=0 的受阻战斗行动永远等不到回血，按脱战复苏 1 HP
        // 归一后复核准入；复苏或条件补足即恢复 Running，由正常分派接管，不再永久停泊。
        if (definition.ExecutionKind is ActionExecutionKind.CombatEncounter or ActionExecutionKind.Dungeon or ActionExecutionKind.Tribulation && player.Resources.Hitpoints <= 0)
        {
            player.Resources.Hitpoints = 1;
            player.MarkDirty(PlayerSectionKind.Combat);
            if (execution is not null)
            {
                execution.Versions.MarkRequestChanged(true);
                execution.Changed = true;
            }
        }
        var result = CheckStart(player, action, definition, gameData, assets, at, deltas, ref events, commitHandoff: false, execution);
        // 插队成功后原预约已不是队首；赶路缺位时保留整个队列，不能按普通阻断出队或轮转。
        if (result == StartResult.WaitingForTravelSlot) return false;
        if (result != StartResult.Blocked) return true;
        if (player.Actions.Count <= 1) return false;
        if (!player.Settings.LoopEnabled)
        {
            player.RemoveAction(action.Id, incrementVersion: false, endedAtUnixSeconds: at.ToUnixTimeMilliseconds() / 1000d);
            return true;
        }
        player.RotateActionToTail(action.Id);
        return true;
    }

    private enum StartResult { Started, Blocked, QueueChanged, WaitingForTravelSlot }

    /// <summary>只有本次准入的原行动可以直接执行；其余情况交回管线重读队首。</summary>
    internal static bool TryStart(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events,
        EcsActionExecutionComponent? execution = null)
        => CheckStart(player, action, definition, gameData, assets, at, deltas, ref events, commitHandoff: true, execution)
            == StartResult.Started;

    /// <summary>按窗口工作钱包与尚未提交的材料增量检查地点和库存，再建账并激活队首。</summary>
    private static StartResult CheckStart(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events,
        bool commitHandoff, EcsActionExecutionComponent? execution)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.action.start");
        var effectiveNodeId = player.World.EffectiveWorldNodeId;
        var nativeAvailableHere = (definition.AllowedNodeIds is null || definition.AllowedNodeIds.Count == 0
            || (player.World.EdgeId is null && definition.AllowedNodeIds.Contains(effectiveNodeId)))
            && (definition.ExcludedNodeIds is not { Count: > 0 } excludedNodes
                || player.World.EdgeId is not null
                || !excludedNodes.Contains(effectiveNodeId));
        var lingtianDepleted = false;
        var availableHere = nativeAvailableHere;
        if (!availableHere && player.World.EdgeId is null
            && LingtianRules.TryResolveEligibleCrop(definition, out _)
            && player.World.TryFindEffectiveLingtianPool(definition.Id.Value, out _, out var lingtianPool))
        {
            var (_, _, _, totalFloor) = lingtianPool!.ResolveAt(at.ToUnixTimeMilliseconds() / 1000d);
            if (totalFloor >= 1.0)
                availableHere = true;
            else
                lingtianDepleted = true;
        }
        // 感悟成本（逆命丹/筑基丹等特殊配方）：与材料同为准入前置，不足时按「感悟不足」阻断而非扣成负数。
        var ganwuCost = ResolveActionFoundationCost(player, definition, gameData);
        var totalRequiredGanwu = ResolveTotalRequiredGanwu(definition, ganwuCost);
        var hasFoundation = ganwuCost <= 0 || HasAvailableGanwuCost(assets, deltas, totalRequiredGanwu);
        // 特殊感悟配方（逆命丹/筑基丹等）与金丹天劫专属行动：严禁低境界角色偷跑执行，角色境界必须实打实达到所需等级。
        var levelUnlocked = (!definition.IsGanwuCostRecipe && definition.ExecutionKind != ActionExecutionKind.Tribulation)
            || gameData is null
            || player.Progression.RealmLevel >= CraftingRecipeRules.ResolveRequiredRealmLevel(definition, gameData);
        var tribulationReady = true;
        string? tribulationBlockedReason = null;
        if (definition.Id.Value == Domain.Combat.PoJingTrial.ActionId && action.Expedition?.PoJing is null)
            throw new DomainException(DomainErrorCode.Conflict, "破境须从突破入口发起。");
        if (definition.ExecutionKind == ActionExecutionKind.Tribulation && action.Expedition is null)
        {
            var pathId = action.Intent.TargetItemId?.Trim();
            if (!JindanRules.IsKnownPath(pathId))
            {
                tribulationReady = false;
                tribulationBlockedReason = "金丹道途标识无效，行动受阻。";
            }
            else if (player.Progression.Jindan.EffectiveWaveOf(pathId!) >= JindanRules.MaxGrade)
            {
                tribulationReady = false;
                tribulationBlockedReason = "该金丹道途已渡过九重圆满，无需再次渡劫。";
            }
            else
            {
                var expCap = GenjiRules.ResolveEffectiveExpCap(
                    player.Progression.RealmLevel,
                    player.Progression.HeavenGate.EffectiveValues,
                    player.Progression.HeavenGate.Entered,
                    gameData?.RealmProgression);
                if (!JindanRules.CanInitiateTribulation(
                        player.Progression.RealmLevel,
                        player.Progression.Jindan.HasStarted,
                        player.Progression.Experience,
                        expCap))
                {
                    tribulationReady = false;
                    tribulationBlockedReason = JindanRules.TribulationRequirement;
                }
            }
        }
        var canHandoffDungeonLoadout = definition.ExecutionKind != ActionExecutionKind.Dungeon
            || CanCommitDungeonLoadoutHandoff(player, action, at);
        var candidate = hasFoundation && levelUnlocked && tribulationReady
            && definition.ExecutionKind != ActionExecutionKind.Travel
            && canHandoffDungeonLoadout
            ? ResolveLoadoutHandoff(player, action, gameData, assets, deltas)
            : null;
        PlayerLoadoutState? candidateLoadout = null;
        IReadOnlyList<AutoUseSlotState>? candidateAutoUse = null;
        IReadOnlyDictionary<string, int>? candidateTechniqueTraits = null;
        if (candidate is not null)
        {
            candidateLoadout = PreviewAssetLoadout(candidate.Config);
            if (definition.ExecutionKind == ActionExecutionKind.Timed)
            {
                candidateAutoUse = PreviewPresetAutoUse(player, candidate.Config, gameData);
                candidateTechniqueTraits = CombatTraitRules.CaptureTechniqueTraits(candidate.Config.TraitIds, player.Progression.UnlockedTraits);
            }
        }
        var hasInputs = HasAvailableRecipeInputs(player, definition, gameData, assets, deltas, out var inputsBlockedReason, candidateLoadout);
        if (!hasInputs)
        {
            candidate = null;
            candidateLoadout = null;
            candidateAutoUse = null;
            candidateTechniqueTraits = null;
        }
        // 讨伐行动不走「地点不符」口径：地点校验失败按条件不足阻断；其余行动维持原文案。
        // 境界门槛优先于材料与底蕴报文案：未达境界时先阻断境界。
        var blockedReason = availableHere
            ? !levelUnlocked ? "尚未达到该行动所需境界等级，行动受阻。"
                : !tribulationReady ? tribulationBlockedReason!
                : !hasInputs ? inputsBlockedReason
                : "感悟不足，行动受阻。"
            : lingtianDepleted
                ? "灵田存量不足，无法继续采集。"
            : definition.ExecutionKind == ActionExecutionKind.CombatEncounter
                ? "条件不足，行动受阻。"
                : "当前位置不允许执行该行动。";
        if (availableHere && hasInputs && definition.Kind == ActionKind.Enhancement)
        {
            if (definition.Id.Value == EnhancementRules.ActionId)
            {
                // 强化准入：目标装备/等级上限/意图目标/材料/护符一次结算；已达标则整行动提前完成出队。
                var holdings = EnhancementRulesEffectiveBalances(assets, deltas);
                var techniqueLevel = TechniqueCatalog.LevelFor(
                    player.Loadout.TechniqueExperiences.TryGetValue(TechniqueCatalog.Enhancement, out var storedExp) ? storedExp : 0,
                    gameData?.RealmProgression);
                var enhancementBonus = EnhancementRules.EffectiveEnhancementSuccessBonus(
                    candidateAutoUse ?? player.Settings.AutoUseSlots, gameData,
                    player.Progression.RealmLevel, (candidateLoadout ?? player.Loadout).Equipment);
                var effectiveTraits = action.LockedTechniqueTraits
                    ?? candidateTechniqueTraits
                    ?? CombatTraitRules.CaptureTechniqueTraits(player.Progression.TraitIds, player.Progression.UnlockedTraits);
                var spiritStoneMultiplier = CombatTraitRules.EnhancementSpiritStoneMultiplier(effectiveTraits);
                var prep = EnhancementRules.Resolve(candidateLoadout ?? player.Loadout, action.Intent, holdings, gameData, techniqueLevel,
                        out var check, out var reason, action.EnhancementCurrentLevel, enhancementBonus,
                        player.Actions, action.Id, spiritStoneMultiplier, player.PlayerId);
                if (prep is null)
                {
                    if (check == EnhancementRules.Check.TargetReached)
                    {
                        player.EnsureActionReport(action.Id, definition.Id, definition.Name, at);
                        events ??= new();
                        events.Add(new SimulationEvent(at, "action.completed", definition.Name, definition.Id));
                        player.RemoveAction(action.Id, incrementVersion: false,
                            endedAtUnixSeconds: at.ToUnixTimeMilliseconds() / 1000d);
                        return StartResult.QueueChanged;
                    }
                    if (EnhancementRules.BatchCount(action.Intent) > 1)
                    {
                        StopEnhancementBatch(player, action, at, reason, ref events);
                        return StartResult.QueueChanged;
                    }
                    availableHere = true;
                    hasInputs = false;
                    blockedReason = reason;
                }
                else
                {
                    action.EnhancementCurrentLevel = prep.CurrentLevel;
                }
            }
            else if (SecretArtRules.IsSecretArtAction(definition.Id.Value))
            {
                if (!CheckSecretArtInputs(player, action, definition, gameData, assets, deltas, out _, out var reason, candidateLoadout))
                {
                    availableHere = true;
                    hasInputs = false;
                    blockedReason = reason;
                }
            }
        }
        var nonLocationReady = hasInputs && hasFoundation && levelUnlocked && tribulationReady;
        if (!availableHere || !nonLocationReady)
        {
            // 地点不符且其他前置全部满足、自动移动开启：插队赶路至指定开始地点替代 Blocked；灵田存量耗尽时留原地等待恢复不擅自赶路。
            if (!availableHere && !lingtianDepleted && nonLocationReady
                && TryEnqueueAutoTravel(player, action, definition, gameData, at, ref events, availableHere: false) is { } travel)
                return travel;
            // 已是停泊状态的行动每轮复核准入：仍不满足时静默维持，不重复刷阻塞事件。
            if (action.Status != ActionQueueStatus.Blocked)
            {
                if (definition.ExecutionKind == ActionExecutionKind.Timed)
                {
                    action.ProgressSeconds = 0;
                    action.LockedTechniqueTraits = null;
                }
                action.Status = ActionQueueStatus.Blocked;
                events ??= new();
                events.Add(new SimulationEvent(at, "action.blocked", blockedReason, definition.Id));
            }
            return StartResult.Blocked;
        }
        // 自动移动开启且任务指定了与当前节点不同的开始地点：在不打断进行中轮次的前提下，
        // 优先自动赶往指定地点执行；若锚点不可达/不可用则平稳回落原地执行，不落入 Blocked。
        var specifiedAnchor = action.Intent.AnchorNodeId;
        if (player.Settings.AutoTravelEnabled
            && definition.ExecutionKind != ActionExecutionKind.Travel
            && !string.IsNullOrWhiteSpace(specifiedAnchor)
            && (player.World.EdgeId is not null || !string.Equals(effectiveNodeId, specifiedAnchor, StringComparison.Ordinal))
            && IsReadyForRelocation(action, definition)
            && TryEnqueueAutoTravel(player, action, definition, gameData, at, ref events, availableHere: true) is { } relocation)
            return relocation;
        // 讨伐跟随驻留地点：准入通过但远征遭遇不属于此地时，就地按新地点重锚续跑。
        if (definition.ExecutionKind == ActionExecutionKind.CombatEncounter && gameData is not null)
            CombatActionRules.ReanchorExpeditionIfMoved(player, action, definition, gameData);
        if (commitHandoff && definition.ExecutionKind != ActionExecutionKind.Travel
            && canHandoffDungeonLoadout
            && (definition.ExecutionKind != ActionExecutionKind.Timed
                || candidate is null && player.Settings.AppliedPresetActionId is null
                || TimedActionDurationRules.Calculate(player, action, definition, gameData, assets, deltas,
                    candidateLoadout?.Equipment, candidateAutoUse, candidateTechniqueTraits) > 0))
        {
            CommitLoadoutHandoff(player, action, candidate, gameData, at, ref events, assets, deltas, execution);
            if (gameData is not null && action.Participation is null && action.FrozenLoadout is null
                && definition.ExecutionKind is ActionExecutionKind.CombatEncounter or ActionExecutionKind.Dungeon or ActionExecutionKind.Tribulation)
                CombatLoadouts.Freeze(player, action, gameData,
                    key => (assets?.Get(key) ?? 0d) + (deltas?.GetValueOrDefault(key) ?? 0d));
        }
        player.EnsureActionReport(action.Id, definition.Id, definition.Name, at);
        action.Status = ActionQueueStatus.Running;
        return StartResult.Started;
    }

    private static PlayerLoadoutState PreviewAssetLoadout(PlayerLoadoutPresetConfig config)
    {
        var loadout = new PlayerLoadoutState();
        loadout.Equipment.AddRange(config.Equipment.Select(item => new PlayerEquipmentSlot(item.ItemId, item.EnhancementLevel)));
        loadout.SetFabao(config.FabaoItemId, config.JindanThreshold, config.FabaoThreshold, config.FabaoEnabled, config.FabaoEnhancementLevel);
        return loadout;
    }

    private static bool CanCommitDungeonLoadoutHandoff(
        IPlayerResourceContext player,
        IPlayerActionState action,
        DateTimeOffset at)
    {
        if (action.Expedition?.DungeonEnergyCharged == true)
            return true;
        if (action.Participation?.Spec is not null)
            return false;
        var requiredEnergy = DungeonDifficultyRules.EnergyCost(DungeonDifficultyRules.Clamp(action.Intent.Difficulty));
        var currentEnergy = DungeonEnergyRules.Compute(
            player.Progression.TiliValue,
            player.Progression.TiliUpdatedAtUnixSeconds,
            at.ToUnixTimeMilliseconds() / 1000d).Current;
        return currentEnergy >= requiredEnergy;
    }

    /// <summary>
    /// 判定当前行动是否处于「可前往新指定地点而不打断进行中轮次」的时机：
    /// 计时行动须尚未累积本轮进度；秘境副本须尚未开局；讨伐行动须尚未入战（无远征或处于搜寻态）。
    /// </summary>
    private static bool IsReadyForRelocation(IPlayerActionState action, ActionDefinition definition) =>
        definition.ExecutionKind switch
        {
            ActionExecutionKind.Timed => action.ProgressSeconds <= 1e-9,
            ActionExecutionKind.Dungeon or ActionExecutionKind.Tribulation => action.Expedition is null,
            ActionExecutionKind.CombatEncounter => action.Expedition is null
                || action.Expedition.Phase is CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search,
            _ => false
        };

    /// <summary>
    /// 供在线调度器无副作用判定：当前非停泊队首行动是否处于需要立即唤醒准入以触发自动赶路或地点阻断的状态。
    /// 覆盖两类场景：
    /// 1. 行动在当前位置不可执行，需立即唤醒一拍执行自动赶路插队或转入 Blocked；
    /// 2. 行动虽可在当前节点执行，但已开启自动移动、设置了异地 AnchorNodeId、处于可迁地窗口（如计时行动尚未开读条、讨伐回落搜寻相位），且目标锚点满足自动赶路规划条件。
    /// </summary>
    internal static bool NeedsImmediateLocationAdmission(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        GameDataCatalog gameData)
    {
        if (definition.ExecutionKind == ActionExecutionKind.Travel)
            return false;
        var effectiveNodeId = player.World.EffectiveWorldNodeId;
        var availableHere = (definition.AllowedNodeIds is null || definition.AllowedNodeIds.Count == 0
                || (player.World.EdgeId is null && definition.AllowedNodeIds.Contains(effectiveNodeId)))
            && (definition.ExcludedNodeIds is not { Count: > 0 } excludedNodes
                || player.World.EdgeId is not null
                || !excludedNodes.Contains(effectiveNodeId));
        if (!availableHere && player.World.EdgeId is null
            && LingtianRules.TryResolveEligibleCrop(definition, out _)
            && player.World.TryFindEffectiveLingtianPool(definition.Id.Value, out _, out _))
            availableHere = true;
        if (!availableHere)
            return true;
        var specifiedAnchor = action.Intent.AnchorNodeId;
        if (!player.Settings.AutoTravelEnabled
            || string.IsNullOrWhiteSpace(specifiedAnchor)
            || (player.World.EdgeId is null && string.Equals(effectiveNodeId, specifiedAnchor, StringComparison.Ordinal))
            || !IsReadyForRelocation(action, definition))
            return false;
        return TryPlanAutoTravel(player, action, definition, gameData, out _, out _, out _);
    }

    /// <summary>
    /// 供在线调度器无副作用判定：处于 <c>Running</c> 且 <c>ProgressSeconds &lt;= 0</c> 的队首计时行动是否存在待立即执行的 <c>t0</c> 状态跃迁
    /// （材料/底蕴/境界不足即将转入 Blocked 或轮转、待交接的 <c>LoadoutPreset</c> 会实际改变当前装备/技艺特质/自动使用槽，或背包中有可自动激活的战外加速/持续熏香），
    /// 仅在上述跃迁待发生时返回 <c>true</c> 触发 <c>0s</c> 立即唤醒，已准入无跳变行动绝不产生 <c>0ms</c> 空转。
    /// </summary>
    internal static bool NeedsImmediateTimedAdmission(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        GameDataCatalog gameData,
        IReadOnlyDictionary<AssetKey, double>? assetBalances)
    {
        if (definition.Id.Value == EnhancementRules.ActionId && action.EnhancementCurrentLevel is null)
            return true;

        var ganwuCost = ResolveActionFoundationCost(player, definition, gameData);
        var totalRequiredGanwu = ResolveTotalRequiredGanwu(definition, ganwuCost);
        var hasFoundation = ganwuCost <= 0 || HasAvailableGanwuCostFromBalances(assetBalances, totalRequiredGanwu);
        if (!hasFoundation)
            return true;

        var levelUnlocked = !definition.IsGanwuCostRecipe
            || player.Progression.RealmLevel >= CraftingRecipeRules.ResolveRequiredRealmLevel(definition, gameData);
        if (!levelUnlocked)
            return true;

        PlayerLoadoutPresetApplication? candidate = null;
        PlayerLoadoutState? candidateLoadout = null;
        IReadOnlyList<AutoUseSlotState>? candidateAutoUse = null;
        IReadOnlyDictionary<string, int>? candidateTechniqueTraits = null;

        if (action.Intent.LoadoutPreset is not null && player.Settings.AppliedPresetActionId != action.Id)
        {
            if (assetBalances is not null)
            {
                candidate = ResolveLoadoutHandoffFromBalances(player, action, gameData, assetBalances);
            }
            else
            {
                candidate = PlayerLoadoutPresets.Resolve(
                    player,
                    action.Intent.LoadoutPreset,
                    gameData,
                    key => EnhancementRules.CountEquipped(player.Loadout, key.ItemId.Value, EnhancementRules.ParseLevel(key.Variant)!.Value));
            }

            if (candidate is not null)
            {
                candidateLoadout = PreviewAssetLoadout(candidate.Config);
                candidateAutoUse = PreviewPresetAutoUse(player, candidate.Config, gameData);
                candidateTechniqueTraits = CombatTraitRules.CaptureTechniqueTraits(
                    candidate.Config.TraitIds, player.Progression.UnlockedTraits);
            }
        }

        var pendingPresetHandoff = (action.Intent.LoadoutPreset is not null
                && player.Settings.AppliedPresetActionId != action.Id
                && candidate is not null)
            || (action.Intent.LoadoutPreset is null
                && player.Settings.AppliedPresetActionId is not null);

        if (assetBalances is not null)
        {
            if (!HasAvailableRecipeInputsFromBalances(player, definition, gameData, assetBalances, out _, candidateLoadout))
                return true;

            if (definition.Kind == ActionKind.Enhancement)
            {
                if (definition.Id.Value == EnhancementRules.ActionId)
                {
                    var techniqueLevel = TechniqueCatalog.LevelFor(
                        player.Loadout.TechniqueExperiences.TryGetValue(TechniqueCatalog.Enhancement, out var storedExp) ? storedExp : 0,
                        gameData.RealmProgression);
                    var enhancementBonus = EnhancementRules.EffectiveEnhancementSuccessBonus(
                        candidateAutoUse ?? player.Settings.AutoUseSlots, gameData,
                        player.Progression.RealmLevel, (candidateLoadout ?? player.Loadout).Equipment);
                    var effectiveTraits = action.LockedTechniqueTraits
                        ?? candidateTechniqueTraits
                        ?? CombatTraitRules.CaptureTechniqueTraits(player.Progression.TraitIds, player.Progression.UnlockedTraits);
                    var spiritStoneMultiplier = CombatTraitRules.EnhancementSpiritStoneMultiplier(effectiveTraits);
                    var prep = EnhancementRules.Resolve(
                        candidateLoadout ?? player.Loadout,
                        action.Intent,
                        assetBalances,
                        gameData,
                        techniqueLevel,
                        out _,
                        out _,
                        action.EnhancementCurrentLevel,
                        enhancementBonus,
                        player.Actions,
                        action.Id,
                        spiritStoneMultiplier, player.PlayerId);
                    if (prep is null)
                        return true;
                }
                else if (SecretArtRules.IsSecretArtAction(definition.Id.Value))
                {
                    if (!CheckSecretArtInputsFromBalances(player, action, definition, gameData, assetBalances, out _, out _, candidateLoadout))
                        return true;
                }
            }
        }

        if (pendingPresetHandoff)
            return true;

        if (assetBalances is not null)
        {
            var effectiveAutoUse = candidateAutoUse ?? player.Settings.AutoUseSlots;
            var barId = AutoUseBar.For(definition);
            for (var i = 0; i < effectiveAutoUse.Count; i++)
            {
                var slot = effectiveAutoUse[i];
                if (slot.RemainingDurationSeconds <= 0
                    && TryGetSustainedConsumable(slot, barId, definition, gameData, out var item, out _)
                    && assetBalances.GetValueOrDefault(new AssetKey(item.Id)) + 1e-12 >= 1d)
                {
                    return true;
                }
            }
        }

        return false;
    }

    /// <summary>
    /// 与 <see cref="PlayerLoadoutPresets.Apply"/> 同口径预演自动用品合并结果：
    /// 剥离已装入主动术法槽（槽位 &gt;= 1）的符箓，继承被摘除自动槽的最高冷却并合并共享独特效果冷却。
    /// </summary>
    private static IReadOnlyList<AutoUseSlotState> PreviewPresetAutoUse(
        IPlayerResourceContext player,
        PlayerLoadoutPresetConfig config,
        GameDataCatalog? gameData)
    {
        Dictionary<string, double>? effectiveTalismanCooldowns = null;
        for (var s = 0; s < player.Settings.AutoUseSlots.Count; s++)
        {
            var autoSlot = player.Settings.AutoUseSlots[s];
            if (string.IsNullOrWhiteSpace(autoSlot.ItemId) || autoSlot.CooldownUntilUnixSeconds <= 0) continue;
            var isTalisman = gameData is not null
                ? gameData.Items.TryGetValue(new ItemId(autoSlot.ItemId), out var oldItem)
                    && string.Equals(oldItem.DisplaySubCategory, TechniqueCatalog.Talisman, StringComparison.Ordinal)
                : autoSlot.ItemId.EndsWith("-talisman", StringComparison.Ordinal)
                    || player.Combat.TalismanCooldowns.ContainsKey(autoSlot.ItemId);
            if (!isTalisman) continue;
            var existingCd = effectiveTalismanCooldowns is not null
                ? effectiveTalismanCooldowns.GetValueOrDefault(autoSlot.ItemId)
                : player.Combat.TalismanCooldowns.GetValueOrDefault(autoSlot.ItemId);
            if (autoSlot.CooldownUntilUnixSeconds > existingCd)
            {
                effectiveTalismanCooldowns ??= new Dictionary<string, double>(player.Combat.TalismanCooldowns, StringComparer.Ordinal);
                effectiveTalismanCooldowns[autoSlot.ItemId] = autoSlot.CooldownUntilUnixSeconds;
            }
        }
        HashSet<string>? abilityTalismans = null;
        for (var i = 1; i < config.AbilitySlots.Count; i++)
        {
            var slotId = config.AbilitySlots[i];
            if (slotId is null || !slotId.StartsWith("item.", StringComparison.Ordinal)) continue;
            abilityTalismans ??= new HashSet<string>(StringComparer.Ordinal);
            abilityTalismans.Add(slotId);
        }

        var selectedAutoUse = abilityTalismans is null
            ? config.AutoUseSlots
            : config.AutoUseSlots.Where(s => !abilityTalismans.Contains(s.ItemId)).ToArray();
        return PlayerLoadoutPresets.MergeAutoUse(
            player.Settings.AutoUseSlots,
            selectedAutoUse,
            gameData,
            (IReadOnlyDictionary<string, double>?)effectiveTalismanCooldowns ?? player.Combat.TalismanCooldowns);
    }

    private static bool TryPlanAutoTravel(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        out string anchor,
        out WorldNode anchorNode,
        out TravelPlan plan)
    {
        anchor = action.Intent.AnchorNodeId ?? string.Empty;
        anchorNode = null!;
        plan = null!;
        var travelId = new ActionId("world.travel");
        // 锚点准入口径与开轮门禁同构：白名单须在列；黑名单须不含锚点（未配约束时全图可执行）。
        var anchorUnavailable = definition.AllowedNodeIds is { Count: > 0 } allowedNodes
            ? string.IsNullOrWhiteSpace(anchor) || !allowedNodes.Contains(anchor)
            : definition.ExcludedNodeIds is { } excludedNodes && !string.IsNullOrWhiteSpace(anchor) && excludedNodes.Contains(anchor);
        if (!player.Settings.AutoTravelEnabled
            || gameData?.WorldGraph is not { } worldGraph
            || string.IsNullOrWhiteSpace(anchor)
            || anchorUnavailable
            || !worldGraph.TryGetNode(anchor, out var resolvedNode)
            || !gameData.Actions.Contains(travelId))
            return false;
        anchorNode = resolvedNode;
        if (anchorNode.Hidden && anchorNode.RequiredConsciousness > 0)
        {
            // 隐藏节点神识门槛按含根基加成的有效神识判定（总纲 §8.3.1，与内视面板所见即所得）。
            var levels = player.Loadout.CoreAttributes.Levels(gameData.RealmProgression)
                .WithGenjiBonus(player.Progression.Genji.Points);
            if (levels.Consciousness <= anchorNode.RequiredConsciousness
                && !string.Equals(player.World.EffectiveWorldNodeId, anchor, StringComparison.Ordinal))
                return false;
        }
        try
        {
            var travelSpeed = WorldTravelRules.SpeedMultiplier(player, gameData);
            plan = worldGraph.PlanFromPosition(player.World.EdgeId, player.World.EdgeProgress,
                player.World.EffectiveWorldNodeId, anchor, travelSpeed);
        }
        catch (DomainException)
        {
            return false;
        }
        return plan.Segments.Count > 0 || plan.TotalTravelSeconds > 0;
    }

    /// <summary>
    /// 自动移动准入修正：开轮地点不符或与指定开始地点不同时，按入队锚点节点插队一条 world.travel 至队首，
    /// 抵达锚点后原行动按挂起恢复语义续跑。仅在 AutoTravelEnabled 开启、锚点在允许节点集内、
    /// 隐藏节点满足神识感知且世界图可达时生效；不适用时返回 null，按原地点规则裁决。
    /// </summary>
    private static StartResult? TryEnqueueAutoTravel(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, DateTimeOffset at,
        ref SimulationEventTail? events, bool availableHere)
    {
        if (!TryPlanAutoTravel(player, action, definition, gameData, out var anchor, out var anchorNode, out var plan))
            return null;
        // 自动插队不能挤掉满队中的任何预约，也不能让装载补算反复抛出手动入队的容量错误。
        if (player.Actions.Count >= PlayerAggregate.MaxActionQueueLength)
        {
            if (action.Status != ActionQueueStatus.Blocked)
            {
                action.Status = ActionQueueStatus.Blocked;
                events ??= new();
                events.Add(new SimulationEvent(at, "action.blocked", "行动队列已满，请腾出一个位置以自动赶路。", definition.Id));
            }
            return StartResult.WaitingForTravelSlot;
        }
        var travelId = new ActionId("world.travel");
        // 模拟内新实例须在节点与主服重演一致；用独立用途前缀，不消费随机流。
        var idInput = FormattableString.Invariant($"auto-travel:{action.Id:D}:{at.UtcTicks}:{anchor}");
        var idHash = System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(idInput));
        var instanceId = new Guid(idHash.AsSpan(0, 16));
        // 与 world.travel 命令共用插队通道；模拟内不额外推版本，仅标脏 ActionQueue。
        player.EnqueuePriority(new ActionIntent(travelId, 1, anchor), at,
            gameData!.Actions,
            new TravelActionState(anchor, plan.TotalTravelSeconds, plan.EdgeIds, plan.Segments),
            incrementVersion: false, actionInstanceId: instanceId);
        if (action.Status == ActionQueueStatus.Blocked) action.Status = ActionQueueStatus.Pending;
        events ??= new();
        var message = availableHere
            ? $"自动前往指定地点 {anchorNode.Name}。"
            : $"当前位置无法执行，自动前往 {anchorNode.Name}。";
        events.Add(new SimulationEvent(at, "action.auto-travel", message, definition.Id));
        return StartResult.QueueChanged;
    }
}
