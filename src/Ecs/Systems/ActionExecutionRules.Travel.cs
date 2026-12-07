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

/// <summary>旅行行动的 System 所属规则：路径准备、跨段坐标推进与到达结算。</summary>
internal static partial class ActionExecutionRules
{
    /// <summary>只规划或校验当前移动路径，实际耗时交由移动系统推进。</summary>
    public static bool PrepareTravelAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog gameData, DateTimeOffset at, ActionMutationBatch mutations)
        => PrepareTravelActionCore(player, action, definition, gameData, at, ref mutations.EventTail) is not null;

    /// <summary>无世界旅行门面：行进及到达结算与正式 Tag 共用原语。</summary>
    public static double AdvanceTravelBoundary(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog gameData, DateTimeOffset from, DateTimeOffset target,
        double remainingSeconds, ActionMutationBatch mutations, AssetWallet? wallet = null)
    {
        var idleSkillChanged = false;
        AdvanceTravelAction(player, action, definition, gameData, from, target, ref remainingSeconds,
            ref mutations.EventTail, ref mutations.ActionCount, ref mutations.RepeatCount, ref idleSkillChanged, wallet, mutations.Deltas);
        if (idleSkillChanged) mutations.IdleSkillChanged = true;
        return remainingSeconds;
    }

    /// <summary>校验或补全旅行行动的路段规划；目标节点无效或图不可达时移出失效行动并返回 null。</summary>
    internal static TravelActionState? PrepareTravelActionCore(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, DateTimeOffset at, ref SimulationEventTail? events)
    {
        var worldGraph = gameData?.WorldGraph;
        var travel = action.Travel;

        // 如果 travel 状态为空，基于当前玩家位置和意图目标节点进行自愈规划
        if (travel is null)
        {
            var targetNodeId = action.Intent.TargetNodeId ?? player.World.NodeId;
            if (worldGraph is not null && worldGraph.ContainsNode(targetNodeId))
            {
                try
                {
                    var travelSpeed = WorldTravelRules.SpeedMultiplier(player.Progression.RealmLevel);
                    var plan = worldGraph.PlanFromPosition(
                        player.World.EdgeId,
                        player.World.EdgeProgress,
                        player.World.NodeId,
                        targetNodeId,
                        travelSpeed);
                    travel = new TravelActionState(
                        targetNodeId,
                        plan.TotalTravelSeconds,
                        plan.EdgeIds,
                        plan.Segments);
                    action.Travel = travel;
                }
                catch (DomainException)
                {
                    player.RemoveAction(action.Id, incrementVersion: false,
                        endedAtUnixSeconds: at.ToUnixTimeMilliseconds() / 1000d);
                    events ??= new SimulationEventTail();
                    events.Add(new SimulationEvent(
                        at,
                        "action.invalid-dropped",
                        $"移动行动 {definition.Name} 无法到达目标地点，已自动移出队列。",
                        definition.Id));
                    return null;
                }
            }
            else
            {
                player.RemoveAction(action.Id, incrementVersion: false,
                    endedAtUnixSeconds: at.ToUnixTimeMilliseconds() / 1000d);
                events ??= new SimulationEventTail();
                events.Add(new SimulationEvent(
                    at,
                    "action.invalid-dropped",
                    $"移动行动 {definition.Name} 目标节点无效，已自动移出队列。",
                    definition.Id));
                return null;
            }
        }

        return travel;
    }

    /// <summary>无世界调用的移动推进与到达编排；正式玩家路径从独立的推进及到达 Tag 消费。</summary>
    internal static void AdvanceTravelAction(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        GameDataCatalog? gameData,
        DateTimeOffset from,
        DateTimeOffset target,
        ref double remainingSeconds,
        ref SimulationEventTail? events,
        ref double completedActions,
        ref double completedRepeats,
        ref bool idleSkillChanged,
        AssetWallet? wallet = null,
        IReadOnlyDictionary<AssetKey, double>? deltas = null)
    {
        var at = from.AddSecondsExact((target - from).TotalSeconds - remainingSeconds);
        var travel = PrepareTravelActionCore(player, action, definition, gameData, at, ref events);
        if (travel is not null && AdvanceTravelProgress(player, action, travel, gameData, at, wallet, deltas,
                ref remainingSeconds, ref idleSkillChanged, ref events))
            FinishTravel(player, action, definition, travel,
                from.AddSecondsExact((target - from).TotalSeconds - remainingSeconds),
                ref events, ref completedActions, ref completedRepeats, gameData, gameData?.WorldGraph);
    }

    /// <summary>逐边段更新进度和坐标；返回是否到达，调用方必须在同一边界结算。</summary>
    internal static bool AdvanceTravelProgress(IPlayerResourceContext player, IPlayerActionState action,
        TravelActionState travel, GameDataCatalog? gameData, DateTimeOffset at,
        AssetWallet? wallet, IReadOnlyDictionary<AssetKey, double>? deltas,
        ref double remainingSeconds, ref bool idleSkillChanged, ref SimulationEventTail? events)
    {
        if (travel.TotalDurationSeconds <= 0 || travel.Segments.Count == 0) return true;

        var travelRemaining = Math.Max(0, travel.TotalDurationSeconds - travel.ProgressSeconds);
        var step = Math.Min(remainingSeconds, travelRemaining);
        if (step <= 0) return true;

        // 有实际行进才交接；解析按本窗口工作钱包与尚未入账的增量取真实持有量。
        CommitLoadoutHandoff(player, action, ResolveLoadoutHandoff(player, action, gameData, wallet, deltas),
            gameData, at, ref events);
        remainingSeconds -= step;
        if (AdvanceIdleSkillResources(player, step)) idleSkillChanged = true;

        var segIndex = travel.CurrentSegmentIndex;
        var segElapsed = travel.SegmentElapsedSeconds;
        var progressSec = travel.ProgressSeconds;
        var toAdvance = step;

        while (toAdvance > 0 && segIndex < travel.Segments.Count)
        {
            var seg = travel.Segments[segIndex];
            var segRemaining = Math.Max(0, seg.DurationSeconds - segElapsed);
            var segStep = Math.Min(toAdvance, segRemaining);
            segElapsed += segStep;
            progressSec += segStep;
            toAdvance -= segStep;

            if (segElapsed + 1e-9 >= seg.DurationSeconds)
            {
                segIndex++;
                segElapsed = 0;
            }
        }

        action.ProgressSeconds = progressSec;
        action.Travel = travel with
        {
            CurrentSegmentIndex = segIndex,
            SegmentElapsedSeconds = segElapsed,
            ProgressSeconds = progressSec
        };

        if (segIndex < travel.Segments.Count)
        {
            var currentSeg = travel.Segments[segIndex];
            var segRatio = currentSeg.DurationSeconds > 0
                ? Math.Clamp(segElapsed / currentSeg.DurationSeconds, 0, 1)
                : 1d;
            var edgeProg = currentSeg.StartProgress + (currentSeg.EndProgress - currentSeg.StartProgress) * segRatio;
            player.World.EdgeId = currentSeg.EdgeId;
            player.World.EdgeProgress = Math.Clamp(edgeProg, 0, 1);

            if (gameData?.WorldGraph is { } worldGraph && worldGraph.TryGetEdge(currentSeg.EdgeId, out var edgeObj))
            {
                if (worldGraph.TryGetNode(edgeObj.FromNodeId, out var fromNode)
                    && worldGraph.TryGetNode(edgeObj.ToNodeId, out var toNode))
                {
                    player.World.X = fromNode.X + (toNode.X - fromNode.X) * player.World.EdgeProgress;
                    player.World.Y = fromNode.Y + (toNode.Y - fromNode.Y) * player.World.EdgeProgress;
                }
            }

            player.MarkDirty(PlayerSectionKind.World);
            player.MarkDirty(PlayerSectionKind.ActionQueue);
            return false;
        }
        return true;
    }

    /// <summary>旅行抵达终点结算：落位目标节点、按总行进秒数发放定额六维经验、实例出队并触发新手引导驻留检查。</summary>
    internal static void FinishTravel(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        TravelActionState travel,
        DateTimeOffset at,
        ref SimulationEventTail? events,
        ref double completedActions,
        ref double completedRepeats,
        GameDataCatalog? gameData,
        WorldGraph? worldGraph)
    {
        player.World.NodeId = travel.TargetNodeId;
        player.World.EdgeId = null;
        player.World.EdgeProgress = 0;

        var nodeName = travel.TargetNodeId;
        if (worldGraph is not null && worldGraph.TryGetNode(travel.TargetNodeId, out var targetNode))
        {
            player.World.X = targetNode.X;
            player.World.Y = targetNode.Y;
            nodeName = targetNode.Name;
        }

        player.MarkDirty(PlayerSectionKind.World);
        var arrivalUnix = at.ToUnixTimeMilliseconds() / 1000d;
        // 抵达终点计一次完成轮次，随后实例出队归档账本。
        player.RecordStats(action.Id, arrivalUnix, new PlayerStatsDelta { Cycles = 1 });
        // 赶路六维经验按实际行进总秒数一次性取整入账（总纲 §20.1.4）：定额不吃收益倍率。
        foreach (var yield in definition.Yields)
            if (yield is { Kind: ActionYieldKind.RootExp, Period: ActionYieldPeriod.PerSecond, Aspect: { } aspect })
                GrantRootExperience(player, aspect, Math.Round(yield.Amount * travel.TotalDurationSeconds),
                    gameData, action.Id, arrivalUnix);
        player.RemoveAction(action.Id, incrementVersion: false, endedAtUnixSeconds: arrivalUnix);
        if (player.Actions.Count > 0 && player.Actions[0].Status == ActionQueueStatus.Pending)
        {
            player.Actions[0].Status = ActionQueueStatus.Running;
        }
        player.MarkDirty(PlayerSectionKind.ActionQueue);

        completedActions += 1;
        completedRepeats += 1;
        player.Progression.CompletedActions += 1;
        player.MarkDirty(PlayerSectionKind.Progression);

        events ??= new SimulationEventTail();
        events.Add(new SimulationEvent(
            at,
            "world.arrived",
            $"已抵达地点：{nodeName}。",
            definition.Id));
        TutorialRules.OnTravelArrived(player, at, ref events);
    }
}
