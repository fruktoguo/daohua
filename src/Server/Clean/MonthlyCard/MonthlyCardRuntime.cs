using Server.Clean.Checkin;
using Server.Clean.Social;

namespace Server.Clean.MonthlyCard;

/// <summary>
/// 月卡运营运行时：封装 Ops 后台查询与直发续期，并在落库后热同步在线玩家 ECS 内存态与邮件/签到红点摘要。
/// </summary>
public sealed class MonthlyCardRuntime(
    PostgresMonthlyCardRepository repository,
    IPlayerRuntime? playerRuntime = null,
    MailRuntime? mailRuntime = null,
    CheckinRuntime? checkinRuntime = null,
    IPlayerSimulationClock? clock = null)
{
    private DateTimeOffset Now => clock?.UtcNow ?? DateTimeOffset.UtcNow;

    /// <summary>Ops 面板查询指定玩家月卡状态。</summary>
    public ValueTask<OpsMonthlyCardInfoDto> GetOpsInfoAsync(
        Guid? targetPlayerId,
        string? targetDisplayName,
        CancellationToken ct = default)
        => repository.GetOpsInfoAsync(targetPlayerId, targetDisplayName, Now, ct);

    /// <summary>Ops 面板直接为玩家开通或续期指定天数月卡，并即时同步在线玩家状态。</summary>
    public async ValueTask<(OpsMonthlyCardInfoDto Info, MonthlyCardActivationResult Outcome)> GrantDaysByOpsAsync(
        Guid? targetPlayerId,
        string? targetDisplayName,
        int days,
        CancellationToken ct = default)
    {
        var result = await repository.GrantDaysByOpsAsync(targetPlayerId, targetDisplayName, days, Now, ct).ConfigureAwait(false);
        var playerId = result.Info.PlayerId;
        if (playerRuntime is not null)
            await playerRuntime.SyncMonthlyCardExpiryAsync(playerId, result.Outcome.State.ExpiresAt, CancellationToken.None).ConfigureAwait(false);
        if (mailRuntime is not null)
            await mailRuntime.PushSummaryAsync(playerId, CancellationToken.None).ConfigureAwait(false);
        if (checkinRuntime is not null)
            await checkinRuntime.PushSummaryAsync(playerId, CancellationToken.None).ConfigureAwait(false);
        return result;
    }
}
