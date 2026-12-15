using DaoHua.Ecs;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Domain.World;
using Xunit;

namespace Ecs.Tests;

public sealed class DongfuAndLingtianEcsTests
{
    private static readonly DateTimeOffset BaseTime = new(2026, 12, 15, 0, 0, 0, TimeSpan.Zero);

    /// <summary>身处洞府时有效地理节点继承挂靠大地图锚点，可直接执行锚点原生采集，原生采集绝不消耗灵田存量。</summary>
    [Fact]
    public async Task ResidenceInheritsAnchorActionsAndPrefersNativeOverLingtian()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var playerId = Guid.NewGuid();
        var dongfuNode = DongfuRules.ResidenceNodeId(playerId);
        // node.yunxi-village 原生支持 explore.gather-ningxue-grass（凝血草）
        const string anchorNode = "node.yunxi-village";

        var aggregate = PlayerAggregate.Create(new PlayerId(playerId), new AccountId(playerId), "洞府修士", BaseTime, catalog.Fingerprint);
        aggregate.SkipTutorial();
        var anchor = catalog.WorldGraph.GetNode(anchorNode);
        var (rx, ry) = DongfuRules.ResidenceCoordinates(anchor.X, anchor.Y);
        aggregate.TravelTo(dongfuNode, rx, ry, anchorNode);
        var nowUnix = BaseTime.ToUnixTimeMilliseconds() / 1000d;

        // 即使灵田也种了凝血草，原生节点存在该采集物时必须优先大地图无限采集且 0 扣灵田
        var pool = new PlayerLingtianPoolState(
            "explore.gather-ningxue-grass", "item.ningxue-grass",
            dongfuNode, 100, 10_000, 100, nowUnix,
            null, 0, 0, 0, 0);
        aggregate.World.LingtianPoolAnchorNodeId = anchorNode;
        aggregate.World.LingtianPools = [pool];
        aggregate.Enqueue(new ActionIntent(new ActionId("explore.gather-ningxue-grass"), 3), BaseTime, catalog.Actions);

        using var runtime = new EcsGameRuntime(catalog, BaseTime);
        runtime.CreatePlayer(aggregate.ExportState());

        await runtime.RunPlayerOnceAsync(playerId, BaseTime.AddSeconds(60));
        var result = runtime.DrainSimulationResult(playerId);
        Assert.NotNull(result);
        Assert.Contains(result!.AssetDeltas, d => d.Asset.ItemId.Value == "item.ningxue-grass" && d.QuantityDelta >= 3);
        Assert.True(result.LingtianConsumptions is null || result.LingtianConsumptions.Count == 0);
    }

    /// <summary>非锚点原生采集经同锚点灵田池放行，按实际产出数量优先消耗洞府池，耗尽再扣宗门池，全空时行动转 Blocked 不触发赶路。</summary>
    [Fact]
    public async Task NonNativeLingtianGathering_DeductsDongfuFirstThenZongmenAndBlocksWhenDepleted()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var playerId = Guid.NewGuid();
        var dongfuNode = DongfuRules.ResidenceNodeId(playerId);
        var zongmenNode = ZongmenRules.ResidenceNodeId(Guid.NewGuid());
        // 云溪村原生不产 item.dark-iron（explore.mine-dark-iron 仅产于清石水滩）
        const string anchorNode = "node.yunxi-village";
        const string nonNativeAction = "explore.mine-dark-iron";
        const string nonNativeItem = "item.dark-iron";

        Assert.DoesNotContain(anchorNode, catalog.Actions.All.Single(a => a.Id.Value == nonNativeAction).AllowedNodeIds!);

        var aggregate = PlayerAggregate.Create(new PlayerId(playerId), new AccountId(playerId), "灵田矿工", BaseTime, catalog.Fingerprint);
        aggregate.SkipTutorial();
        var anchor = catalog.WorldGraph.GetNode(anchorNode);
        var (rx, ry) = DongfuRules.ResidenceCoordinates(anchor.X, anchor.Y);
        aggregate.TravelTo(dongfuNode, rx, ry, anchorNode);
        var nowUnix = BaseTime.ToUnixTimeMilliseconds() / 1000d;

        // 洞府存量 2 + 宗门存量 1 = 总计 3（单轮固定产 1 个乌铁矿）
        var pool = new PlayerLingtianPoolState(
            nonNativeAction, nonNativeItem,
            dongfuNode, 2, 10_000, 0, nowUnix,
            zongmenNode, 1, 10_000, 0, nowUnix);
        aggregate.World.LingtianPoolAnchorNodeId = anchorNode;
        aggregate.World.LingtianPools = [pool];
        aggregate.Enqueue(new ActionIntent(new ActionId(nonNativeAction), 10), BaseTime, catalog.Actions);

        using var runtime = new EcsGameRuntime(catalog, BaseTime);
        runtime.CreatePlayer(aggregate.ExportState());

        // 推进足够久（单轮 6s，300s 足够完成前 3 轮并使第 4 轮因存量耗尽而转 Blocked）
        await runtime.RunPlayerOnceAsync(playerId, BaseTime.AddSeconds(300));
        var result = runtime.DrainSimulationResult(playerId);
        Assert.NotNull(result);

        var ironGained = result!.AssetDeltas
            .Where(d => d.Asset.ItemId.Value == nonNativeItem && d.QuantityDelta > 0)
            .Sum(d => d.QuantityDelta);
        Assert.Equal(3d, ironGained);

        Assert.NotNull(result.LingtianConsumptions);
        var dongfuUsed = result.LingtianConsumptions!.Where(c => c.NodeId == dongfuNode).Sum(c => c.Quantity);
        var zongmenUsed = result.LingtianConsumptions!.Where(c => c.NodeId == zongmenNode).Sum(c => c.Quantity);
        Assert.Equal(2d, dongfuUsed);
        Assert.Equal(1d, zongmenUsed);

        var after = runtime.ExportSnapshot(playerId).State;
        var head = Assert.Single(after.Actions);
        Assert.Equal(ActionQueueStatus.Blocked, head.Status);
        // 依然停留在洞府节点，未自动跑路离开
        Assert.Equal(dongfuNode, after.World.NodeId);
        Assert.Null(after.World.EdgeId);
    }
}
