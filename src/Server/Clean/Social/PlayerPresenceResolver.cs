using Domain.Player;
using Protocol;

namespace Server.Clean.Social;

/// <summary>玩家三态存在感解析结果；时间字段均为 Unix 毫秒。</summary>
public readonly record struct PlayerPresenceResolution(
    string Status,
    long? OfflineSinceUnixMilliseconds,
    long? OfflineIdleDeadlineUnixMilliseconds,
    long? OfflineDurationSeconds);

/// <summary>
/// 玩家三态存在感统一裁决：在线位优先；非在线只按真实断线锚点与
/// <see cref="PlayerLifecycleRules.OfflineIdleLimit"/> 判定，锚点缺失时保守判彻底离线。
/// </summary>
public static class PlayerPresenceResolver
{
    /// <summary>结合实时在线态、断线锚点、当前时刻与月卡延长权益，裁决玩家当前三态存在感及离线挂机截止时间。</summary>
    public static PlayerPresenceResolution Resolve(
        bool online,
        DateTimeOffset? offlineSince,
        DateTimeOffset now,
        DateTimeOffset? monthlyCardExpiresAt = null)
    {
        if (online) return new(PlayerPresenceStates.Online, null, null, null);
        if (offlineSince is not { } anchor) return new(PlayerPresenceStates.Offline, null, null, null);

        var limit = PlayerLifecycleRules.ResolveOfflineIdleLimit(anchor, anchor, monthlyCardExpiresAt);
        var deadline = anchor.Add(limit);
        var sinceMs = anchor.ToUnixTimeMilliseconds();
        var deadlineMs = deadline.ToUnixTimeMilliseconds();
        if (now < deadline)
            return new(PlayerPresenceStates.Idle, sinceMs, deadlineMs, null);

        var elapsed = now - anchor;
        if (elapsed < TimeSpan.Zero) elapsed = TimeSpan.Zero;
        return new(PlayerPresenceStates.Offline, sinceMs, deadlineMs, (long)Math.Floor(elapsed.TotalSeconds));
    }
}
