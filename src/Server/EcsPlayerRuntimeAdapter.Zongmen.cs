using Domain.Common;
using Domain.World;
using Server.Clean;

namespace Server;

/// <summary>
/// 玩家运行时的宗门驻地扩展部分：负责成员进出动态宗门驻地、离宗/解散资格撤销时的时间截断对账与挂靠点建筑投影刷新。
/// </summary>
public sealed partial class EcsPlayerRuntimeAdapter
{
    /// <summary>
    /// 动态驻地不加入全局路网；允许本宗成员从挂靠公共节点或挂靠于同一锚点的个人洞府 0 秒直入。
    /// 同锚点切位不改变有效大地图锚点与三域合成建筑效果，因此不打断进行中的战斗、组队会话或斗法。
    /// </summary>
    private async ValueTask EnterZongmenResidenceAsync(
        Guid playerId, string nodeId, DateTimeOffset now, CancellationToken ct)
    {
        var own = zongmen is null ? null : await zongmen.FindForPlayerAsync(playerId, ct);
        if (own is null || own.Disbanded || own.NodeId != nodeId)
            throw new DomainException(DomainErrorCode.InvalidArgument, "只能进入本宗门驻地。");
        var before = ToSnapshot(ecs.ExportSnapshot(playerId));
        if (before.State.World.NodeId == nodeId && before.State.World.EdgeId is null) return;
        if (before.State.World.EdgeId is not null
            || !string.Equals(before.State.World.EffectiveWorldNodeId, own.AnchorNodeId, StringComparison.Ordinal))
            throw new DomainException(DomainErrorCode.InvalidArgument, "请先前往宗门挂靠地点。");
        if (now > before.LastSimulatedAt) await ecs.RunPlayerOnceAsync(playerId, now, ct);
        var node = gameData.WorldGraph.GetNode(own.AnchorNodeId);
        var position = ZongmenRules.ResidenceCoordinates(node.X, node.Y);
        ecs.MutatePlayer(playerId, aggregate =>
        {
            var staleTravel = aggregate.Actions.FirstOrDefault(action => action.Intent.ActionId.Value == "world.travel");
            if (staleTravel is not null) aggregate.RemoveAction(staleTravel.Id);
            aggregate.TravelTo(nodeId, position.X, position.Y, own.AnchorNodeId);
        });
        TrackDirty(playerId);
    }

    /// <summary>
    /// 离开宗门驻地前将模拟推进到统一的命令基准时刻 <paramref name="now"/>，确保驻地内建筑效果结算完整且不与后续步骤重复推进。
    /// </summary>
    private async ValueTask ExitZongmenResidenceAsync(Guid playerId, DateTimeOffset now, CancellationToken ct)
    {
        var before = ToSnapshot(ecs.ExportSnapshot(playerId));
        if (!ZongmenRules.TryResidenceId(before.State.World.NodeId, out var id)) return;
        var residence = await zongmen!.FindAsync(id, ct)
            ?? throw new InvalidOperationException("驻地缺少宗门权威行。");
        if (now > before.LastSimulatedAt) await ecs.RunPlayerOnceAsync(playerId, now, ct);
        RelocateFromResidence(playerId, residence.AnchorNodeId);
        if (nodeBuildings is not null)
            await RefreshNodeBuildingsAsync(playerId, ToSnapshot(ecs.ExportSnapshot(playerId)).State.World, now, ct);
    }

    private void RelocateFromResidence(Guid playerId, string anchorNodeId)
    {
        var node = gameData.WorldGraph.GetNode(anchorNodeId);
        ecs.MutatePlayer(playerId, aggregate => aggregate.TravelTo(anchorNodeId, node.X, node.Y));
        TrackDirty(playerId);
    }

    /// <summary>离宗、踢出和解散先结算到资格撤销时刻，再退出驻地并刷新锚点建筑投影，防止离线继续享用旧建筑或遗留旧投影。</summary>
    private async ValueTask ReconcileZongmenResidenceAsync(
        Guid playerId, DateTimeOffset target, List<RuntimeNotification>? notifications, CancellationToken ct)
    {
        if (zongmen is null) return;
        var before = ToSnapshot(ecs.ExportSnapshot(playerId));
        if (!ZongmenRules.TryResidenceId(before.State.World.NodeId, out var id)) return;
        var residence = await zongmen.ResidenceAccessAsync(playerId, id, before.LastSimulatedAt, ct);
        var departure = residence.Departure;
        if (departure is not null || residence.Disbanded || !residence.IsMember)
        {
            var until = departure is null || departure.At > target ? target : departure.At;
            var dirty = ecs.CaptureDirtyCheckpoint(playerId);
            if (until > before.LastSimulatedAt) await ecs.RunPlayerOnceAsync(playerId, until, ct);
            RelocateFromResidence(playerId, departure?.AnchorNodeId ?? residence.AnchorNodeId);
            if (nodeBuildings is not null)
                await RefreshNodeBuildingsAsync(playerId, ToSnapshot(ecs.ExportSnapshot(playerId)).State.World, until, ct);
            var outcome = await CommitSimulationAsync(playerId, before, ToSnapshot(ecs.ExportSnapshot(playerId)), null, dirty, ct);
            var updated = ToSnapshot(ecs.ExportSnapshot(playerId));
            _loaded[playerId] = updated;
            if (outcome.Logs is { Count: > 0 })
                notifications?.Add(new RuntimeNotification(playerId, outcome.Logs));
        }
        else
        {
            var anchor = gameData.WorldGraph.GetNode(residence.AnchorNodeId);
            var position = ZongmenRules.ResidenceCoordinates(anchor.X, anchor.Y);
            if (before.State.World.X != position.X || before.State.World.Y != position.Y
                || !string.Equals(before.State.World.AnchorNodeId, residence.AnchorNodeId, StringComparison.Ordinal))
            {
                var dirty = ecs.CaptureDirtyCheckpoint(playerId);
                ecs.MutatePlayer(playerId, aggregate => aggregate.TravelTo(before.State.World.NodeId, position.X, position.Y, residence.AnchorNodeId));
                TrackDirty(playerId);
                await CommitSimulationAsync(playerId, before, ToSnapshot(ecs.ExportSnapshot(playerId)), null, dirty, ct);
                _loaded[playerId] = ToSnapshot(ecs.ExportSnapshot(playerId));
            }
        }
    }
}
