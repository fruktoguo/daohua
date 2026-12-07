using Domain.Common;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>
/// 将 YuoCore ECS 内核的观测追踪出口桥接到 DaoHua 的 <see cref="RuntimeInstrumentation"/>。
/// 使用进程级引用计数租约，允许多分片与独立补算世界并发共享同一组静态回调。
/// </summary>
internal static class EcsCoreTraceBridge
{
    private static readonly object Sync = new();
    private static int _leaseCount;

    /// <summary>
    /// 申请一份追踪桥接租约；首个租约且观测开关启用时注册 YuoCore 追踪回调。
    /// </summary>
    public static void Install()
    {
        lock (Sync)
        {
            if (_leaseCount == 0 && RuntimeInstrumentation.Enabled)
                YuoCoreTrace.Configure(RuntimeInstrumentation.BeginCurrent,
                    RuntimeInstrumentation.EndCurrent, RuntimeInstrumentation.Count);
            _leaseCount++;
        }
    }

    /// <summary>
    /// 释放一份追踪桥接租约；最后一个租约归零时解除 YuoCore 追踪回调。
    /// </summary>
    public static void Uninstall()
    {
        lock (Sync)
        {
            if (_leaseCount == 0) return;
            if (--_leaseCount == 0)
                YuoCoreTrace.Configure(null, null, null);
        }
    }
}
