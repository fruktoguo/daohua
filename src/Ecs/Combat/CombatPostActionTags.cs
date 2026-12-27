using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>一次普攻或技能出手完成事件，引导技能逐跳派发。</summary>
internal interface ICombatActionCompleted : ISystemTag;

/// <summary>受击方成功闪避敌对攻击事件，在命中触发器排空后消费。</summary>
internal interface ICombatDodged : ISystemTag;

/// <summary>出手完成反应的同步工作负载。</summary>
internal struct CombatActionCompletion(CombatEncounterState encounter, IReadOnlyList<CombatantState> opponents,
    List<CombatEvent>? events, bool spellCompleted)
{
    /// <summary>仅主动术法末跳为真，普攻与引导中间跳不叠完成奖励。</summary>
    internal readonly bool SpellCompleted = spellCompleted;

    /// <summary>所属遭遇战状态。</summary>
    internal readonly CombatEncounterState Encounter = encounter;

    /// <summary>出手者的敌对阵营单位列表。</summary>
    internal readonly IReadOnlyList<CombatantState> Opponents = opponents;

    /// <summary>本边界事件列表引用（衍生事件将追加至此）。</summary>
    internal List<CombatEvent>? Events = events;

    /// <summary>消费回执标记。</summary>
    internal TagProgress Progress;
}

/// <summary>成功闪避的同步工作负载。</summary>
internal struct CombatDodge(CombatEncounterState encounter, double atSeconds)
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
    /// <summary>出手完成负载。</summary>
    internal CombatActionCompletion? Completion;

    /// <summary>成功闪避负载。</summary>
    internal CombatDodge? Dodge;
}

/// <summary>消费 <see cref="ICombatActionCompleted"/>，在出手单位实体上触发「参天决意」群体震击。</summary>
[SystemOrder(100)]
internal sealed class CombatCantianJueyiCompletedSystem
    : YuoSystem<CombatantComponent, CombatPostActionInboxComponent>, ICombatActionCompleted, IRequiredTagStep
{
    /// <summary>结算参天决意震击、写回更新后的事件列表并回执完成。</summary>
    public override void Run(CombatantComponent unit, CombatPostActionInboxComponent inbox)
    {
        var work = inbox.Completion!.Value;
        if (unit.State.IsAlive)
            CombatEquipmentReactions.TriggerCantianJueyi(work.Encounter, unit.State, work.Opponents, ref work.Events);
        work.Progress.Complete(this);
        inbox.Completion = work;
    }
}

/// <summary>出手后的震击结束，再为完成术法的玄枢持有者叠层。</summary>
[SystemOrder(200)]
internal sealed class CombatXuanshuCompletedSystem
    : YuoSystem<CombatantComponent, CombatPostActionInboxComponent>, ICombatActionCompleted, IRequiredTagStep
{
    public override void Run(CombatantComponent unit, CombatPostActionInboxComponent inbox)
    {
        var work = inbox.Completion!.Value;
        var caster = unit.State;
        if (work.SpellCompleted && (caster.Stats.EquipmentPassives & EquipmentPassives.XuanshuYanfa) != 0
            && CombatDamageSettlement.IsTargetAlive(work.Encounter, caster))
        {
            CombatBuffTags.StackPermanent(work.Encounter, caster,
                new CombatBuffState(CombatEquipmentRules.TianshuBuffId, CombatTraitRules.BattleLifetimeSeconds,
                    1, "天枢", ResetOnWave: true,
                    Effects: [new(BuffEffectChannel.SkillBonusPoints, CombatEquipmentRules.XuanshuPerStackSkillBonusPoints)]),
                CombatEquipmentRules.XuanshuMaxStacks, CombatEquipmentRules.CangwuTianshuStaffId);
        }
        work.Progress.Complete(this);
        inbox.Completion = work;
    }
}

/// <summary>消费 <see cref="ICombatDodged"/>，在闪避单位实体上结算「闪身步」冷却与「移形」授予。</summary>
[SystemOrder(100)]
internal sealed class CombatShanshenbuDodgedSystem
    : YuoSystem<CombatantComponent, CombatPostActionInboxComponent>, ICombatDodged
{
    /// <summary>结算闪身步冷却并派发移形 Buff 写入，完成后置回执位。</summary>
    public override void Run(CombatantComponent unit, CombatPostActionInboxComponent inbox)
    {
        var work = inbox.Dodge!.Value;
        ApplyShanshenbu(unit.State, in work);
        work.Consumed = true;
        inbox.Dodge = work;
    }

    private static void ApplyShanshenbu(CombatantState target, in CombatDodge work)
    {
        var encounter = work.Encounter;
        var at = work.AtSeconds;
        if (!CombatDamageSettlement.IsTargetAlive(encounter, target)
            || !CombatTraitRules.ContainsTrait(target.Stats.Traits, CombatTraitRules.ShanshenbuTraitId)) return;
        var cooldown = CombatTraitRules.ShanshenbuCooldownSeconds(target.Stats.Traits, target.Stats.TraitLevels);
        var last = target.LastShanshenbuTriggerAtSeconds;
        if (!(last < 0 || at - last >= cooldown - 1e-9)) return;

        // 立即写回冷却时刻以约束同刻波次的后续闪避；移形 Buff 经波次队列延至波末存活确认后才影响面板。
        target.LastShanshenbuTriggerAtSeconds = at;
        var stacks = CombatBuffTags.Stack(encounter, target, target,
            new CombatBuffState(CombatTraitRules.YixingBuffId, at + 5, 1, "移形", ResetOnWave: true,
                Effects: [new(BuffEffectChannel.EvasionPostRatio, 1)]), 99, at, CombatTraitRules.ShanshenbuTraitId);
        if (stacks > 0)
        {
            work.Encounter.ActionRecorder?.RecordBuff(target, target, CombatTraitRules.YixingBuffId, stacks,
                DuelRecordActionKind.Trait, at, CombatTraitRules.ShanshenbuTraitId);
        }
    }
}

/// <summary>
/// 与逐击 <see cref="IOnHitTrigger"/> 解耦的出手后反应派发门面。
/// 统一经单位绑定实体执行 <see cref="YuoWorld.RunSystem{T}(YuoEntity)"/> 消费。
/// </summary>
internal static class CombatPostActionTags
{
    /// <summary>向完成本次出手的单位派发事件，回写追加的战斗日志。</summary>
    internal static void ActionCompleted(CombatEncounterState encounter, CombatantState caster,
        IReadOnlyList<CombatantState> opponents, ref List<CombatEvent>? events, bool spellCompleted = false)
    {
        if (encounter.TriggerSink is EcsCombatTriggerSink sink)
        {
            DispatchCompletion(sink.RequireReactionEntity(encounter, caster), encounter, opponents, ref events, spellCompleted);
            return;
        }
        if (caster.EntityId != -1 || encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少出手后反应派发器。");
        DispatchIsolated(encounter, caster, opponents, ref events, spellCompleted);
    }

    private static void DispatchIsolated(CombatEncounterState encounter, CombatantState caster,
        IReadOnlyList<CombatantState> opponents, ref List<CombatEvent>? events, bool spellCompleted)
    {
        var localEvents = events;
        events = CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ =>
        {
            var isolatedSink = (EcsCombatTriggerSink)encounter.TriggerSink!;
            DispatchCompletion(isolatedSink.RequireReactionEntity(encounter, caster), encounter, opponents, ref localEvents, spellCompleted);
            return localEvents;
        });
    }

    /// <summary>向成功闪避的受击单位派发事件，冷却与特质由消费者判断。</summary>
    internal static void Dodged(CombatEncounterState encounter, CombatantState target, double at)
    {
        var work = new CombatDodge(encounter, at);
        if (encounter.TriggerSink is EcsCombatTriggerSink sink)
        {
            DispatchDodge(sink.RequireReactionEntity(encounter, target), in work);
            return;
        }
        if (target.EntityId != -1 || encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少出手后反应派发器。");
        DodgeIsolated(encounter, target, work);
    }

    private static void DodgeIsolated(CombatEncounterState encounter, CombatantState target, CombatDodge work)
    {
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ =>
        {
            var isolatedSink = (EcsCombatTriggerSink)encounter.TriggerSink!;
            DispatchDodge(isolatedSink.RequireReactionEntity(encounter, target), in work);
        });
    }

    private static void DispatchCompletion(YuoEntity entity, CombatEncounterState encounter,
        IReadOnlyList<CombatantState> opponents, ref List<CombatEvent>? events, bool spellCompleted)
    {
        var inbox = entity.GetOrAddComponent<CombatPostActionInboxComponent>();
        var previous = inbox.Completion;
        inbox.Completion = new CombatActionCompletion(encounter, opponents, events, spellCompleted)
        {
            Progress = RequiredTagSteps<ICombatActionCompleted>.Begin(entity)
        };
        try
        {
            YuoWorld.RunSystem<ICombatActionCompleted>(entity);
            var result = inbox.Completion.Value;
            if (result.Progress.Missing is not null) throw new InvalidOperationException("出手完成 Tag 未被消费。");
            events = result.Events;
        }
        finally
        {
            inbox.Completion = previous;
        }
    }

    private static void DispatchDodge(YuoEntity entity, in CombatDodge work)
    {
        var inbox = entity.GetOrAddComponent<CombatPostActionInboxComponent>();
        var previous = inbox.Dodge;
        inbox.Dodge = work;
        try
        {
            YuoWorld.RunSystem<ICombatDodged>(entity);
            if (!inbox.Dodge.Value.Consumed) throw new InvalidOperationException("成功闪避 Tag 未被消费。");
        }
        finally
        {
            inbox.Dodge = previous;
        }
    }
}
