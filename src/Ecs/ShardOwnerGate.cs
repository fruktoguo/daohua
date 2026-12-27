using YuoCore.Runtime;

namespace DaoHua.Ecs;

/// <summary>
/// 分片只有一个写者。同步读写和异步推进都在实际开始执行时领取所有权。
/// 若直接把所有权交给尚待线程池调度的续体，同步快照请求可能占满它需要的工作线程。
/// </summary>
internal sealed class ShardOwnerGate : IDisposable
{
    private readonly object _sync = new();
    private readonly SemaphoreSlim _changed = new(0, 1);
    // 同步回调不会切换线程。异步推进可能换线程，在实际持有期间按所属 Fiber 识别。
    private const int Free = 0;
    private const int AsyncOwner = -1;
    private int _owner;
    private int _asyncWaiters;

    // 单独 DrainMailboxAsync 也会设置 Current，此时未必持有分片，同步建战仍可正常领取。
    internal bool IsHeldByCaller(YuoFiber fiber) => Volatile.Read(ref _owner) switch
    {
        Free => false,
        AsyncOwner => ReferenceEquals(YuoFiber.Current, fiber),
        var thread => thread == Environment.CurrentManagedThreadId
    };

    internal void Wait()
    {
        lock (_sync)
        {
            while (_owner != Free) Monitor.Wait(_sync);
            _owner = Environment.CurrentManagedThreadId;
        }
    }

    internal async ValueTask WaitAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        lock (_sync)
        {
            if (_owner == Free)
            {
                _owner = AsyncOwner;
                return;
            }
            _asyncWaiters++;
        }

        try
        {
            while (true)
            {
                await _changed.WaitAsync(cancellationToken).ConfigureAwait(false);
                lock (_sync)
                {
                    // 从收到通知到恢复执行之间，其他请求可能已进入。只有在锁内才能确认本次取得分片。
                    if (_owner != Free) continue;
                    _owner = AsyncOwner;
                    return;
                }
            }
        }
        finally
        {
            lock (_sync) _asyncWaiters--;
        }
    }

    internal void Release()
    {
        lock (_sync)
        {
            if (_owner == Free) throw new InvalidOperationException("分片所有权已归还。");
            _owner = Free;
            Monitor.Pulse(_sync);
            // 合并无人领取的通知。取消不会消耗所有权，下一位仍需检查当前所有者。
            if (_asyncWaiters > 0 && _changed.CurrentCount == 0) _changed.Release();
        }
    }

    public void Dispose() => _changed.Dispose();
}
