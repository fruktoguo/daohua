using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>持有「参天决意」的出手者完成一次普攻或技能吟唱后的震击反应 Tag。</summary>
internal interface ICombatCantianJueyiCompleted : ISystemTag;

/// <summary>受击方成功闪避且「闪身步」冷却就绪时的反应 Tag，在命中触发器排空后消费。</summary>
internal interface ICombatShanshenbuDodged : ISystemTag;

/// <summary>「参天决意」出手完成反应的同步工作负载。</summary>
internal struct CantianJueyiCompletion(CombatEncounterState encounter, IReadOnlyList<CombatantState> opponents,
    List<CombatEvent>? events)
{
    /// <summary>所属遭遇战状态。</summary>
    internal readonly CombatEncounterState Encounter = encounter;

    /// <summary>出手者的敌对阵营单位列表。</summary>
    internal readonly IReadOnlyList<CombatantState> Opponents = opponents;

    /// <summary>本边界事件列表引用（震击衍生事件将追加至此）。</summary>
    internal List<CombatEvent>? Events = events;

    /// <summary>消费回执标记。</summary>
    internal bool Consumed;
}

/// <summary>「闪身步」闪避反应的同步工作负载。</summary>
internal struct ShanshenbuDodge(CombatEncounterState encounter, double atSeconds)
{
    /// <summary>所属遭遇战状态。</summary>
    internal readonly CombatEncounterState Encounter = encounter;

    /// <summary>本次闪避发生的战斗时钟秒数。</summary>
    internal readonly double AtSeconds = atSeconds;

    /// <summary>消费回执标记。</summary>
    internal bool Consumed;
}

/// <summary>
/// 单位出手后反应信箱组件：仅在触发过出手后反应的单位实体上按需装配。
/// 同步派发期间借用各反应槽位并在 <c>finally</c> 中恢复外层值，防止异常或嵌套派发残留脏数据。
/// </summary>
internal sealed class CombatPostActionInboxComponent : YuoComponent
{
    /// <summary>「参天决意」出手完成负载。</summary>
    internal CantianJueyiCompletion? CantianJueyi;

    /// <summary>「闪身步」闪避反应负载。</summary>
    internal ShanshenbuDodge? Shanshenbu;
}

/// <summary>消费 <see cref="ICombatCantianJueyiCompleted"/>，在出手单位实体上触发「参天决意」群体震击。</summary>
[SystemOrder(100)]
internal sealed class CombatCantianJueyiCompletedSystem
    : YuoSystem<CombatantComponent, CombatPostActionInboxComponent>, ICombatCantianJueyiCompleted
{
    /// <summary>结算参天决意震击、写回更新后的事件列表并回执完成。</summary>
    public override void Run(CombatantComponent unit, CombatPostActionInboxComponent inbox)
    {
        var work = inbox.CantianJueyi!.Value;
        CombatEquipmentReactions.TriggerCantianJueyi(work.Encounter, unit.State, work.Opponents, ref work.Events);
        work.Consumed = true;
        inbox.CantianJueyi = work;
    }
}

/// <summary>消费 <see cref="ICombatShanshenbuDodged"/>，在闪避单位实体上结算「闪身步」冷却与「移形」授予。</summary>
[SystemOrder(100)]
internal sealed class CombatShanshenbuDodgedSystem
    : YuoSystem<CombatantComponent, CombatPostActionInboxComponent>, ICombatShanshenbuDodged
{
    /// <summary>结算闪身步冷却并派发移形 Buff 写入，完成后置回执位。</summary>
    public override void Run(CombatantComponent unit, CombatPostActionInboxComponent inbox)
    {
        var work = inbox.Shanshenbu!.Value;
        CombatPostActionTags.ApplyShanshenbu(unit.State, in work);
        work.Consumed = true;
        inbox.Shanshenbu = work;
    }
}

/// <summary>
/// 与逐击 <see cref="IOnHitTrigger"/> 解耦的出手后反应派发门面（参天决意与闪身步）。
/// 统一经单位绑定实体执行 <see cref="YuoWorld.RunSystem{T}(YuoEntity)"/> 消费。
/// </summary>
internal static class CombatPostActionTags
{
    /// <summary>出手者完成普攻或技能吟唱后，若持有「参天决意」则向其单位实体派发震击 Tag。</summary>
    internal static void CantianJueyiCompleted(CombatEncounterState encounter, CombatantState caster,
        IReadOnlyList<CombatantState> opponents, ref List<CombatEvent>? events)
    {
        if (!caster.IsAlive || caster.BuffStacks(CombatEquipmentRules.CantianJueyiBuffId) <= 0) return;
        if (encounter.TriggerSink is EcsCombatTriggerSink sink)
        {
            DispatchCantian(sink.RequireReactionEntity(encounter, caster), encounter, opponents, ref events);
            return;
        }
        if (caster.EntityId != -1 || encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少出手后反应派发器。");
        var localEvents = events;
        events = CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ =>
        {
            var isolatedSink = (EcsCombatTriggerSink)encounter.TriggerSink!;
            DispatchCantian(isolatedSink.RequireReactionEntity(encounter, caster), encounter, opponents, ref localEvents);
            return localEvents;
        });
    }

    /// <summary>目标成功闪避且满足「闪身步」特质与冷却门控时，向受击单位实体派发闪避反应 Tag。</summary>
    internal static void ShanshenbuAfterDodge(CombatEncounterState encounter, CombatantState target, double at)
    {
        if (!CombatDamageSettlement.IsTargetAlive(encounter, target)
            || !CombatTraitRules.ContainsTrait(target.Stats.Traits, CombatTraitRules.ShanshenbuTraitId)) return;
        var cooldown = CombatTraitRules.ShanshenbuCooldownSeconds(target.Stats.Traits, target.Stats.TraitLevels);
        var last = target.LastShanshenbuTriggerAtSeconds;
        if (!(last < 0 || at - last >= cooldown - 1e-9)) return;

        var work = new ShanshenbuDodge(encounter, at);
        if (encounter.TriggerSink is EcsCombatTriggerSink sink)
        {
            DispatchShanshenbu(sink.RequireReactionEntity(encounter, target), in work);
            return;
        }
        if (target.EntityId != -1 || encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少出手后反应派发器。");
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ =>
        {
            var isolatedSink = (EcsCombatTriggerSink)encounter.TriggerSink!;
            DispatchShanshenbu(isolatedSink.RequireReactionEntity(encounter, target), in work);
        });
    }

    private static void DispatchCantian(YuoEntity entity, CombatEncounterState encounter,
        IReadOnlyList<CombatantState> opponents, ref List<CombatEvent>? events)
    {
        var inbox = entity.GetOrAddComponent<CombatPostActionInboxComponent>();
        var previous = inbox.CantianJueyi;
        inbox.CantianJueyi = new CantianJueyiCompletion(encounter, opponents, events);
        try
        {
            YuoWorld.RunSystem<ICombatCantianJueyiCompleted>(entity);
            var result = inbox.CantianJueyi.Value;
            if (!result.Consumed) throw new InvalidOperationException("参天决意出手完成 Tag 未被消费。");
            events = result.Events;
        }
        finally
        {
            inbox.CantianJueyi = previous;
        }
    }

    private static void DispatchShanshenbu(YuoEntity entity, in ShanshenbuDodge work)
    {
        var inbox = entity.GetOrAddComponent<CombatPostActionInboxComponent>();
        var previous = inbox.Shanshenbu;
        inbox.Shanshenbu = work;
        try
        {
            YuoWorld.RunSystem<ICombatShanshenbuDodged>(entity);
            if (!inbox.Shanshenbu.Value.Consumed) throw new InvalidOperationException("闪身步闪避 Tag 未被消费。");
        }
        finally
        {
            inbox.Shanshenbu = previous;
        }
    }

    /// <summary>执行「闪身步」冷却记账与「移形」Buff 授予，由 <see cref="CombatShanshenbuDodgedSystem"/> 调用。</summary>
    internal static void ApplyShanshenbu(CombatantState target, in ShanshenbuDodge work)
    {
        var at = work.AtSeconds;
        // 立即写回冷却时刻以约束同刻波次的后续闪避；移形 Buff 经波次队列延至波末存活确认后才影响面板。
        target.LastShanshenbuTriggerAtSeconds = at;
        var stacks = CombatBuffTags.Yixing(work.Encounter, target, at);
        if (stacks > 0)
        {
            work.Encounter.ActionRecorder?.RecordBuff(target, target, CombatTraitRules.YixingBuffId, stacks,
                DuelRecordActionKind.Trait, at, CombatTraitRules.ShanshenbuTraitId);
        }
    }
}
