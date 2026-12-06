using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>
/// 命中触发 tag：伤害落账后由战斗边界在固定序列点派发。
/// 攻击方实体上的汲取系与受击方实体上的反伤系各自消费；不进 Update 序列。
/// </summary>
public interface IOnHitTrigger : ISystemTag;

/// <summary>业务系统的专属 OnHit 回执位；不包含观察者或非命中工作。</summary>
[Flags]
internal enum CombatHitConsumers : byte
{
    None = 0,
    TraitReactionSystem = 1 << 0,
    OnHitLeechSystem = 1 << 1,
    ManaLeechSystem = 1 << 2,
    ThornsSystem = 1 << 3,
    ThreatOnTakenSystem = 1 << 4,
    FormationReactiveStrikeSystem = 1 << 5,
    EquipmentReactionSystem = 1 << 6,
    Attacker = TraitReactionSystem | EquipmentReactionSystem | OnHitLeechSystem | ManaLeechSystem,
    Target = ThornsSystem | ThreatOnTakenSystem | FormationReactiveStrikeSystem,
}

/// <summary>单位触发器的同步负载，派发完毕或异常时恢复外层值。</summary>
public sealed class CombatTriggerInboxComponent : YuoComponent
{
    /// <summary>当前待消费的触发器负载；非派发期间为 null。</summary>
    public PendingCombatTrigger? Trigger { get; set; }
    internal CombatHitConsumers HitCapabilities;
    internal CombatHitConsumers HitCompleted;
    internal CombatChannelingAttacked? ChannelingAttacked;
    internal bool ChannelingAttackedConsumed;
    internal (CombatEncounterState Encounter, int Hits)? JianjueDamage;
    internal bool JianjueDamageConsumed;
    internal double XuyiGain;
    internal bool XuyiDamageConsumed;
    internal CombatRanhunApplication? RanhunApplication;
    internal bool RanhunConsumed;
}

/// <summary>命中后按实伤比例回血（气血汲取）标记组件；点数实时读 Stats.Effects。</summary>
public readonly struct OnHitLeechComponent : IYuoStructComponent;

/// <summary>命中后按实伤从目标灵力池偷取灵力标记组件。</summary>
public readonly struct ManaLeechComponent : IYuoStructComponent;

/// <summary>受击后按自身有效双抗反弹物理伤害的标记组件。</summary>
public readonly struct ThornsComponent : IYuoStructComponent;

/// <summary>受击时按攻击方面板原始伤害累积自身威胁标记组件（力微饭否类嘲讽）。</summary>
public readonly struct ThreatOnTakenComponent : IYuoStructComponent;

/// <summary>敌方单位受击后触发己方阵盘反击标记组件。</summary>
public readonly struct FormationReactiveStrikeComponent : IYuoStructComponent;

/// <summary>蓄意与燃魂的命中反应能力标记。</summary>
public readonly struct TraitReactionComponent : IYuoStructComponent;

/// <summary>追忆装备命中被动（恶雷）的能力标记。</summary>
public readonly struct EquipmentReactionComponent : IYuoStructComponent;

/// <summary>
/// 内联触发器派发器：无实体宿主（纯领域推进、斗法剧本）使用的等价路径。
/// 与实体派发共用 CombatTriggerMath，参数直读 Stats.Effects——
/// 与 attach 时组件快照同源，结算结果逐位一致。
/// </summary>
public sealed class InlineCombatTriggerSink : ICombatTriggerSink
{
    /// <summary>进程级共享实例（无战斗状态）。</summary>
    public static InlineCombatTriggerSink Instance { get; } = new();

    static InlineCombatTriggerSink() => InlineCombatTriggerRegistry.EnsureInitialized();

    /// <summary>按入队顺序消费并清空遭遇的待派发触发器（无实体路径）。</summary>
    public void Drain(CombatEncounterState encounter)
    {
        var pending = encounter.PendingTriggers;
        if (pending.Count == 0) return;
        for (var i = 0; i < pending.Count; i++) Dispatch(pending[i]);
        pending.Clear();
    }

    public void AliveCountsChanged(CombatEncounterState encounter) => encounter.TraitListeners.AliveCountsChanged();

    public void ChannelingAttacked(in CombatChannelingAttacked reaction) => CombatActSystem.ApplyChannelingAttacked(in reaction);

    public void JianjueDamageTaken(CombatEncounterState encounter, CombatantState target, int hits)
        => CombatEquipmentReactions.ApplyJianjueStacks(encounter, target, hits);

    public void XuyiDamageTaken(CombatEncounterState encounter, CombatantState target, double stacks)
        => CombatTraitReactions.ApplyXuyiStacks(target, stacks);

    public void RanhunApplied(in CombatRanhunApplication application)
        => CombatTraitReactions.ApplyRanhunStacks(application.Attacker, application.Target, application.Stacks,
            application.AtSeconds, application.Encounter);

    private static void Dispatch(PendingCombatTrigger trigger)
    {
        InlineCombatTriggerRegistry.Dispatch(trigger);
        CombatHitEventSettlement.Append(trigger);
    }
}

/// <summary>触发器结算收尾：回填主事件双方灵力真值，衍生事件按序并入主事件之后；这里不派发效果。</summary>
internal static class CombatHitEventSettlement
{
    internal static void Append(PendingCombatTrigger trigger)
    {
        var context = trigger.Context;
        trigger.Events[trigger.MainEventIndex] = trigger.Events[trigger.MainEventIndex] with
        {
            AttackerManapointsAfter = context.Attacker.Manapoints,
            TargetManapointsAfter = context.Target.Manapoints,
            AttackerShieldAfter = context.Attacker.Shield,
            TargetShieldAfter = context.Target.Shield
        };
        if (context.DerivedEvents is { } derived)
        {
            trigger.Events.AddRange(derived);
            context.DerivedEvents = null;
        }
    }
}

/// <summary>
/// 战斗单位触发器面装配：实体标识回填、信箱常驻与 reactive buff 标记组件挂摘。
/// 标记组件是「该效果开启」的能力标记——参数永远实时读 <see cref="CombatantStats.Effects"/>，
/// 快照/RefreshStats 后只需重评估挂摘，无参数双写漂移。
/// </summary>
public static class CombatTriggerSurface
{
    /// <summary>首次挂接：回填实体标识并常驻信箱组件，随后按 Effects 同步标记。</summary>
    public static void Attach(YuoEntity entity, CombatantState unit)
    {
        unit.EntityId = entity.ID;
        entity.GetOrAddComponent<CombatTriggerInboxComponent>();
        Sync(entity, unit);
    }

    /// <summary>按单位当前面板 Effects 重评估 reactive buff 标记组件的挂摘。</summary>
    public static void Sync(YuoEntity entity, CombatantState unit)
    {
        // 与能力标记同时提交，只在装配/刷新时计算；派发不再逐击检查能力组件。
        var inbox = entity.GetComponent<CombatTriggerInboxComponent>()!;
        inbox.HitCapabilities = SyncMarker<OnHitLeechComponent>(entity, unit.Stats.Effects.HpDrainPoints > 0,
                CombatHitConsumers.OnHitLeechSystem)
            | SyncMarker<ManaLeechComponent>(entity, unit.Stats.Effects.MpDrainPoints > 0, CombatHitConsumers.ManaLeechSystem)
            // 「负岳」等战内 Buff 动态授予反伤；订阅常驻，实际点数读取实时有效面板。
            | SyncMarker<ThornsComponent>(entity, true, CombatHitConsumers.ThornsSystem)
            | SyncMarker<ThreatOnTakenComponent>(entity, unit.Stats.Effects.ThreatOnTakenPoints > 0, CombatHitConsumers.ThreatOnTakenSystem)
            | SyncMarker<FormationReactiveStrikeComponent>(entity, true, CombatHitConsumers.FormationReactiveStrikeSystem)
            | SyncMarker<TraitReactionComponent>(entity,
                CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.XuyiTraitId)
                || CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.RanhunTraitId), CombatHitConsumers.TraitReactionSystem)
            | SyncMarker<EquipmentReactionComponent>(entity, (unit.Stats.EquipmentPassives & EquipmentPassives.Elei) != 0,
                CombatHitConsumers.EquipmentReactionSystem);
    }

    private static CombatHitConsumers SyncMarker<T>(YuoEntity entity, bool enabled, CombatHitConsumers consumer)
        where T : struct, IYuoStructComponent
    {
        if (enabled)
        {
            entity.GetOrAddStructComponent<T>();
            return consumer;
        }
        entity.RemoveStructComponent<T>();
        return CombatHitConsumers.None;
    }
}

/// <summary>
/// 实体触发器派发器：PendingTriggers 逐条按宿主实体 RunSystem&lt;tag&gt; 同步派发，
/// 消费点固定在命中结算之后、下一边界取数前——UpdateOutcome 永远在触发器之后运行。
/// </summary>
public sealed class EcsCombatTriggerSink : ICombatTriggerSink
{
    private readonly CombatEncounterComponent _host;
    private readonly YuoWorld _world;
    private CombatAliveCountsInboxComponent? _aliveCountsInbox;

    /// <summary>绑定当场遭遇。人数信箱在首个真实变化时安装，允许先挂斗法宿主再定格绑定。</summary>
    public EcsCombatTriggerSink(CombatEncounterComponent host)
    {
        _host = host;
        _world = host.Entity.World;
    }

    /// <summary>按入队顺序消费并清空遭遇的待派发触发器（实体路径）。</summary>
    public void Drain(CombatEncounterState encounter)
    {
        var pending = encounter.PendingTriggers;
        if (pending.Count == 0) return;
        for (var i = 0; i < pending.Count; i++) Dispatch(pending[i]);
        pending.Clear();
    }

    public void AliveCountsChanged(CombatEncounterState encounter)
    {
        RequireHost(encounter);
        var inbox = _aliveCountsInbox ??= _host.Entity.GetOrAddComponent<CombatAliveCountsInboxComponent>();
        var previous = inbox.Encounter;
        var consumed = inbox.Consumed;
        inbox.Encounter = encounter;
        inbox.Consumed = false;
        try
        {
            YuoWorld.RunSystem<ICombatAliveCountsChanged>(_host.Entity);
            if (!inbox.Consumed) throw new InvalidOperationException("存活人数反应 Tag 未被消费。");
        }
        finally
        {
            inbox.Encounter = previous;
            inbox.Consumed = consumed;
        }
    }

    public void ChannelingAttacked(in CombatChannelingAttacked reaction)
    {
        RequireHost(reaction.Encounter);
        var entity = _world.GetEntity(reaction.Target.EntityId);
        if (!ReferenceEquals(entity?.GetComponent<CombatantComponent>()?.State, reaction.Target))
            throw new InvalidOperationException("吟唱受袭目标实体与当前战态不一致。");
        var inbox = entity!.GetComponent<CombatTriggerInboxComponent>()
            ?? throw new InvalidOperationException("吟唱受袭目标缺少触发器信箱。");
        var previous = inbox.ChannelingAttacked;
        var consumed = inbox.ChannelingAttackedConsumed;
        inbox.ChannelingAttacked = reaction;
        inbox.ChannelingAttackedConsumed = false;
        try
        {
            YuoWorld.RunSystem<ICombatChannelingAttacked>(entity);
            if (!inbox.ChannelingAttackedConsumed) throw new InvalidOperationException("吟唱受袭反应 Tag 未被消费。");
        }
        finally
        {
            inbox.ChannelingAttacked = previous;
            inbox.ChannelingAttackedConsumed = consumed;
        }
    }

    public void JianjueDamageTaken(CombatEncounterState encounter, CombatantState target, int hits)
    {
        RequireHost(encounter);
        var entity = _world.GetEntity(target.EntityId);
        if (!ReferenceEquals(entity?.GetComponent<CombatantComponent>()?.State, target))
            throw new InvalidOperationException("坚决受击实体与当前战态不一致。");
        var inbox = entity!.GetComponent<CombatTriggerInboxComponent>()!;
        var previous = inbox.JianjueDamage;
        var consumed = inbox.JianjueDamageConsumed;
        inbox.JianjueDamage = (encounter, hits);
        inbox.JianjueDamageConsumed = false;
        try
        {
            YuoWorld.RunSystem<ICombatJianjueDamageTaken>(entity);
            if (!inbox.JianjueDamageConsumed) throw new InvalidOperationException("坚决受击 Tag 未被消费。");
        }
        finally
        {
            inbox.JianjueDamage = previous;
            inbox.JianjueDamageConsumed = consumed;
        }
    }

    public void XuyiDamageTaken(CombatEncounterState encounter, CombatantState target, double stacks)
    {
        var (entity, inbox) = RequireReactionTarget(encounter, target);
        var previous = inbox.XuyiGain;
        var consumed = inbox.XuyiDamageConsumed;
        inbox.XuyiGain = stacks;
        inbox.XuyiDamageConsumed = false;
        try
        {
            YuoWorld.RunSystem<ICombatXuyiDamageTaken>(entity);
            if (!inbox.XuyiDamageConsumed) throw new InvalidOperationException("蓄意受击 Tag 未被消费。");
        }
        finally
        {
            inbox.XuyiGain = previous;
            inbox.XuyiDamageConsumed = consumed;
        }
    }

    public void RanhunApplied(in CombatRanhunApplication application)
    {
        var (entity, inbox) = RequireReactionTarget(application.Encounter, application.Target);
        var previous = inbox.RanhunApplication;
        var consumed = inbox.RanhunConsumed;
        inbox.RanhunApplication = application;
        inbox.RanhunConsumed = false;
        try
        {
            YuoWorld.RunSystem<ICombatRanhunApplied>(entity);
            if (!inbox.RanhunConsumed) throw new InvalidOperationException("燃魂生效 Tag 未被消费。");
        }
        finally
        {
            inbox.RanhunApplication = previous;
            inbox.RanhunConsumed = consumed;
        }
    }

    private (YuoEntity Entity, CombatTriggerInboxComponent Inbox) RequireReactionTarget(CombatEncounterState encounter, CombatantState target)
    {
        var entity = RequireReactionEntity(encounter, target);
        return (entity, entity.GetComponent<CombatTriggerInboxComponent>()
            ?? throw new InvalidOperationException("战斗反应目标缺少触发器信箱。"));
    }

    // 实体编号只在绑定时的所属 World 中解释；不能依赖默认 World 或调用方的环境状态。
    internal YuoEntity RequireReactionEntity(CombatEncounterState encounter, CombatantState target)
    {
        RequireHost(encounter);
        var entity = _world.GetEntity(target.EntityId);
        if (entity is null || entity.IsDisposed || !ReferenceEquals(entity.GetComponent<CombatantComponent>()?.State, target))
            throw new InvalidOperationException("战斗反应目标实体与当前战态不一致。");
        return entity;
    }

    /// <summary>已挂战斗在实际伤害位置消费终局，不把补发推迟到下一自然边界。</summary>
    internal void DispatchOutcome(CombatPhaseContext context)
        => EcsCombatPhaseDispatcher.Instance.Dispatch<ICombatOutcomePhase>(_host, context);

    internal CombatEncounterComponent RequireHost(CombatEncounterState encounter)
    {
        if (!ReferenceEquals(_host.State, encounter) || _host.Entity.IsDisposed)
            throw new InvalidOperationException("战斗反应宿主与当前遭遇不一致。");
        return _host;
    }

    private void Dispatch(PendingCombatTrigger trigger)
    {
        var entity = _world.GetEntity(trigger.UnitEntityId)
            ?? throw new DomainException(DomainErrorCode.InvariantViolation, "战斗单位实体缺失。");
        var inbox = entity.GetComponent<CombatTriggerInboxComponent>()
            ?? throw new DomainException(DomainErrorCode.InvariantViolation, "战斗单位缺少触发器信箱组件。");
        var tag = TagTypeOf(trigger.Kind);
        var expected = CombatHitConsumers.None;
        if (trigger.Kind == CombatTriggerKind.OnHit)
        {
            if (!ReferenceEquals(entity.GetComponent<CombatantComponent>()?.State, trigger.Unit))
                throw new InvalidOperationException("命中参加实体与当前战斗单位不一致。");
            if (ReferenceEquals(trigger.Unit, trigger.Context.Attacker)) expected |= inbox.HitCapabilities & CombatHitConsumers.Attacker;
            if (ReferenceEquals(trigger.Unit, trigger.Context.Target)) expected |= inbox.HitCapabilities & CombatHitConsumers.Target;
        }
        var previous = inbox.Trigger;
        var completed = inbox.HitCompleted;
        inbox.Trigger = trigger;
        inbox.HitCompleted = CombatHitConsumers.None;
        try
        {
            YuoWorld.RunSystem(tag, entity);
            var missing = expected & ~inbox.HitCompleted;
            if (missing != CombatHitConsumers.None)
                throw new InvalidOperationException($"命中反应 Tag 消费不全：{missing}（{trigger.Unit.Id}）。");
        }
        finally
        {
            inbox.Trigger = previous;
            inbox.HitCompleted = completed;
        }
        CombatHitEventSettlement.Append(trigger);
    }

    private static Type TagTypeOf(CombatTriggerKind kind) => kind switch
    {
        CombatTriggerKind.OnHit => typeof(IOnHitTrigger),
        _ => throw new DomainException(DomainErrorCode.InvariantViolation, "未知战斗触发器种类。"),
    };
}
