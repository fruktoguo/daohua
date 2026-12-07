namespace Server.Clean;

/// <summary>有硬上限的短期重试缓存。淘汰只允许令调用方重新验证，不可存放权威状态或提交围栏。</summary>
internal sealed class ExpiringRetryCache<TKey, TValue>(int capacity, TimeSpan retention, IEqualityComparer<TKey>? comparer = null)
    where TKey : notnull
{
    private readonly object _sync = new();
    private readonly Dictionary<TKey, Entry> _entries = new(comparer);
    private readonly SortedSet<Entry> _byExpiry = new(Comparer<Entry>.Create((a, b) =>
        a.ExpiresAt == b.ExpiresAt ? a.Ordinal.CompareTo(b.Ordinal) : a.ExpiresAt.CompareTo(b.ExpiresAt)));
    private long _ordinal;

    private sealed record Entry(TKey Key, TValue Value, DateTimeOffset ExpiresAt, long Ordinal);

    /// <summary>尝试按当前时刻读取未过期的缓存值；命中已过期项时顺带淘汰并返回 false。</summary>
    public bool TryGet(TKey key, DateTimeOffset now, out TValue value)
    {
        lock (_sync)
        {
            if (_entries.TryGetValue(key, out var entry))
            {
                if (entry.ExpiresAt > now)
                {
                    value = entry.Value;
                    return true;
                }
                RemoveCore(entry);
            }
            value = default!;
            return false;
        }
    }

    /// <summary>直接写入或覆盖指定键并刷新过期时间。</summary>
    public void Set(TKey key, TValue value, DateTimeOffset now) => AddOrUpdate(key, value, static (_, next) => next, now);

    /// <summary>新增或合并更新指定键，并在超容时优先淘汰最早到期的条目。</summary>
    public void AddOrUpdate(TKey key, TValue value, Func<TValue, TValue, TValue> update, DateTimeOffset now)
    {
        lock (_sync)
        {
            PruneCore(now);
            if (_entries.TryGetValue(key, out var previous))
            {
                value = update(previous.Value, value);
                RemoveCore(previous);
            }
            else if (_entries.Count >= capacity)
                RemoveCore(_byExpiry.Min!);

            var entry = new Entry(key, value, now + retention, ++_ordinal);
            _entries.Add(key, entry);
            _byExpiry.Add(entry);
        }
    }

    /// <summary>从缓存中移除指定键（不存在时为空操作）。</summary>
    public void Remove(TKey key)
    {
        lock (_sync)
            if (_entries.TryGetValue(key, out var entry)) RemoveCore(entry);
    }

    /// <summary>按当前时刻批量清理所有已到期条目。</summary>
    public void PruneExpired(DateTimeOffset now)
    {
        lock (_sync) PruneCore(now);
    }

    private void PruneCore(DateTimeOffset now)
    {
        while (_byExpiry.Min is { } entry && entry.ExpiresAt <= now) RemoveCore(entry);
    }

    private void RemoveCore(Entry entry)
    {
        _byExpiry.Remove(entry);
        _entries.Remove(entry.Key);
    }
}
