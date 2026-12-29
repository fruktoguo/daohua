using Protocol;

namespace Server.Clean;

/// <summary>每玩家战报日志环形缓冲与单调递增 sequence；仅进程内存，不持久化。</summary>
public sealed class PlayerLogBuffer(int capacity)
{
    /// <summary>宿主为每种频道保留的最近折叠项上限。</summary>
    public const int DefaultChannelCapacity = 200;

    private readonly object _lock = new();
    private readonly LinkedList<LogEventDto> _events = [];
    private readonly Queue<LinkedListNode<LogEventDto>> _system = new();
    private readonly Queue<LinkedListNode<LogEventDto>> _combat = new();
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
        // 战报只定义系统和战斗两路，不按来值动态开辟新队列。
        var channel = logEvent.Channel switch
        {
            LogChannels.System => _system,
            LogChannels.Combat => _combat,
            _ => throw new ArgumentException("日志频道无效。", nameof(logEvent))
        };
        if (capacity <= 0) return;
        lock (_lock)
        {
            if (_events.Last is { Value: var last } tail && last.Template == logEvent.Template && last.Channel == logEvent.Channel
                && last.Sequence + logEvent.Count == logEvent.Sequence)
            {
                tail.Value = last with
                {
                    Sequence = logEvent.Sequence,
                    TimestampUnixMilliseconds = Math.Max(last.TimestampUnixMilliseconds, logEvent.TimestampUnixMilliseconds),
                    Count = last.Count + logEvent.Count
                };
                return;
            }
            if (logEvent.StreamId != StreamId) logEvent = logEvent with { StreamId = StreamId };
            // 保持所有频道的追加顺序，同时按频道直接回收最旧节点，不扫描或移动其他日志。
            if (channel.Count == capacity)
            {
                var node = channel.Dequeue();
                _events.Remove(node);
                node.Value = logEvent;
                _events.AddLast(node);
                channel.Enqueue(node);
            }
            else channel.Enqueue(_events.AddLast(logEvent));
        }
    }

    /// <summary>当前缓冲内容的副本快照；锁内拷贝，返回后不受后续写入影响，供重连回放。</summary>
    public IReadOnlyList<LogEventDto> SnapshotRecent()
    {
        lock (_lock) return _events.ToArray();
    }
}
