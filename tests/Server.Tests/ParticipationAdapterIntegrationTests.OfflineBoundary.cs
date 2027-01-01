using System.Text.Json;
using Domain.Persistence;
using Domain.Player;
using Protocol;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

public sealed partial class ParticipationAdapterIntegrationTests
{
    /// <summary>同一冻结名册中，普通成员和断线时有月卡的成员分别剩余 30 秒或 90 秒；最后下线的是队长。</summary>
    private static async Task<(SocialRuntime Social, Guid First, DateTimeOffset Deadline)> PrepareOfflineBoundaryAsync(
        Fixture fixture, bool monthlyFirst)
    {
        var social = await fixture.CreateSocialRuntimeAsync();
        var ordinary = fixture.Players[1];
        var monthly = fixture.Players[2];
        var deadline = fixture.StartedAt.AddSeconds(30);
        var later = deadline.AddMinutes(1);
        var monthlyAnchor = (monthlyFirst ? deadline : later) - PlayerLifecycleRules.MonthlyCardOfflineIdleLimit;
        var ordinaryAnchor = (monthlyFirst ? later : deadline) - PlayerLifecycleRules.OfflineIdleLimit;
        // 月卡在本次断线时有效，检查时已过期，不能改按 48 小时倒推。
        await fixture.Adapter.SyncMonthlyCardExpiryAsync(monthly, monthlyAnchor.AddHours(1));
        await TakeOfflineAsync(fixture, monthly, monthlyAnchor);
        await TakeOfflineAsync(fixture, ordinary, ordinaryAnchor);
        await TakeOfflineAsync(fixture, fixture.Players[0], fixture.StartedAt);
        var checkpoint = (await fixture.Store.LoadAsync(fixture.SessionId))!;
        Assert.Equal(ActionParticipationInventoryMode.Offline,
            JsonSerializer.Deserialize<ActionParticipationSessionDocument>(checkpoint.StateJson, PersistenceJson.Options)!.InventoryMode);
        Assert.Equal(deadline, await fixture.Store.GetOfflineExpiryAsync(fixture.SessionId, PlayerLifecycleRules.OfflineIdleLimit, []));
        return (social, monthlyFirst ? monthly : ordinary, deadline);
    }

    [Fact]
    public async Task OfflineBoundary_WatchdogEvictsBeforeBatchButEndsAtFirstDeadline()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (social, first, deadline) = await PrepareOfflineBoundaryAsync(fixture, monthlyFirst: false);
        fixture.Clock.AdvanceTo(deadline.AddSeconds(35));
        // 保持看门狗的真实顺序：先逐出已到期成员，再处理全员离线批算。
        await social.EvictOfflinePartyMembersAsync(PlayerLifecycleRules.OfflineIdleLimit);
        Assert.Null(await fixture.Social.GetPartyIdAsync(first));
        await social.AdvanceOfflineSessionsAsync(TimeSpan.FromHours(1));
        var ended = (await fixture.Store.LoadAsync(fixture.SessionId))!;
        Assert.Equal((deadline, deadline, "member-offline-timeout"),
            (ended.LastSimulatedAt, ended.EndedAt, ended.EndReason));
    }

    [Fact]
    public async Task OfflineBoundary_ExpiredMemberReconnectsFirstAndSettlesBeforeAttach()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (social, first, deadline) = await PrepareOfflineBoundaryAsync(fixture, monthlyFirst: true);
        fixture.Clock.AdvanceTo(deadline.AddSeconds(35));
        // 握手在个人装载、清空断线锚点之前就必须结清旧离线区间。
        await using var connection = await social.PrepareConnectionAsync(first);
        var ended = (await fixture.Store.LoadAsync(fixture.SessionId))!;
        Assert.Equal((deadline, deadline, "member-offline-timeout"),
            (ended.LastSimulatedAt, ended.EndedAt, ended.EndReason));
    }

    [Fact]
    public async Task OfflineBoundary_ReconnectedBeforeExpiryCanEndAtActualUnreadyTime()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (social, first, deadline) = await PrepareOfflineBoundaryAsync(fixture, monthlyFirst: false);
        fixture.Clock.AdvanceTo(deadline.AddSeconds(-10));
        await using (await social.PrepareConnectionAsync(first))
        {
            var snapshot = await fixture.Adapter.AttachConnectionAsync(first);
            await fixture.Presence.RegisterAsync(first, snapshot.DisplayName, snapshot.State.World.NodeId);
        }
        fixture.Clock.AdvanceTo(deadline.AddSeconds(35));
        Assert.True((await social.ApplyAsync(first, await fixture.ReadinessAsync(first, SocialActions.PartyUnready))).Success);
        var ended = (await fixture.Store.LoadAsync(fixture.SessionId))!;
        Assert.Equal((fixture.Clock.UtcNow, fixture.Clock.UtcNow, "member-unready"),
            (ended.LastSimulatedAt, ended.EndedAt, ended.EndReason));
    }

    [Fact]
    public async Task OfflineBoundary_BackdatedDeadlineEndsAtLastCommittedCheckpoint()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (social, first, _) = await PrepareOfflineBoundaryAsync(fixture, monthlyFirst: false);
        // 强制彻底离线的人工锚点早于既有检查点；已提交的区间不能回退，也不能再算到扫描时刻。
        await fixture.Adapter.ForceCompletelyOfflineAsync(first, fixture.StartedAt);
        fixture.Clock.AdvanceTo(fixture.StartedAt.AddSeconds(10));
        await social.EvictOfflinePartyMembersAsync(PlayerLifecycleRules.OfflineIdleLimit);
        var ended = (await fixture.Store.LoadAsync(fixture.SessionId))!;
        Assert.Equal((fixture.StartedAt, fixture.StartedAt, "member-offline-timeout"),
            (ended.LastSimulatedAt, ended.EndedAt, ended.EndReason));
    }
}
