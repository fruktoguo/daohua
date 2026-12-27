using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>从遭遇解析单位及其信箱。独立战斗和快照只在调用期间借用宿主，行为仍由同一 Tag 派发。</summary>
internal static class CombatUnitDispatch
{
    internal static void Send<T>(CombatEncounterState? encounter, CombatantState unit, T data,
        Action<CombatTriggerInboxComponent, CombatantState, T> dispatch) where T : struct
    {
        if (encounter?.TriggerSink is EcsCombatTriggerSink sink)
        {
            var (_, inbox) = sink.RequireReactionTarget(encounter, unit);
            dispatch(inbox, unit, data);
        }
        else Isolated(encounter, unit, data, dispatch);
    }

    private static void Isolated<T>(CombatEncounterState? encounter, CombatantState unit, T data,
        Action<CombatTriggerInboxComponent, CombatantState, T> dispatch) where T : struct
    {
        if (encounter is null)
        {
            CombatEventAdvanceSystem.RunOnIsolatedEntity(entity =>
            {
                entity.AddComponent<CombatantComponent>().State = unit;
                var inbox = entity.AddComponent<CombatTriggerInboxComponent>();
                CombatTriggerSurface.Sync(entity, unit);
                dispatch(inbox, unit, data);
                return true;
            });
            return;
        }
        if (unit.EntityId != -1 || encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少单位反应派发器。");
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ =>
        {
            var (_, inbox) = ((EcsCombatTriggerSink)encounter.TriggerSink!).RequireReactionTarget(encounter, unit);
            dispatch(inbox, unit, data);
        });
    }
}

/// <summary>同一单位可递归收到另一笔事实。只借用本次负载和回执，内层返回后恢复外层。</summary>
internal static class CombatReactionDispatch<TTag> where TTag : ISystemTag
{
    internal static void Run<T>(CombatTriggerInboxComponent inbox, CombatantState unit, CombatReactionSide side,
        ref T slot, T fact, string scope) where T : struct
    {
        var expected = inbox.Expected(unit, side);
        var previous = (slot, inbox.Pending);
        (slot, inbox.Pending) = (fact, expected);
        try
        {
            YuoWorld.RunSystem<TTag>(inbox.Entity);
            if (inbox.Pending != 0)
                throw new InvalidOperationException($"{scope} Tag 未被消费：{inbox.Bindings.Missing(inbox.Pending)}。");
        }
        finally { (slot, inbox.Pending) = previous; }
    }
}
