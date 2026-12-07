using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>
/// 命中触发 Tag：伤害落账后由战斗边界在固定序列点同步派发给参战双方实体。
/// 攻击方实体上的特质/装备/汲取系与受击方实体上的反伤/嘲讽/阵盘反击系各自按 <c>SystemOrder</c> 顺序消费；不进入帧循环 <c>IUpdate</c>。
/// </summary>
public interface IOnHitTrigger : ISystemTag;

/// <summary>
/// 命中反应业务系统的回执位掩码。
/// 用于校验当前实体声明开启的全部命中消费者是否在单次 <see cref="IOnHitTrigger"/> 派发中全部完成回执，
/// 不包含纯观测探针或非命中类系统。
/// </summary>
[Flags]
internal enum CombatHitConsumers : byte
{
    /// <summary>无命中消费者。</summary>
    None = 0,
    /// <summary>特质命中反应（燃魂施加与蓄意释放）。</summary>
    TraitReactionSystem = 1 << 0,
    /// <summary>气血汲取系统。</summary>
    OnHitLeechSystem = 1 << 1,
    /// <summary>灵力汲取系统。</summary>
    ManaLeechSystem = 1 << 2,
    /// <summary>双抗反伤系统。</summary>
    ThornsSystem = 1 << 3,
    /// <summary>受击涨威胁系统。</summary>
    ThreatOnTakenSystem = 1 << 4,
    /// <summary>阵盘受击反击系统。</summary>
    FormationReactiveStrikeSystem = 1 << 5,
    /// <summary>装备命中被动系统（如恶雷）。</summary>
    EquipmentReactionSystem = 1 << 6,
    /// <summary>攻击方侧可能消费的全部命中反应集合。</summary>
    Attacker = TraitReactionSystem | EquipmentReactionSystem | OnHitLeechSystem | ManaLeechSystem,
    /// <summary>受击方侧可能消费的全部命中反应集合。</summary>
    Target = ThornsSystem | ThreatOnTakenSystem | FormationReactiveStrikeSystem,
}

/// <summary>
/// 战斗单位的触发器同步信箱组件：承载单次同步 Tag 派发的瞬时负载与消费回执。
/// 每次派发均采用「压栈旧值 → 写入新负载 → <c>RunSystem</c> → 校验回执 → <c>finally</c> 恢复旧值」模式，
/// 以确保嵌套派发或系统抛错时不会残留脏负载。
/// </summary>
public sealed class CombatTriggerInboxComponent : YuoComponent
{
    /// <summary>当前待消费的命中触发器负载；非派发期间恒为 <see langword="null"/>。</summary>
    public PendingCombatTrigger? Trigger { get; set; }

    /// <summary>当前单位实体在最近一次 <see cref="CombatTriggerSurface.Sync"/> 后声明开启的命中反应能力集合。</summary>
    internal CombatHitConsumers HitCapabilities;

    /// <summary>本次命中派发已收到回执的命中反应集合。</summary>
    internal CombatHitConsumers HitCompleted;

    /// <summary>吟唱受袭反应的同步负载；非派发期间为 <see langword="null"/>。</summary>
    internal CombatChannelingAttacked? ChannelingAttacked;

    /// <summary>吟唱受袭反应消费回执标记。</summary>
    internal bool ChannelingAttackedConsumed;

    /// <summary>「坚决」受击叠层反应的同步负载；非派发期间为 <see langword="null"/>。</summary>
    internal (CombatEncounterState Encounter, int Hits)? JianjueDamage;

    /// <summary>「坚决」受击叠层消费回执标记。</summary>
    internal bool JianjueDamageConsumed;

    /// <summary>「蓄意」受击待追加层数的同步负载。</summary>
    internal double XuyiGain;

    /// <summary>「蓄意」受击叠层消费回执标记。</summary>
    internal bool XuyiDamageConsumed;

    /// <summary>「燃魂」燃烧施加反应的同步负载；非派发期间为 <see langword="null"/>。</summary>
    internal CombatRanhunApplication? RanhunApplication;

    /// <summary>「燃魂」燃烧施加消费回执标记。</summary>
    internal bool RanhunConsumed;
}

/// <summary>气血汲取能力标记组件：命中后按实伤比例回血；具体点数实时读取 <see cref="CombatantStats.Effects"/>。</summary>
public readonly struct OnHitLeechComponent : IYuoStructComponent;

/// <summary>灵力汲取能力标记组件：命中后按实伤从目标灵力池偷取灵力；具体点数实时读取 <see cref="CombatantStats.Effects"/>。</summary>
public readonly struct ManaLeechComponent : IYuoStructComponent;

/// <summary>伤害反弹能力标记组件：受击后按自身有效双抗反弹物理伤害；因战内 Buff 可动态赋反伤，此标记在挂接期间常驻。</summary>
public readonly struct ThornsComponent : IYuoStructComponent;

/// <summary>受击涨威胁能力标记组件：受击时按攻击方面板原始威力累积自身威胁（如力微饭否类嘲讽）。</summary>
public readonly struct ThreatOnTakenComponent : IYuoStructComponent;

/// <summary>阵盘受击反击能力标记组件：单位受击后驱动己方存活天雷阵、血煞阵及自身镇岳阵的反击判定。</summary>
public readonly struct FormationReactiveStrikeComponent : IYuoStructComponent;

/// <summary>特质命中反应能力标记组件：标识单位装备了蓄意或燃魂等命中反应特质。</summary>
public readonly struct TraitReactionComponent : IYuoStructComponent;

/// <summary>装备命中被动能力标记组件：标识单位装备了恶雷等命中反应装备被动。</summary>
public readonly struct EquipmentReactionComponent : IYuoStructComponent;

/// <summary>
/// 命中触发器结算收尾工具：在单条命中触发器的全部反应系统消费完毕后，
/// 将最新灵力与护盾真值回填到主事件，并把反应产生的衍生事件按序追加到主事件之后。
/// </summary>
internal static class CombatHitEventSettlement
{
    /// <summary>回填主事件资源快照并并入衍生事件列表；本方法只做事件归档，不触发任何业务效果。</summary>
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
/// 战斗单位触发器面装配工具：负责单位实体 ID 回填、触发器信箱挂载以及能力标记 Struct 组件的同步挂摘。
/// 标记组件只表示「该反应订阅已激活」，具体数值参数永远实时读取 <see cref="CombatantStats.Effects"/>，
/// 面板刷新后只需重新调用 <see cref="Sync"/>，避免参数双写漂移。
/// </summary>
public static class CombatTriggerSurface
{
    /// <summary>首次挂接战斗单位实体：回填 <see cref="CombatantState.EntityId"/>、确保信箱组件存在，并同步全部能力标记。</summary>
    public static void Attach(YuoEntity entity, CombatantState unit)
    {
        unit.EntityId = entity.ID;
        entity.GetOrAddComponent<CombatTriggerInboxComponent>();
        Sync(entity, unit);
    }

    /// <summary>按单位当前面板效果、特质与装备被动重新评估能力标记组件的挂摘，并更新信箱期望回执掩码。</summary>
    public static void Sync(YuoEntity entity, CombatantState unit)
    {
        // 能力掩码与 Struct 组件在同一处原子更新，派发阶段直接按掩码校验，无需逐击查询组件存在性。
        var inbox = entity.GetComponent<CombatTriggerInboxComponent>()!;
        inbox.HitCapabilities = SyncMarker<OnHitLeechComponent>(entity, unit.Stats.Effects.HpDrainPoints > 0,
                CombatHitConsumers.OnHitLeechSystem)
            | SyncMarker<ManaLeechComponent>(entity, unit.Stats.Effects.MpDrainPoints > 0, CombatHitConsumers.ManaLeechSystem)
            // 「负岳」等战内 Buff 可在战中动态授予反伤，故订阅常驻，实际点数由系统读取实时有效面板。
            | SyncMarker<ThornsComponent>(entity, true, CombatHitConsumers.ThornsSystem)
            | SyncMarker<ThreatOnTakenComponent>(entity, unit.Stats.Effects.ThreatOnTakenPoints > 0, CombatHitConsumers.ThreatOnTakenSystem)
            // 己方阵盘可随时由友军激活或过期，故受击反击订阅常驻，由系统实时检查阵盘 Buff。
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
/// 唯一 ECS 战斗触发器派发器：将待派发的命中与反应事件经由所属 <see cref="YuoWorld"/> 以 <c>RunSystem&lt;Tag&gt;</c> 同步派发到对应实体。
/// 消费点固定在伤害落账之后、下一自然边界取数之前，保证终局裁决永远晚于本击的全部反应系统。
/// </summary>
public sealed class EcsCombatTriggerSink : ICombatTriggerSink
{
    private readonly CombatEncounterComponent _host;
    private readonly YuoWorld _world;
    private CombatAliveCountsInboxComponent? _aliveCountsInbox;

    /// <summary>
    /// 绑定指定遭遇宿主实体。存活人数信箱在首次实际通知时按需挂载，允许宿主实体完成组件装配后再接收事件。
    /// </summary>
    public EcsCombatTriggerSink(CombatEncounterComponent host)
    {
        _host = host;
        _world = host.Entity.World;
    }

    /// <summary>按入队顺序同步消费并清空遭遇当前累积的全部待派发命中触发器。</summary>
    public void Drain(CombatEncounterState encounter)
    {
        var pending = encounter.PendingTriggers;
        if (pending.Count == 0) return;
        for (var i = 0; i < pending.Count; i++) Dispatch(pending[i]);
        pending.Clear();
    }

    /// <summary>在遭遇宿主实体上派发 <see cref="ICombatAliveCountsChanged"/>，驱动存活人数条件特质刷新。</summary>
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

    /// <summary>在受袭目标单位实体上派发 <see cref="ICombatChannelingAttacked"/>，结算吟唱受袭增益（如天罡断岳）。</summary>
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

    /// <summary>在受击目标单位实体上派发 <see cref="ICombatJianjueDamageTaken"/>，结算「坚决」受击叠层与「参天决意」激活。</summary>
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

    /// <summary>在受击目标单位实体上派发 <see cref="ICombatXuyiDamageTaken"/>，写入已裁决的「蓄意」受击层数。</summary>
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

    /// <summary>在承受单位实体上派发 <see cref="ICombatRanhunApplied"/>，完成燃烧层数叠加与刷新。</summary>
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

    /// <summary>
    /// 解析并校验目标单位在本派发器所属 <see cref="YuoWorld"/> 中绑定的有效实体；
    /// 实体编号只在绑定时的所属 World 中解释，不依赖全局默认 World。
    /// </summary>
    internal YuoEntity RequireReactionEntity(CombatEncounterState encounter, CombatantState target)
    {
        RequireHost(encounter);
        var entity = _world.GetEntity(target.EntityId);
        if (entity is null || entity.IsDisposed || !ReferenceEquals(entity.GetComponent<CombatantComponent>()?.State, target))
            throw new InvalidOperationException("战斗反应目标实体与当前战态不一致。");
        return entity;
    }

    /// <summary>在当前宿主实体上同步派发终局相位，使符箓清场在伤害落点即时完成胜负裁决。</summary>
    internal void DispatchOutcome(CombatPhaseContext context)
        => EcsCombatPhaseDispatcher.Instance.Dispatch<ICombatOutcomePhase>(_host, context);

    /// <summary>校验当前宿主实体存活且仍指向同一遭遇状态实例。</summary>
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
            // 按当前实体在本次命中的攻守角色，从能力掩码中计算必须回执的消费者集合。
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
