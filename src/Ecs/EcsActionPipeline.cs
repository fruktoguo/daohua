using DaoHua.Ecs.Components;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Systems;
using Domain.Common;
using Domain.Combat;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>
/// 请求期行动执行工作组件：挂载在玩家实体上的单请求生命周期组件，
/// 保存窗口游标、资源钱包、变更批次与战斗实体句柄；行动 System 直接读写其字段。
/// 构造/装配经 <see cref="EcsActionSession"/>，请求末 <see cref="Commit"/> 后自动摘除工作态。
/// </summary>
public sealed class EcsActionExecutionComponent : YuoComponent
{
    // —— 基础设施引用（Attach 时装配，请求期内不变） ——
    // 玩家实体引用直接使用 YuoComponent.Entity 基类属性（组件所属实体）。
    internal PlayerActionQueueComponent Queue = null!;
    internal GameDataCatalog Catalog = null!;
    internal EcsPlayerActionContext Player = null!;
    internal AssetWallet ExternalWallet = null!;
    internal AssetWallet WorkingWallet = null!;
    internal bool SharesWallet;

    // 同一时刻第二条队列必须看见前一轮的实耗，而不是等到五秒回复窗口关闭。
    internal void PublishSharedAssets()
    {
        if (!SharesWallet || Core.Deltas is not { Count: > 0 }) return;
        foreach (var delta in Core.ToAssetDeltas(Player.PlayerId))
        {
            WorkingWallet.Apply(delta);
            Request.AddAsset(delta);
        }
        Core.Deltas = null;
    }
    internal ActionMutationBatch Request = null!;
    internal SimulationEngine.StateVersionCommitSession Versions = null!;
    internal ActionMutationBatch Core = null!;
    /// <summary>斗法推进选项：仅在线主服装配非 null；离线补算与冷挂机为 null，匹配等待会确定性回退。</summary>
    internal DuelAdvanceOptions? DuelAdvance;

    // —— 推进游标与窗口 ——
    internal DateTimeOffset From;
    internal DateTimeOffset Cursor;
    /// <summary>本请求的收益封顶边界：min(请求起点 + 48h 保险丝, 离线锚点 + 48h)；锚点缺失时只有保险丝。</summary>
    internal DateTimeOffset IncomeCapBoundary;
    internal DateTimeOffset WindowStart;
    internal DateTimeOffset WindowEnd;
    internal DateTimeOffset FrameTarget;
    internal DateTimeOffset ComputeTarget;
    internal double WindowStepSeconds;
    internal double RemainingSeconds;
    internal double WindowElapsedSeconds;
    internal int Transitions;
    internal bool WindowOpen;
    internal bool Waiting;
    internal bool Changed;
    internal bool Committed;
    internal bool Detached;
    /// <summary>请求挂载瞬间的分段脏流水号总和：用于 Commit 兜底校验本请求是否实际标脏了任意持久化分段。</summary>
    internal long InitialDirtyMarkSum;
    /// <summary>当前自然资源窗口开窗瞬间的分段脏流水号总和：用于窗口收尾判定零转移窗口是否发生实际状态变更。</summary>
    internal long WindowDirtyMarkFloor;
    /// <summary>当前自然资源窗口开窗准备阶段是否已产生可见状态变更。</summary>
    internal bool WindowPlanChanged;
    /// <summary>当前窗口起点定格的非交战回复类持续消耗品加成（确保恰在 5 秒边界耗尽时同刻仍生效）。</summary>
    internal SustainedRegenBonus WindowSearchSustainedRegen;

    // —— 同步队首准入：只在 Tag 派发期间承载当前尝试和消费结果 ——
    internal (QueuedAction Action, ActionDefinition Definition)? AdmissionRequest;
    internal bool? AdmissionResult;

    // —— 行动阶段同步工作槽：仅派发期间借用负载，不进入快照 ——
    internal ActionPhaseInbox<IPrepareTimedAction, ActionRoundPhase, double> TimedPreparationWork;
    internal ActionPhaseInbox<IAdvanceTimedAction, TimedProgressPhase, bool> TimedProgressWork;
    internal ActionPhaseInbox<IApplyTimedActionYield, TimedYieldPhase, bool> TimedYieldWork;
    internal ActionPhaseInbox<ICompleteTimedActionRound, ActionRoundPhase, bool> TimedCompletionWork;
    internal ActionPhaseInbox<IPrepareTravelAction, ActionRoundPhase, bool> TravelPreparationWork;
    internal ActionPhaseInbox<IAdvanceTravelAction, ActionRoundPhase, bool> TravelProgressWork;
    internal ActionPhaseInbox<IArriveTravelAction, TravelArrivalPhase, bool> TravelArrivalWork;
    internal ActionPhaseInbox<IConsumeDuelPlaybackItem, DuelPlaybackItemUse, bool> DuelPlaybackItemWork;
    internal ActionPhaseInbox<IFinishDuelPlayback, DuelPlaybackEnd, bool> DuelPlaybackEndWork;
    internal ActionPhaseInbox<IApplyCombatSustainedItems, CombatSustainedItemInput, CombatSustainedItemChanges> CombatSustainedItemWork;
    internal ActionPhaseInbox<IReconcilePlayerDurableBuffs, bool, bool> DurableBuffWork;

    // —— 本轮准备态 ——
    internal QueuedAction? PreparedAction;
    internal ActionDefinition? Definition;
    internal double Duration;
    internal double Multiplier;
    internal bool RoundDue;

    // —— 战斗段句柄与事件收集 ——
    internal CombatEncounterComponent? Battle;
    internal double BattleFrom;
    internal double BattleSustainedDrainedUntil;
    internal double BattleTarget;
    internal bool CombatStepDue;
    internal readonly List<CombatEvent> BattleEvents = [];
    internal readonly List<double> BattleDeaths = [];
    internal readonly List<double> BattleRespawns = [];
    internal readonly List<(int MemberIndex, double AtSeconds)> BattleAllyDeaths = [];
    internal readonly List<(int MemberIndex, double AtSeconds)> BattleAllyRespawns = [];

    internal int BulkStepCount { get; set; }
    /// <summary>调用方请求的原始目标时刻（未封顶）；实际推进以 ComputeTarget 为界。</summary>
    public DateTimeOffset Target { get; internal set; }

    /// <summary>
    /// 装配请求工作区：复用组件壳，快照外部钱包为工作钱包并重置全部推进游标与准备态。
    /// 上一请求尚未提交（Committed=false）时抛异常，防止管线重入破坏单写者语义。
    /// </summary>
    /// <param name="entity">玩家实体。</param>
    /// <param name="catalog">本请求使用的配表目录。</param>
    /// <param name="target">请求目标时刻；不得早于玩家上次推进时刻。</param>
    /// <param name="duelAdvance">斗法推进选项；null 表示无撮合环境。</param>
    /// <param name="allowOfflineDuelMatching">调用方同批处理斗法撮合；单人装载补算不设置。</param>
    public static EcsActionExecutionComponent Attach(
        YuoEntity entity, GameDataCatalog catalog, DateTimeOffset target,
        DuelAdvanceOptions? duelAdvance = null, bool allowOfflineDuelMatching = false)
    {
        var component = entity.GetOrAddComponent<EcsActionExecutionComponent>();
        if (component.Queue is not null && !component.Committed)
            throw new InvalidOperationException("行动请求尚未结束。");
        var queue = entity.GetComponent<PlayerActionQueueComponent>()!;
        var player = new EcsPlayerActionContext(entity);
        var from = player.LastSimulatedAt;
        if (target < from) throw new DomainException(DomainErrorCode.InvalidArgument, "行动目标时间不能倒退。");
        var external = new AssetWallet(player.PlayerId);
        external.Restore(entity.GetComponent<PlayerInventoryComponent>()!.Items.Select(
            pair => new AssetBalance(player.PlayerId, pair.Key, pair.Value, 0)));
        var working = new AssetWallet(player.PlayerId);
        // 双钱包语义：外部钱包承载已提交真值，工作钱包承接本请求全部变更；
        // Commit 时才把合并流水一次性应用回外部钱包，事务失败可直接丢弃工作钱包。
        working.Restore(external.Balances);
        component.Queue = queue;
        component.Catalog = catalog;
        component.Player = player;
        component.ExternalWallet = external;
        component.WorkingWallet = working;
        component.SharesWallet = false;
        component.Request = new();
        component.Versions = new();
        component.Core = new();
        component.From = component.Cursor = from;
        // 离线收益封顶（§14.2 / 总纲 §33）：无月卡 48h，月卡有效期内离线 72h；
        // 边界 = min(请求起点 + limit 保险丝, 离线锚点 + limit)。
        // 保险丝既限收益也防单请求事件量与转换预算失控（MaxTransitionsPerAdvance）；
        // 无锚点时只受保险丝约束，锚点存在时封顶以真实断线时刻起算。
        var offlineLimit = PlayerLifecycleRules.ResolveOfflineIdleLimit(player.OfflineSinceAt, from, player.MonthlyCardExpiresAt);
        var fuse = from.Add(offlineLimit);
        component.IncomeCapBoundary = player.OfflineSinceAt is { } anchor
            && anchor.Add(offlineLimit) < fuse
                ? anchor.Add(offlineLimit) : fuse;
        // 连接状态不是撮合能力：只有同批收口的实时推进才允许离线玩家等待对手，历史补算不能停在 DuelPending。
        var canMatch = player.Presence == PresenceState.Online
            || (allowOfflineDuelMatching && player.Presence == PresenceState.Offline && target < component.IncomeCapBoundary);
        component.DuelAdvance = canMatch ? duelAdvance : null;
        component.ComputeTarget = target < component.IncomeCapBoundary ? target : component.IncomeCapBoundary;
        // 起点已越过收益边界：本请求不产生收益窗口，但仍执行到时钟推进（时间只前进不后退）。
        if (component.ComputeTarget < from) component.ComputeTarget = from;
        component.Target = target;
        component.WindowStart = component.WindowEnd = component.FrameTarget = from;
        component.WindowStepSeconds = component.RemainingSeconds = component.WindowElapsedSeconds = 0;
        component.Transitions = 0;
        component.WindowOpen = component.Waiting = component.Changed = component.Committed = component.Detached = false;
        component.PreparedAction = null;
        component.Definition = null;
        component.Duration = component.Multiplier = 0;
        component.RoundDue = false;
        component.Battle = null;
        component.BattleFrom = component.BattleSustainedDrainedUntil = component.BattleTarget = 0;
        component.CombatStepDue = false;
        component.BattleEvents.Clear();
        component.BattleDeaths.Clear();
        component.BattleRespawns.Clear();
        component.BattleAllyDeaths.Clear();
        component.BattleAllyRespawns.Clear();
        component.BulkStepCount = 0;
        component.InitialDirtyMarkSum = EcsActionSession.SumDirtyMarks(
            entity.GetComponent<PlayerIdentityComponent>()!.DirtyMarks);
        component.WindowDirtyMarkFloor = component.InitialDirtyMarkSum;
        component.WindowPlanChanged = false;
        return component;
    }

    /// <summary>请求完成后的工作态摘除：实体保留组件壳但字段复位，下一请求 Attach 复用。</summary>
    public void Detach()
    {
        Detached = true;
        Queue = null!;
        Catalog = null!;
        Player = null!;
        ExternalWallet = null!;
        WorkingWallet = null!;
        Request = null!;
        Versions = null!;
        Core = null!;
        PreparedAction = null;
        Definition = null;
        Battle = null;
    }
}

/// <summary>
/// 行动执行会话：横跨准备/推进/收尾多个 System 阶段的共享服务与不变量。
/// 每个 Update System 的 Run 体消费工作组件字段完成本阶段规则；
/// 本类只承载跨阶段设施（边界求值、批量推进、战斗实体挂接、提交）。
/// </summary>
public static class EcsActionSession
{
    /// <summary>当前推进游标：本 tick 已实际到达的时刻。</summary>
    public static DateTimeOffset Current(EcsActionExecutionComponent e) => e.Cursor;
    /// <summary>游标到达目标且无未收口窗口时请求完成。</summary>
    public static bool IsComplete(EcsActionExecutionComponent e) => e.Cursor >= e.Target && !e.WindowOpen;
    /// <summary>需要先跑准备 tick（Clock+Queue）：请求未完成且窗口未开，或已开窗但本轮尚未备好。</summary>
    public static bool NeedsPreparation(EcsActionExecutionComponent e)
        => !IsComplete(e) && (!e.WindowOpen || (!e.Waiting && e.PreparedAction is null));
    /// <summary>本轮是否已有已准备行动。</summary>
    public static bool HasPreparedAction(EcsActionExecutionComponent e) => e.PreparedAction is not null;
    /// <summary>已准备行动的行动类型；未准备返回 null。</summary>
    public static ActionKind? PreparedKind(EcsActionExecutionComponent e) => e.Definition?.Kind;
    /// <summary>已准备行动的执行方式（Timed/CombatEncounter/Travel）；未准备返回 null。</summary>
    public static ActionExecutionKind? PreparedExecutionKind(EcsActionExecutionComponent e) => e.Definition?.ExecutionKind;

    /// <summary>不变量违例时的现场证据：窗口/等待/剩余预算/队首行动/战斗边界，供快速失败诊断。</summary>
    public static string DiagnosticState(EcsActionExecutionComponent e)
        => $"window={e.WindowOpen},waiting={e.Waiting},remaining={e.RemainingSeconds:0.######}," +
           $"windowEnd={e.WindowEnd:o},step={e.WindowStepSeconds:0.######},action={e.PreparedAction?.Id.ToString() ?? "-"}," +
           $"queued={e.Player.Actions.Count},kind={e.Definition?.ExecutionKind.ToString() ?? "-"}," +
           $"pk={e.Definition?.Kind.ToString() ?? "-"},battle={e.Battle is not null}," +
           $"battleOutcome={e.Battle?.State.Outcome.ToString() ?? "-"},battleElapsed={e.Battle?.State.ElapsedSeconds:0.###}," +
           $"battleTarget={e.BattleTarget:0.###},due={e.CombatStepDue},roundDue={e.RoundDue}," +
           $"frame={e.FrameTarget:o},phase={e.PreparedAction?.Expedition?.Phase.ToString() ?? "-"}," +
           $"actStatus={e.PreparedAction?.Status.ToString() ?? "-"}";

    /// <summary>
    /// 离线批处理资格判定：只有不包含战斗实体的计时行动才允许合并自然资源窗口；
    /// 战斗、旅行和跨类型行动仍由完整 ECS System 顺序推进，避免改变随机数和边界语义。
    /// </summary>
    public static bool CanBulkAdvance(EcsActionExecutionComponent e)
    {
        if (e.Battle is not null || e.PreparedAction?.Expedition is { Phase: CombatExpeditionPhase.Combat })
            return false;
        if (e.Player.Actions.Count == 0) return true;
        var head = e.Player.Actions[0];
        if (head.Participation is not null || !e.Catalog.Actions.TryGet(head.Intent.ActionId, out var definition))
            return false;
        return definition.ExecutionKind == ActionExecutionKind.Timed
            && definition.Kind is ActionKind.Exploration or ActionKind.Alchemy;
    }

    /// <summary>
    /// 在保持系统固定顺序的前提下合并无战斗自然窗口。
    /// 返回 false 表示队列已经切换到需要完整 ECS 战斗/旅行系统的行动，调用方应继续普通循环。
    /// </summary>
    public static bool AdvanceBulkTimedUntilUnsupported(EcsActionExecutionComponent e, CancellationToken cancellationToken)
        => DaoHua.Ecs.Systems.ActionExecutionRules.AdvanceBulkTimedUntilUnsupported(e, cancellationToken);

    /// <summary>准备 tick 完成后只读下一个真实边界，读取本身不改资源或队列。</summary>
    public static DateTimeOffset NextBoundaryAt(EcsActionExecutionComponent e)
    {
        if (IsComplete(e)) return e.Target;
        if (NeedsPreparation(e)) throw new InvalidOperationException("必须先运行行动准备阶段。");
        if (e.Waiting) return e.WindowEnd;
        if (e.Definition!.ExecutionKind is ActionExecutionKind.CombatEncounter or ActionExecutionKind.Dungeon or ActionExecutionKind.Tribulation)
        {
            if (e.Battle is not null)
            {
                // 战斗段按整窗口预算一次性推进：tick 落在本窗口战斗预算的终点，
                // 单次系统调用内消化全部出手边界；逐边界 tick 会把外层转换预算放大数倍，
                // 长时离线补算的连续战斗会合法耗尽最大转换数。
                return CombatBoundaryAt(e, e.BattleTarget);
            }
            var expedition = e.PreparedAction!.Expedition!;
            var phaseRemaining = expedition.Phase is CombatExpeditionPhase.Duel or CombatExpeditionPhase.DuelPending
                ? e.RemainingSeconds : Math.Max(0, expedition.PhaseDurationSeconds - expedition.PhaseElapsedSeconds);
            return e.WindowStart.AddSecondsExact(e.WindowElapsedSeconds - e.RemainingSeconds + Math.Min(e.RemainingSeconds, phaseRemaining));
        }
        var needed = e.Definition.ExecutionKind == ActionExecutionKind.Travel
            ? Math.Max(0, e.PreparedAction!.Travel!.TotalDurationSeconds - e.PreparedAction.Travel.ProgressSeconds)
            : Math.Max(0, e.Duration - e.PreparedAction!.ProgressSeconds);
        var step = Math.Min(e.RemainingSeconds, needed);
        return e.WindowStart.AddSecondsExact(e.WindowElapsedSeconds - e.RemainingSeconds + step);
    }

    /// <summary>Clock 阶段只开启资源自然窗口并记住本 tick 允许到达的时刻。</summary>
    public static void PrepareClock(EcsActionExecutionComponent e, DateTimeOffset frameTarget)
        => DaoHua.Ecs.Systems.ActionExecutionRules.PrepareClock(e, frameTarget);

    /// <summary>Queue 阶段完成一次准入；重复准备 tick 复用已准备的同一轮，不重复扣用品。</summary>
    public static void PrepareQueue(EcsActionExecutionComponent e)
        => DaoHua.Ecs.Systems.ActionExecutionRules.PrepareQueue(e);

    /// <summary>采集或制造阶段推进单个已裁剪片段；准备 tick 的零时长不会产生连续收益。</summary>
    public static void AdvancePreparedAction(EcsActionExecutionComponent e)
        => DaoHua.Ecs.Systems.ActionExecutionRules.AdvancePreparedAction(e);

    /// <summary>Yield 阶段只在本轮到期时执行一次物品、材料、统计与重复次数结算。</summary>
    public static void CompleteYield(EcsActionExecutionComponent e)
        => DaoHua.Ecs.Systems.ActionExecutionRules.CompleteYield(e);

    /// <summary>移动只在当前资源窗口或到达边界结算，保留跨路段运算顺序。</summary>
    public static void AdvanceTravel(EcsActionExecutionComponent e)
        => DaoHua.Ecs.Systems.ActionExecutionRules.AdvanceTravel(e);

    /// <summary>搜寻与复活阶段只在自己的边界执行；其它玩家的 tick 不切碎浮点预算。</summary>
    public static void AdvanceCombatPreparation(EcsActionExecutionComponent e)
    {
        if (e.PreparedAction is not { } action
            || e.Definition is not { ExecutionKind: ActionExecutionKind.CombatEncounter or ActionExecutionKind.Dungeon or ActionExecutionKind.Tribulation } definition
            || e.Battle is not null || e.FrameTarget < NextBoundaryAt(e)) return;
        var step = CombatActionRules.AdvanceCombatPreparation(e.Player, action, definition, e.Catalog,
            e.WorkingWallet, e.WindowStart, e.WindowEnd, e.RemainingSeconds, e.Core, e.DuelAdvance,
            execution: e);
        e.RemainingSeconds = step.RemainingSeconds;
        e.Cursor = e.WindowStart.AddSecondsExact(e.WindowElapsedSeconds - e.RemainingSeconds);
        e.PreparedAction = null;
        e.Definition = null;
    }

    /// <summary>
    /// 由真实战斗实体系统一次性推进本窗口战斗段至预算终点，
    /// 内部逐自然边界消化随机原子事件，确保事件顺序与随机流确定性一致。
    /// 事件驱动消耗品：入场/窗口起点同刻复查一次，此后每个自然边界收尾相位落地后
    /// 携存活战态复查至整轮无激活——「掉血越线当拍吃药」「敌方出现即打符」零延迟。
    /// </summary>
    public static void AdvanceCombatEncounter(EcsActionExecutionComponent e, CombatEncounterComponent encounter)
    {
        using var stageMeasurement = RuntimeInstrumentation.MeasureCurrent("ecs.stage.combat_encounter");
        encounter.LastEvents.Clear();
        // 非本会话挂接的遭遇、无待结算行动或战斗段已到点（CombatStepDue）时直接跳过，
        // 防止同一窗口战斗段被重复推进造成随机流错位。
        if (!ReferenceEquals(e.Battle, encounter) || e.PreparedAction is null || e.CombatStepDue) return;
        if (e.FrameTarget < NextBoundaryAt(e)) return;
        using var loadout = CombatActionRules.EnterLoadout(e.Player, e.Catalog, e.PreparedAction);
        var state = encounter.State;
        if (state.Outcome == CombatOutcome.Running && state.ElapsedSeconds < e.BattleTarget - 1e-12)
        {
            var consumption = new CombatPhaseContext { Encounter = state };
            // 窗口起点先判一次，再以该状态为事实快照；自然边界由专用 Tag 唤醒用品。
            CombatPveConsumableSystem.Wake(encounter, consumption, e, CombatBoundaryAt(e, e.BattleFrom), null);
            var wake = new CombatBoundaryWakeWindow(state, e);
            var result = CombatEventAdvanceSystem.AdvanceWindow(state, e.BattleTarget, wake, host: encounter);
            encounter.LastEvents.AddRange(result.Events);
            e.BattleEvents.AddRange(result.Events);
            if (result.PlayerDeathTimestamps is { } deaths) e.BattleDeaths.AddRange(deaths);
            if (result.PlayerRespawnTimestamps is { } respawns) e.BattleRespawns.AddRange(respawns);
            if (result.AllyDeathMarks is { } allyDeaths) e.BattleAllyDeaths.AddRange(allyDeaths);
            if (result.AllyRespawnMarks is { } allyRespawns) e.BattleAllyRespawns.AddRange(allyRespawns);
        }
        e.CombatStepDue = state.Outcome != CombatOutcome.Running || state.ElapsedSeconds >= e.BattleTarget - 1e-12;
    }

    /// <summary>窗口或终局收尾时统一扣除持续消耗品、折算技能冷却、记录死亡与奖励，保持固定的结算顺序。</summary>
    public static void CompleteCombatYield(EcsActionExecutionComponent e)
    {
        using var stageMeasurement = RuntimeInstrumentation.MeasureCurrent("ecs.stage.combat_yield");
        if (!e.CombatStepDue || e.Battle is not { } encounter || e.PreparedAction is not { } action || e.Definition is not { } definition) return;
        using var loadout = CombatActionRules.EnterLoadout(e.Player, e.Catalog, action);
        var state = encounter.State;
        var result = new CombatAdvanceResult(state.EncounterId, e.BattleFrom, e.BattleTarget,
            state.Outcome, e.BattleEvents, state.Sequence, e.BattleDeaths, e.BattleRespawns,
            e.BattleAllyDeaths, e.BattleAllyRespawns);
        e.RemainingSeconds = CombatPveSettlementSystem.Complete(encounter, new(
            e.Player, action, definition, e.Catalog, state, result, e.WindowStart, e.WindowEnd,
            e.RemainingSeconds, e.Core, e.WorkingWallet, e));
        e.Cursor = e.WindowStart.AddSecondsExact(e.WindowElapsedSeconds - e.RemainingSeconds);
        // 预算终点在窗口战报落账后补判一次：当本资源窗口恰切在消耗品/术法槽符箓整毫秒出冷却边界且终点无自然边界时，
        // 确保在线单步推进当拍触发吃药/打符，同时保证窗口内早先的战斗事件严格按时间序先于终点消耗品事件输出。
        if (state.Outcome == CombatOutcome.Running)
        {
            var consumption = new CombatPhaseContext { Encounter = state };
            CombatPveConsumableSystem.Wake(encounter, consumption, e, e.Cursor, null);
            if (state.Outcome != CombatOutcome.Running)
            {
                var endResult = new CombatAdvanceResult(state.EncounterId, state.ElapsedSeconds, state.ElapsedSeconds,
                    state.Outcome, [], state.Sequence);
                e.RemainingSeconds = CombatPveSettlementSystem.Complete(encounter, new(
                    e.Player, action, definition, e.Catalog, state, endResult, e.WindowStart, e.WindowEnd,
                    e.RemainingSeconds, e.Core, e.WorkingWallet, e));
                e.Cursor = e.WindowStart.AddSecondsExact(e.WindowElapsedSeconds - e.RemainingSeconds);
            }
        }
        e.PublishSharedAssets();
        var combat = e.Entity.GetComponent<PlayerCombatComponent>()!;
        combat.LastOutcome = state.Outcome;
        combat.LastEventCount = e.BattleEvents.Count;
        if (state.Outcome != CombatOutcome.Running)
        {
            var clock = e.Entity.World.WorldMain.GetComponent<EcsClockComponent>()!;
            clock.ReleaseCombatBattle!(e.Entity);
        }
        e.Battle = null;
        e.CombatStepDue = false;
        e.PreparedAction = null;
        e.Definition = null;
    }

    /// <summary>Completion 阶段只在真实资源窗口末提交 Core 时钟、版本、钱包与回复。</summary>
    public static void CompleteClock(EcsActionExecutionComponent e, bool preparationOnly)
        => DaoHua.Ecs.Systems.ActionExecutionRules.CompleteClock(e, preparationOnly);

    /// <summary>请求末只对外部钱包应用一次合并流水，再提交请求版本并解除组件工作区。</summary>
    public static SimulationResult? Commit(EcsActionExecutionComponent e)
    {
        if (e.Detached || e.Player is null) return null;
        if (e.Committed || !IsComplete(e) || e.WindowOpen)
            throw new InvalidOperationException("行动请求尚未完整到达提交边界。");
        FlushCombatState(e);
        var deltas = e.Request.ToAssetDeltas(e.Player.PlayerId, sortByItem: false);
        if (!e.SharesWallet)
            foreach (var delta in deltas) e.ExternalWallet.Apply(delta);
        var inventory = e.Entity.GetComponent<PlayerInventoryComponent>()!.Items;
        inventory.Clear();
        foreach (var balance in (e.SharesWallet ? e.WorkingWallet : e.ExternalWallet).Balances) inventory[balance.Asset] = balance.Quantity;
        var currentDirtyMarkSum = SumDirtyMarks(e.Entity.GetComponent<PlayerIdentityComponent>()!.DirtyMarks);
        if (currentDirtyMarkSum != e.InitialDirtyMarkSum || deltas.Count > 0)
        {
            e.Versions.MarkRequestChanged(true);
            e.Changed = true;
        }
        e.Versions.Commit(e.Player);
        var result = new SimulationResult(e.Player.PlayerId, e.From, e.Target, (e.Target - e.From).TotalSeconds,
            e.Request.CompletedActions, e.Request.CompletedRepeats, deltas, e.Request.Events,
            e.Player.StateVersion, e.Changed, e.Request.DroppedEventCount, e.Request.ToLingtianConsumptions());
        e.Committed = true;
        e.Detach();
        return result;
    }

    /// <summary>汇总分段脏流水号：任意一次 MarkDirty 都会严格递增对应分段流水号并使总和前进。</summary>
    internal static long SumDirtyMarks(IReadOnlyDictionary<PlayerSectionKind, long> marks)
    {
        long sum = 0;
        foreach (var mark in marks.Values)
            sum = checked(sum + mark);
        return sum;
    }

    /// <summary>将战斗内相对秒数换算回本资源窗口对应的墙钟时刻。</summary>
    internal static DateTimeOffset CombatBoundaryAt(EcsActionExecutionComponent e, double battleSeconds)
        => e.WindowStart.AddSecondsExact(e.WindowElapsedSeconds - e.RemainingSeconds + Math.Max(0, battleSeconds - e.BattleFrom));

    /// <summary>经世界时钟钩子为玩家挂接一场运行中战斗实体并返回其宿主组件。</summary>
    internal static CombatEncounterComponent AttachCombat(EcsActionExecutionComponent e, CombatEncounterState state, DateTimeOffset startedAt)
    {
        var clock = e.Entity.World.WorldMain.GetComponent<EcsClockComponent>()!;
        return clock.AttachCombatBattle!(e.Entity, state, startedAt);
    }

    /// <summary>
    /// 请求提交前把运行中战斗实体状态回刷到队首远征文档；
    /// 先把远征标量血蓝（可能被窗口末回复或消耗品改写）同步回战斗单位并重算派生 Buff 层数，再导出完整快照。
    /// </summary>
    internal static void FlushCombatState(EcsActionExecutionComponent e)
    {
        var combat = e.Entity.GetComponent<PlayerCombatComponent>()!;
        if (combat.Encounter is not { } battle || e.Player.Actions.Count == 0
            || e.Player.Actions[0].Expedition is not { Phase: CombatExpeditionPhase.Combat } expedition) return;
        if (battle.Player.Hitpoints != expedition.PlayerHitpoints || battle.Player.Manapoints != expedition.PlayerManapoints)
        {
            battle.Player.Hitpoints = Math.Clamp(expedition.PlayerHitpoints, 0, battle.Player.Stats.MaxHitpoints);
            battle.Player.Manapoints = Math.Clamp(expedition.PlayerManapoints, 0, battle.Player.Stats.MaxManapoints);
            battle.Player.SyncDerivedStacks();
        }
        var exported = CombatActionRules.CaptureCombatState(battle, expedition);
        var playerState = exported.PlayerState is { } ps
            ? ps with
            {
                Hitpoints = expedition.PlayerHitpoints,
                Manapoints = expedition.PlayerManapoints
            }
            : null;
        e.Player.Actions[0].Expedition = exported with
        {
            PlayerHitpoints = expedition.PlayerHitpoints,
            PlayerManapoints = expedition.PlayerManapoints,
            PlayerState = playerState
        };
    }

}
