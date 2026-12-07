namespace Server.Clean.Social;

/// <summary>
/// 定时邮件参数规范化与日历周期推进计算器（纯函数，无 IO）：
/// - 支持 `once`（单次）、`daily`（每天）、`weekly`（每周）、`monthly`（每月）四种调度模式；
/// - 基于 `anchorAt` 与指定时区（默认 `Asia/Shanghai`）按本地日历推进，避免月末 29/30/31 日在小月之后永久漂移；
/// - 停服跨多周期恢复时，直接定位至严格晚于 `afterUtc` 的下一个未来周期，防止连发轰炸。
/// </summary>
public static class MailScheduleCalculator
{
    /// <summary>定时邮件类型：全服群发公告。</summary>
    public const string MailKindBroadcast = "broadcast";
    /// <summary>定时邮件类型：个人定向邮件。</summary>
    public const string MailKindPersonal = "personal";

    /// <summary>调度频率：仅执行一次。</summary>
    public const string RecurrenceOnce = "once";
    /// <summary>调度频率：按目标时区每日执行。</summary>
    public const string RecurrenceDaily = "daily";
    /// <summary>调度频率：按目标时区每周执行。</summary>
    public const string RecurrenceWeekly = "weekly";
    /// <summary>调度频率：按目标时区每月同日（小月自动截断月末）执行。</summary>
    public const string RecurrenceMonthly = "monthly";

    /// <summary>调度状态：运行中。</summary>
    public const string StatusActive = "active";
    /// <summary>调度状态：已暂停。</summary>
    public const string StatusPaused = "paused";
    /// <summary>调度状态：已执行完毕（单次或达到截止次数/时间）。</summary>
    public const string StatusCompleted = "completed";
    /// <summary>调度状态：已人工取消。</summary>
    public const string StatusCancelled = "cancelled";

    /// <summary>校验并规范化邮件类型（broadcast / personal）。</summary>
    public static string NormalizeMailKind(string? rawKind)
    {
        var normalized = (rawKind ?? string.Empty).Trim().ToLowerInvariant();
        return normalized switch
        {
            MailKindBroadcast => MailKindBroadcast,
            MailKindPersonal => MailKindPersonal,
            _ => throw new MailOperationException(
                MailOperationFailure.InvalidArgument,
                "邮件类型仅支持 broadcast（全服群发）或 personal（个人定向）。")
        };
    }

    /// <summary>校验并规范化循环模式（once / daily / weekly / monthly）；缺省为 once。</summary>
    public static string NormalizeRecurrence(string? rawRecurrence)
    {
        if (string.IsNullOrWhiteSpace(rawRecurrence))
            return RecurrenceOnce;

        var normalized = rawRecurrence.Trim().ToLowerInvariant();
        return normalized switch
        {
            RecurrenceOnce => RecurrenceOnce,
            RecurrenceDaily => RecurrenceDaily,
            RecurrenceWeekly => RecurrenceWeekly,
            RecurrenceMonthly => RecurrenceMonthly,
            _ => throw new MailOperationException(
                MailOperationFailure.InvalidArgument,
                "循环模式仅支持 once（单次）、daily（每天）、weekly（每周）或 monthly（每月）。")
        };
    }

    /// <summary>校验并规范化状态过滤参数；留空返回 null 表示查询全部状态。</summary>
    public static string? NormalizeStatusFilter(string? rawStatus)
    {
        if (string.IsNullOrWhiteSpace(rawStatus))
            return null;

        var normalized = rawStatus.Trim().ToLowerInvariant();
        return normalized switch
        {
            StatusActive => StatusActive,
            StatusPaused => StatusPaused,
            StatusCompleted => StatusCompleted,
            StatusCancelled => StatusCancelled,
            _ => throw new MailOperationException(
                MailOperationFailure.InvalidArgument,
                "状态筛选仅支持 active、paused、completed 或 cancelled。")
        };
    }

    /// <summary>解析日历时区（缺省为 Asia/Shanghai），同时兼容 IANA 与系统时区 ID。</summary>
    public static (string TimeZoneId, TimeZoneInfo TimeZone) ResolveTimeZone(string? rawTimeZoneId)
    {
        var id = string.IsNullOrWhiteSpace(rawTimeZoneId)
            ? MailRules.DefaultScheduleTimeZoneId
            : rawTimeZoneId.Trim();
        if (id.Length > 64)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "时区标识长度不能超过 64 字符。");

        try
        {
            var tz = TimeZoneInfo.FindSystemTimeZoneById(id);
            return (id, tz);
        }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            throw new MailOperationException(MailOperationFailure.InvalidArgument, $"无法识别的时区标识：{id}");
        }
    }

    /// <summary>
    /// 计算在完成第 <paramref name="completedRuns"/> 次派发（时刻 <paramref name="afterUtc"/>）之后的下一次触发 UTC 时刻。
    /// 若已达到次数上限、超过截止时刻或为单次任务，则返回 null（调用方据此将计划转为 completed）。
    /// </summary>
    public static DateTimeOffset? ComputeNextRunAfter(
        DateTimeOffset anchorAt,
        string recurrence,
        TimeZoneInfo timeZone,
        DateTimeOffset afterUtc,
        DateTimeOffset? endAt,
        int? maxRuns,
        int completedRuns)
    {
        if (string.Equals(recurrence, RecurrenceOnce, StringComparison.Ordinal))
            return null;

        if (maxRuns is { } limit && completedRuns >= limit)
            return null;

        var anchorLocal = TimeZoneInfo.ConvertTime(anchorAt, timeZone);
        var afterLocal = TimeZoneInfo.ConvertTime(afterUtc, timeZone);
        var anchorTime = anchorLocal.TimeOfDay;

        DateTimeOffset candidate = recurrence switch
        {
            RecurrenceDaily => ComputeNextDaily(anchorLocal, anchorTime, afterLocal, afterUtc, timeZone),
            RecurrenceWeekly => ComputeNextWeekly(anchorLocal, anchorTime, afterLocal, afterUtc, timeZone),
            RecurrenceMonthly => ComputeNextMonthly(anchorLocal, anchorTime, afterLocal, afterUtc, timeZone),
            _ => throw new MailOperationException(MailOperationFailure.InvalidArgument, $"未知循环模式：{recurrence}")
        };

        if (endAt is { } end && candidate > end)
            return null;

        return candidate;
    }

    private static DateTimeOffset ComputeNextDaily(
        DateTimeOffset anchorLocal,
        TimeSpan anchorTime,
        DateTimeOffset afterLocal,
        DateTimeOffset afterUtc,
        TimeZoneInfo timeZone)
    {
        // O(1) 定位起点日期：取锚点日期与当前日期较晚者，并向前回退 1 天以覆盖跨偏移边界。
        var startDate = afterLocal.Date > anchorLocal.Date ? afterLocal.Date.AddDays(-1) : anchorLocal.Date;
        for (var i = 0; i < 4; i++)
        {
            var d = startDate.AddDays(i);
            if (d < anchorLocal.Date) continue;
            var utc = ConvertLocalToUtc(d.Add(anchorTime), timeZone);
            if (utc > afterUtc)
                return utc;
        }
        return ConvertLocalToUtc(afterLocal.Date.AddDays(2).Add(anchorTime), timeZone);
    }

    private static DateTimeOffset ComputeNextWeekly(
        DateTimeOffset anchorLocal,
        TimeSpan anchorTime,
        DateTimeOffset afterLocal,
        DateTimeOffset afterUtc,
        TimeZoneInfo timeZone)
    {
        var baseDate = afterLocal.Date > anchorLocal.Date ? afterLocal.Date : anchorLocal.Date;
        var deltaDays = ((int)anchorLocal.DayOfWeek - (int)baseDate.DayOfWeek + 7) % 7;
        var candidateDate = baseDate.AddDays(deltaDays);
        if (candidateDate < anchorLocal.Date)
            candidateDate = anchorLocal.Date;

        var utc = ConvertLocalToUtc(candidateDate.Add(anchorTime), timeZone);
        if (utc <= afterUtc)
            utc = ConvertLocalToUtc(candidateDate.AddDays(7).Add(anchorTime), timeZone);
        return utc;
    }

    private static DateTimeOffset ComputeNextMonthly(
        DateTimeOffset anchorLocal,
        TimeSpan anchorTime,
        DateTimeOffset afterLocal,
        DateTimeOffset afterUtc,
        TimeZoneInfo timeZone)
    {
        var anchorTotalMonths = anchorLocal.Year * 12 + (anchorLocal.Month - 1);
        var afterTotalMonths = afterLocal.Year * 12 + (afterLocal.Month - 1);
        var startOffset = Math.Max(0, afterTotalMonths - anchorTotalMonths - 1);

        // 始终基于 anchorLocal.Day 计算，遇到 2 月或 30 天小月自动钳制，大月自动恢复原日号。
        for (var step = 0; step < 4; step++)
        {
            var totalMonths = anchorTotalMonths + startOffset + step;
            var year = totalMonths / 12;
            var month = (totalMonths % 12) + 1;
            var day = Math.Min(anchorLocal.Day, DateTime.DaysInMonth(year, month));
            var localDateTime = new DateTime(year, month, day, 0, 0, 0, DateTimeKind.Unspecified).Add(anchorTime);
            var utc = ConvertLocalToUtc(localDateTime, timeZone);
            if (utc > afterUtc)
                return utc;
        }

        var fallbackMonths = anchorTotalMonths + startOffset + 4;
        var fallbackYear = fallbackMonths / 12;
        var fallbackMonth = (fallbackMonths % 12) + 1;
        var fallbackDay = Math.Min(anchorLocal.Day, DateTime.DaysInMonth(fallbackYear, fallbackMonth));
        return ConvertLocalToUtc(
            new DateTime(fallbackYear, fallbackMonth, fallbackDay, 0, 0, 0, DateTimeKind.Unspecified).Add(anchorTime),
            timeZone);
    }

    private static DateTimeOffset ConvertLocalToUtc(DateTime unspecifiedLocal, TimeZoneInfo timeZone)
    {
        var local = DateTime.SpecifyKind(unspecifiedLocal, DateTimeKind.Unspecified);
        // 夏令时春跳遇到无效本地时间时，顺延至首个合法分钟，避免抛 ArgumentException。
        if (timeZone.IsInvalidTime(local))
        {
            for (var minutes = 1; minutes <= 180; minutes++)
            {
                var shifted = local.AddMinutes(minutes);
                if (!timeZone.IsInvalidTime(shifted))
                {
                    local = shifted;
                    break;
                }
            }
        }

        // 夏令时秋回遇到歧义时间时，优先取较早出现的一次（偏移量较大者）。
        TimeSpan offset = timeZone.IsAmbiguousTime(local)
            ? timeZone.GetAmbiguousTimeOffsets(local).Max()
            : timeZone.GetUtcOffset(local);

        return new DateTimeOffset(local, offset).ToUniversalTime();
    }
}
