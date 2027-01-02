using System.Text.Json;
using Domain.Common;
using Domain.Combat;
using Domain.Economy;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
using SimulationEventTail = DaoHua.Ecs.SimulationEngine.SimulationEventTail;

namespace DaoHua.Ecs.Systems;

/// <summary>计时行动的 System 所属规则：准入、用品补能、整秒推进和单轮结算共用一套实现。</summary>
internal static partial class ActionExecutionRules
{
    private const double SecondQuantizationEpsilon = 1e-9;
    private const double MaxWholeSecondsPerApply = 1_000_000_000;
    /// <summary>区间物品产出判定通道：与强化判定（0xE0A1）及战斗随机流完全隔离。</summary>
    private const ulong YieldAmountRollChannel = 0x11A7;
    /// <summary>慢工出细活额外产出概率判定独立通道：与区间产出及强化随机流完全隔离。</summary>
    private const ulong SlowCraftExtraOutputRollChannel = 0x11A8;

    /// <summary>解析行动携带的配装预设切换候选；若行动未指定预设或已对该实例完成交接则返回 null。</summary>
    internal static PlayerLoadoutPresetApplication? ResolveLoadoutHandoff(IPlayerResourceContext player,
        IPlayerActionState action, GameDataCatalog? gameData, AssetWallet? assets, IReadOnlyDictionary<AssetKey, double>? deltas)
    {
        if (action.Intent.LoadoutPreset is not { UseCurrent: false } preset || action.FrozenLoadout is not null
            || player.Settings.AppliedPresetActionId == action.Id || gameData is null)
            return null;
        return PlayerLoadoutPresets.Resolve(player, preset, gameData,
            key => (assets?.Get(key) ?? 0d) + (deltas?.GetValueOrDefault(key) ?? 0d));
    }

    /// <summary>直接基于只读资产余额字典解析行动配装预设候选（零临时钱包分配，供在线唤醒探针使用）。</summary>
    internal static PlayerLoadoutPresetApplication? ResolveLoadoutHandoffFromBalances(
        IPlayerResourceContext player,
        IPlayerActionState action,
        GameDataCatalog? gameData,
        IReadOnlyDictionary<AssetKey, double> assetBalances)
    {
        if (action.Intent.LoadoutPreset is not { UseCurrent: false } preset || player.Settings.AppliedPresetActionId == action.Id || gameData is null)
            return null;
        return PlayerLoadoutPresets.Resolve(player, preset, gameData,
            key => assetBalances.GetValueOrDefault(key));
    }

    /// <summary>提交配装预设交接、立即刷新属性上限，并在部分条目缺失时发出部分应用提示事件。</summary>
    internal static void CommitLoadoutHandoff(IPlayerResourceContext player, IPlayerActionState action,
        PlayerLoadoutPresetApplication? candidate, GameDataCatalog? gameData, DateTimeOffset at,
        ref SimulationEventTail? events, AssetWallet? assets = null,
        IReadOnlyDictionary<AssetKey, double>? deltas = null, EcsActionExecutionComponent? execution = null)
    {
        if (candidate is not null)
        {
            PlayerLoadoutPresets.Apply(player, candidate, gameData);
            ReconcileDurableBuffsAndAttributes(player, gameData, assets, deltas, execution);
            PlayerLoadoutPresets.ObserveHandoff(player, action.Id);
            if (candidate.Skipped.Count != 0)
                (events ??= new()).Add(new SimulationEvent(at, "action.loadout-partial",
                    $"配装已切换，部分条目不可用：{PlayerLoadoutPresets.FormatSkippedRichReferences(candidate.Skipped, gameData)}。", action.Intent.ActionId));
        }
        else if (action.Intent.LoadoutPreset is null or { UseCurrent: true })
            PlayerLoadoutPresets.ObserveHandoff(player, null);
    }

    /// <summary>
    /// 计时行动的时长结算：强化按当次目标等级取 5+t 动态时长，其余取配表静态时长；
    /// 节点建筑速度乘区独立除法，技艺等级速度乘区（每级 +5%）与已装备技艺工具
    /// techniqueBonus.speedRatio 并入同一除数（duration /= 1 + 0.05×L + Σ工具加成），
    /// 保持同点加算语义与确定性。
    /// </summary>
    public static double TimedActionDuration(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData,
        AssetWallet? assets, IReadOnlyDictionary<AssetKey, double>? deltas)
        => Domain.Simulation.TimedActionDurationRules.Calculate(player, action, definition, gameData, assets, deltas);

    /// <summary>本轮开始前补充持续用品并解析收益倍率；调用方已完成地点和材料准入。</summary>
    public static double PrepareTimedAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, ActionMutationBatch mutations)
        => PrepareTimedActionCore(player, action, definition,
            action.ProgressSeconds <= SecondQuantizationEpsilon, gameData, assets, at,
            ref mutations.Deltas, ref mutations.EventTail);

    /// <summary>执行计时行动轮前准备核心：锁定本轮技艺特质、补充持续消耗品并乘入修炼灵脉与节点建筑产出倍率。</summary>
    internal static double PrepareTimedActionCore(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, bool isActionStart, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, ref Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.action.prepare");
        // 技艺行动在每轮开始时定格当前已装配的技艺特质与等级，轮中换装不改进行中的轮次，统一自下一轮生效。
        if (action.LockedTechniqueTraits is null
            && definition.Technique is { } technique
            && TechniqueCatalog.IsKnown(technique))
        {
            action.LockedTechniqueTraits = CombatTraitRules.CaptureTechniqueTraits(
                player.Progression.TraitIds, player.Progression.UnlockedTraits);
            player.MarkDirty(PlayerSectionKind.ActionQueue);
        }
        var multiplier = PrepareSustainedAutoUse(player, definition, isActionStart, gameData,
            assets, at, action, ref deltas, ref events);
        if (definition.Kind == ActionKind.Cultivation && gameData is not null)
            multiplier *= CultivationMultiplier(gameData, player.World.EffectiveWorldNodeId);
        multiplier *= 1 + player.World.EffectiveNodeBuildingEffects.OutputRatioFor(definition.Kind);
        return multiplier;
    }

    /// <summary>无世界计时门面：推进进度、按秒入账、标记脏段，与正式 Tag 共用原语。</summary>
    public static void AdvanceTimedAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, double multiplier, GameDataCatalog? gameData,
        double stepSeconds, DateTimeOffset at)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.action.advance");
        var wholeSeconds = AdvanceTimedProgress(player, action, definition, stepSeconds);
        ApplyContinuousReward(player, definition, wholeSeconds, multiplier, gameData,
            action.Id, at.ToUnixTimeMilliseconds() / 1000d);
        MarkTimedProgressDirty(player, definition, stepSeconds);
    }

    /// <summary>累进计时行动进度秒数与整秒量化余数，修炼行动同步累进修炼总秒数，返回本次跨过的整秒数。</summary>
    internal static long AdvanceTimedProgress(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, double stepSeconds)
    {
        var wholeSeconds = QuantizeElapsedSeconds(player, stepSeconds);
        action.ProgressSeconds += stepSeconds;
        if (definition.Kind == ActionKind.Cultivation && wholeSeconds > 0)
            player.Progression.CultivationSeconds += wholeSeconds;
        return wholeSeconds;
    }

    /// <summary>按计时行动进度推进实际改写的字段标记玩家持久化分段（ActionQueue + Progression，战斗类额外标脏 Combat）。</summary>
    internal static void MarkTimedProgressDirty(IPlayerResourceContext player, ActionDefinition definition,
        double stepSeconds)
    {
        if (stepSeconds <= 0) return;
        player.MarkDirty(PlayerSectionKind.ActionQueue);
        player.MarkDirty(PlayerSectionKind.Progression);
        if (definition.Kind == ActionKind.Combat)
            player.MarkDirty(PlayerSectionKind.Combat);
    }

    /// <summary>术法成功施放或打坐完成一轮时，给对应的已习得功法结算 1 点参悟经验。</summary>
    internal static void GrantAbilityUseExperience(IPlayerResourceContext player, Guid actionId,
        string abilityIdValue, double atUnixSeconds)
    {
        var abilityId = new AbilityId(abilityIdValue);
        if (!abilityId.IsValid || !player.Loadout.LearnedAbilities.Contains(abilityId)) return;
        var previousExp = player.Loadout.AbilityExperiences.TryGetValue(abilityId, out var stored) ? stored : 0;
        var nextExp = previousExp + 1;
        player.Loadout.AbilityExperiences[abilityId] = nextExp;
        var levelBefore = AbilityExpCurve.LevelFor(previousExp);
        var levelAfter = AbilityExpCurve.LevelFor(nextExp);
        if (levelAfter > levelBefore)
        {
            player.Loadout.RefreshAbilityLevel(abilityIdValue, levelAfter);
            player.Loadout.YuanshenGrowthPeer?.RefreshAbilityLevel(abilityIdValue, levelAfter);
        }
        player.RecordStats(actionId, atUnixSeconds, new PlayerStatsDelta
        {
            AbilityId = abilityIdValue,
            AbilityExperience = 1,
            LevelUp = levelAfter > levelBefore
                ? new PlayerReportLevelUp("ability", abilityIdValue, levelBefore, levelAfter) : null
        });
        player.MarkDirty(PlayerSectionKind.Loadout);
    }

    /// <summary>单轮完成结算：按物品、材料、持续消耗品、统计与队列变更的固定顺序执行。</summary>
    public static void CompleteTimedAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, double multiplier, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, ActionMutationBatch mutations)
        => CompleteRepeat(player, action, definition, multiplier, gameData, assets, at,
            ref mutations.Deltas, ref mutations.EventTail, ref mutations.ActionCount, ref mutations.RepeatCount,
            ref mutations.LingtianConsumptions);

    /// <summary>
    /// 把任意切分的模拟秒数累进持久化进位余数（carry）并取整整秒。
    /// 1e-9 量级贴整后再向下取整，使“一次推进 N 秒”与“逐秒推进 N 次”产生完全相同的整秒序列，
    /// 连续奖励的浮点操作序列因此位级一致；余数保留到下次推进。
    /// </summary>
    internal static long QuantizeElapsedSeconds(IPlayerActionContext player, double seconds)
    {
        if (seconds <= 0) return 0;
        var carry = (player.World.IsYuanshen ? player.World.YuanshenCarrySeconds : player.Progression.SimulationCarrySeconds) + seconds;
        var nearest = Math.Round(carry);
        if (Math.Abs(carry - nearest) <= SecondQuantizationEpsilon) carry = nearest;
        var floorSeconds = Math.Floor(carry);
        if (player.World.IsYuanshen) player.World.YuanshenCarrySeconds = Math.Max(0, carry - floorSeconds);
        else player.Progression.SimulationCarrySeconds = Math.Max(0, carry - floorSeconds);
        if (floorSeconds > MaxWholeSecondsPerApply)
            throw new DomainException(DomainErrorCode.InvariantViolation, "单次模拟整秒数超出可推进范围。");
        return (long)floorSeconds;
    }

    /// <summary>
    /// 结算行动声明的按秒收益（per=second 的修为/灵力/气血/经验等持续通道）。
    /// 逐整秒循环累加，严格确保大跨度离线快进与客户端逐秒在线推进的 IEEE 754 浮点累加序列完全一致；
    /// 灵力与气血按聚合内已刷新的属性上限逐秒截断。
    /// </summary>
    internal static void ApplyContinuousReward(IPlayerResourceContext player, ActionDefinition definition, long wholeSeconds,
        double multiplier, GameDataCatalog? gameData, Guid actionInstanceId, double atUnixSeconds)
    {
        if (wholeSeconds <= 0) return;
        // 本层修为上限（已含灵根乘区）：无境界进度配置时取 +∞（不封顶也不沉淀）；封顶 0 表示满级恒锁定。
        var expCap = HeavenGateRules.ResolveExpCapWithLinggen(player.Progression.RealmLevel, player.Progression.HeavenGate.EffectiveValues, player.Progression.HeavenGate.Entered, gameData?.RealmProgression);
        if (expCap <= 0) expCap = double.PositiveInfinity;
        // 溢出预检查沿用“先校验后变更”语义：rate * 整秒数越界时不得污染任何进度数值。
        var seconds = (double)wholeSeconds;
        var combatTouched = false;
        var progressionTouched = false;
        // 账本按实际入账量记录：修为记瓶颈截断与底蕴兑换放大后的真实增量，
        // 底蕴记净变动（满层沉淀为正、兑换消耗为负）。
        var experienceCredited = 0d;
        var foundationDelta = 0d;
        var rootExpGains = new Dictionary<CoreAspectKind, double>();
        var cultivationExpMultiplier = gameData is not null
            ? Math.Max(0, 1 + player.ResolveAttributes(gameData).CultivationExpBonusPoints / 100d)
            : 1.0;
        foreach (var yield in definition.Yields)
        {
            if (yield.Period != ActionYieldPeriod.PerSecond) continue;
            var baseAmount = yield.Kind == ActionYieldKind.Experience
                ? yield.Amount * cultivationExpMultiplier
                : yield.Amount;
            var rate = baseAmount * multiplier;
            var total = rate * seconds;
            if (!double.IsFinite(rate) || !double.IsFinite(total))
                throw new DomainException(DomainErrorCode.InvariantViolation, "行动收益超出数值范围。");
            switch (yield.Kind)
            {
                case ActionYieldKind.Experience:
                    // 修为类收益逐秒走统一结算：瓶颈截断 + 底蕴 1:1 兑换放大（单笔 ≤3×rate）+
                    // 未入账增幅沉淀为底蕴；满级（cap≤0）全额沉淀。打坐修行等非战斗行动不增加战斗经验。
                    if (!double.IsFinite(player.Progression.Experience + 3 * total)
                        || !double.IsFinite(player.Progression.Foundation + total))
                        throw new DomainException(DomainErrorCode.InvariantViolation, "经验收益超出数值范围。");
                    for (var i = 0; i < wholeSeconds; i++)
                        experienceCredited += player.Progression.CreditExperience(rate, expCap);
                    foundationDelta += total - experienceCredited;
                    progressionTouched = true;
                    break;
                case ActionYieldKind.Mana:
                    // 满值时跳过逐秒循环，避免大额离线补算在已饱和资源上空转。
                    if (player.Resources.Manapoints >= player.Resources.MaxManapoints) break;
                    for (var i = 0; i < wholeSeconds && player.Resources.Manapoints < player.Resources.MaxManapoints; i++)
                        player.Resources.Manapoints = Math.Min(player.Resources.MaxManapoints, player.Resources.Manapoints + rate);
                    combatTouched = true;
                    break;
                case ActionYieldKind.Hitpoints:
                    if (player.Resources.Hitpoints >= player.Resources.MaxHitpoints) break;
                    for (var i = 0; i < wholeSeconds && player.Resources.Hitpoints < player.Resources.MaxHitpoints; i++)
                        player.Resources.Hitpoints = Math.Min(player.Resources.MaxHitpoints, player.Resources.Hitpoints + rate);
                    combatTouched = true;
                    break;
                case ActionYieldKind.RootExp:
                    // 六维经验为定额口径：不吃持续消耗品/灵脉/建筑产出倍率（总纲 §20.1.4），
                    // 逐整秒聚合保证大跨度离线快进与逐秒在线推进的浮点累加序列一致。
                    if (yield.Aspect is { } aspect)
                        for (var i = 0; i < wholeSeconds; i++)
                            rootExpGains[aspect] = rootExpGains.GetValueOrDefault(aspect) + yield.Amount;
                    break;
            }
        }
        foreach (var (aspect, rootExp) in rootExpGains)
            GrantRootExperience(player, aspect, rootExp, gameData, actionInstanceId, atUnixSeconds);
        if (combatTouched) player.MarkDirty(PlayerSectionKind.Combat);
        if (progressionTouched) player.MarkDirty(PlayerSectionKind.Progression);
        if (experienceCredited != 0 || foundationDelta != 0)
            player.RecordStats(actionInstanceId, atUnixSeconds,
                new PlayerStatsDelta
                {
                    Experience = experienceCredited,
                    Foundation = foundationDelta
                });
        if (!double.IsFinite(player.Progression.Experience) || !double.IsFinite(player.Progression.Foundation)
            || !double.IsFinite(player.Progression.CombatExperience))
            throw new DomainException(DomainErrorCode.InvariantViolation, "模拟后的玩家进度数值无效。");
    }

    /// <summary>
    /// 单轮行动耗时走满时的结算处理。
    /// 逐条结算配表声明的按轮收益（修为/灵力/气血/经验/物品/Buff）、扣除输入材料、扣减剩余次数，
    /// 若次数归零则移出队列；若为 -1（无限重复）则绝对保留队列项供下一轮循环。
    /// </summary>
    internal static void CompleteRepeat(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        double autoUseMultiplier,
        GameDataCatalog? gameData,
        AssetWallet? assets,
        DateTimeOffset target,
        ref Dictionary<AssetKey, double>? deltas,
        ref SimulationEventTail? events,
        ref double completedActions,
        ref double completedRepeats)
    {
        Dictionary<(string NodeId, string ItemId), double>? ignoredLingtian = null;
        CompleteRepeat(player, action, definition, autoUseMultiplier, gameData, assets, target,
            ref deltas, ref events, ref completedActions, ref completedRepeats, ref ignoredLingtian);
    }

    internal static void CompleteRepeat(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        double autoUseMultiplier,
        GameDataCatalog? gameData,
        AssetWallet? assets,
        DateTimeOffset target,
        ref Dictionary<AssetKey, double>? deltas,
        ref SimulationEventTail? events,
        ref double completedActions,
        ref double completedRepeats,
        ref Dictionary<(string NodeId, string ItemId), double>? lingtianConsumptions)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.action.yield");
        if (definition.Kind == ActionKind.Enhancement)
        {
            if (definition.Id.Value == EnhancementRules.ActionId)
            {
                CompleteEnhancementRepeat(player, action, definition, gameData, assets, target,
                    ref deltas, ref events, ref completedActions, ref completedRepeats);
                return;
            }
            if (SecretArtRules.IsSecretArtAction(definition.Id.Value))
            {
                CompleteSecretArtRepeat(player, action, definition, gameData, assets, target,
                    ref deltas, ref events, ref completedActions, ref completedRepeats);
                return;
            }
        }
        // 引气入体灵石注灵加速（总纲 §6.4.3）：仅放大修为与灵力基础值并支持后续乘区重算；
        // 余额充足扣减灵石并享受倍率，余额不足平滑降级为 1.0 倍标准结算且不中断队列。
        var cultivationBaseMultiplier = 1.0;
        var spiritStoneDeduction = 0;
        if ((definition.Id.Value == "cultivation.draw-qi" || definition.Kind == ActionKind.Cultivation)
            && action.Intent.Parameters is not null
            && action.Intent.Parameters.TryGetValue("spiritStone", out var reqStone)
            && reqStone > 0)
        {
            var stoneScale = PlayerAggregate.ResolveCultivationSpiritStoneScale(definition);
            var highTier = 100 * stoneScale;
            var midTier = 10 * stoneScale;
            var lowTier = 1 * stoneScale;
            var tierCost = reqStone >= highTier ? highTier : (reqStone >= midTier ? midTier : (reqStone >= lowTier ? lowTier : 0));
            var tierMultiplier = tierCost == highTier
                ? 4.0 // +300%
                : (tierCost == midTier ? 2.0 : (tierCost == lowTier ? 1.2 : 1.0));
            if (tierCost > 0)
            {
                var holdings = EnhancementRulesEffectiveBalances(assets, deltas);
                var currentBalance = holdings.GetValueOrDefault(new AssetKey(new ItemId(EnhancementRules.SpiritStoneItemId)));
                if (currentBalance >= tierCost)
                {
                    cultivationBaseMultiplier = tierMultiplier;
                    spiritStoneDeduction = tierCost;
                }
            }
        }
        // 先汇总数值型收益并完成有限性校验，再统一落账，沿用“先校验后变更”语义。
        // experienceGain 记增幅后总量（底蕴结算输入）。
        var lockedTraits = action.LockedTechniqueTraits
            ?? CombatTraitRules.CaptureTechniqueTraits(player.Progression.TraitIds, player.Progression.UnlockedTraits);
        var suppressCraftingInsight = CombatTraitRules.IsCraftingInsightSuppressed(lockedTraits, definition.Technique);
        var slowCraftExtraRatio = CombatTraitRules.ResolveCraftingExtraOutputRatio(
            lockedTraits, definition.Technique, definition.FoundationCostRatio, definition.IsGanwuCostRecipe);
        double experienceGain = 0, manaGain = 0, hitpointGain = 0;
        var repeatCultivationMultiplier = gameData is not null
            ? Math.Max(0, 1 + player.ResolveAttributes(gameData).CultivationExpBonusPoints / 100d)
            : 1.0;
        foreach (var yield in definition.Yields)
        {
            if (yield.Period != ActionYieldPeriod.PerRepeat) continue;
            var baseYield = (yield.Kind is ActionYieldKind.Experience or ActionYieldKind.Mana)
                ? yield.Amount * cultivationBaseMultiplier
                : yield.Amount;
            var amount = baseYield * autoUseMultiplier;
            switch (yield.Kind)
            {
                case ActionYieldKind.Experience:
                    if (!suppressCraftingInsight)
                        experienceGain += amount * repeatCultivationMultiplier;
                    break;
                case ActionYieldKind.Mana: manaGain += amount; break;
                case ActionYieldKind.Hitpoints: hitpointGain += amount; break;
            }
        }
        // 本层修为上限（已含灵根乘区）：无境界进度配置时取 +∞（不封顶也不沉淀）；封顶 0 表示满级恒锁定。
        var expCap = HeavenGateRules.ResolveExpCapWithLinggen(player.Progression.RealmLevel, player.Progression.HeavenGate.EffectiveValues, player.Progression.HeavenGate.Entered, gameData?.RealmProgression);
        if (expCap <= 0) expCap = double.PositiveInfinity;
        // 轮内材料二次复核（与底蕴成本同边界）：防止开跑后途中将材料装备穿戴或锁定强化导致扣穿已穿戴件。
        if (definition.Inputs.Count > 0
            && !HasAvailableRecipeInputs(player, definition, gameData, assets, deltas, out var inputBlockedReason))
        {
            action.ProgressSeconds = 0;
            action.LockedTechniqueTraits = null;
            action.Status = ActionQueueStatus.Blocked;
            player.MarkDirty(PlayerSectionKind.ActionQueue);
            events ??= new SimulationEventTail();
            events.Add(new SimulationEvent(target, "action.blocked", inputBlockedReason, definition.Id));
            return;
        }
        // 感悟成本（逆命丹/筑基丹）：与准入同一解析口径（当前升级所需修为 × 配表比例）。轮间感悟被消耗不足时
        // 按强化同语义回退为 Blocked，本轮不产生任何收益、扣减或轮次计数。
        var ganwuCost = ResolveActionFoundationCost(player, definition, gameData);
        if (ganwuCost > 0 && !HasAvailableGanwuCost(assets, deltas, ResolveTotalRequiredGanwu(definition, ganwuCost)))
        {
            action.ProgressSeconds = 0;
            action.LockedTechniqueTraits = null;
            action.Status = ActionQueueStatus.Blocked;
            player.MarkDirty(PlayerSectionKind.ActionQueue);
            events ??= new SimulationEventTail();
            events.Add(new SimulationEvent(target, "action.blocked", "感悟不足，行动受阻。", definition.Id));
            return;
        }
        // 灵田采集前置校验：仅当该采集/挖掘行动并非当前大地图锚点原生出产（即依靠同锚点灵田解锁）时，
        // 按实际获得数量扣减灵田存量（优先消耗洞府，再消耗宗门）；存量耗尽时阻断行动，不产出也不扣减。
        var usesLingtianPool = LingtianRules.TryResolveEligibleCrop(definition, out var lingtianCropItem)
            && !LingtianRules.IsNativeAtWorldNode(definition, player.World.EffectiveWorldNodeId);
        var lingtianPoolIdx = -1;
        PlayerLingtianPoolState? lingtianPool = null;
        if (usesLingtianPool)
        {
            if (!player.World.TryFindEffectiveLingtianPool(definition.Id.Value, out lingtianPoolIdx, out lingtianPool))
            {
                action.ProgressSeconds = 0;
                action.LockedTechniqueTraits = null;
                action.Status = ActionQueueStatus.Blocked;
                player.MarkDirty(PlayerSectionKind.ActionQueue);
                events ??= new SimulationEventTail();
                events.Add(new SimulationEvent(target, "action.blocked", "当前位置不允许执行该行动。", definition.Id));
                return;
            }
            var (resolvedPool, _, _, availFloor) = lingtianPool!.ResolveAt(target.ToUnixTimeMilliseconds() / 1000d);
            lingtianPool = resolvedPool;
            if (availFloor < 1.0)
            {
                player.World.LingtianPools[lingtianPoolIdx] = resolvedPool;
                action.ProgressSeconds = 0;
                action.LockedTechniqueTraits = null;
                action.Status = ActionQueueStatus.Blocked;
                player.MarkDirty(PlayerSectionKind.ActionQueue);
                events ??= new SimulationEventTail();
                events.Add(new SimulationEvent(target, "action.blocked", "灵田存量不足，无法继续采集。", definition.Id));
                return;
            }
        }
        if (!double.IsFinite(experienceGain) || !double.IsFinite(manaGain) || !double.IsFinite(hitpointGain)
            || !double.IsFinite(player.Progression.Experience + 3 * experienceGain)
            || !double.IsFinite(player.Progression.Foundation + experienceGain))
            throw new DomainException(DomainErrorCode.InvariantViolation, "行动收益超出数值范围。");
        var consumedSeconds = action.ProgressSeconds > 0 ? action.ProgressSeconds : definition.DurationSeconds;
        action.ProgressSeconds = 0;
        PlayerActionQueueRules.RecordCompletedRound(action);
        completedActions += 1;
        completedRepeats += 1;
        Dictionary<ItemId, double>? itemRewards = null;
        var buffTouched = false;
        foreach (var yield in definition.Yields)
        {
            if (yield.Period != ActionYieldPeriod.PerRepeat) continue;
            switch (yield.Kind)
            {
                case ActionYieldKind.Item:
                    deltas ??= new Dictionary<AssetKey, double>();
                    // 区间产出必须确定性可复现：种子取行动实例 Id 与物品标识，
                    // 计数维度取已完成轮次——在线逐轮推进、离线快进与计算节点补算
                    // 对同一实例同一轮次必得同一数量，结果与执行路径和时钟无关。
                    var baseAmount = yield.AmountMin.HasValue && yield.AmountMax.HasValue && yield.AmountMax.Value >= yield.AmountMin.Value
                        ? RollYieldAmount(action, yield.Item!.Value, yield.AmountMin.Value, yield.AmountMax.Value)
                        : yield.Amount;
                    var scaled = ScaleOutput(baseAmount, autoUseMultiplier);
                    if (slowCraftExtraRatio > 0)
                        scaled = ApplySlowCraftExtraOutput(action, yield.Item!.Value, scaled, slowCraftExtraRatio);
                    if (usesLingtianPool && lingtianPool is not null && yield.Item!.Value == lingtianCropItem)
                    {
                        var (updatedPool, actualConsumed, dongfuConsumed, zongmenConsumed) =
                            lingtianPool.Consume(scaled, target.ToUnixTimeMilliseconds() / 1000d);
                        lingtianPool = updatedPool;
                        player.World.LingtianPools[lingtianPoolIdx] = updatedPool;
                        player.MarkDirty(PlayerSectionKind.World);
                        scaled = actualConsumed;
                        if (dongfuConsumed > 0 && !string.IsNullOrWhiteSpace(updatedPool.DongfuNodeId))
                        {
                            lingtianConsumptions ??= new();
                            var key = (updatedPool.DongfuNodeId!, lingtianCropItem.Value);
                            lingtianConsumptions[key] = lingtianConsumptions.GetValueOrDefault(key) + dongfuConsumed;
                        }
                        if (zongmenConsumed > 0 && !string.IsNullOrWhiteSpace(updatedPool.ZongmenNodeId))
                        {
                            lingtianConsumptions ??= new();
                            var key = (updatedPool.ZongmenNodeId!, lingtianCropItem.Value);
                            lingtianConsumptions[key] = lingtianConsumptions.GetValueOrDefault(key) + zongmenConsumed;
                        }
                    }
                    if (scaled > 0)
                    {
                        AddDelta(deltas, new AssetKey(yield.Item!.Value), scaled);
                        (itemRewards ??= new Dictionary<ItemId, double>())[yield.Item.Value] =
                            itemRewards.GetValueOrDefault(yield.Item.Value) + scaled;
                    }
                    break;
                case ActionYieldKind.Buff:
                    var grant = yield.Buff!;
                    player.Buffs.Active.RemoveAll(buff => buff.BuffId == grant.BuffId);
                    player.Buffs.Active.Add(new ActiveBuff(grant.BuffId,
                        target.ToUnixTimeMilliseconds() / 1000d + grant.DurationSeconds,
                        Math.Max(1, CombatBuffState.NormalizeStacks(yield.Amount)),
                        grant.Name, null, Effects: grant.Effects, StatRatios: grant.StatRatios));
                    buffTouched = true;
                    break;
            }
        }
        foreach (var (item, quantity) in definition.Inputs)
        {
            deltas ??= new Dictionary<AssetKey, double>();
            AddDelta(deltas, new AssetKey(item), -quantity);
        }
        if (spiritStoneDeduction > 0)
        {
            deltas ??= new Dictionary<AssetKey, double>();
            AddDelta(deltas, new AssetKey(new ItemId(EnhancementRules.SpiritStoneItemId)), -spiritStoneDeduction);
        }
        if (ganwuCost > 0)
        {
            deltas ??= new Dictionary<AssetKey, double>();
            AddDelta(deltas, new AssetKey(new ItemId(TechniqueCatalog.GanwuItemId)), -ganwuCost);
        }
        CompleteSustainedAutoUse(player, definition, consumedSeconds, gameData, target, ref events);
        // 修为类收益统一结算（总纲 §7.11.1）：瓶颈截断 + 底蕴 1:1 兑换放大（≤3×amp）+
        // 增幅溢量沉淀为底蕴；满级（cap≤0）全额沉淀。非战斗行动不增加战斗经验。
        var experienceDelta = player.Progression.CreditExperience(experienceGain, expCap);
        // 账本按实际入账量记录：修为记瓶颈截断与底蕴兑换放大后的真实增量，底蕴记净变动；物品产出计获得、输入材料与灵石消耗计失去。
        Dictionary<ItemId, double>? finalItemLosses = definition.Inputs.Count > 0 ? new(definition.Inputs) : null;
        if (spiritStoneDeduction > 0)
        {
            finalItemLosses ??= new Dictionary<ItemId, double>();
            var stoneId = new ItemId(EnhancementRules.SpiritStoneItemId);
            finalItemLosses[stoneId] = finalItemLosses.GetValueOrDefault(stoneId) + spiritStoneDeduction;
        }
        if (ganwuCost > 0)
        {
            finalItemLosses ??= new Dictionary<ItemId, double>();
            var ganwuId = new ItemId(TechniqueCatalog.GanwuItemId);
            finalItemLosses[ganwuId] = finalItemLosses.GetValueOrDefault(ganwuId) + ganwuCost;
        }
        var completedAt = target.ToUnixTimeMilliseconds() / 1000d;
        if (definition.Kind == ActionKind.Cultivation && player.Loadout.AbilitySlots.Count > 0
            && player.Loadout.AbilitySlots[0].AbilityId is { } internalId)
            GrantAbilityUseExperience(player, action.Id, internalId, completedAt);

        player.RecordStats(action.Id, completedAt, new PlayerStatsDelta
        {
            Experience = experienceDelta,
            Foundation = experienceGain - experienceDelta,
            Cycles = 1,
            ItemGains = itemRewards,
            ItemLosses = finalItemLosses
        });
        // 技艺经验按当轮公式（全局 2×；消耗上级装备的炼器再 2×）入账并同步授予 60% 底蕴 + 60% 感悟物品（总纲 §20.1.2）：
        // 携带「流水线」进行四制造时整栏感悟归零（零感悟优先于「温故知新」）；否则按「温故知新」同步放大技艺经验与伴生底蕴/感悟。
        if (!suppressCraftingInsight && definition.Technique is { } technique && TechniqueCatalog.IsKnown(technique))
        {
            var actionLevel = definition.Level ?? 1;
            var techExp = TechniqueCatalog.ComputeTechniqueExperience(gameData, actionLevel, definition.DurationSeconds, definition);
            var techExpBonus = CombatTraitRules.ResolveTechniqueExpBonusRatio(lockedTraits, technique);
            if (techExpBonus > 0)
                techExp = Math.Max(1d, Math.Round(techExp * (1.0 + techExpBonus), MidpointRounding.AwayFromZero));
            GrantTechniqueExperience(player, action.Id, technique, techExp, gameData,
                target.ToUnixTimeMilliseconds() / 1000d, ref deltas);
        }
        // 六维经验按配表定向定额入账（总纲 §20.1.4）：不吃 autoUseMultiplier 收益倍率；流水线整栏感悟归零时跳过。
        if (!suppressCraftingInsight)
        {
            foreach (var yield in definition.Yields)
                if (yield is { Kind: ActionYieldKind.RootExp, Period: ActionYieldPeriod.PerRepeat, Aspect: { } aspect })
                    GrantRootExperience(player, aspect, yield.Amount, gameData, action.Id,
                        target.ToUnixTimeMilliseconds() / 1000d);
        }
        if (manaGain != 0)
            player.Resources.Manapoints = Math.Min(player.Resources.MaxManapoints, player.Resources.Manapoints + manaGain);
        if (hitpointGain != 0)
            player.Resources.Hitpoints = Math.Min(player.Resources.MaxHitpoints, player.Resources.Hitpoints + hitpointGain);
        player.Progression.CompletedActions += 1;
        player.MarkDirty(PlayerSectionKind.Progression);
        player.MarkDirty(PlayerSectionKind.ActionQueue);
        if (manaGain != 0 || hitpointGain != 0) player.MarkDirty(PlayerSectionKind.Combat);
        if (buffTouched) player.MarkDirty(PlayerSectionKind.Buffs);
        events ??= new SimulationEventTail();
        events.Add(new SimulationEvent(
            target,
            "action.completed",
            definition.Name,
            definition.Id,
            itemRewards));
        // 引导里程碑推进的行动完成当轮即离队：∞ 循环与 LoopEnabled 轮转都会驻留队首，
        // 不截断则阻塞后续引导行动（采集 ∞ 占位导致炼丹永远排不上）。
        var tutorialAdvanced = TutorialRules.OnActionRoundCompleted(player, definition.Id, target, ref deltas, ref events);
        if (tutorialAdvanced) action.RemainingRepeats = 0;
        // 本轮已完整落账，解除轮内技艺特质锁定以便下一轮按最新装配重新锁定。
        action.LockedTechniqueTraits = null;
        player.FinishActionRound(action.Id,
            !tutorialAdvanced && definition.ExecutionKind != ActionExecutionKind.Travel,
            target.ToUnixTimeMilliseconds() / 1000d);
    }

    /// <summary>在行动开轮时为匹配栏域的空持续槽自动扣件充能，并累乘所有存续持续消耗品的产出倍率。</summary>
    internal static double PrepareSustainedAutoUse(
        IPlayerResourceContext player,
        ActionDefinition definition,
        bool isActionStart,
        GameDataCatalog? gameData,
        AssetWallet? assetBalances,
        DateTimeOffset at,
        IPlayerActionState action,
        ref Dictionary<AssetKey, double>? deltas,
        ref SimulationEventTail? events)
    {
        if (gameData is null || player.Settings.AutoUseSlots.Count == 0) return 1d;
        var qiwu = QiwuRules.Resolve(player, gameData);
        var multiplier = 1d;
        for (var i = 0; i < player.Settings.AutoUseSlots.Count; i++)
        {
            var slot = player.Settings.AutoUseSlots[i];
            if (!TryGetSustainedConsumable(slot, Domain.GameData.AutoUseBar.For(definition), definition,
                gameData, out var item, out var consumable)) continue;

            if (slot.RemainingDurationSeconds > consumable.DurationSeconds)
            {
                slot = slot with { RemainingDurationSeconds = consumable.DurationSeconds };
                player.Settings.AutoUseSlots[i] = slot;
                player.MarkDirty(PlayerSectionKind.Settings);
            }
            if (isActionStart && slot.RemainingDurationSeconds <= 0)
            {
                var available = assetBalances?.Get(new AssetKey(item.Id)) ?? 0d;
                if (deltas is not null && deltas.TryGetValue(new AssetKey(item.Id), out var pendingDelta)) available += pendingDelta;
                if (available + 1e-12 >= 1d)
                {
                    var saved = SavesConsumable(action.Id, item.Id, slot.SlotIndex, action.CompletedRepeats, qiwu.ConsumableSavePoints);
                    if (!saved)
                    {
                        AddDelta(deltas ??= new Dictionary<AssetKey, double>(), new AssetKey(item.Id), -1d);
                        player.RecordStats(action.Id, at.ToUnixTimeMilliseconds() / 1000d,
                            new PlayerStatsDelta { LostItem = item.Id, LostQuantity = 1 });
                    }
                    slot = slot with { RemainingDurationSeconds = consumable.DurationSeconds, ConsumableEffectPoints = qiwu.ConsumableEffectPoints };
                    player.Settings.AutoUseSlots[i] = slot;
                    player.MarkDirty(PlayerSectionKind.Settings);
                    events ??= new SimulationEventTail();
                    events.Add(new SimulationEvent(
                        at,
                        "auto-use.activated",
                        $"自动使用 {item.Name}，可生效 {consumable.DurationSeconds:0.######} 秒。",
                        definition.Id,
                        saved ? null : new Dictionary<ItemId, double> { [item.Id] = -1d }));
                }
            }
            if (slot.RemainingDurationSeconds <= 0) continue;
            var itemMultiplier = consumable.GetMultiplier(definition.Kind);
            multiplier *= itemMultiplier + Math.Max(0, itemMultiplier - 1) * qiwu.ConsumableEffectPoints / 100;
            if (!double.IsFinite(multiplier) || multiplier <= 0)
                throw new DomainException(DomainErrorCode.InvariantViolation, "持续消耗品倍率无效。");
        }
        return multiplier;
    }

    /// <summary>单轮完成后按本轮实际耗时扣减所有生效持续消耗品槽的剩余持续时长，归零时发出耗尽事件。</summary>
    internal static void CompleteSustainedAutoUse(
        IPlayerActionContext player,
        ActionDefinition definition,
        double consumedSeconds,
        GameDataCatalog? gameData,
        DateTimeOffset at,
        ref SimulationEventTail? events)
    {
        if (gameData is null || player.Settings.AutoUseSlots.Count == 0 || consumedSeconds <= 0) return;
        for (var i = 0; i < player.Settings.AutoUseSlots.Count; i++)
        {
            var slot = player.Settings.AutoUseSlots[i];
            if (!TryGetSustainedConsumable(slot, Domain.GameData.AutoUseBar.For(definition), definition,
                gameData, out var item, out var consumable)
                || slot.RemainingDurationSeconds <= 0)
                continue;
            var remaining = Math.Max(0d, slot.RemainingDurationSeconds - consumedSeconds);
            var updated = slot with { RemainingDurationSeconds = remaining, ConsumableEffectPoints = remaining > 0 ? slot.ConsumableEffectPoints : 0 };
            player.Settings.AutoUseSlots[i] = updated;
            player.MarkDirty(PlayerSectionKind.Settings);
            if (remaining > 0) continue;
            events ??= new SimulationEventTail();
            events.Add(new SimulationEvent(
                at,
                "auto-use.depleted",
                $"{item.Name} 的持续时间已耗尽。",
                definition.Id));
        }
    }

    /// <summary>槽位是否对运行中行动产出持续消耗品：
    /// 同栏域 + 物品声明该栏域 + 对该行动大类确有加成（收益倍率 > 1 或提供技艺加速/强化成功率，无效场景不充能不扣时长）。</summary>
    internal static bool TryGetSustainedConsumable(
        AutoUseSlotState slot,
        string? actionBarId,
        ActionDefinition definition,
        GameDataCatalog gameData,
        out ItemDefinition item,
        out ConsumableDefinition consumable)
    {
        item = null!;
        consumable = null!;
        if (!slot.Enabled || string.IsNullOrWhiteSpace(slot.ItemId) || actionBarId is null
            || !string.Equals(slot.ActionType, actionBarId, StringComparison.OrdinalIgnoreCase)) return false;
        var itemId = new ItemId(slot.ItemId);
        if (!itemId.IsValid || !gameData.Items.TryGetValue(itemId, out item!)) return false;
        consumable = item.Consumable!;
        // durable 持续品（阵盘）不走时长扣件路径：由资源边界的 ActiveBuff 注入/清除承载。
        return consumable is { IsContinuous: true, DurationSeconds: > 0, Durable: false }
            && consumable.UsableInBars.Contains(actionBarId)
            && HasActiveConsumableEffect(consumable, definition);
    }

    /// <summary>判断持续消耗品是否对指定行动存在有效加成（产出倍率、技艺加速或装备强化成功率）。</summary>
    internal static bool HasActiveConsumableEffect(ConsumableDefinition consumable, ActionDefinition definition)
    {
        if (consumable.GetMultiplier(definition.Kind) > 1d) return true;
        if (consumable.TechniqueSpeedRatio > 0 && definition.Technique is not null && TechniqueCatalog.IsKnown(definition.Technique)) return true;
        // 强化成功率加成仅被装备强化结算消费（秘法三行动同属 enhancement 大类但无成功率判定，
        // 对其充能只会白扣物品与持续时长）。
        if (consumable.EnhancementSuccessBonus > 0 && definition.Id.Value == EnhancementRules.ActionId) return true;
        return false;
    }

    /// <summary>查询地图节点配置的修炼灵脉倍率，未配置时返回 1。</summary>
    internal static double CultivationMultiplier(GameDataCatalog catalog, string nodeId)
    {
        foreach (var map in catalog.Maps)
            foreach (var node in map.GetProperty("nodes").EnumerateArray())
                if (node.GetProperty("id").GetString() == nodeId)
                    return node.TryGetProperty("cultivationMultiplier", out var multiplier) ? multiplier.GetDouble() : 1;
        return 1;
    }

    /// <summary>将物品产出基础数量按倍率放大并向上取整（至少 1 件）；倍率为 1 时原样返回。</summary>
    internal static double ScaleOutput(double quantity, double multiplier)
    {
        if (multiplier == 1d) return quantity;
        var scaled = Math.Ceiling(quantity * multiplier);
        if (!double.IsFinite(scaled))
            throw new DomainException(DomainErrorCode.InvariantViolation, "行动产出倍率结算超出数值范围。");
        return Math.Max(1d, scaled);
    }

    /// <summary>
    /// 累计资产变动差额并执行有限性校验。
    /// </summary>
    internal static void AddDelta(Dictionary<AssetKey, double> deltas, AssetKey asset, double amount)
    {
        if (!asset.ItemId.IsValid || asset.Variant is null || asset.Variant.Length > 128 || !double.IsFinite(amount))
            throw new DomainException(DomainErrorCode.InvariantViolation, "行动资源增量无效。");
        var next = deltas.TryGetValue(asset, out var current) ? current + amount : amount;
        if (!double.IsFinite(next))
            throw new DomainException(DomainErrorCode.InvariantViolation, "行动资源累计增量超出数值范围。");
        deltas[asset] = next;
    }

    /// <summary>
    /// 单轮行动的额外底蕴成本（当前升级所需修为 × 配表比例，至少 1 点）。
    /// 与 <see cref="HeavenGateRules.ResolveReverseFatePillFoundationCost"/> 同口径，
    /// 准入校验与单轮结算共用本解析，保证「校验通过即必然扣得动」。
    /// 比例 ≤ 0、无境界进度配置或已满级（无升级所需修为）时返回 0，即不产生底蕴成本。
    /// </summary>
    /// <param name="player">玩家状态视图（读境界与升级所需修为）。</param>
    /// <param name="definition">当前行动定义。</param>
    /// <param name="gameData">配表目录；缺境界进度时不折算成本。</param>
    internal static double ResolveActionFoundationCost(IPlayerActionContext player,
        ActionDefinition definition, GameDataCatalog? gameData)
    {
        if (definition.FoundationCostRatio <= 0) return 0;
        // 感悟成本基数与修为瓶颈同口径：含灵根破镜乘区（总纲 §7.7.5.1）。
        var expToNext = HeavenGateRules.ResolveExpCapWithLinggen(player.Progression.RealmLevel, player.Progression.HeavenGate.EffectiveValues, player.Progression.HeavenGate.Entered, gameData?.RealmProgression);
        return HeavenGateRules.ResolveFoundationCost(expToNext, definition.FoundationCostRatio);
    }

    /// <summary>
    /// 合并比例动态感悟成本与配方静态 inputs 中的感悟数量，防止双通道分次比对放行后叠加扣减变负。
    /// </summary>
    internal static double ResolveTotalRequiredGanwu(ActionDefinition definition, double dynamicGanwuCost)
    {
        if (dynamicGanwuCost <= 0) return 0d;
        var staticGanwu = definition.Inputs.TryGetValue(new ItemId(TechniqueCatalog.GanwuItemId), out var inputAmount) && inputAmount > 0d
            ? inputAmount
            : 0d;
        return dynamicGanwuCost + staticGanwu;
    }

    /// <summary>检查钱包与当轮窗口暂存增量中的「感悟」物品余额是否足够支付单轮消耗。</summary>
    internal static bool HasAvailableGanwuCost(AssetWallet? assets, Dictionary<AssetKey, double>? deltas, double requiredGanwu)
    {
        if (requiredGanwu <= 0) return true;
        var key = new AssetKey(new ItemId(TechniqueCatalog.GanwuItemId));
        var owned = (assets?.Get(key) ?? 0d)
            + (deltas is not null && deltas.TryGetValue(key, out var delta) ? delta : 0d);
        return owned + 1e-9 >= requiredGanwu;
    }

    /// <summary>供在线调度器无副作用判定：检查只读余额视图中的「感悟」物品是否足够支付单轮消耗。</summary>
    internal static bool HasAvailableGanwuCostFromBalances(IReadOnlyDictionary<AssetKey, double>? assetBalances, double requiredGanwu)
    {
        if (requiredGanwu <= 0) return true;
        var key = new AssetKey(new ItemId(TechniqueCatalog.GanwuItemId));
        var owned = assetBalances is not null && assetBalances.TryGetValue(key, out var bal) ? bal : 0d;
        return owned + 1e-9 >= requiredGanwu;
    }

    /// <summary>ItemId 便捷重载：基础键变体为空串。</summary>
    internal static void AddDelta(Dictionary<AssetKey, double> deltas, ItemId item, double amount)
        => AddDelta(deltas, new AssetKey(item), amount);

    /// <summary>合并钱包余额与窗口暂存增量的有效余额视图：强化等级/材料判定共用同一口径。</summary>
    internal static IReadOnlyDictionary<AssetKey, double> EnhancementRulesEffectiveBalances(
        AssetWallet? assets, IReadOnlyDictionary<AssetKey, double>? deltas)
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

    /// <summary>
    /// 六维经验单维定额入账（总纲 §20.1.4）：累加经验、经点成本表判定等级跃迁（kind "root"）、
    /// 记 RootExp 账本并标脏 Loadout。击杀全归属入账与行动 rootexp 收益共用本口径；
    /// amount 为最终定额，调用方负责折算，本处不再乘任何收益倍率。
    /// </summary>
    internal static void GrantRootExperience(IPlayerResourceContext player, CoreAspectKind aspect,
        double amount, GameDataCatalog? gameData, Guid actionInstanceId, double atUnixSeconds)
    {
        if (amount <= 0) return;
        if (!double.IsFinite(amount))
            throw new DomainException(DomainErrorCode.InvariantViolation, "六维经验收益超出数值范围。");
        var core = player.Loadout.CoreAttributes;
        var expBefore = core.ExpFor(aspect);
        var levelBefore = RootAttributeCurve.LevelFor(expBefore, gameData?.RealmProgression);
        var levelAfter = RootAttributeCurve.LevelFor(expBefore + amount, gameData?.RealmProgression);
        player.Loadout.CoreAttributes = core.WithAddedExp(aspect, amount);
        player.RecordStats(actionInstanceId, atUnixSeconds, new PlayerStatsDelta
        {
            RootAspect = aspect,
            RootExperience = amount,
            LevelUp = levelAfter > levelBefore
                ? new PlayerReportLevelUp("root", aspect.ToString().ToLowerInvariant(), levelBefore, levelAfter) : null
        });
        player.MarkDirty(PlayerSectionKind.Loadout);
    }

    /// <summary>
    /// 授予技艺累计经验并同步发放 60% 取整底蕴与 60% 取整「感悟」物品（无论当前修为是否满层），
    /// 同时按技艺曲线（修为曲线前 30 级线性削减）折算等级跃迁（kind "technique"）；
    /// 与 <see cref="PlayerAggregate.GrantTechniqueExperience"/> 同一入账口径，面向行动逐轮结算。
    /// </summary>
    internal static void GrantTechniqueExperience(IPlayerResourceContext player, Guid actionId,
        string techniqueId, double experience, GameDataCatalog? gameData, double atUnixSeconds,
        ref Dictionary<AssetKey, double>? deltas)
    {
        var previousExp = player.Loadout.TechniqueExperiences.TryGetValue(techniqueId, out var stored) ? stored : 0;
        var nextExp = previousExp + experience;
        player.Loadout.TechniqueExperiences[techniqueId] = nextExp;
        // 技艺经验按 60% 取整直接沉淀为底蕴、60% 取整发放「感悟」物品（item.ganwu）。
        var foundationGain = TechniqueCatalog.ComputeTechniqueFoundationGain(experience);
        var ganwuGain = TechniqueCatalog.ComputeTechniqueGanwuGain(experience);
        player.Progression.Foundation += foundationGain;
        Dictionary<ItemId, double>? ganwuRewards = null;
        if (ganwuGain > 0d)
        {
            var ganwuId = new ItemId(TechniqueCatalog.GanwuItemId);
            deltas ??= new Dictionary<AssetKey, double>();
            AddDelta(deltas, new AssetKey(ganwuId), ganwuGain);
            ganwuRewards = new Dictionary<ItemId, double> { [ganwuId] = ganwuGain };
        }
        var levelBefore = TechniqueCatalog.LevelFor(previousExp, gameData?.RealmProgression);
        var levelAfter = TechniqueCatalog.LevelFor(nextExp, gameData?.RealmProgression);
        player.RecordStats(actionId, atUnixSeconds, new PlayerStatsDelta
        {
            Foundation = foundationGain,
            TechniqueId = techniqueId,
            TechniqueExperience = experience,
            ItemGains = ganwuRewards,
            LevelUp = levelAfter > levelBefore
                ? new PlayerReportLevelUp("technique", techniqueId, levelBefore, levelAfter) : null
        });
        player.MarkDirty(PlayerSectionKind.Loadout);
        player.MarkDirty(PlayerSectionKind.Progression);
    }

    /// <summary>
    /// 区间物品产出的确定性取值：返回 [amountMin, amountMax] 内均匀分布的整数。
    /// 种子由行动实例 Id 与物品标识共同决定，游标为已完成轮次，通道独立于强化判定与战斗随机流，
    /// 因此同一实例同一轮次在在线推进、离线快进与计算节点补算三条路径上必得同一数量。
    /// </summary>
    private static int RollYieldAmount(IPlayerActionState action, ItemId itemId, double amountMin, double amountMax)
    {
        var min = (int)Math.Floor(amountMin);
        var max = (int)Math.Floor(amountMax);
        if (max <= min) return min;
        // 必须使用跨进程确定性哈希；StringComparer.Ordinal.GetHashCode 在 .NET 进程间会随机加盐导致计算节点校验失配。
        var seed = BitConverter.ToInt64(action.Id.ToByteArray(), 0) ^ (long)DeterministicSequence.HashText(itemId.Value);
        var roll = DeterministicRoll.Next(seed, 0, action.CompletedRepeats, YieldAmountRollChannel);
        var span = (max - min) + 1;
        return min + (int)Math.Min(span - 1, Math.Floor(roll * span));
    }

    /// <summary>
    /// 慢工出细活额外产出确定性结算：在常规整数成品（含地火引等既有增产）之上乘 (1 + extraRatio)，
    /// 整数部分必得，小数部分经独立通道（0x11A8）判定是否再产 1 件，在线/离线/冷补算逐位一致。
    /// </summary>
    private static double ApplySlowCraftExtraOutput(IPlayerActionState action, ItemId itemId, double baseOutput, double extraRatio)
    {
        if (baseOutput <= 0 || extraRatio <= 0) return baseOutput;
        var expected = baseOutput * (1.0 + extraRatio);
        var guaranteed = Math.Floor(expected + 1e-9);
        var fractional = Math.Max(0d, expected - guaranteed);
        if (fractional <= 1e-9) return guaranteed;
        var seed = BitConverter.ToInt64(action.Id.ToByteArray(), 0) ^ (long)DeterministicSequence.HashText(itemId.Value);
        var roll = DeterministicRoll.Next(seed, 0, action.CompletedRepeats, SlowCraftExtraOutputRollChannel);
        return roll < fractional ? guaranteed + 1d : guaranteed;
    }

    /// <summary>批次缺料直接结束，不在补货或队列轮转后重新消耗。</summary>
    internal static void StopEnhancementBatch(IPlayerResourceContext player, IPlayerActionState action,
        DateTimeOffset at, string reason, ref SimulationEventTail? events)
    {
        events ??= new SimulationEventTail();
        events.Add(new SimulationEvent(at, "action.blocked",
            $"{reason}批量强化已停止，完成 {action.EnhancementCompletedItems}/{EnhancementRules.BatchCount(action.Intent)} 件。",
            action.Intent.ActionId));
        player.RemoveAction(action.Id, incrementVersion: false, endedAtUnixSeconds: at.ToUnixTimeMilliseconds() / 1000d);
    }

    /// <summary>
    /// 强化行动单轮结算（总纲 §20.4.2）：开轮已冻结时长，本轮重新解析当前等级与成本，
    /// 判定后完成材料/护符扣减与 +N 资产变体迁移，达标才计入成品；
    /// 不走静态 inputs/yields——收益/消耗全部由强化规则动态结算。
    /// </summary>
    private static void CompleteEnhancementRepeat(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        AssetWallet? assets,
        DateTimeOffset target,
        ref Dictionary<AssetKey, double>? deltas,
        ref SimulationEventTail? events,
        ref double completedActions,
        ref double completedRepeats)
    {
        var holdings = EnhancementRulesEffectiveBalances(assets, deltas);
        var techniqueLevel = TechniqueCatalog.LevelFor(
            player.Loadout.TechniqueExperiences.TryGetValue(TechniqueCatalog.Enhancement, out var storedExp) ? storedExp : 0,
            gameData?.RealmProgression);
        var atUnix = target.ToUnixTimeMilliseconds() / 1000d;
        var lockedTraits = action.LockedTechniqueTraits
            ?? CombatTraitRules.CaptureTechniqueTraits(player.Progression.TraitIds, player.Progression.UnlockedTraits);
        var spiritStoneMultiplier = CombatTraitRules.EnhancementSpiritStoneMultiplier(lockedTraits);
        var enhancementBonus = EnhancementRules.EffectiveEnhancementSuccessBonus(player.Settings.AutoUseSlots, gameData,
            player.Progression.RealmLevel, player.Loadout.Equipment);
        var batchCount = EnhancementRules.BatchCount(action.Intent);
        var prep = EnhancementRules.Resolve(player.Loadout, action.Intent, holdings, gameData, techniqueLevel,
            out var check, out var reason, action.EnhancementCurrentLevel, enhancementBonus,
            player.Actions, action.Id, spiritStoneMultiplier, player.PlayerId);
        if (prep is null)
        {
            // 轮内材料被消耗或装备被移除时不结算本轮；和开轮准入一样，单件阻塞，批量停止。
            if (check == EnhancementRules.Check.TargetReached)
            {
                action.ProgressSeconds = 0;
                action.LockedTechniqueTraits = null;
                events ??= new SimulationEventTail();
                events.Add(new SimulationEvent(target, "action.completed", definition.Name, definition.Id));
                player.RemoveAction(action.Id, incrementVersion: false, endedAtUnixSeconds: atUnix);
                player.MarkDirty(PlayerSectionKind.ActionQueue);
                return;
            }
            if (batchCount > 1)
            {
                StopEnhancementBatch(player, action, target, reason, ref events);
                return;
            }
            action.ProgressSeconds = 0;
            action.LockedTechniqueTraits = null;
            action.Status = ActionQueueStatus.Blocked;
            player.MarkDirty(PlayerSectionKind.ActionQueue);
            events ??= new SimulationEventTail();
            events.Add(new SimulationEvent(target, "action.blocked", reason, definition.Id));
            return;
        }
        var protectNoDropRate = CombatTraitRules.EnhancementProtectNoDropRate(lockedTraits);
        var doubleUpgradeRate = CombatTraitRules.EnhancementDoubleUpgradeRate(lockedTraits);
        var outcome = EnhancementRules.Roll(action.Id, action.CompletedRepeats, prep, protectNoDropRate, doubleUpgradeRate);
        var resultLevel = EnhancementRules.ResultLevel(prep, outcome);
        var isSuccess = outcome is EnhancementRules.Outcome.Success or EnhancementRules.Outcome.SuccessDouble;
        player.Progression.RecordEnhancementAttempt(action.Id, prep.ItemId.Value, prep.TargetLevel, isSuccess, atUnix);
        action.EnhancementCurrentLevel = resultLevel;
        var fromKey = EnhancementRules.KeyFor(prep.ItemId, prep.CurrentLevel);
        var toKey = EnhancementRules.KeyFor(prep.ItemId, resultLevel);
        // 持续消耗品按本轮实际经过时间扣减（与普通行动一致），经验仍按基础耗时 5+t 结算。
        var consumedSeconds = action.ProgressSeconds > 0 ? action.ProgressSeconds : EnhancementRules.DurationSeconds(prep.TargetLevel);
        action.ProgressSeconds = 0;
        PlayerActionQueueRules.RecordCompletedRound(action);
        completedActions += 1;
        completedRepeats += 1;
        deltas ??= new Dictionary<AssetKey, double>();
        // 材料与保护材料扣减先行，再做装备变体迁移：账本顺序与静态 inputs 扣减一致。
        AddDelta(deltas, new AssetKey(new ItemId(EnhancementRules.SpiritStoneItemId)), -prep.SpiritStoneCost);
        var itemLosses = new Dictionary<ItemId, double>
        {
            [new ItemId(EnhancementRules.SpiritStoneItemId)] = prep.SpiritStoneCost
        };
        // 保护材料恒按无强化基础键扣除：常规扣 1，触发「万机之神的赐福」失败护级总计扣 3。
        if (prep.ProtectionItemId is { } protectionId)
        {
            var protectionCost = outcome == EnhancementRules.Outcome.FailProtectedNoDrop ? 3d : 1d;
            AddDelta(deltas, new AssetKey(protectionId), -protectionCost);
            itemLosses[protectionId] = protectionCost;
        }
        AddDelta(deltas, fromKey, -1d);
        AddDelta(deltas, toKey, 1d);
        // 强化技艺经验与六维·神识按目标装备自身显式 level 基准与当次实际基础耗时（5+t）入账（总纲 §20.1.2 / §20.1.4）；
        // 技艺经验吃全局 2×、温故知新并伴生等额底蕴，神识经验维持原 1× 定额不变。
        var itemLevel = gameData is null ? 1 : CraftingRecipeRules.ResolveItemLevel(prep.ItemId.Value, gameData);
        var duration = EnhancementRules.DurationSeconds(prep.TargetLevel);
        var enhancementExp = TechniqueCatalog.ComputeTechniqueExperience(gameData, itemLevel, duration);
        var enhancementExpBonus = CombatTraitRules.ResolveTechniqueExpBonusRatio(lockedTraits, TechniqueCatalog.Enhancement);
        if (enhancementExpBonus > 0)
            enhancementExp = Math.Max(1d, Math.Round(enhancementExp * (1.0 + enhancementExpBonus), MidpointRounding.AwayFromZero));
        GrantTechniqueExperience(player, action.Id, TechniqueCatalog.Enhancement,
            enhancementExp, gameData, atUnix, ref deltas);
        if (gameData?.RealmProgression is { } progression)
            GrantRootExperience(player, CoreAspectKind.Consciousness,
                Math.Round(progression.BaseExperienceForLevel(itemLevel) * (duration / 10.0)),
                gameData, action.Id, atUnix);
        player.RecordStats(action.Id, atUnix, new PlayerStatsDelta
        {
            Cycles = 1,
            ItemLosses = itemLosses
        });
        player.Progression.CompletedActions += 1;
        player.MarkDirty(PlayerSectionKind.Progression);
        player.MarkDirty(PlayerSectionKind.ActionQueue);
        CompleteSustainedAutoUse(player, definition, consumedSeconds, gameData, target, ref events);
        events ??= new SimulationEventTail();
        var targetMarkup = FormatItemMarkup(prep.ItemId.Value, ResolveItemDisplayName(gameData, prep.ItemId.Value));
        var enhancementEventText = outcome switch
        {
            EnhancementRules.Outcome.SuccessDouble => $"万机赐福！强化大成功：{targetMarkup} 跃升至 +{resultLevel}。",
            EnhancementRules.Outcome.Success => $"强化成功：{targetMarkup} 提升至 +{resultLevel}。",
            EnhancementRules.Outcome.FailProtectedNoDrop => $"万机赐福！强化失败，消耗 3 份保护材料保住 {targetMarkup} +{resultLevel} 未掉级。",
            _ => $"强化失败：{targetMarkup} 回落至 +{resultLevel}。"
        };
        var reached = resultLevel >= EnhancementRules.TargetLevel(action.Intent);
        if (reached)
        {
            action.EnhancementCompletedItems++;
            if (batchCount > 1)
                enhancementEventText += $"已完成 {action.EnhancementCompletedItems}/{batchCount} 件。";
        }
        events.Add(new SimulationEvent(target,
            isSuccess ? "enhance.succeeded" : "enhance.failed",
            enhancementEventText,
            definition.Id));
        action.LockedTechniqueTraits = null;
        if (action.EnhancementCompletedItems >= batchCount)
        {
            events.Add(new SimulationEvent(target, "action.completed", definition.Name, definition.Id));
            player.RemoveAction(action.Id, incrementVersion: false, endedAtUnixSeconds: atUnix);
            return;
        }
        if (batchCount > 1 && action.RemainingRepeats == 0)
        {
            StopEnhancementBatch(player, action, target, "强化次数已用完。", ref events);
            return;
        }
        // 只解除本件锁定，下一轮从原始等级重新准入。保留整批的次数、随机序号和行动账本。
        if (reached) action.EnhancementCurrentLevel = null;
        player.FinishActionRound(action.Id, definition.ExecutionKind != ActionExecutionKind.Travel, atUnix);
    }

    /// <summary>校验秘法行动（化灵/分解/残卷推演）的目标物品合法性、装备穿戴/强化锁定占用与库存余量。</summary>
    internal static bool CheckSecretArtInputs(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        AssetWallet? assets,
        IReadOnlyDictionary<AssetKey, double>? deltas,
        out (AssetKey Asset, int InitialLevel, ItemId TomeId) target,
        out string reason,
        PlayerLoadoutState? candidateLoadout = null)
    {
        return CheckSecretArtInputsFromBalances(
            player,
            action,
            definition,
            gameData,
            EnhancementRulesEffectiveBalances(assets, deltas),
            out target,
            out reason,
            candidateLoadout);
    }

    /// <summary>直接基于只读资产余额字典校验秘法行动目标与库存余量（零临时钱包/字典克隆分配）。</summary>
    internal static bool CheckSecretArtInputsFromBalances(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        IReadOnlyDictionary<AssetKey, double> holdings,
        out (AssetKey Asset, int InitialLevel, ItemId TomeId) target,
        out string reason,
        PlayerLoadoutState? candidateLoadout = null)
    {
        target = default;
        if (!TryResolveSecretArtTarget(action, definition, gameData,
                out var targetItemId, out var initialLevel, out var targetKey, out reason))
            return false;
        var tomeId = default(ItemId);
        if (definition.Id.Value == SecretArtRules.ConvertActionId
            && !SecretArtRules.TryResolveFragmentTome(gameData, targetItemId, out tomeId))
        {
            reason = "转化目标必须是有对应秘籍的功法残卷。";
            return false;
        }
        target = (targetKey, initialLevel, tomeId);

        if (definition.Id.Value == SecretArtRules.LiquefyActionId)
        {
            if (gameData is null) return true;
            var unitPrice = SecretArtRules.ResolveRecycleUnitPrice(gameData, targetItemId, initialLevel);
            if (unitPrice <= 0)
            {
                reason = "该物品无法化灵。";
                return false;
            }
            var held = holdings.GetValueOrDefault(targetKey);
            var occupiedCount = EnhancementRules.CountOccupied(candidateLoadout ?? player.Loadout, player.Actions, targetItemId, initialLevel, action.Id, player.PlayerId);
            if (held - occupiedCount < 1)
            {
                reason = held >= 1 && occupiedCount > 0
                    ? "目标装备已穿戴或正处于强化锁定中，行动受阻。"
                    : "化灵材料不足，行动受阻。";
                return false;
            }
            return true;
        }

        if (definition.Id.Value == SecretArtRules.DisassembleActionId)
        {
            if (gameData is null) return true;
            var returns = SecretArtRules.ComputeDisassemblyReturns(gameData, targetItemId);
            if (returns is null || returns.Count == 0)
            {
                reason = EnhancementRules.CanEnhance(gameData, targetItemId)
                    ? "该装备无可分解原料。"
                    : "该物品无法分解。";
                return false;
            }
            var held = holdings.GetValueOrDefault(targetKey);
            var occupiedCount = EnhancementRules.CountOccupied(candidateLoadout ?? player.Loadout, player.Actions, targetItemId, initialLevel, action.Id, player.PlayerId);
            if (held - occupiedCount < 1)
            {
                reason = held >= 1 && occupiedCount > 0
                    ? "目标装备已穿戴或正处于强化锁定中，行动受阻。"
                    : "可分解物品不足，行动受阻。";
                return false;
            }
            return true;
        }

        if (definition.Id.Value == SecretArtRules.ConvertActionId)
        {
            var held = holdings.GetValueOrDefault(targetKey);
            if (held < 1)
            {
                reason = "功法残卷不足，行动受阻。";
                return false;
            }
            return true;
        }

        return true;
    }

    /// <summary>直接基于只读资产余额字典校验配方静态 inputs 是否满足（零临时钱包分配）。</summary>
    internal static bool HasAvailableRecipeInputsFromBalances(
        IPlayerResourceContext player,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        IReadOnlyDictionary<AssetKey, double> assetBalances,
        out string blockedReason,
        PlayerLoadoutState? loadoutOverride = null)
    {
        blockedReason = "材料不足，行动受阻。";
        var effectiveLoadout = loadoutOverride ?? player.Loadout;
        foreach (var input in definition.Inputs)
        {
            var effectiveHeld = gameData is null
                ? double.PositiveInfinity
                : assetBalances.GetValueOrDefault(new AssetKey(input.Key));
            var occupied = EnhancementRules.CountOccupied(effectiveLoadout, player.Actions, input.Key.Value, 0, playerId: player.PlayerId);
            if (effectiveHeld - occupied < input.Value)
            {
                if (effectiveHeld >= input.Value && occupied > 0)
                    blockedReason = "所需装备已穿戴或正处于强化锁定中，行动受阻。";
                return false;
            }
        }
        return true;
    }

    private static bool TryResolveSecretArtTarget(
        IPlayerActionState action,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        out string targetItemId,
        out int initialLevel,
        out AssetKey targetKey,
        out string reason)
    {
        reason = string.Empty;
        targetItemId = action.Intent.TargetItemId ?? string.Empty;
        initialLevel = 0;
        targetKey = default;
        if (string.IsNullOrWhiteSpace(targetItemId))
        {
            reason = "秘法行动目标物品无效。";
            return false;
        }

        if (action.Intent.Parameters is { } parameters
            && parameters.TryGetValue(EnhancementRules.InitialLevelParameter, out var initialParam))
        {
            if (!double.IsFinite(initialParam) || initialParam != Math.Floor(initialParam)
                || initialParam < 0 || initialParam > EnhancementRules.MaxLevel)
            {
                reason = "秘法目标强化等级无效。";
                return false;
            }
            initialLevel = (int)initialParam;
        }

        // 仅装备与法宝允许携带 +N 强化变体，普通材料和残卷不能指定正等级。
        var isEquipment = gameData is not null && EnhancementRules.CanEnhance(gameData, targetItemId);
        if (initialLevel > 0 && ((gameData is not null && !isEquipment) || definition.Id.Value == SecretArtRules.ConvertActionId))
        {
            reason = "只有装备或法宝可指定强化等级。";
            return false;
        }

        targetKey = new AssetKey(new ItemId(targetItemId), EnhancementRules.VariantForLevel(initialLevel));
        return true;
    }

    /// <summary>
    /// 校验配方静态 inputs 是否满足（对装备/工具自动扣除已穿戴与强化队列锁定件数，防止穿在身上的装备或工具被当材料烧掉）。
    /// </summary>
    internal static bool HasAvailableRecipeInputs(
        IPlayerResourceContext player,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        AssetWallet? assets,
        IReadOnlyDictionary<AssetKey, double>? deltas,
        out string blockedReason,
        PlayerLoadoutState? loadoutOverride = null)
    {
        blockedReason = "材料不足，行动受阻。";
        // 元神不能强化或自行换装。开轮与结算都按本体此刻的穿戴、强化队列扣除占用，不复制开窗快照。
        if (player is EcsPlayerActionContext { World.IsYuanshen: true } unit)
            player = unit.WalletPeer!.Player;
        var effectiveLoadout = loadoutOverride ?? player.Loadout;
        foreach (var input in definition.Inputs)
        {
            var effectiveHeld = (assets?.Get(new AssetKey(input.Key)) ?? (gameData is null ? double.PositiveInfinity : 0))
                + (deltas?.GetValueOrDefault(new AssetKey(input.Key)) ?? 0);
            var occupied = EnhancementRules.CountOccupied(effectiveLoadout, player.Actions, input.Key.Value, 0, playerId: player.PlayerId);
            if (effectiveHeld - occupied < input.Value)
            {
                if (effectiveHeld >= input.Value && occupied > 0)
                    blockedReason = "所需装备已穿戴或正处于强化锁定中，行动受阻。";
                return false;
            }
        }
        return true;
    }

    private static string ResolveItemDisplayName(GameDataCatalog? gameData, string itemId)
    {
        if (gameData is not null)
        {
            if (gameData.Items.TryGetValue(new ItemId(itemId), out var itemDef))
                return itemDef.Name;
            if (gameData.RawEquipments.TryGetValue(itemId, out var equip)
                && equip.TryGetProperty("name", out var nameProp)
                && nameProp.ValueKind == JsonValueKind.String
                && nameProp.GetString() is { Length: > 0 } equipName)
                return equipName;
        }
        return itemId;
    }

    private static string FormatItemMarkup(string itemId, string displayName, double? amount = null)
    {
        // 使用 StringBuilder 拼接日志富文本标记，避免在 C# 内插字符串中遗漏四重花括号触发转义门禁告警。
        var sb = new System.Text.StringBuilder("{{item:")
            .Append(itemId)
            .Append('|')
            .Append(displayName);
        if (amount.HasValue)
            sb.Append('|').AppendFormat(System.Globalization.CultureInfo.InvariantCulture, "{0:0.######}", amount.Value);
        return sb.Append("}}").ToString();
    }

    private static string FormatItemListMarkup(IReadOnlyDictionary<ItemId, double> items, GameDataCatalog? gameData)
    {
        var entries = new KeyValuePair<ItemId, double>[items.Count];
        var idx = 0;
        foreach (var pair in items) entries[idx++] = pair;
        if (entries.Length > 1)
            Array.Sort(entries, static (a, b) => string.CompareOrdinal(a.Key.Value, b.Key.Value));

        var sb = new System.Text.StringBuilder();
        for (var i = 0; i < entries.Length; i++)
        {
            if (i > 0) sb.Append('、');
            var (itemId, count) = entries[i];
            sb.Append(FormatItemMarkup(itemId.Value, ResolveItemDisplayName(gameData, itemId.Value), count));
        }
        return sb.ToString();
    }

    /// <summary>秘法行动单轮结算：复核目标可用性并按化灵、分解或残卷推演规则扣除物品、发放产物与技艺/神识经验。</summary>
    private static void CompleteSecretArtRepeat(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        AssetWallet? assets,
        DateTimeOffset target,
        ref Dictionary<AssetKey, double>? deltas,
        ref SimulationEventTail? events,
        ref double completedActions,
        ref double completedRepeats)
    {
        if (!CheckSecretArtInputs(player, action, definition, gameData, assets, deltas, out var resolved, out var reason))
        {
            action.ProgressSeconds = 0;
            action.LockedTechniqueTraits = null;
            action.Status = ActionQueueStatus.Blocked;
            player.MarkDirty(PlayerSectionKind.ActionQueue);
            events ??= new SimulationEventTail();
            events.Add(new SimulationEvent(target, "action.blocked", reason, definition.Id));
            return;
        }

        var (targetKey, initialLevel, tomeId) = resolved;
        var targetItemId = targetKey.ItemId.Value;
        var atUnix = target.ToUnixTimeMilliseconds() / 1000d;
        // 化灵与分解均按目标物品配表显式 level 取动态基础耗时（5 + 0.3×(等级−1)），其余秘法沿用配表静态时长。
        var baseDurationSeconds = gameData is not null && definition.Id.Value == SecretArtRules.LiquefyActionId
            ? SecretArtRules.LiquefyDurationSeconds(CraftingRecipeRules.ResolveItemLevel(targetItemId, gameData))
            : gameData is not null && definition.Id.Value == SecretArtRules.DisassembleActionId
                ? SecretArtRules.DisassembleDurationSeconds(CraftingRecipeRules.ResolveItemLevel(targetItemId, gameData))
                : definition.DurationSeconds;
        // 持续消耗品按本轮实际经过时间扣减（与普通/强化行动一致），经验仍按基础耗时结算。
        var consumedSeconds = action.ProgressSeconds > 0 ? action.ProgressSeconds : baseDurationSeconds;
        action.ProgressSeconds = 0;
        PlayerActionQueueRules.RecordCompletedRound(action);
        completedActions += 1;
        completedRepeats += 1;
        deltas ??= new Dictionary<AssetKey, double>();

        var itemLosses = new Dictionary<ItemId, double>();
        Dictionary<ItemId, double>? itemGains = null;
        var targetItemObjId = new ItemId(targetItemId);
        var spiritStoneObjId = new ItemId(EnhancementRules.SpiritStoneItemId);

        AddDelta(deltas, targetKey, -1d);
        itemLosses[targetItemObjId] = 1d;

        var targetName = ResolveItemDisplayName(gameData, targetItemId);
        var targetMarkup = FormatItemMarkup(targetItemId, targetName);
        var targetDisplay = initialLevel > 0 ? $"{targetMarkup} +{initialLevel}" : targetMarkup;
        var spiritName = ResolveItemDisplayName(gameData, EnhancementRules.SpiritStoneItemId);

        var eventDesc = string.Empty;
        if (definition.Id.Value == SecretArtRules.LiquefyActionId && gameData is not null)
        {
            // 化灵成功率按秘法技艺等级与物品等级差折算（每低 1 级 −5%，下限 20%）；
            // 判定失败物品照常焚毁不产出灵石，技艺/神识经验仍按当次耗时入账。
            var itemLevel = CraftingRecipeRules.ResolveItemLevel(targetItemId, gameData);
            var techniqueLevel = TechniqueCatalog.LevelFor(
                player.Loadout.TechniqueExperiences.TryGetValue(TechniqueCatalog.Enhancement, out var storedExp) ? storedExp : 0,
                gameData.RealmProgression);
            var successChance = SecretArtRules.LiquefySuccessChance(techniqueLevel, itemLevel);
            if (SecretArtRules.LiquefySucceeds(action.Id, action.CompletedRepeats, successChance))
            {
                var unitPrice = SecretArtRules.ResolveRecycleUnitPrice(gameData, targetItemId, initialLevel);
                var spiritGain = unitPrice * SecretArtRules.LiquefactionMultiplier;
                AddDelta(deltas, new AssetKey(spiritStoneObjId), spiritGain);
                if (spiritGain > 0)
                    (itemGains ??= [])[spiritStoneObjId] = itemGains.GetValueOrDefault(spiritStoneObjId) + spiritGain;
                var spiritMarkup = FormatItemMarkup(EnhancementRules.SpiritStoneItemId, spiritName, spiritGain);
                eventDesc = $"化灵成功：消耗 1 件 {targetDisplay}，获得 {spiritMarkup}。";
            }
            else
            {
                eventDesc = $"化灵失败：{targetDisplay} 在秘法真火中焚毁，未凝出灵石。";
            }
        }
        else if (definition.Id.Value == SecretArtRules.DisassembleActionId && gameData is not null)
        {
            // 书卷独立使用固定成功率，其余分解按秘法与物品等级差折算。
            // 判定失败物品照常扣除并损毁不产出材料，技艺/神识经验仍按当次实际基础耗时入账。
            var itemLevel = CraftingRecipeRules.ResolveItemLevel(targetItemId, gameData);
            var techniqueLevel = TechniqueCatalog.LevelFor(
                player.Loadout.TechniqueExperiences.TryGetValue(TechniqueCatalog.Enhancement, out var storedExp) ? storedExp : 0,
                gameData.RealmProgression);
            var successChance = SecretArtRules.ManualDisassembly(targetItemId)?.Chance
                ?? SecretArtRules.DisassembleSuccessChance(techniqueLevel, itemLevel);
            if (SecretArtRules.DisassembleSucceeds(action.Id, action.CompletedRepeats, successChance))
            {
                var returns = SecretArtRules.ComputeDisassemblyReturns(gameData, targetItemId);
                if (returns is { Count: > 0 })
                {
                    foreach (var (matId, matCount) in returns)
                    {
                        AddDelta(deltas, new AssetKey(matId), matCount);
                        if (matCount > 0)
                            (itemGains ??= [])[matId] = itemGains.GetValueOrDefault(matId) + matCount;
                    }
                    eventDesc = $"分解成功：分解 1 件 {targetDisplay}，获得 {FormatItemListMarkup(returns, gameData)}。";
                }
                else
                {
                    eventDesc = $"分解成功：分解 1 件 {targetDisplay}。";
                }
            }
            else
            {
                eventDesc = $"分解失败：{targetDisplay} 在秘法逆转中碎裂损毁，未拆出材料。";
            }
        }
        else if (definition.Id.Value == SecretArtRules.ConvertActionId)
        {
            // 种子固定使用 InvariantCulture 与毫秒整数时间戳，确保主服与冷补算节点跨区域逐位一致。
            var seedText = FormattableString.Invariant(
                $"{action.Id:D}:{action.CompletedRepeats}:{target.ToUnixTimeMilliseconds()}");
            var seedBytes = System.Text.Encoding.UTF8.GetBytes(seedText);
            var hash = System.Security.Cryptography.SHA256.HashData(seedBytes);
            var roll = (BitConverter.ToUInt32(hash, 0) % 10000) / 10000.0;
            var producesTome = SecretArtRules.FragmentProducesTome(roll);
            if (producesTome)
            {
                AddDelta(deltas, new AssetKey(tomeId), 1d);
                (itemGains ??= [])[tomeId] = itemGains.GetValueOrDefault(tomeId) + 1d;
                var tomeMarkup = FormatItemMarkup(tomeId.Value, ResolveItemDisplayName(gameData, tomeId.Value), 1d);
                eventDesc = $"残卷推演机缘顿悟！消耗 1 份 {targetMarkup}，获得完整功法秘籍 {tomeMarkup}。";
            }
            else
            {
                var reward = gameData is not null
                    ? SecretArtRules.ResolveFragmentFailureReward(gameData, targetItemId)
                    : 0d;
                if (reward > 0)
                {
                    AddDelta(deltas, new AssetKey(spiritStoneObjId), reward);
                    (itemGains ??= [])[spiritStoneObjId] = itemGains.GetValueOrDefault(spiritStoneObjId) + reward;
                    var spiritMarkup = FormatItemMarkup(EnhancementRules.SpiritStoneItemId, spiritName, reward);
                    eventDesc = $"残卷推演未能参透，{targetMarkup} 化为 {spiritMarkup} 感悟。";
                }
                else
                {
                    eventDesc = $"残卷推演未能参透，{targetMarkup} 耗散殆尽。";
                }
            }
        }

        var lockedTraits = action.LockedTechniqueTraits
            ?? CombatTraitRules.CaptureTechniqueTraits(player.Progression.TraitIds, player.Progression.UnlockedTraits);
        var (techExp, consciousnessExp) = SecretArtRules.ComputeYieldExperience(gameData, targetItemId, baseDurationSeconds);
        var secretExpBonus = CombatTraitRules.ResolveTechniqueExpBonusRatio(lockedTraits, TechniqueCatalog.Enhancement);
        if (secretExpBonus > 0)
            techExp = Math.Max(1d, Math.Round(techExp * (1.0 + secretExpBonus), MidpointRounding.AwayFromZero));
        GrantTechniqueExperience(player, action.Id, TechniqueCatalog.Enhancement, techExp, gameData, atUnix, ref deltas);
        if (gameData?.RealmProgression is not null)
            GrantRootExperience(player, CoreAspectKind.Consciousness, consciousnessExp, gameData, action.Id, atUnix);

        player.RecordStats(action.Id, atUnix, new PlayerStatsDelta
        {
            Cycles = 1,
            ItemGains = itemGains,
            ItemLosses = itemLosses
        });
        player.Progression.CompletedActions += 1;
        player.MarkDirty(PlayerSectionKind.Progression);
        player.MarkDirty(PlayerSectionKind.ActionQueue);
        CompleteSustainedAutoUse(player, definition, consumedSeconds, gameData, target, ref events);

        events ??= new SimulationEventTail();
        events.Add(new SimulationEvent(target, "secret_art.completed", eventDesc, definition.Id));
        action.LockedTechniqueTraits = null;

        player.FinishActionRound(action.Id, definition.ExecutionKind != ActionExecutionKind.Travel, atUnix);
    }
}
