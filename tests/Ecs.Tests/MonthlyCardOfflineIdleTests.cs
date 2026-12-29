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
        // 断线后第 1 小时到期，整次补算仍按断线时有效的月卡计算。
        withCard.SetMonthlyCardExpiresAt(StartTime.AddHours(1));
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
        var regular = Assert.Single(runtime.DrainSimulationEvents(id1), e => e.Code == "offline.capped");
        var monthly = Assert.Single(runtime.DrainSimulationEvents(id2), e => e.Code == "offline.capped");
        Assert.Contains("48 小时", regular.Message);
        Assert.Contains("72 小时", monthly.Message);
        var reference = SimulationEngine.AdvanceTo(withCard, target, catalog);
        Assert.Equal(monthly, Assert.Single(reference.Events, e => e.Code == "offline.capped"));
        await runtime.RunPlayerOnceAsync(id2, target.AddHours(1));
        Assert.DoesNotContain(runtime.DrainSimulationEvents(id2), e => e.Code == "offline.capped");
    }

    [Fact]
    public async Task NearMaximumTimestampCanAdvanceWithoutOverflowingTheOfflineFuse()
    {
        var catalog = DuelTagFixture.Catalog;
        var from = DateTimeOffset.MaxValue.AddHours(-1);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "时间上界", from, catalog.Fingerprint);
        var target = from.AddSeconds(1);
        using var runtime = new EcsGameRuntime(catalog, from);
        var id = runtime.CreatePlayer(player);
        await runtime.RunPlayerOnceAsync(id, target);
        Assert.Equal(target, runtime.ExportSnapshot(id).State.LastSimulatedAt);
        Assert.Equal(target, SimulationEngine.AdvanceTo(player, target, catalog).To);
    }
}
