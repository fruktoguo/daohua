using System.Text.Json;
using Protocol;

namespace Server.Clean.Checkin;

/// <summary>
/// 每日签到核心运行时：
/// - 查询当前签到摘要/状态；
/// - 领取后调用 <see cref="IPlayerRuntime.ReloadWalletAndNotifyAsync"/> 热刷新在线角色 ECS 内存钱包并推送增量快照。
/// </summary>
public sealed class CheckinRuntime(
    PostgresCheckinRepository repository,
    IPlayerRuntime? playerRuntime = null,
    IPlayerSimulationClock? clock = null,
    SessionRegistry? sessions = null)
{
    private DateTimeOffset Now => clock?.UtcNow ?? DateTimeOffset.UtcNow;

    /// <summary>获取 WS 握手用的轻量签到摘要。</summary>
    public ValueTask<CheckinSummaryDto> GetSummaryAsync(
        Guid playerId,
        bool? knownIsBot = null,
        CancellationToken ct = default)
        => repository.GetSummaryAsync(playerId, Now, knownIsBot, ct);

    /// <summary>向在线非机器人玩家单推最新签到摘要（含月卡状态）。</summary>
    public async ValueTask PushSummaryAsync(Guid playerId, CancellationToken ct = default)
    {
        if (sessions is null) return;
        var targets = sessions.SnapshotSessions(playerId);
        if (targets.Count == 0 || targets.All(s => s.IsBot)) return;
        var summary = await GetSummaryAsync(playerId, knownIsBot: false, ct).ConfigureAwait(false);
        var bytes = (ReadOnlyMemory<byte>)JsonSerializer.SerializeToUtf8Bytes(summary, ProtocolJson.Options);
        foreach (var session in targets)
        {
            if (session.IsBot) continue;
            try
            {
                session.TrySendDroppableEnvelope(WireMessageType.CheckinSummary, Guid.NewGuid(), bytes);
            }
            catch
            {
                // 单连接发送异常隔离，不中断同玩家其他在线会话接收摘要。
            }
        }
    }

    /// <summary>查询完整每日签到状态。</summary>
    public ValueTask<CheckinStatusDto> GetStatusAsync(Guid playerId, CancellationToken ct = default)
        => repository.GetStatusAsync(playerId, Now, ct);

    /// <summary>领取今日签到奖励，成功后热刷新在线玩家内存钱包。</summary>
    public async ValueTask<CheckinClaimResponseDto> ClaimAsync(Guid playerId, CancellationToken ct = default)
    {
        var result = await repository.ClaimAsync(playerId, Now, unitRandom: null, ct).ConfigureAwait(false);
        if (result.Claimed)
        {
            if (playerRuntime is not null)
                await playerRuntime.ReloadWalletAndNotifyAsync(playerId, CancellationToken.None).ConfigureAwait(false);
            await PushSummaryAsync(playerId, CancellationToken.None).ConfigureAwait(false);
        }
        return result;
    }
}
