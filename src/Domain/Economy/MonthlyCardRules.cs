using System.Globalization;

namespace Domain.Economy;

/// <summary>
/// 月卡（「太初月令」）领域状态快照，与数据库 <c>game.player_monthly_cards</c> 单行同构。
/// </summary>
public sealed record MonthlyCardStateSnapshot(
    DateTimeOffset ExpiresAt,
    DateTimeOffset FirstActivatedAt,
    bool FreeAvatarUnlockAvailable,
    long DailyMailGrantEndDayIndex,
    long DailyMailLastAccruedDayIndex,
    int DailyMailUnclaimedDays,
    long? DailyMailFirstUnclaimedDayIndex,
    DateTimeOffset DailyMailLastAccruedAt,
    bool DailyMailIsRead,
    int DailyMailClaimSeq);

/// <summary>
/// 月卡每日功德虚拟合并邮件投影（零数据库正文存储，按日按需合成）。
/// </summary>
public sealed record MonthlyCardPendingMail(
    int ClaimSeq,
    int UnclaimedDays,
    int TotalMerit,
    long FirstDayIndex,
    long LastDayIndex,
    DateTimeOffset CreatedAt,
    bool IsRead);

/// <summary>
/// 月卡（「太初月令」）纯领域规则与精确计日算子。
/// </summary>
public static class MonthlyCardRules
{
    /// <summary>可交易月卡道具 ID。</summary>
    public const string CardItemId = "item.monthly-card";

    /// <summary>每日邮件发放的功德资产 ID（流通功德）。</summary>
    public const string DailyRewardItemId = "item.gongde";

    /// <summary>单张月卡延长的有效天数。</summary>
    public const int DurationDaysPerCard = 30;

    /// <summary>每日发放的流通功德数量。</summary>
    public const int DailyMeritReward = 100;

    /// <summary>月卡生效期间系统商店所有每日限购商品的额外限购次数加成。</summary>
    public const int ShopDailyLimitBonus = 1;

    /// <summary>背包单次使用月卡道具的数量上限。</summary>
    public const int MaxUseQuantityPerRequest = 12;

    /// <summary>Ops 运维直发单次允许的最大天数。</summary>
    public const int MaxGrantDaysPerOpsRequest = 3650;

    /// <summary>判断月卡在指定时刻是否处于有效期内。</summary>
    public static bool IsActive(DateTimeOffset? expiresAt, DateTimeOffset now)
        => expiresAt is { } exp && exp > now;

    /// <summary>将 UTC+8 自然日序号转换为对应当日零点的 UTC 时间戳。</summary>
    public static DateTimeOffset ChinaDayStartUtc(long dayIndex)
        => DateTimeOffset.FromUnixTimeSeconds(dayIndex * 86_400L - 28_800L);

    /// <summary>将 UTC+8 自然日序号格式化为 <c>yyyy-MM-dd</c>。</summary>
    public static string FormatChinaDate(long dayIndex)
        => ChinaDayStartUtc(dayIndex).ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    /// <summary>将时间戳截断到毫秒（与模拟时钟及 DB 存储一致）。</summary>
    public static DateTimeOffset FloorToMilliseconds(DateTimeOffset value)
        => DateTimeOffset.FromUnixTimeMilliseconds(value.ToUnixTimeMilliseconds());

    /// <summary>
    /// 在给定当前月卡状态上应用开通/续期 <paramref name="addDays"/> 天：
    /// - 到期时间：若当前未过期则在原到期时间上顺延，否则自 <paramref name="nowUtc"/> 起算；
    /// - 每日邮件计日：先结转历史未入账天数，再按「首开/断档计入今日并至 today + addDays - 1；未断档顺延 + addDays」推进，确保每 30 天严格产出 30 日；
    /// - 首次免费皮肤机会：仅角色历史首次获得月卡时置为 true，后续续期不重复赠送。
    /// </summary>
    public static MonthlyCardStateSnapshot ApplyActivation(
        MonthlyCardStateSnapshot? current,
        DateTimeOffset nowUtc,
        int addDays)
    {
        if (addDays is < 1 or > MaxGrantDaysPerOpsRequest)
            throw new DomainException(DomainErrorCode.InvalidArgument, $"月卡续期天数必须在 1 至 {MaxGrantDaysPerOpsRequest} 之间。");

        var now = FloorToMilliseconds(nowUtc.ToUniversalTime());
        var today = ShopDailyWindow.DayIndexOf(now);

        var unclaimedDays = current?.DailyMailUnclaimedDays ?? 0;
        var firstUnclaimed = current?.DailyMailFirstUnclaimedDayIndex;
        var lastAccrued = current?.DailyMailLastAccruedDayIndex ?? (today - 1);
        var lastAccruedAt = current?.DailyMailLastAccruedAt ?? now;
        var isRead = current?.DailyMailIsRead ?? false;
        var claimSeq = current?.DailyMailClaimSeq ?? 0;

        if (current is not null)
        {
            var settledUpTo = Math.Min(today, current.DailyMailGrantEndDayIndex);
            if (settledUpTo > current.DailyMailLastAccruedDayIndex)
            {
                var delta = checked((int)(settledUpTo - current.DailyMailLastAccruedDayIndex));
                unclaimedDays += delta;
                firstUnclaimed ??= current.DailyMailLastAccruedDayIndex + 1;
                lastAccrued = settledUpTo;
                isRead = false;
                var dayStart = ChinaDayStartUtc(settledUpTo);
                if (dayStart > lastAccruedAt)
                    lastAccruedAt = dayStart;
            }
        }

        long newGrantEnd;
        if (current is null || current.DailyMailGrantEndDayIndex < today)
        {
            newGrantEnd = today + addDays - 1;
            if (lastAccrued < today)
            {
                unclaimedDays += 1;
                firstUnclaimed ??= today;
                lastAccrued = today;
                isRead = false;
                lastAccruedAt = now;
            }
        }
        else
        {
            newGrantEnd = current.DailyMailGrantEndDayIndex + addDays;
        }

        var baseExpiry = current is not null && current.ExpiresAt > now ? current.ExpiresAt : now;
        var newExpiresAt = baseExpiry.AddDays(addDays);
        var firstActivatedAt = current?.FirstActivatedAt ?? now;
        var freeAvatarAvailable = current is null ? true : current.FreeAvatarUnlockAvailable;

        return new MonthlyCardStateSnapshot(
            ExpiresAt: newExpiresAt,
            FirstActivatedAt: firstActivatedAt,
            FreeAvatarUnlockAvailable: freeAvatarAvailable,
            DailyMailGrantEndDayIndex: newGrantEnd,
            DailyMailLastAccruedDayIndex: lastAccrued,
            DailyMailUnclaimedDays: unclaimedDays,
            DailyMailFirstUnclaimedDayIndex: unclaimedDays > 0 ? firstUnclaimed : null,
            DailyMailLastAccruedAt: lastAccruedAt,
            DailyMailIsRead: isRead,
            DailyMailClaimSeq: claimSeq);
    }

    /// <summary>
    /// 按当前时刻投影待领取的月卡合并邮件（纯只读计算，不改库）：
    /// 若存在已到点但尚未结转的天数，自动合并入当前待领天数并返回唯一合并邮件；无待领返回 null。
    /// </summary>
    public static MonthlyCardPendingMail? ProjectPendingMail(
        MonthlyCardStateSnapshot? current,
        DateTimeOffset nowUtc)
    {
        if (current is null)
            return null;

        var now = nowUtc.ToUniversalTime();
        var today = ShopDailyWindow.DayIndexOf(now);
        var eligibleUpTo = Math.Min(today, current.DailyMailGrantEndDayIndex);

        if (eligibleUpTo > current.DailyMailLastAccruedDayIndex)
        {
            var delta = checked((int)(eligibleUpTo - current.DailyMailLastAccruedDayIndex));
            var totalDays = current.DailyMailUnclaimedDays + delta;
            if (totalDays <= 0)
                return null;

            var firstDay = current.DailyMailUnclaimedDays > 0 && current.DailyMailFirstUnclaimedDayIndex is { } existingFirst
                ? existingFirst
                : current.DailyMailLastAccruedDayIndex + 1;
            var latestDayStart = ChinaDayStartUtc(eligibleUpTo);
            var createdAt = current.DailyMailLastAccruedAt > latestDayStart ? current.DailyMailLastAccruedAt : latestDayStart;
            return new MonthlyCardPendingMail(
                current.DailyMailClaimSeq,
                totalDays,
                checked(totalDays * DailyMeritReward),
                firstDay,
                eligibleUpTo,
                createdAt,
                IsRead: false);
        }

        if (current.DailyMailUnclaimedDays <= 0)
            return null;

        var savedFirst = current.DailyMailFirstUnclaimedDayIndex ?? current.DailyMailLastAccruedDayIndex;
        return new MonthlyCardPendingMail(
            current.DailyMailClaimSeq,
            current.DailyMailUnclaimedDays,
            checked(current.DailyMailUnclaimedDays * DailyMeritReward),
            savedFirst,
            current.DailyMailLastAccruedDayIndex,
            current.DailyMailLastAccruedAt,
            current.DailyMailIsRead);
    }
}
