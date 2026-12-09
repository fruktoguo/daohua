using System.Threading.RateLimiting;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>验证全量快照端点自适应令牌桶限流器：基础回补、拒绝惩罚升级、封顶与静默衰减。</summary>
public sealed class AdaptiveTokenBucketRateLimiterTests
{
    /// <summary>测试用假时钟：仅支撑 GetUtcNow 手动推进。</summary>
    private sealed class FakeTimeProvider(DateTimeOffset start) : TimeProvider
    {
        private DateTimeOffset _now = start;

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan delta) => _now += delta;
    }

    private static (AdaptiveTokenBucketRateLimiter limiter, FakeTimeProvider clock) CreateLimiter(double cap = 360)
    {
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 9, 0, 0, 0, TimeSpan.Zero));
        var limiter = new AdaptiveTokenBucketRateLimiter(
            tokenCap: cap,
            baseIntervalSeconds: 10,
            maxIntervalSeconds: 60,
            penaltyStepSeconds: 10,
            decayWindow: TimeSpan.FromMinutes(10),
            timeProvider: clock);
        return (limiter, clock);
    }

    /// <summary>初始满桶允许一小时突发量（360 个），排干后下一次立即拒绝并升入一级惩罚。</summary>
    [Fact]
    public void FreshBucket_AllowsBurstUpToCap_ThenRejects()
    {
        var (limiter, _) = CreateLimiter(cap: 360);
        for (var i = 0; i < 360; i++)
            Assert.True(limiter.AttemptAcquire(1).IsAcquired, $"第 {i + 1} 次应放行");
        Assert.False(limiter.AttemptAcquire(1).IsAcquired);
        Assert.Equal(1, limiter.CurrentPenaltyLevel);
    }

    /// <summary>一级惩罚（20 秒档）下 19 秒无令牌、满 20 秒回补 1 个。</summary>
    [Fact]
    public void FirstPenaltyLevel_ReplenishesPer20Seconds()
    {
        var (limiter, clock) = CreateLimiter(cap: 1);
        Assert.True(limiter.AttemptAcquire(1).IsAcquired);
        Assert.False(limiter.AttemptAcquire(1).IsAcquired);
        Assert.Equal(1, limiter.CurrentPenaltyLevel);

        clock.Advance(TimeSpan.FromSeconds(19));
        Assert.True(limiter.CurrentTokens < 1, "20 秒档下 19 秒不应攒出完整令牌");
        clock.Advance(TimeSpan.FromSeconds(2));
        Assert.True(limiter.CurrentTokens >= 1, "20 秒档下满 20 秒应回补 1 个");
    }

    /// <summary>连续空桶拒绝逐级升级并封顶 60 秒档（5 级），超出的拒绝不再升级。</summary>
    [Fact]
    public void RepeatedRejections_EscalateAndCapAtMaxLevel()
    {
        var (limiter, _) = CreateLimiter(cap: 1);
        Assert.True(limiter.AttemptAcquire(1).IsAcquired);
        for (var i = 0; i < 8; i++)
            Assert.False(limiter.AttemptAcquire(1).IsAcquired);
        Assert.Equal(5, limiter.CurrentPenaltyLevel);
    }

    /// <summary>静默衰减：自最后一次被拒绝起每静默 10 分钟降一级，衰减足够长时间后回到基础档。</summary>
    [Fact]
    public void QuietPeriod_DecaysPenaltyBackToBaseRate()
    {
        var (limiter, clock) = CreateLimiter(cap: 1);
        Assert.True(limiter.AttemptAcquire(1).IsAcquired);
        for (var i = 0; i < 5; i++)
            Assert.False(limiter.AttemptAcquire(1).IsAcquired);
        Assert.Equal(5, limiter.CurrentPenaltyLevel);

        // 静默 20 分钟后的首次获取触发惰性衰减：降 2 级至 3 级（40 秒档）。
        clock.Advance(TimeSpan.FromMinutes(20));
        Assert.True(limiter.AttemptAcquire(1).IsAcquired);
        Assert.Equal(3, limiter.CurrentPenaltyLevel);

        // 再静默 30 分钟：3 级全部衰减完毕回到基础档，拒绝记录清除。
        clock.Advance(TimeSpan.FromMinutes(30));
        Assert.True(limiter.AttemptAcquire(1).IsAcquired);
        Assert.Equal(0, limiter.CurrentPenaltyLevel);
    }

    /// <summary>异步获取与同步同语义：空桶立即失败不排队。</summary>
    [Fact]
    public async Task AcquireAsync_MatchesSyncSemantics()
    {
        var (limiter, _) = CreateLimiter(cap: 1);
        Assert.True((await limiter.AcquireAsync(1)).IsAcquired);
        Assert.False((await limiter.AcquireAsync(1)).IsAcquired);
    }

    /// <summary>统计面反映累计成功与失败次数。</summary>
    [Fact]
    public void Statistics_TrackSuccessAndFailure()
    {
        var (limiter, _) = CreateLimiter(cap: 2);
        limiter.AttemptAcquire(1);
        limiter.AttemptAcquire(1);
        limiter.AttemptAcquire(1);
        var stats = limiter.GetStatistics();
        Assert.NotNull(stats);
        Assert.Equal(2, stats!.TotalSuccessfulLeases);
        Assert.Equal(1, stats.TotalFailedLeases);

    }
}
