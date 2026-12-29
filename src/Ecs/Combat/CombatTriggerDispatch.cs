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

/// <summary>敌方受到有效命中，按阵容序向各存活响应者派发同一次命中的上下文。</summary>
internal interface ICombatEnemyHit : ISystemTag;

/// <summary>
/// 战斗单位的触发器同步信箱组件：承载单次同步 Tag 派发的瞬时负载与消费回执。
/// 每次派发均采用「压栈旧值 → 写入新负载 → <c>RunSystem</c> → 校验回执 → <c>finally</c> 恢复旧值」模式，
/// 以确保嵌套派发或系统抛错时不会残留脏负载。
/// </summary>
public sealed class CombatTriggerInboxComponent : YuoComponent
{
    /// <summary>当前待消费的命中触发器负载；非派发期间恒为 <see langword="null"/>。</summary>
    public PendingCombatTrigger? Trigger { get; set; }

    internal CombatReactionBindings Bindings = null!;
    internal ulong Active;

    internal ulong Expected(CombatantState unit, CombatReactionSide side) => Bindings.Resolve(this, unit, side);

    /// <summary>本层派发尚待确认的响应。嵌套派发结束后恢复外层。</summary>
    internal ulong Pending;
    internal CombatPhaseContext? Phase;

    /// <summary>吟唱受袭反应的同步负载；非派发期间为 <see langword="null"/>。</summary>
    internal CombatChannelingAttacked? ChannelingAttacked;

    /// <summary>吟唱受袭反应消费回执标记。</summary>
    internal bool ChannelingAttackedConsumed;

    internal (CombatEncounterState? Encounter, CombatDamageSettled Facts) Damage;
    internal CombatExtraElementalDamage ExtraDamage;
    internal CombatHitpointDeduction Deduction;
    internal CombatDirectHealing Healing;
    internal (CombatEncounterState? Encounter, TagProgress Progress) Downed;
    internal TagCommand<ICombatDamageRecorded, CombatRecordedDamage, bool> Recorded;
}

/// <summary>气血汲取能力标记组件：命中后按实伤比例回血；具体点数实时读取 <see cref="CombatantStats.Effects"/>。</summary>
public readonly struct OnHitLeechComponent : IYuoStructComponent;

/// <summary>灵力汲取能力标记组件：命中后按实伤从目标灵力池偷取灵力；具体点数实时读取 <see cref="CombatantStats.Effects"/>。</summary>
public readonly struct ManaLeechComponent : IYuoStructComponent;

/// <summary>伤害反弹能力标记组件：受击后按自身有效双抗反弹物理伤害；因战内 Buff 可动态赋反伤，此标记在挂接期间常驻。</summary>
public readonly struct ThornsComponent : IYuoStructComponent;

/// <summary>受击涨威胁能力标记组件：受击时按攻击方面板原始威力累积自身威胁（如力微饭否类嘲讽）。</summary>
public readonly struct ThreatOnTakenComponent : IYuoStructComponent;

/// <summary>阵法独立挂摘，天雷、血煞、镇岳不会因其他阵法启用而误入行。</summary>
internal readonly struct TianleiCounterstrikeComponent : IYuoStructComponent;
internal readonly struct XueshaCounterstrikeComponent : IYuoStructComponent;
internal readonly struct ZhenyueCounterstrikeComponent : IYuoStructComponent;

/// <summary>火属性命中后可依实际失血施加燃烧。</summary>
internal readonly struct RanhunOnHitComponent : IYuoStructComponent;

/// <summary>直接命中后可释放蓄意。承伤积累另由 XuyiDamageComponent 筛选。</summary>
internal readonly struct XuyiOnHitComponent : IYuoStructComponent;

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
        var main = trigger.Events[trigger.MainEventIndex];
        // 攻守双方分别归档；资源没变时保留原记录，衍生事件仍按该侧派发顺序并入。
        if (main.AttackerManapointsAfter != context.Attacker.Manapoints || main.TargetManapointsAfter != context.Target.Manapoints
            || main.AttackerShieldAfter != context.Attacker.Shield || main.TargetShieldAfter != context.Target.Shield)
        {
            trigger.Events[trigger.MainEventIndex] = main with
            {
                AttackerManapointsAfter = context.Attacker.Manapoints,
                TargetManapointsAfter = context.Target.Manapoints,
                AttackerShieldAfter = context.Attacker.Shield,
                TargetShieldAfter = context.Target.Shield
            };
        }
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

    /// <summary>装配依赖由各响应声明，挂摘与回执资格在同一次刷新中完成。</summary>
    public static void Sync(YuoEntity entity, CombatantState unit)
    {
        var inbox = entity.GetComponent<CombatTriggerInboxComponent>()!;
        inbox.Bindings = entity.World.WorldMain.GetOrAddComponent<CombatReactionBindings>();
        inbox.Bindings.Sync(inbox, unit);
    }

    internal static void Detach(YuoEntity entity)
    {
        if (entity.GetComponent<CombatTriggerInboxComponent>() is not { } inbox) return;
        inbox.Bindings.Detach(entity);
        entity.RemoveComponent<CombatTriggerInboxComponent>();
    }

    /// <summary>撤销战态对 World 的引用。按结束时的阵容解绑，包含开战后才加入的召唤物。</summary>
    internal static void Unbind(CombatEncounterState encounter)
    {
        encounter.TriggerSink = null;
        encounter.PendingTriggers.Clear();
        var allies = encounter.PlayerAllies;
        var enemies = encounter.Enemies;
        for (var i = 0; i < allies.Count; i++) allies[i].EntityId = -1;
        for (var i = 0; i < enemies.Count; i++) enemies[i].EntityId = -1;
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
    private bool _drainingHits;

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
        // 同步响应可以派生其他事实。再次从队首排空会重放当前一击，后续条目仍由本层按序处理。
        if (_drainingHits) throw new InvalidOperationException("同一遭遇的命中队列不能重入。");
        _drainingHits = true;
        try
        {
            for (var i = 0; i < pending.Count; i++) Dispatch(pending[i]);
        }
        finally
        {
            pending.Clear();
            _drainingHits = false;
        }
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
        var (_, inbox) = RequireReactionTarget(reaction.Encounter
            ?? throw new InvalidOperationException("已挂接的吟唱受袭缺少遭遇。"), reaction.Target);
        DispatchChannelingAttacked(inbox, in reaction);
    }

    internal static void DispatchChannelingAttacked(CombatTriggerInboxComponent inbox, in CombatChannelingAttacked reaction)
    {
        var previous = inbox.ChannelingAttacked;
        var consumed = inbox.ChannelingAttackedConsumed;
        inbox.ChannelingAttacked = reaction;
        inbox.ChannelingAttackedConsumed = false;
        try
        {
            YuoWorld.RunSystem<ICombatChannelingAttacked>(inbox.Entity);
            if (!inbox.ChannelingAttackedConsumed) throw new InvalidOperationException("吟唱受袭反应 Tag 未被消费。");
        }
        finally
        {
            inbox.ChannelingAttacked = previous;
            inbox.ChannelingAttackedConsumed = consumed;
        }
    }

    /// <summary>按承伤目标派发已提交的实伤与外来受击事实。</summary>
    public void DamageSettled(CombatEncounterState encounter, CombatantState target, in CombatDamageSettled damage)
    {
        var (_, inbox) = RequireReactionTarget(encounter, target);
        CombatDamageReactions.Dispatch(inbox, encounter, target, damage);
    }

    internal (YuoEntity Entity, CombatTriggerInboxComponent Inbox) RequireReactionTarget(CombatEncounterState encounter, CombatantState target)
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
        if (!ReferenceEquals(_host.State, encounter) || _host.Entity is not { IsDisposed: false })
            throw new InvalidOperationException("战斗反应宿主与当前遭遇不一致。");
        return _host;
    }

    private void Dispatch(PendingCombatTrigger trigger)
    {
        RequireHost(trigger.Context.Encounter);
        var entity = _world.GetEntity(trigger.UnitEntityId);
        if (entity is null || entity.IsDisposed)
            throw new DomainException(DomainErrorCode.InvariantViolation, "战斗单位实体缺失或已销毁。");
        var inbox = entity.GetComponent<CombatTriggerInboxComponent>()
            ?? throw new DomainException(DomainErrorCode.InvariantViolation, "战斗单位缺少触发器信箱组件。");
        if (trigger.Kind != CombatTriggerKind.OnHit)
            throw new DomainException(DomainErrorCode.InvariantViolation, "未知战斗触发器种类。");
        if (!ReferenceEquals(entity.GetComponent<CombatantComponent>()?.State, trigger.Unit))
            throw new InvalidOperationException("命中参加实体与当前战斗单位不一致。");
        var side = ReferenceEquals(trigger.Unit, trigger.Context.Attacker) ? CombatReactionSide.Attacker : 0;
        if (ReferenceEquals(trigger.Unit, trigger.Context.Target)) side |= CombatReactionSide.Target;
        RunHit<IOnHitTrigger>(entity, inbox, trigger, inbox.Expected(trigger.Unit, side));
        CombatHitEventSettlement.Append(trigger);
    }

    internal void DispatchEnemyHit(PendingCombatTrigger trigger)
    {
        var hit = trigger.Context;
        if (!hit.Hit || hit.Damage <= 0 || hit.FriendlyFire) return;
        var encounter = hit.Encounter;
        var opponents = encounter.OpponentsOf(hit.Target);
        for (var i = 0; i < opponents.Count; i++)
        {
            if (!CombatDamageSettlement.IsTargetAlive(encounter, hit.Target)) break;
            var owner = opponents[i];
            if (owner.IsTimeFrozen || !CombatDamageSettlement.IsTargetAlive(encounter, owner)) continue;
            var (entity, inbox) = RequireReactionTarget(encounter, owner);
            // 已知阵法的回执集合不能决定其他能力是否有机会接收敌方受击。
            RunHit<ICombatEnemyHit>(entity, inbox, trigger, inbox.Expected(owner, CombatReactionSide.EnemyHit));
        }
    }

    // 敌方受击借用原始命中条目，响应者由当前实体给出；只有外层派发合并衍生事件。
    private static void RunHit<TTag>(YuoEntity entity, CombatTriggerInboxComponent inbox,
        PendingCombatTrigger trigger, ulong expected) where TTag : ISystemTag
    {
        var previous = (inbox.Trigger, inbox.Pending);
        (inbox.Trigger, inbox.Pending) = (trigger, expected);
        try
        {
            YuoWorld.RunSystem<TTag>(entity);
            if (inbox.Pending != 0)
                throw new InvalidOperationException($"命中反应 Tag 消费不全：{inbox.Bindings.Missing(inbox.Pending)}（{entity.GetComponent<CombatantComponent>()!.State!.Id}）。");
        }
        finally { (inbox.Trigger, inbox.Pending) = previous; }
    }
}
