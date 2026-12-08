using DaoHua.Ecs;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Protocol;
using Server.Clean.AccountAbuse;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 同设备单活限制下的「强制彻底离线」回归测试：
/// 验证无论原状态是在线还是离线挂机（含月卡 72h 场景），被强制彻底离线后均立即停止后续离线挂机推进、
/// 保留原有行动队列配置，且协议层 HelloResponse 往返完整携带被下线账号列表。
/// </summary>
[Collection("ECS telemetry")]
public sealed class ForceCompletelyOfflineTests
{
    private static readonly DateTimeOffset BaseTime = new(2026, 12, 8, 8, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ForceCompletelyOffline_StopsOfflineIdleGains_AndPreservesQueue(bool withMonthlyCard)
    {
        var gameData = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(gameData, BaseTime);
        var playerId = Guid.NewGuid();
        var aggregate = PlayerAggregate.Create(
            new PlayerId(playerId),
            new AccountId(Guid.NewGuid()),
            "青云子",
            BaseTime,
            gameData.Fingerprint);
        if (withMonthlyCard)
            aggregate.SetMonthlyCardExpiresAt(BaseTime.AddDays(30));

        // 排入一条持续修炼行动，模拟正在挂机的角色。
        var cultivation = gameData.Actions.All.First(action => action.Kind == ActionKind.Cultivation);
        aggregate.Enqueue(new ActionIntent(cultivation.Id, -1), BaseTime, gameData.Actions);

        runtime.CreatePlayer(aggregate.ExportState(), []);
        // 先在线推进 30 秒，确认正常挂机有收益。
        await runtime.RunPlayerOnceAsync(playerId, BaseTime.AddSeconds(30));
        var beforeOffline = runtime.ExportSnapshot(playerId).State;
        var expBefore = beforeOffline.Progression.Experience;
        Assert.True(expBefore > 0);
        Assert.Single(beforeOffline.Actions);

        // 触发同设备切号强制彻底离线。
        var switchTime = BaseTime.AddSeconds(30);
        runtime.ForceCompletelyOffline(playerId, switchTime);
        var forcedState = runtime.ExportSnapshot(playerId).State;
        Assert.Equal(PresenceState.Offline, forcedState.Presence);
        Assert.Equal(PlayerLifecycleRules.ComputeForcedCompletelyOfflineAnchor(switchTime), forcedState.OfflineSinceAt);

        // 模拟 6 小时后玩家重新登录：必须产生 0 收益，不发假 48h 上限事件，队列保留，时钟推进到重登时刻。
        var reloginTime = switchTime.AddHours(6);
        await runtime.RunPlayerOnceAsync(playerId, reloginTime);
        var afterRelogin = runtime.ExportSnapshot(playerId).State;
        var events = runtime.DrainSimulationEvents(playerId);

        Assert.Equal(reloginTime, afterRelogin.LastSimulatedAt);
        Assert.Equal(expBefore, afterRelogin.Progression.Experience);
        Assert.Single(afterRelogin.Actions);
        Assert.DoesNotContain(events, e => e.Code == "offline.capped");
    }

    [Fact]
    public void PlayerAggregate_ForceCompletelyOffline_OverridesExistingOfflineIdleAnchor()
    {
        var gameData = GameDataCatalog.LoadEmbedded();
        var aggregate = PlayerAggregate.Create(
            new PlayerId(Guid.NewGuid()),
            new AccountId(Guid.NewGuid()),
            "玄微子",
            BaseTime,
            gameData.Fingerprint);

        // 先普通断线进入离线挂机态（锚点为 BaseTime + 10m）。
        aggregate.SetPresence(PresenceState.Offline, BaseTime.AddMinutes(10));
        Assert.Equal(BaseTime.AddMinutes(10), aggregate.OfflineSinceAt);

        // 1 小时后在同设备登录其他账号，强制将该离线挂机账号转为彻底离线。
        var forceAt = BaseTime.AddHours(1);
        aggregate.ForceCompletelyOffline(forceAt);

        Assert.Equal(PresenceState.Offline, aggregate.Presence);
        Assert.Equal(PlayerLifecycleRules.ComputeForcedCompletelyOfflineAnchor(forceAt), aggregate.OfflineSinceAt);
    }

    [Fact]
    public void HelloResponse_WithEvictedAccounts_RoundTripsAndMergesDistinct()
    {
        var p1 = Guid.NewGuid();
        var p2 = Guid.NewGuid();
        var a1 = new EvictedDeviceAccountDto(p1, "user_alpha", "清风");
        var a2 = new EvictedDeviceAccountDto(p2, "user_beta", "明月");

        var merged = DeviceSingleActiveCoordinator.MergeEvicted([a1], [a1, a2]);
        Assert.NotNull(merged);
        Assert.Equal(2, merged!.Count);

        var response = new HelloResponse(
            "1.0.0",
            ProtocolConstants.CurrentVersion,
            "fp-test",
            1,
            new AntiMultiOpenConfigDto(true),
            new PresenceStatsDto(1, 0),
            merged);
        var encoded = WireEnvelopeCodec.EncodeJson(WireMessageType.HelloAck, Guid.NewGuid(), 1, response);
        Assert.True(WireEnvelopeCodec.TryDecode(encoded, out var envelope));
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<HelloResponse>(envelope, out var decoded));
        Assert.NotNull(decoded?.EvictedAccounts);
        Assert.Equal(2, decoded!.EvictedAccounts!.Count);
        Assert.Contains(decoded.EvictedAccounts, item => item.PlayerId == p1 && item.Account == "user_alpha" && item.DisplayName == "清风");
        Assert.Contains(decoded.EvictedAccounts, item => item.PlayerId == p2 && item.Account == "user_beta" && item.DisplayName == "明月");
    }
}
