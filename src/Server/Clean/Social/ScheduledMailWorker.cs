namespace Server.Clean.Social;

/// <summary>
/// 定时与循环邮件后台派发托管服务：
/// - 启动后立即检查一次（自动补发停服期间到期的预约计划）；
/// - 之后每 10 秒轮询一次 `social.scheduled_mails` 活跃到期索引，每条计划在单事务内原子发信并推进下次触发时刻；
/// - 仅在 Api 进程角色装配（非回放基准模式），与 <see cref="MailRuntime"/> 同进程协同刷新广播缓存并推送在线红点。
/// </summary>
public sealed class ScheduledMailWorker(
    MailRuntime mailRuntime,
    ILogger<ScheduledMailWorker> logger) : BackgroundService
{
    private static readonly TimeSpan s_pollInterval = TimeSpan.FromSeconds(10);
    private readonly LogThrottle _errorLog = new(TimeSpan.FromMinutes(1));

    /// <summary>执行启动首次补扫与周期轮询派发主循环。</summary>
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await TryProcessDueOnceAsync(stoppingToken).ConfigureAwait(false);

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(s_pollInterval, stoppingToken).ConfigureAwait(false);
                await TryProcessDueOnceAsync(stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                if (_errorLog.TryAcquire())
                    logger.LogError(ex, "ScheduledMailWorker 周期轮询异常，将在下个检查周期重试。");
            }
        }
    }

    private async Task TryProcessDueOnceAsync(CancellationToken stoppingToken)
    {
        try
        {
            var dispatched = await mailRuntime.ProcessDueScheduledMailsAsync(
                now: null,
                maxBatch: MailRules.MaxSchedulesPerDispatchBatch,
                ct: stoppingToken).ConfigureAwait(false);
            if (dispatched.Count > 0)
            {
                logger.LogInformation(
                    "定时邮件已派发 {Count} 条计划（示例 scheduleId={FirstScheduleId}, mailKey={FirstMailKey}）。",
                    dispatched.Count,
                    dispatched[0].ScheduleId,
                    dispatched[0].DispatchedMailKey ?? "<failed>");
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 宿主停机取消，正常退出
        }
        catch (Exception ex)
        {
            if (_errorLog.TryAcquire())
                logger.LogError(ex, "ScheduledMailWorker 派发到期邮件计划失败，将在下个检查周期重试。");
        }
    }
}
