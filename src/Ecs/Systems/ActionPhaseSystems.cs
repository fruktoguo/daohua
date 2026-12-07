using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Domain.World;
using YuoCore.Ecs;
using static DaoHua.Ecs.Systems.ActionExecutionRules;

namespace DaoHua.Ecs.Systems;

/// <summary>准入后准备计时轮（包括恢复未完成轮）。</summary>
public interface IPrepareTimedAction : ISystemTag;
/// <summary>推进一个已裁剪的计时片段。</summary>
public interface IAdvanceTimedAction : ISystemTag;
/// <summary>按该片段实际消费的整秒发放持续收益。</summary>
public interface IApplyTimedActionYield : ISystemTag;
/// <summary>结算本次到期的计时轮。</summary>
public interface ICompleteTimedActionRound : ISystemTag;
/// <summary>校验或规划准入后的旅行路线。</summary>
public interface IPrepareTravelAction : ISystemTag;
/// <summary>推进一个旅行片段。</summary>
public interface IAdvanceTravelAction : ISystemTag;
/// <summary>结算实际到达的旅行终点。</summary>
public interface IArriveTravelAction : ISystemTag;

internal readonly record struct ActionRoundPhase(QueuedAction Action, ActionDefinition Definition);
internal readonly record struct TimedProgressPhase(ActionRoundPhase Round, double StepSeconds);
internal readonly record struct TimedYieldPhase(ActionRoundPhase Round, long WholeSeconds);
internal readonly record struct TravelArrivalPhase(ActionRoundPhase Round, TravelActionState Travel, DateTimeOffset At);

/// <summary>请求组件内的强类型同步工作槽；同槽重入时恢复之前借用的负载和结果。</summary>
internal struct ActionPhaseInbox<TTag, TInput, TResult>
    where TTag : ISystemTag
    where TInput : struct
    where TResult : struct
{
    private TInput? _input;
    private TResult? _result;

    internal readonly TInput Input => _input ?? throw new InvalidOperationException("行动 Tag 缺少当前派发上下文。");

    internal void Complete(TResult result) => _result = result;

    internal TResult Dispatch(EcsActionExecutionComponent owner, TInput input)
    {
        var parent = this;
        this = new() { _input = input };
        try
        {
            YuoWorld.RunSystem<TTag>(owner.Entity);
            return _result ?? throw new InvalidOperationException($"行动 Tag {typeof(TTag).Name} 未被消费。");
        }
        finally
        {
            this = parent;
        }
    }
}

/// <summary>补充本轮持续用品并得出收益倍率；窗口时长仍由调度器计算。</summary>
[SystemOrder(100)]
public sealed class TimedActionPreparationSystem : YuoSystem<EcsActionExecutionComponent>, IPrepareTimedAction
{
    public override void Run(EcsActionExecutionComponent execution)
    {
        var (action, definition) = execution.TimedPreparationWork.Input;
        var multiplier = PrepareTimedAction(execution.Player, action, definition, execution.Catalog,
            execution.WorkingWallet, execution.Cursor, execution.Core);
        execution.TimedPreparationWork.Complete(multiplier);
    }
}

/// <summary>推进进位与进度，在原位置同步入账持续收益，然后标记进度所触及的分段。</summary>
[SystemOrder(100)]
public sealed class TimedActionProgressSystem : YuoSystem<EcsActionExecutionComponent>, IAdvanceTimedAction
{
    public override void Run(EcsActionExecutionComponent execution)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.action.advance");
        var (round, stepSeconds) = execution.TimedProgressWork.Input;
        var wholeSeconds = AdvanceTimedProgress(execution.Player, round.Action, round.Definition, stepSeconds);
        if (wholeSeconds > 0)
            execution.TimedYieldWork.Dispatch(execution, new(round, wholeSeconds));
        MarkTimedProgressDirty(execution.Player, round.Definition, stepSeconds);
        execution.TimedProgressWork.Complete(true);
    }
}

/// <summary>按原整秒序列入账持续收益，保留实际到账统计与资源截断。</summary>
[SystemOrder(100)]
public sealed class TimedActionContinuousYieldSystem : YuoSystem<EcsActionExecutionComponent>, IApplyTimedActionYield
{
    public override void Run(EcsActionExecutionComponent execution)
    {
        var (round, wholeSeconds) = execution.TimedYieldWork.Input;
        ApplyContinuousReward(execution.Player, round.Definition, wholeSeconds, execution.Multiplier,
            execution.Catalog, round.Action.Id, execution.Cursor.ToUnixTimeMilliseconds() / 1000d);
        execution.TimedYieldWork.Complete(true);
    }
}

/// <summary>在窗口工作钱包内完成一轮，沿用统计与队列 Tag 的原调用顺序。</summary>
[SystemOrder(100)]
public sealed class TimedActionRoundCompletionSystem : YuoSystem<EcsActionExecutionComponent>, ICompleteTimedActionRound
{
    public override void Run(EcsActionExecutionComponent execution)
    {
        var (action, definition) = execution.TimedCompletionWork.Input;
        CompleteTimedAction(execution.Player, action, definition, execution.Multiplier,
            execution.Catalog, execution.WorkingWallet, execution.Cursor, execution.Core);
        execution.TimedCompletionWork.Complete(true);
    }
}

/// <summary>旅行准备与已在途状态恢复使用同一路径规则。</summary>
[SystemOrder(100)]
public sealed class TravelActionPreparationSystem : YuoSystem<EcsActionExecutionComponent>, IPrepareTravelAction
{
    public override void Run(EcsActionExecutionComponent execution)
    {
        var (action, definition) = execution.TravelPreparationWork.Input;
        var prepared = PrepareTravelAction(execution.Player, action, definition,
            execution.Catalog, execution.Cursor, execution.Core);
        execution.TravelPreparationWork.Complete(prepared);
    }
}

/// <summary>推进已准备的路线；只有真正抵达时才发出到达结算 Tag。</summary>
[SystemOrder(100)]
public sealed class TravelActionProgressSystem : YuoSystem<EcsActionExecutionComponent>, IAdvanceTravelAction
{
    public override void Run(EcsActionExecutionComponent execution)
    {
        var round = execution.TravelProgressWork.Input;
        var travel = round.Action.Travel!;
        var remaining = execution.RemainingSeconds;
        var idleSkillChanged = false;
        var mutations = execution.Core;
        var arrived = AdvanceTravelProgress(execution.Player, round.Action, travel,
            execution.Catalog, execution.Cursor, execution.WorkingWallet, mutations.Deltas,
            ref remaining, ref idleSkillChanged, ref mutations.EventTail);
        // 抵达消费者及后续订阅者须共享移动结束时标；预算仍取原窗口裁剪后的剩余量。
        execution.RemainingSeconds = remaining;
        execution.Cursor = execution.WindowStart.AddSecondsExact(execution.WindowElapsedSeconds - remaining);
        if (arrived)
            execution.TravelArrivalWork.Dispatch(execution, new(round, travel, execution.Cursor));
        if (idleSkillChanged) execution.Core.IdleSkillChanged = true;
        execution.TravelProgressWork.Complete(true);
    }
}

/// <summary>按移动完成时标提交终点位置、计次、旅行定额收益与到达事件。</summary>
[SystemOrder(100)]
public sealed class TravelActionArrivalSystem : YuoSystem<EcsActionExecutionComponent>, IArriveTravelAction
{
    public override void Run(EcsActionExecutionComponent execution)
    {
        var (round, travel, at) = execution.TravelArrivalWork.Input;
        var mutations = execution.Core;
        FinishTravel(execution.Player, round.Action, round.Definition, travel, at,
            ref mutations.EventTail, ref mutations.ActionCount, ref mutations.RepeatCount,
            execution.Catalog, execution.Catalog.WorldGraph);
        execution.TravelArrivalWork.Complete(true);
    }
}
