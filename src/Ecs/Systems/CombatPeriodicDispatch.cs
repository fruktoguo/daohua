using System.Numerics;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Systems;

/// <summary>逐单位周期响应。资格由响应声明，同一时点先定格需要运行的步骤，再按内核顺序结算。</summary>
internal abstract class CombatUnitTickSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>
{
    internal virtual string StepName => SystemName;
    internal virtual bool Applies(CombatantState unit, bool directed) => true;

    public sealed override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        var context = inbox.Phase!;
        // 位号属于本次 Tag 的步骤表。同一个 System 可参加多个时机，不在实例字段里覆盖位号。
        ref var tick = ref context.BuffTick;
        var index = ReferenceEquals(tick.Steps[0], this) ? 0 : Array.IndexOf(tick.Steps, this, 1);
        if (index < 0) throw new InvalidOperationException("周期响应未在当前 World 绑定。");
        var bit = 1UL << index;
        if ((tick.Pending & bit) == 0) return;
        Consume(context);
        tick.Pending &= ~bit;
    }

    protected abstract void Consume(CombatPhaseContext context);
}

/// <summary>每个 World 只从已注册的业务 System 建立一次资格表。探针可观察实际派发，但不能替业务签收。</summary>
internal sealed class CombatPeriodicDispatch<TTag> : YuoComponent where TTag : ISystemTag
{
    private CombatUnitTickSystem[] _steps = null!;

    internal static CombatPeriodicDispatch<TTag> For(CombatEncounterComponent host)
    {
        var plan = host.Entity.World.WorldMain.GetOrAddComponent<CombatPeriodicDispatch<TTag>>();
        if (plan._steps is null)
        {
            var steps = host.Entity.World.GetAllSystemOfTag().GetValueOrDefault(typeof(TTag))?
                .OfType<CombatUnitTickSystem>().ToArray() ?? [];
            if (steps.Length is 0 or > 64)
                throw new InvalidOperationException($"战斗相位 {typeof(TTag).Name} 的业务回执数量无效。");
            plan._steps = steps;
        }
        return plan;
    }

    internal bool HasParticipant(CombatantState unit)
    {
        foreach (var step in _steps)
            if (step.Applies(unit, directed: false)) return true;
        return false;
    }

    internal void Run(CombatPhaseContext context)
    {
        ref var tick = ref context.BuffTick;
        var expected = 0UL;
        for (var i = 0; i < _steps.Length; i++)
            if (_steps[i].Applies(tick.Unit, tick.ExternallyTriggered)) expected |= 1UL << i;

        // 即使没有必需响应，也要让单位上独立挂载的其他组件收到本次时机。
        var sink = (EcsCombatTriggerSink)context.Encounter.TriggerSink!;
        var (entity, inbox) = sink.RequireReactionTarget(context.Encounter, tick.Unit);
        var previous = (inbox.Phase, tick.Steps, tick.Pending);
        (inbox.Phase, tick.Steps, tick.Pending) = (context, _steps, expected);
        try
        {
            YuoWorld.RunSystem<TTag>(entity);
            if (tick.Pending == 0) return;
            if (tick.Pending == expected)
                throw new InvalidOperationException($"战斗相位 {typeof(TTag).Name} 未被消费。");
            var missing = _steps[BitOperations.TrailingZeroCount(tick.Pending)].StepName;
            throw new InvalidOperationException($"战斗相位 {typeof(TTag).Name} 缺少消费回执：{missing}。");
        }
        finally { (inbox.Phase, tick.Steps, tick.Pending) = previous; }
    }
}
