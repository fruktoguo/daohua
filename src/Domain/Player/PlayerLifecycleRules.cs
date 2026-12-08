namespace Domain.Player;

/// <summary>
/// 玩家三态生命周期规则常量：离线挂机与彻底离线的共同边界。
/// 规则常量不可配置——离线收益上限与生命周期判定必须全服一致。
/// </summary>
public static class PlayerLifecycleRules
{
    /// <summary>基础离线收益上限：自离线锚点起最多结算 48 小时挂机收益；同时也是无月卡玩家的彻底离线判定边界。</summary>
    public static readonly TimeSpan OfflineIdleLimit = TimeSpan.FromHours(48);

    /// <summary>月卡生效期间的离线收益上限：72 小时。</summary>
    public static readonly TimeSpan MonthlyCardOfflineIdleLimit = TimeSpan.FromHours(72);

    /// <summary>全服最高离线收益上限（供批算耗时估算与单次推进保险丝使用）。</summary>
    public static readonly TimeSpan MaxOfflineIdleLimit = MonthlyCardOfflineIdleLimit;

    /// <summary>
    /// 按离线锚点与月卡到期时刻裁决当前适用的离线挂机时长上限：
    /// 若离线锚点（缺失时取回退锚点）处于月卡有效期内，返回 72 小时，否则返回 48 小时。
    /// </summary>
    public static TimeSpan ResolveOfflineIdleLimit(
        DateTimeOffset? offlineSince,
        DateTimeOffset fallbackAnchor,
        DateTimeOffset? monthlyCardExpiresAt)
    {
        if (monthlyCardExpiresAt is not { } expiresAt)
            return OfflineIdleLimit;
        var anchor = offlineSince ?? fallbackAnchor;
        return expiresAt > anchor ? MonthlyCardOfflineIdleLimit : OfflineIdleLimit;
    }

    /// <summary>
    /// 计算强制彻底离线锚点：早于 <see cref="MaxOfflineIdleLimit"/> 1 秒，确保无论有无月卡，
    /// 后续模拟推进、冷挂机扫描、离线斗法留驻与组队看门狗均立即将其判定为彻底离线（0 秒后续离线挂机收益）。
    /// </summary>
    public static DateTimeOffset ComputeForcedCompletelyOfflineAnchor(DateTimeOffset now)
        => now - MaxOfflineIdleLimit - TimeSpan.FromSeconds(1);
}
