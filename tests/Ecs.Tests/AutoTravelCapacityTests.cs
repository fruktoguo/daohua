using DaoHua.Ecs;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

public sealed class AutoTravelCapacityTests
{
    private static readonly DateTimeOffset Start = DateTimeOffset.UnixEpoch.AddYears(56);

    /// <summary>异地专属采集与本地也能执行的指定地点打坐，均须等出空位再出发，不能删掉或轮转预约。</summary>
    [Theory]
    [InlineData("explore.chop-peach-wood", false)]
    [InlineData("cultivation.draw-qi", true)]
    public async Task FullQueueParksUntilSlotFreedAndResumesOriginalAction(string action, bool loop)
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "满队赶路", Start, data.Fingerprint);
        player.SkipTutorial();
        player.TravelTo("node.yunxi-village");
        player.SetQueuePaused(true);
        player.SetAutoTravelEnabled(true);
        player.SetLoopEnabled(loop);
        player.Enqueue(new(new ActionId(action), -1, AnchorNodeId: "node.peach-forest"), Start, data.Actions);
        for (var i = 1; i < PlayerAggregate.MaxActionQueueLength; i++)
            player.Enqueue(new(new ActionId("cultivation.draw-qi")), Start, data.Actions);
        player.SetQueuePaused(false);
        player.SetPresence(PresenceState.Offline, Start);
        var ids = player.Actions.Select(a => a.Id).ToArray();

        using var runtime = new EcsGameRuntime(data, Start);
        var id = runtime.CreatePlayer(player.ExportState());
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(10));
        var parked = runtime.ExportSnapshot(id).State;
        Assert.Equal(Start.AddSeconds(10), parked.LastSimulatedAt);
        Assert.Equal(ids, parked.Actions.Select(a => a.Id));
        Assert.Equal(ActionQueueStatus.Blocked, parked.Actions[0].Status);
        Assert.Single(runtime.DrainSimulationEvents(id), e => e.Code == "action.blocked");

        // 重载时仍满队，补算不抛错也不重复提示；主动删除队尾后，下一拍自动插队。
        using var restored = new EcsGameRuntime(data, parked.LastSimulatedAt);
        restored.CreatePlayer(parked);
        await restored.RunPlayerOnceAsync(id, Start.AddSeconds(11));
        Assert.DoesNotContain(restored.DrainSimulationEvents(id), e => e.Code == "action.blocked");
        Assert.True(restored.RemoveAction(id, ids[^1]));
        await restored.RunPlayerOnceAsync(id, Start.AddSeconds(12));
        var travelling = restored.ExportSnapshot(id).State.Actions;
        Assert.Equal("world.travel", travelling[0].Intent.ActionId.Value);
        Assert.Equal(ids[..^1], travelling.Skip(1).Select(a => a.Id));
        await restored.RunPlayerOnceAsync(id, Start.AddSeconds(36));
        var arrived = restored.ExportSnapshot(id).State;
        Assert.Equal("node.peach-forest", arrived.World.NodeId);
        Assert.Equal(ids[..^1], arrived.Actions.Select(a => a.Id));
        Assert.True(arrived.Actions[0].CompletedRepeats > 0);
        Assert.Equal(-1, arrived.Actions[0].RemainingRepeats);
    }
}
