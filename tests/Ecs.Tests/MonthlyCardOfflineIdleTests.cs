using DaoHua.Ecs;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

public sealed class MonthlyCardOfflineIdleTests
{
    private static readonly DateTimeOffset StartTime = new(2026, 12, 6, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task OfflineSimulation_CapsAt48hWithoutCard_And72hWithActiveCard()
    {
        var actions = new ActionCatalog([
            new(new("test.cultivate"), "打坐", ActionKind.Cultivation, 60, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 10)])
        ]);
        var catalog = new GameDataCatalog("test", "test", actions);

        var withoutCard = PlayerAggregate.Create(
            new PlayerId(Guid.Parse("70000000-0000-4000-8000-000000000001")),
            new AccountId(Guid.Parse("80000000-0000-4000-8000-000000000001")),
            "无月卡修士",
            StartTime,
            catalog.Fingerprint);
        withoutCard.SetPresence(PresenceState.Online, StartTime);
        withoutCard.SetPresence(PresenceState.Offline, StartTime);
        withoutCard.Enqueue(new(new("test.cultivate"), -1), StartTime, actions);

        var withCard = PlayerAggregate.Create(
            new PlayerId(Guid.Parse("70000000-0000-4000-8000-000000000002")),
            new AccountId(Guid.Parse("80000000-0000-4000-8000-000000000002")),
            "月卡修士",
            StartTime,
            catalog.Fingerprint);
        withCard.SetMonthlyCardExpiresAt(StartTime.AddDays(30));
        withCard.SetPresence(PresenceState.Online, StartTime);
        withCard.SetPresence(PresenceState.Offline, StartTime);
        withCard.Enqueue(new(new("test.cultivate"), -1), StartTime, actions);

        using var runtime = new EcsGameRuntime(catalog, StartTime);
        var id1 = runtime.CreatePlayer(withoutCard.ExportState());
        var id2 = runtime.CreatePlayer(withCard.ExportState());

        var target = StartTime.AddHours(80);
        await runtime.RunPlayerOnceAsync(id1, target);
        await runtime.RunPlayerOnceAsync(id2, target);

        var snap1 = runtime.ExportSnapshot(id1);
        var snap2 = runtime.ExportSnapshot(id2);

        // 60s 一轮，48h = 2880 轮，72h = 4320 轮
        Assert.Equal(2880d, snap1.State.Progression.CompletedActions);
        Assert.Equal(4320d, snap2.State.Progression.CompletedActions);
        Assert.Equal(target, snap1.State.LastSimulatedAt);
        Assert.Equal(target, snap2.State.LastSimulatedAt);
    }
}
