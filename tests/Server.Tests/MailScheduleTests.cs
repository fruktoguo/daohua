using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>定时邮件周期调度纯算法与参数规范化单测（覆盖单次/每日/每周/每月、月末无漂移、闰年、停服防补发风暴与截止条件）。</summary>
public sealed class MailScheduleTests
{
    private static readonly TimeZoneInfo ShanghaiTz = MailScheduleCalculator.ResolveTimeZone("Asia/Shanghai").TimeZone;

    [Fact]
    public void OnceRecurrence_AlwaysCompletesAfterFirstDispatch()
    {
        var anchor = new DateTimeOffset(2026, 12, 2, 8, 0, 0, TimeSpan.FromHours(8));
        var next = MailScheduleCalculator.ComputeNextRunAfter(
            anchor, MailScheduleCalculator.RecurrenceOnce, ShanghaiTz, anchor.ToUniversalTime(), endAt: null, maxRuns: null, completedRuns: 1);
        Assert.Null(next);
    }

    [Fact]
    public void DailyRecurrence_AdvancesByCalendarDay_AndSkipsMissedDowntimeWindows()
    {
        var anchor = new DateTimeOffset(2026, 12, 2, 9, 30, 0, TimeSpan.FromHours(8));

        // 正常触发：2026-12-02 09:30+08 -> 次日 2026-12-03 09:30+08
        var nextDay = MailScheduleCalculator.ComputeNextRunAfter(
            anchor, MailScheduleCalculator.RecurrenceDaily, ShanghaiTz, anchor.ToUniversalTime(), null, null, 1);
        Assert.Equal(new DateTimeOffset(2026, 12, 3, 9, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime(), nextDay);

        // 模拟停服 5 天后于 12-07 10:00+08 恢复：直接跳至 12-08 09:30+08，不补发历史 5 封
        var afterDowntime = new DateTimeOffset(2026, 12, 7, 10, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime();
        var afterRecovery = MailScheduleCalculator.ComputeNextRunAfter(
            anchor, MailScheduleCalculator.RecurrenceDaily, ShanghaiTz, afterDowntime, null, null, 2);
        Assert.Equal(new DateTimeOffset(2026, 12, 8, 9, 30, 0, TimeSpan.FromHours(8)).ToUniversalTime(), afterRecovery);
    }

    [Fact]
    public void WeeklyRecurrence_KeepsAnchorWeekdayAndLocalTime()
    {
        // 2026-12-02 为周三
        var anchor = new DateTimeOffset(2026, 12, 2, 20, 0, 0, TimeSpan.FromHours(8));
        var nextWeek = MailScheduleCalculator.ComputeNextRunAfter(
            anchor, MailScheduleCalculator.RecurrenceWeekly, ShanghaiTz, anchor.ToUniversalTime(), null, null, 1);
        Assert.Equal(new DateTimeOffset(2026, 12, 9, 20, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime(), nextWeek);
    }

    [Fact]
    public void MonthlyRecurrence_PreservesMonthEndAnchorAcrossShortAndLeapMonths()
    {
        // 锚定 2027-01-31 08:00+08（2027 平年，2028 闰年）
        var anchor = new DateTimeOffset(2027, 1, 31, 8, 0, 0, TimeSpan.FromHours(8));

        var feb2027 = MailScheduleCalculator.ComputeNextRunAfter(
            anchor, MailScheduleCalculator.RecurrenceMonthly, ShanghaiTz, anchor.ToUniversalTime(), null, null, 1);
        Assert.Equal(new DateTimeOffset(2027, 2, 28, 8, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime(), feb2027);

        // 3 月必须自动恢复到 31 日而非漂移为 28 日
        var mar2027 = MailScheduleCalculator.ComputeNextRunAfter(
            anchor, MailScheduleCalculator.RecurrenceMonthly, ShanghaiTz, feb2027!.Value, null, null, 2);
        Assert.Equal(new DateTimeOffset(2027, 3, 31, 8, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime(), mar2027);

        // 4 月钳制为 30 日
        var apr2027 = MailScheduleCalculator.ComputeNextRunAfter(
            anchor, MailScheduleCalculator.RecurrenceMonthly, ShanghaiTz, mar2027!.Value, null, null, 3);
        Assert.Equal(new DateTimeOffset(2027, 4, 30, 8, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime(), apr2027);

        // 2028 闰年 1 月 31 日 -> 2 月 29 日
        var jan2028 = new DateTimeOffset(2028, 1, 31, 8, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime();
        var feb2028 = MailScheduleCalculator.ComputeNextRunAfter(
            anchor, MailScheduleCalculator.RecurrenceMonthly, ShanghaiTz, jan2028, null, null, 13);
        Assert.Equal(new DateTimeOffset(2028, 2, 29, 8, 0, 0, TimeSpan.FromHours(8)).ToUniversalTime(), feb2028);
    }

    [Fact]
    public void StopConditions_EnforceMaxRunsAndEndAt()
    {
        var anchor = new DateTimeOffset(2026, 12, 2, 8, 0, 0, TimeSpan.FromHours(8));
        var reachedMax = MailScheduleCalculator.ComputeNextRunAfter(
            anchor, MailScheduleCalculator.RecurrenceDaily, ShanghaiTz, anchor.ToUniversalTime(), endAt: null, maxRuns: 3, completedRuns: 3);
        Assert.Null(reachedMax);

        var pastEnd = MailScheduleCalculator.ComputeNextRunAfter(
            anchor,
            MailScheduleCalculator.RecurrenceDaily,
            ShanghaiTz,
            anchor.ToUniversalTime(),
            endAt: anchor.AddHours(12).ToUniversalTime(),
            maxRuns: null,
            completedRuns: 1);
        Assert.Null(pastEnd);
    }

    [Fact]
    public void Normalization_RejectsInvalidArguments()
    {
        Assert.Equal("broadcast", MailScheduleCalculator.NormalizeMailKind("  BROADCAST "));
        Assert.Equal("once", MailScheduleCalculator.NormalizeRecurrence(null));
        Assert.Null(MailScheduleCalculator.NormalizeStatusFilter("  "));

        Assert.Throws<MailOperationException>(() => MailScheduleCalculator.NormalizeMailKind("guild"));
        Assert.Throws<MailOperationException>(() => MailScheduleCalculator.NormalizeRecurrence("hourly"));
        Assert.Throws<MailOperationException>(() => MailScheduleCalculator.NormalizeStatusFilter("deleted"));
        Assert.Throws<MailOperationException>(() => MailScheduleCalculator.ResolveTimeZone("Invalid/Zone_XYZ"));
    }
}
