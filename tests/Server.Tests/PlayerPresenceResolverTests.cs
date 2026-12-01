using Domain.Player;
using Protocol;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>统一玩家三态存在感裁决边界：在线优先、严格锚点、恰好上限离线、缺锚保守离线。</summary>
public sealed class PlayerPresenceResolverTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 15, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public void OnlineWinsEvenWhenProjectionHasStaleOfflineAnchor()
    {
        var resolution = PlayerPresenceResolver.Resolve(true, Now - TimeSpan.FromDays(9), Now);
        Assert.Equal(PlayerPresenceStates.Online, resolution.Status);
        Assert.Null(resolution.OfflineSinceUnixMilliseconds);
        Assert.Null(resolution.OfflineIdleDeadlineUnixMilliseconds);
        Assert.Null(resolution.OfflineDurationSeconds);
    }

    [Fact]
    public void IdleBeforeDeadlineCarriesExactAnchorAndDeadline()
    {
        var anchor = Now - PlayerLifecycleRules.OfflineIdleLimit + TimeSpan.FromMinutes(3);
        var resolution = PlayerPresenceResolver.Resolve(false, anchor, Now);
        Assert.Equal(PlayerPresenceStates.Idle, resolution.Status);
        Assert.Equal(anchor.ToUnixTimeMilliseconds(), resolution.OfflineSinceUnixMilliseconds);
        Assert.Equal(anchor.Add(PlayerLifecycleRules.OfflineIdleLimit).ToUnixTimeMilliseconds(), resolution.OfflineIdleDeadlineUnixMilliseconds);
        Assert.Null(resolution.OfflineDurationSeconds);
    }

    [Fact]
    public void ExactDeadlineIsOfflineAndDurationStartsAtFullIdleLimit()
    {
        var anchor = Now - PlayerLifecycleRules.OfflineIdleLimit;
        var resolution = PlayerPresenceResolver.Resolve(false, anchor, Now);
        Assert.Equal(PlayerPresenceStates.Offline, resolution.Status);
        Assert.Equal((long)PlayerLifecycleRules.OfflineIdleLimit.TotalSeconds, resolution.OfflineDurationSeconds);
    }

    [Fact]
    public void MissingAnchorIsOfflineWithoutFabricatedDuration()
    {
        var resolution = PlayerPresenceResolver.Resolve(false, null, Now);
        Assert.Equal(PlayerPresenceStates.Offline, resolution.Status);
        Assert.Null(resolution.OfflineSinceUnixMilliseconds);
        Assert.Null(resolution.OfflineIdleDeadlineUnixMilliseconds);
        Assert.Null(resolution.OfflineDurationSeconds);
    }

    [Fact]
    public void FutureAnchorDoesNotProduceNegativeOfflineDuration()
    {
        var anchor = Now + TimeSpan.FromMinutes(2);
        var resolution = PlayerPresenceResolver.Resolve(false, anchor, Now);
        Assert.Equal(PlayerPresenceStates.Idle, resolution.Status);
        Assert.Null(resolution.OfflineDurationSeconds);
    }
}
