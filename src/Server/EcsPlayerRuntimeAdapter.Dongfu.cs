using Domain.Common;
using Domain.Economy;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
using Server.Clean;

namespace Server;

/// <summary>
/// 玩家运行时的个人洞府与灵田对账扩展部分：
/// 负责洞府进出（同锚点零打断切位）、洞府坐标/锚点对账，以及模拟期内灵田存量扣减与权威 LingtianRegistry 的防超扣收口。
/// </summary>
public sealed partial class EcsPlayerRuntimeAdapter
{
    /// <summary>
    /// 进入个人洞府：允许从挂靠公共节点或挂靠于同一锚点的本宗门驻地直接 0 秒切入；
    /// 因有效大地图锚点不变，同锚点切位不破坏进行中的战斗遭遇、斗法或组队会话。
    /// </summary>
    private async ValueTask EnterDongfuResidenceAsync(
        Guid playerId, string nodeId, DateTimeOffset now, CancellationToken ct)
    {
        if (!DongfuRules.TryResidenceId(nodeId, out var ownerId) || ownerId != playerId)
            throw new DomainException(DomainErrorCode.InvalidArgument, "只能进入自己的洞府。");
        var own = dongfu is null ? null : await dongfu.FindForPlayerAsync(playerId, ct);
        if (own is null || own.NodeId != nodeId)
            throw new DomainException(DomainErrorCode.InvalidArgument, "尚未开辟个人洞府。");

        var before = ToSnapshot(ecs.ExportSnapshot(playerId));
        if (before.State.World.NodeId == nodeId && before.State.World.EdgeId is null) return;
        if (before.State.World.EdgeId is not null
            || !string.Equals(before.State.World.EffectiveWorldNodeId, own.AnchorNodeId, StringComparison.Ordinal))
            throw new DomainException(DomainErrorCode.InvalidArgument, "请先前往洞府挂靠地点。");

        if (now > before.LastSimulatedAt) await ecs.RunPlayerOnceAsync(playerId, now, ct);
        var anchorNode = gameData.WorldGraph.GetNode(own.AnchorNodeId);
        var position = DongfuRules.ResidenceCoordinates(anchorNode.X, anchorNode.Y);
        ecs.MutatePlayer(playerId, aggregate =>
        {
            var staleTravel = aggregate.Actions.FirstOrDefault(action => action.Intent.ActionId.Value == "world.travel");
            if (staleTravel is not null) aggregate.RemoveAction(staleTravel.Id);
            aggregate.TravelTo(nodeId, position.X, position.Y, own.AnchorNodeId);
        });
        TrackDirty(playerId);
    }

    /// <summary>离开个人洞府返回挂靠公共大地图节点（保持同锚点，不打断同锚点行动）。</summary>
    private async ValueTask ExitDongfuResidenceAsync(Guid playerId, DateTimeOffset now, CancellationToken ct)
    {
        var before = ToSnapshot(ecs.ExportSnapshot(playerId));
        if (!DongfuRules.TryResidenceId(before.State.World.NodeId, out var ownerId)) return;
        var own = dongfu is null ? null : await dongfu.FindForPlayerAsync(ownerId, ct);
        var anchorId = own?.AnchorNodeId ?? before.State.World.AnchorNodeId ?? "node.yunxi-village";
        if (now > before.LastSimulatedAt) await ecs.RunPlayerOnceAsync(playerId, now, ct);
        RelocateFromResidence(playerId, anchorId);
        if (nodeBuildings is not null)
            await RefreshNodeBuildingsAsync(playerId, ToSnapshot(ecs.ExportSnapshot(playerId)).State.World, now, ct);
    }

    /// <summary>离开任意驻地（宗门或洞府）返回挂靠公共大地图节点。</summary>
    private async ValueTask ExitAnyResidenceAsync(Guid playerId, DateTimeOffset now, CancellationToken ct)
    {
        var current = ToSnapshot(ecs.ExportSnapshot(playerId));
        if (ZongmenRules.TryResidenceId(current.State.World.NodeId, out _))
            await ExitZongmenResidenceAsync(playerId, now, ct);
        else if (DongfuRules.TryResidenceId(current.State.World.NodeId, out _))
            await ExitDongfuResidenceAsync(playerId, now, ct);
    }

    /// <summary>对账洞府驻地锚点与坐标（覆盖搬迁洞府后自动同步锚点/坐标，或洞府缺失时回落云溪村）。</summary>
    private async ValueTask ReconcileDongfuResidenceAsync(Guid playerId, DateTimeOffset target, CancellationToken ct)
    {
        if (dongfu is null) return;
        var before = ToSnapshot(ecs.ExportSnapshot(playerId));
        if (!DongfuRules.TryResidenceId(before.State.World.NodeId, out var ownerId)) return;
        var own = await dongfu.FindForPlayerAsync(ownerId, ct);
        if (own is null || ownerId != playerId)
        {
            var fallbackAnchor = before.State.World.AnchorNodeId ?? "node.yunxi-village";
            var dirty = ecs.CaptureDirtyCheckpoint(playerId);
            RelocateFromResidence(playerId, fallbackAnchor);
            await CommitSimulationAsync(playerId, before, ToSnapshot(ecs.ExportSnapshot(playerId)), null, dirty, ct);
            _loaded[playerId] = ToSnapshot(ecs.ExportSnapshot(playerId));
            return;
        }
        var anchor = gameData.WorldGraph.GetNode(own.AnchorNodeId);
        var position = DongfuRules.ResidenceCoordinates(anchor.X, anchor.Y);
        if (before.State.World.X != position.X || before.State.World.Y != position.Y
            || !string.Equals(before.State.World.AnchorNodeId, own.AnchorNodeId, StringComparison.Ordinal))
        {
            var dirty = ecs.CaptureDirtyCheckpoint(playerId);
            ecs.MutatePlayer(playerId, aggregate => aggregate.TravelTo(before.State.World.NodeId, position.X, position.Y, own.AnchorNodeId));
            TrackDirty(playerId);
            await CommitSimulationAsync(playerId, before, ToSnapshot(ecs.ExportSnapshot(playerId)), null, dirty, ct);
            _loaded[playerId] = ToSnapshot(ecs.ExportSnapshot(playerId));
        }
    }

    /// <summary>解析任意节点 ID（含宗门/洞府动态节点）对应的有效大地图锚点，供斗法分档人数查询等读侧使用。</summary>
    private string? ResolveEffectiveAnchorFromLoadedOrInput(string? nodeId)
    {
        if (string.IsNullOrEmpty(nodeId)) return null;
        if (!DongfuRules.IsResidenceNodeId(nodeId)) return nodeId;
        foreach (var snapshot in _loaded.Values)
        {
            if (string.Equals(snapshot.State.World.NodeId, nodeId, StringComparison.Ordinal)
                && !string.IsNullOrEmpty(snapshot.State.World.AnchorNodeId))
                return snapshot.State.World.AnchorNodeId;
        }
        return nodeId;
    }

    /// <summary>
    /// 把 ECS 模拟阶段产出的灵田存量扣减回写权威 <see cref="LingtianRegistry"/>：
    /// 多宗门成员并发采空最后余量时，若某物品发生 shortfall，按 shortfall 裁撤该次未提交的物品增量，
    /// 确保全宗门总产出永不超出权威灵田库存。
    /// </summary>
    private async ValueTask<SimulationResult?> ReconcileLingtianConsumptionsAsync(
        Guid playerId, SimulationResult? simulation, DateTimeOffset now, CancellationToken ct)
    {
        if (simulation is not { LingtianConsumptions.Count: > 0 } || lingtian is null)
            return simulation;

        Dictionary<string, double>? shortfalls = null;
        foreach (var delta in simulation.LingtianConsumptions)
        {
            if (delta.Quantity <= 0) continue;
            var buildingLevel = nodeBuildings is null
                ? 1
                : await nodeBuildings.EffectiveBuildingLevelAsync(delta.NodeId, LingtianRules.BuildingId, now, ct).ConfigureAwait(false);
            var (_, shortfall) = await lingtian.TryConsumeAsync(
                delta.NodeId, delta.ItemId, delta.Quantity, Math.Max(1, buildingLevel), now, ct).ConfigureAwait(false);
            if (shortfall > 1e-9)
            {
                shortfalls ??= new Dictionary<string, double>(StringComparer.Ordinal);
                shortfalls[delta.ItemId] = shortfalls.GetValueOrDefault(delta.ItemId) + shortfall;
            }
        }
        if (shortfalls is null || shortfalls.Count == 0)
            return simulation;

        var adjusted = new List<Domain.Economy.AssetDelta>(simulation.AssetDeltas.Count);
        foreach (var assetDelta in simulation.AssetDeltas)
        {
            if (string.IsNullOrEmpty(assetDelta.Asset.Variant)
                && assetDelta.QuantityDelta > 0
                && shortfalls.TryGetValue(assetDelta.Asset.ItemId.Value, out var remain)
                && remain > 1e-9)
            {
                var cut = Math.Min(assetDelta.QuantityDelta, remain);
                shortfalls[assetDelta.Asset.ItemId.Value] = remain - cut;
                var nextQty = assetDelta.QuantityDelta - cut;
                if (nextQty > 1e-12)
                    adjusted.Add(assetDelta with { QuantityDelta = nextQty });
            }
            else
            {
                adjusted.Add(assetDelta);
            }
        }
        return simulation with { AssetDeltas = adjusted };
    }
}
