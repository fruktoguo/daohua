using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>每次派发都必须经过的步骤。条件不成立是合法空操作，仍须确认该步骤已执行。</summary>
internal interface IRequiredTagStep
{
    string StepName => GetType().Name;
}

/// <summary>仅匹配该 System 组件组合的实体需要这一步。禁用不会改变成员资格。</summary>
internal interface IMatchedTagStep : IRequiredTagStep;

/// <summary>
/// 从当前 World 已排好序的 System 提取必需步骤。只在首次使用时绑定，不扫描程序集、不保存玩家状态。
/// 可选效果和观测者无需登记，真正的调度和组件匹配始终交给 YuoWorld。
/// </summary>
internal sealed class RequiredTagSteps<TTag> : YuoComponent where TTag : ISystemTag
{
    private SystemBase[]? _steps;

    internal static TagProgress Begin(YuoEntity owner)
    {
        var world = owner.World;
        var plan = world.WorldMain.GetOrAddComponent<RequiredTagSteps<TTag>>();
        var steps = plan._steps ??= world.GetAllSystemOfTag().GetValueOrDefault(typeof(TTag))?
            .Where(static system => system is IRequiredTagStep).ToArray() ?? [];
        if (steps.Length == 0) throw new InvalidOperationException($"Tag {typeof(TTag).Name} 缺少必需步骤。");
        return new TagProgress(steps, owner);
    }
}

/// <summary>一次同步调用独占的进度。按实际实例确认，重复、缺席、颠倒都不能由其他回执补足。</summary>
internal struct TagProgress(SystemBase[] steps, YuoEntity owner)
{
    private int _next = Next(steps, owner, 0);
    private string? _fault;
    internal bool Started { get; private set; }

    private static int Next(SystemBase[] steps, YuoEntity owner, int index)
    {
        while (index < steps.Length && steps[index] is IMatchedTagStep && !steps[index].Entities.Contains(owner))
            index++;
        return index;
    }

    internal readonly string? Missing => _fault ?? (_next < steps.Length ? ((IRequiredTagStep)steps[_next]).StepName : null);

    // 队列和账本直接写入，末步被禁用或缺少依赖组件都要在首笔写入前发现。
    internal readonly void RequireReady()
    {
        for (var i = _next; i < steps.Length; i = Next(steps, owner, i + 1))
        {
            var step = steps[i];
            if (!step.Enabled) throw new InvalidOperationException($"必需步骤 {step.SystemName} 已禁用。");
            if (!step.Entities.Contains(owner))
                throw new InvalidOperationException($"实体 {owner.ID} 未匹配必需步骤 {step.SystemName}。");
        }
    }

    internal void Complete(SystemBase step)
    {
        if (_next < steps.Length && ReferenceEquals(steps[_next], step))
        {
            Started = true;
            _next = Next(steps, owner, _next + 1);
        }
        else _fault ??= Missing ?? step.SystemName;
    }
}
