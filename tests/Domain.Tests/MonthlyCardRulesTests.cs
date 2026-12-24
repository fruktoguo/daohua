using Domain.Economy;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

public sealed class MonthlyCardRulesTests
{
    [Fact]
    public void FirstActivationAndRenewal_ProduceExactDailyMeritQuotas()
    {
        var day0Utc = new DateTimeOffset(2026, 12, 6, 4, 0, 0, TimeSpan.Zero); // UTC+8 12:00
        var first = MonthlyCardRules.ApplyActivation(null, day0Utc, 30);

        Assert.True(first.FreeAvatarUnlockAvailable);
        Assert.Equal(day0Utc.AddDays(30), first.ExpiresAt);
        Assert.Equal(1, first.DailyMailUnclaimedDays);
        Assert.Equal(ShopDailyWindow.DayIndexOf(day0Utc) + 29, first.DailyMailGrantEndDayIndex);

        // 第 1 天立即有一封 100 功德邮件
        var day0Mail = MonthlyCardRules.ProjectPendingMail(first, day0Utc);
        Assert.NotNull(day0Mail);
        Assert.Equal(1, day0Mail!.UnclaimedDays);
        Assert.Equal(100, day0Mail.TotalMerit);

        // 连续 29 天后（第 30 天，即索引 +29），累计共 30 天、3000 功德
        var day29Mail = MonthlyCardRules.ProjectPendingMail(first, day0Utc.AddDays(29));
        Assert.NotNull(day29Mail);
        Assert.Equal(30, day29Mail!.UnclaimedDays);
        Assert.Equal(3000, day29Mail.TotalMerit);

        // 超过第 30 天（第 35 天），不再多发第 31 天
        var day35Mail = MonthlyCardRules.ProjectPendingMail(first, day0Utc.AddDays(35));
        Assert.NotNull(day35Mail);
        Assert.Equal(30, day35Mail!.UnclaimedDays);

        // 当日续期 30 天：不重复赠免费皮肤，到期顺延 60 天，可领总天数精确扩展至 60 天
        var renewed = MonthlyCardRules.ApplyActivation(first with { FreeAvatarUnlockAvailable = false }, day0Utc.AddHours(1), 30);
        Assert.False(renewed.FreeAvatarUnlockAvailable);
        Assert.Equal(day0Utc.AddDays(60), renewed.ExpiresAt);
        var day59Mail = MonthlyCardRules.ProjectPendingMail(renewed, day0Utc.AddDays(59));
        Assert.Equal(60, day59Mail!.UnclaimedDays);
        Assert.Equal(6000, day59Mail.TotalMerit);
        var day70Mail = MonthlyCardRules.ProjectPendingMail(renewed, day0Utc.AddDays(70));
        Assert.Equal(60, day70Mail!.UnclaimedDays);
    }

    [Fact]
    public void ShopOffer_EffectiveDailyLimit_AddsOneOnlyWhenActive()
    {
        var limited100 = new ShopOfferDefinition("shop.awakening-stone.daily-100", "item.awakening-stone", 100, DailyLimit: 1);
        var limited500 = new ShopOfferDefinition("shop.awakening-stone.daily-500", "item.awakening-stone", 500, DailyLimit: 2);
        var openOffer = new ShopOfferDefinition("shop.awakening-stone.open", "item.awakening-stone", 1000, DailyLimit: null);

        Assert.Equal(1, limited100.EffectiveDailyLimit(hasActiveMonthlyCard: false));
        Assert.Equal(2, limited100.EffectiveDailyLimit(hasActiveMonthlyCard: true));
        Assert.Equal(3, limited500.EffectiveDailyLimit(hasActiveMonthlyCard: true));
        Assert.Null(openOffer.EffectiveDailyLimit(hasActiveMonthlyCard: true));

        Assert.Equal(1, ShopPurchaseRules.RemainingToday(limited100, purchasedToday: 1, hasActiveMonthlyCard: true));
        Assert.Equal(0, ShopPurchaseRules.RemainingToday(limited100, purchasedToday: 1, hasActiveMonthlyCard: false));
    }

    [Fact]
    public void ShopWeeklyWindow_ResetsOnChinaMonday_AndMonthlyCardDoesNotAddQuota()
    {
        var sundayUtc = new DateTimeOffset(2026, 12, 13, 15, 59, 59, TimeSpan.Zero); // UTC+8 周日 23:59:59
        var mondayUtc = sundayUtc.AddSeconds(1);
        var weekly = new ShopOfferDefinition("shop.awakening-stone-choice.weekly-500", "item.awakening-stone-choice", 500, WeeklyLimit: 1);

        Assert.Equal(ShopWeeklyWindow.WeekIndexOf(sundayUtc) + 1, ShopWeeklyWindow.WeekIndexOf(mondayUtc));
        Assert.Equal(ShopWeeklyWindow.WeekIndexOf(mondayUtc), ShopWeeklyWindow.WeekIndexOf(mondayUtc.AddSeconds(1)));
        Assert.Equal(1, weekly.EffectiveWeeklyLimit());
        Assert.Null(weekly.EffectiveDailyLimit(hasActiveMonthlyCard: true));
    }

    [Fact]
    public void OfflineIdleLimit_Resolves72hWhenMonthlyCardActiveAtAnchor()
    {
        var anchor = new DateTimeOffset(2026, 12, 6, 0, 0, 0, TimeSpan.Zero);
        Assert.Equal(TimeSpan.FromHours(48), PlayerLifecycleRules.ResolveOfflineIdleLimit(anchor, anchor, null));
        Assert.Equal(TimeSpan.FromHours(48), PlayerLifecycleRules.ResolveOfflineIdleLimit(anchor, anchor, anchor.AddMinutes(-1)));
        Assert.Equal(TimeSpan.FromHours(72), PlayerLifecycleRules.ResolveOfflineIdleLimit(anchor, anchor, anchor.AddMinutes(1)));
    }
}
