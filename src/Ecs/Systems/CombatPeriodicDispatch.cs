using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Systems;

/// <summary>共享时点的单位能力位，同时作为本次必须收齐的回执。</summary>
[Flags]
internal enum CombatPeriodicConsumer : byte
{
    None = 0,
    Tianlei = 1,
    Xuesha = 2,
    Burn = 4,
    Yangjianshu = 8,
    Gengjin = 16,
    Fentian = 32,
    Zhenyue = 64
}

/// <summary>只读资格投影。施放者收集和实际执行都读取同一份规则，支持战外带入的阵法层数。</summary>
internal static class CombatPeriodicEligibility
{
    internal static CombatPeriodicConsumer Upkeep(CombatantState unit)
        => (unit.BuffStacks("formation.tianlei") > 0 ? CombatPeriodicConsumer.Tianlei : 0)
         | (unit.BuffStacks("formation.xuesha") > 0 ? CombatPeriodicConsumer.Xuesha : 0);

    internal static CombatPeriodicConsumer SecondEnd(CombatantState unit)
        => (unit.Buffs.Count > 0 ? CombatPeriodicConsumer.Burn : 0)
         | (CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.YangjianshuTraitId)
            ? CombatPeriodicConsumer.Yangjianshu : 0);

    internal static CombatPeriodicConsumer Formations(CombatantState unit)
        => (unit.BuffStacks("formation.gengjin") > 0 ? CombatPeriodicConsumer.Gengjin : 0)
         | (unit.BuffStacks("formation.fentian") > 0 ? CombatPeriodicConsumer.Fentian : 0)
         | (unit.BuffStacks("formation.zhenyue") > 0 ? CombatPeriodicConsumer.Zhenyue : 0);
}

/// <summary>仅为当前单位派发一次共享事件；任一应到消费者缺席都不能被同组其他回执掩盖。</summary>
internal static class CombatPeriodicDispatch
{
    internal static void Run<TTag>(CombatEncounterComponent? host, CombatPhaseContext context,
        ICombatPhaseDispatcher dispatcher, CombatPeriodicConsumer expected) where TTag : ISystemTag
    {
        if (expected == CombatPeriodicConsumer.None) return;
        context.BuffTick.Pending = expected;
        dispatcher.Dispatch<TTag>(host, context);
        if (context.BuffTick.Pending != CombatPeriodicConsumer.None)
            throw new InvalidOperationException($"战斗相位 {typeof(TTag).Name} 缺少消费回执：{context.BuffTick.Pending}。");
    }
}
