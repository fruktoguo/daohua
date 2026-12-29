using Protocol;

namespace Server.Clean;

/// <summary>
/// 当前会话已入队的战报序号区间。装载、回放和实时通知可能交错，不能把最大已见序号之前的空洞当作已读。
/// 只存流和区间，不保留模板或整批事件，调用方持有会话出站锁。
/// </summary>
internal sealed class DeliveredLogRanges
{
    private const int Capacity = 2 * PlayerLogBuffer.DefaultChannelCapacity;
    private readonly List<(string Stream, long First, long Last)> _ranges = [];
    private long _highest;

    internal IReadOnlyList<LogEventDto> Unseen(IReadOnlyList<LogEventDto> events)
    {
        List<LogEventDto>? filtered = null;
        for (var i = 0; i < events.Count; i++)
        {
            var row = events[i];
            if (!Covers(row))
            {
                filtered?.Add(row);
                continue;
            }
            if (filtered is not null) continue;
            filtered = [];
            for (var j = 0; j < i; j++) filtered.Add(events[j]);
        }
        return filtered ?? events;
    }

    private bool Covers(LogEventDto row)
    {
        var first = row.Sequence - row.Count + 1;
        if (first > _highest || row.StreamId is null) return false;
        // 部分重叠仍按原折叠项发送。拆成多个片段会多计未读，客户端按连续区间扣除重合次数。
        foreach (var range in _ranges)
            if (range.Stream == row.StreamId && range.First <= first && range.Last >= row.Sequence)
                return true;
        return false;
    }

    internal void Commit(IReadOnlyList<LogEventDto> events)
    {
        for (var i = 0; i < events.Count; i++)
        {
            var row = events[i];
            if (row.StreamId is not { } stream) continue;
            var first = row.Sequence - row.Count + 1;
            var last = row.Sequence;
            for (var j = _ranges.Count - 1; j >= 0; j--)
            {
                var prior = _ranges[j];
                if (prior.Stream != stream || first - 1 > prior.Last || last < prior.First - 1) continue;
                first = Math.Min(first, prior.First);
                last = Math.Max(last, prior.Last);
                _ranges.RemoveAt(j);
            }
            if (_ranges.Count >= Capacity) _ranges.RemoveAt(0);
            _ranges.Add((stream, first, last));
            _highest = Math.Max(_highest, last);
        }
    }
}
