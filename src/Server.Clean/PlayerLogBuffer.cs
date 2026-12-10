using Protocol;

namespace Server.Clean;

/// <summary>每玩家战报日志环形缓冲与单调递增 sequence；仅进程内存，不持久化。</summary>
public sealed class PlayerLogBuffer(int capacity)
{
    private readonly object _lock = new();
    private readonly List<LogEventDto> _events = [];
    private long _sequence;

    /// <summary>当前内存日志流的稳定代际；缓冲重建后更换，避免复用低序号吞掉客户端新日志。</summary>
    public string StreamId { get; } = Guid.NewGuid().ToString("D");

    /// <summary>原子领取当前流内下一个日志序号；不同缓冲以 StreamId 区分，不要求跨流单调。</summary>
    public long NextSequence() => Interlocked.Increment(ref _sequence);

    /// <summary>原子领取连续 <paramref name="count"/> 个日志序号并返回区间末尾序号，供超量预折叠日志批量推进序号。</summary>
    public long NextSequenceRange(int count)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(count, 1);
        return count == 1 ? Interlocked.Increment(ref _sequence) : Interlocked.Add(ref _sequence, count);
    }

    /// <summary>
    /// 追加一条日志：与末条同模板同频道且序号连续时合并（计数累加、时间戳取较大、序号取新值），
    /// 否则入队；各频道独立保留最近 capacity 条折叠项，避免高频战斗日志冲空系统/综合日志。
    /// </summary>
    public void Append(LogEventDto logEvent)
    {
        logEvent = logEvent with { StreamId = StreamId };
        lock (_lock)
        {
            if (_events.Count > 0 && _events[^1].Template == logEvent.Template && _events[^1].Channel == logEvent.Channel
                && _events[^1].Sequence + logEvent.Count == logEvent.Sequence)
            {
                var last = _events[^1];
                _events[^1] = last with
                {
                    Sequence = logEvent.Sequence,
                    TimestampUnixMilliseconds = Math.Max(last.TimestampUnixMilliseconds, logEvent.TimestampUnixMilliseconds),
                    Count = last.Count + logEvent.Count
                };
                return;
            }
            _events.Add(logEvent);
            var channelCount = 0;
            for (var i = 0; i < _events.Count; i++)
            {
                if (string.Equals(_events[i].Channel, logEvent.Channel, StringComparison.Ordinal))
                    channelCount++;
            }
            while (channelCount > capacity)
            {
                var removed = false;
                for (var i = 0; i < _events.Count; i++)
                {
                    if (!string.Equals(_events[i].Channel, logEvent.Channel, StringComparison.Ordinal)) continue;
                    _events.RemoveAt(i);
                    channelCount--;
                    removed = true;
                    break;
                }
                if (!removed) break;
            }
        }
    }

    /// <summary>当前缓冲内容的副本快照；锁内拷贝，返回后不受后续写入影响，供重连回放。</summary>
    public IReadOnlyList<LogEventDto> SnapshotRecent()
    {
        lock (_lock) return _events.ToArray();
    }
}
