using System.Threading.RateLimiting;

namespace Server.Clean;

/// <summary>
/// 自适应令牌桶限流器：以「被拒绝惩罚」驱动回补降速。
/// 基础每 10 秒回补 1 个令牌、桶上限 360（约一小时的持续量）；
/// 每次因空桶被拒绝时令回补档升一级（10s→20s→…→60s 封顶，共 5 级惩罚），
/// 自最后一次被拒绝起每静默一个衰减窗口降一级，直至回到基础档。
/// 单个实例对应一个分区键，内部锁保证并发安全；闲置分区由限流框架按 <see cref="IdleDuration"/> 回收。
/// </summary>
public sealed class AdaptiveTokenBucketRateLimiter : RateLimiter
{
    private readonly double _tokenCap;
    private readonly double _baseIntervalSeconds;
    private readonly double _penaltyStepSeconds;
    private readonly int _maxPenaltyLevel;
    private readonly TimeSpan _decayWindow;
    private readonly TimeSpan _idleRetention;
    private readonly TimeProvider _timeProvider;
    private readonly object _sync = new();

    private double _tokens;
    private DateTimeOffset _lastEvaluation;
    private DateTimeOffset _lastActivity;
    private int _penaltyLevel;
    private DateTimeOffset? _lastRejection;
    private long _totalSuccessfulLeases;
    private long _totalFailedLeases;

    /// <summary>
    /// 构造自适应令牌桶限流器，初始满桶。
    /// </summary>
    /// <param name="tokenCap">桶容量（突发上限）。</param>
    /// <param name="baseIntervalSeconds">基础回补间隔秒数：无惩罚时每该间隔回补 1 个令牌。</param>
    /// <param name="maxIntervalSeconds">惩罚封顶后的回补间隔秒数。</param>
    /// <param name="penaltyStepSeconds">每级惩罚增加的回补间隔秒数。</param>
    /// <param name="decayWindow">惩罚衰减窗口：自最后一次被拒绝起每静默一个窗口降一级。</param>
    /// <param name="timeProvider">时间源，测试可注入假时钟。</param>
    /// <param name="idleRetention">闲置分区保留时长：仅满桶、零惩罚且静默满该时长后才允许框架回收，默认 2 小时。</param>
    public AdaptiveTokenBucketRateLimiter(
        double tokenCap = 360,
        double baseIntervalSeconds = 10,
        double maxIntervalSeconds = 60,
        double penaltyStepSeconds = 10,
        TimeSpan? decayWindow = null,
        TimeProvider? timeProvider = null,
        TimeSpan? idleRetention = null)
    {
        if (tokenCap <= 0) throw new ArgumentOutOfRangeException(nameof(tokenCap));
        if (baseIntervalSeconds <= 0) throw new ArgumentOutOfRangeException(nameof(baseIntervalSeconds));
        if (maxIntervalSeconds < baseIntervalSeconds) throw new ArgumentOutOfRangeException(nameof(maxIntervalSeconds));
        if (penaltyStepSeconds <= 0) throw new ArgumentOutOfRangeException(nameof(penaltyStepSeconds));
        _tokenCap = tokenCap;
        _baseIntervalSeconds = baseIntervalSeconds;
        _penaltyStepSeconds = penaltyStepSeconds;
        _maxPenaltyLevel = Math.Max(0, (int)Math.Ceiling((maxIntervalSeconds - baseIntervalSeconds) / penaltyStepSeconds));
        _decayWindow = decayWindow ?? TimeSpan.FromMinutes(10);
        if (_decayWindow <= TimeSpan.Zero) throw new ArgumentOutOfRangeException(nameof(decayWindow));
        _idleRetention = idleRetention ?? TimeSpan.FromHours(2);
        if (_idleRetention <= TimeSpan.Zero) throw new ArgumentOutOfRangeException(nameof(idleRetention));
        _timeProvider = timeProvider ?? TimeProvider.System;
        _tokens = tokenCap;
        var now = _timeProvider.GetUtcNow();
        _lastEvaluation = now;
        _lastActivity = now;
    }

    /// <summary>
    /// 分区当前已静默时长：仅当零惩罚、满桶且距最后一次请求满 <c>_idleRetention</c> 时返回实际静默时长，
    /// 其余时刻严格返回 <c>null</c>，防止 <c>DefaultPartitionedRateLimiter</c> 每 10 秒心跳误驱逐活跃或受罚桶。
    /// </summary>
    public override TimeSpan? IdleDuration
    {
        get
        {
            lock (_sync)
            {
                var now = _timeProvider.GetUtcNow();
                RefillTokens(now);
                var idle = now - _lastActivity;
                if (_penaltyLevel > 0 || _tokens < _tokenCap || idle < _idleRetention)
                    return null;
                return idle;
            }
        }
    }

    /// <summary>当前惩罚档（测试与诊断观测用）：0 为基础 10 秒档，满级为 60 秒档。</summary>
    internal int CurrentPenaltyLevel
    {
        get { lock (_sync) return _penaltyLevel; }
    }

    /// <summary>当前可用令牌数（测试观测用，读取时按当前时刻惰性结算回补，含小数累积）。</summary>
    internal double CurrentTokens
    {
        get
        {
            lock (_sync)
            {
                RefillTokens(_timeProvider.GetUtcNow());
                return _tokens;
            }
        }
    }

    /// <summary>当前惩罚档对应的回补间隔秒数。</summary>
    private double CurrentIntervalSeconds() => _baseIntervalSeconds + _penaltyLevel * _penaltyStepSeconds;

    /// <summary>读取限流统计：可用令牌取整、累计成功与失败次数。</summary>
    public override RateLimiterStatistics? GetStatistics()
    {
        lock (_sync)
        {
            return new RateLimiterStatistics
            {
                CurrentAvailablePermits = (long)Math.Floor(_tokens),
                TotalSuccessfulLeases = _totalSuccessfulLeases,
                TotalFailedLeases = _totalFailedLeases
            };
        }
    }

    /// <summary>同步尝试获取令牌：无排队语义，空桶立即拒绝并触发惩罚升级。</summary>
    protected override RateLimitLease AttemptAcquireCore(int permitCount)
    {
        if (permitCount <= 0) throw new ArgumentOutOfRangeException(nameof(permitCount));
        lock (_sync)
        {
            var now = _timeProvider.GetUtcNow();
            RefillTokens(now);
            _lastActivity = now;
            if (permitCount <= _tokens)
            {
                _tokens -= permitCount;
                _totalSuccessfulLeases++;
                return new AdaptiveLease(true);
            }

            Escalate(now);
            _totalFailedLeases++;
            var retryAfterSeconds = Math.Max(0.001, (permitCount - _tokens) * CurrentIntervalSeconds());
            return new AdaptiveLease(false, TimeSpan.FromSeconds(retryAfterSeconds));
        }
    }

    /// <summary>异步获取与同步同语义：不排队，立即返回同步尝试结果。</summary>
    protected override ValueTask<RateLimitLease> AcquireAsyncCore(int permitCount, CancellationToken cancellationToken)
        => ValueTask.FromResult(AttemptAcquireCore(permitCount));

    /// <summary>按当前回补档把流逝时间折算为令牌入账（不超过桶容量），并先应用静默衰减。</summary>
    private void RefillTokens(DateTimeOffset now)
    {
        ApplyDecay(now);
        var elapsedSeconds = (now - _lastEvaluation).TotalSeconds;
        if (elapsedSeconds <= 0) return;
        _tokens = Math.Min(_tokenCap, _tokens + elapsedSeconds / CurrentIntervalSeconds());
        _lastEvaluation = now;
    }

    /// <summary>拒绝惩罚升级：每次空桶被拒绝令回补档升一级并刷新最后拒绝时刻。</summary>
    private void Escalate(DateTimeOffset now)
    {
        _penaltyLevel = Math.Min(_penaltyLevel + 1, _maxPenaltyLevel);
        _lastRejection = now;
    }

    /// <summary>静默衰减：自最后一次被拒绝起每累计一个完整衰减窗口降一级，回到基础档后清除拒绝记录。</summary>
    private void ApplyDecay(DateTimeOffset now)
    {
        if (_penaltyLevel == 0 || _lastRejection is not { } lastRejection) return;
        var quiet = now - lastRejection;
        var levels = (int)(quiet / _decayWindow);
        if (levels <= 0) return;
        var drop = Math.Min(_penaltyLevel, levels);
        _penaltyLevel -= drop;
        // 已消费掉的窗口从最后拒绝时刻中前推扣除，剩余零头继续累积下一个衰减窗口。
        _lastRejection = _penaltyLevel == 0 ? null : lastRejection + drop * _decayWindow;
    }

    /// <summary>极简租约实现：无排队资源需要释放，拒绝时暴露 <see cref="MetadataName.RetryAfter"/>。</summary>
    private sealed class AdaptiveLease(bool acquired, TimeSpan? retryAfter = null) : RateLimitLease
    {
        public override bool IsAcquired { get; } = acquired;

        public override IEnumerable<string> MetadataNames =>
            retryAfter.HasValue ? [MetadataName.RetryAfter.Name] : [];

        public override bool TryGetMetadata(string metadataName, out object? metadata)
        {
            if (retryAfter is { } delay
                && string.Equals(metadataName, MetadataName.RetryAfter.Name, StringComparison.Ordinal))
            {
                metadata = delay;
                return true;
            }
            metadata = null;
            return false;
        }
    }
}
