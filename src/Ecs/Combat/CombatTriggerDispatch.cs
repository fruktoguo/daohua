using Domain.Combat;
using Domain.Common;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>
/// 命中触发 tag：伤害落账后由战斗边界在固定序列点派发。
/// 攻击方实体上的汲取系与受击方实体上的反伤系各自消费；不进 Update 序列。
/// </summary>
public interface IOnHitTrigger : ISystemTag;

/// <summary>触发器派发期间的负载信箱：实体挂接时常驻，派发前写入、派发后清除。</summary>
public sealed class CombatTriggerInboxComponent : YuoComponent
{
    /// <summary>当前待消费的触发器负载；非派发期间为 null。</summary>
    public PendingCombatTrigger? Trigger { get; set; }
}

/// <summary>命中后按实伤比例回血（气血汲取）标记组件；点数实时读 Stats.Effects。</summary>
public sealed class OnHitLeechComponent : YuoComponent;

/// <summary>命中后按实伤从目标灵力池偷取灵力标记组件。</summary>
public sealed class ManaLeechComponent : YuoComponent;

/// <summary>受击后按自身有效双抗反弹物理伤害的标记组件。</summary>
public sealed class ThornsComponent : YuoComponent;

/// <summary>受击时按攻击方面板原始伤害累积自身威胁标记组件（力微饭否类嘲讽）。</summary>
public sealed class ThreatOnTakenComponent : YuoComponent;

/// <summary>敌方单位受击后触发己方阵盘反击标记组件。</summary>
public sealed class FormationReactiveStrikeComponent : YuoComponent;

/// <summary>蓄意与燃魂的命中反应能力标记。</summary>
public sealed class TraitReactionComponent : YuoComponent;

/// <summary>追忆装备命中被动（恶雷）的能力标记。</summary>
public sealed class EquipmentReactionComponent : YuoComponent;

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

    private static void Dispatch(PendingCombatTrigger trigger)
    {
        InlineCombatTriggerRegistry.Dispatch(trigger);
        Settle(trigger);
    }

    /// <summary>触发器结算收尾：回填主事件双方灵力真值，衍生事件按序并入主事件之后。</summary>
    internal static void Settle(PendingCombatTrigger trigger)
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
        SyncMarker<OnHitLeechComponent>(entity, unit.Stats.Effects.HpDrainPoints > 0);
        SyncMarker<ManaLeechComponent>(entity, unit.Stats.Effects.MpDrainPoints > 0);
        // 反伤可由战内 Buff（如「负岳」）动态授予，标记常驻并在 ThornsSystem 按 EffectiveStats 实时零成本门控。
        SyncMarker<ThornsComponent>(entity, true);
        SyncMarker<ThreatOnTakenComponent>(entity, unit.Stats.Effects.ThreatOnTakenPoints > 0);
        SyncMarker<FormationReactiveStrikeComponent>(entity, true);
        SyncMarker<TraitReactionComponent>(entity,
            CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.XuyiTraitId)
            || CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.RanhunTraitId));
        SyncMarker<EquipmentReactionComponent>(entity,
            (unit.Stats.EquipmentPassives & EquipmentPassives.Elei) != 0);
    }

    private static void SyncMarker<T>(YuoEntity entity, bool enabled) where T : YuoComponent, new()
    {
        if (enabled) entity.GetOrAddComponent<T>();
        else if (entity.HasComponent<T>()) entity.RemoveComponent<T>();
    }
}

/// <summary>
/// 实体触发器派发器：PendingTriggers 逐条按宿主实体 RunSystem&lt;tag&gt; 同步派发，
/// 消费点固定在命中结算之后、下一边界取数前——UpdateOutcome 永远在触发器之后运行。
/// </summary>
public sealed class EcsCombatTriggerSink : ICombatTriggerSink
{
    private readonly YuoWorld _world;

    /// <summary>绑定分片 World 并确保内联注册表已初始化（静态扫描错误在启动阶段暴露）。</summary>
    public EcsCombatTriggerSink(YuoWorld world)
    {
        InlineCombatTriggerRegistry.EnsureInitialized();
        _world = world;
    }

    /// <summary>按入队顺序消费并清空遭遇的待派发触发器（实体路径）。</summary>
    public void Drain(CombatEncounterState encounter)
    {
        var pending = encounter.PendingTriggers;
        if (pending.Count == 0) return;
        for (var i = 0; i < pending.Count; i++) Dispatch(pending[i]);
        pending.Clear();
    }

    private void Dispatch(PendingCombatTrigger trigger)
    {
        var entity = _world.GetEntity(trigger.UnitEntityId)
            ?? throw new DomainException(DomainErrorCode.InvariantViolation, "战斗单位实体缺失。");
        var inbox = entity.GetComponent<CombatTriggerInboxComponent>()
            ?? throw new DomainException(DomainErrorCode.InvariantViolation, "战斗单位缺少触发器信箱组件。");
        inbox.Trigger = trigger;
        try
        {
            YuoWorld.RunSystem(TagTypeOf(trigger.Kind), entity);
        }
        finally
        {
            inbox.Trigger = null;
        }
        InlineCombatTriggerSink.Settle(trigger);
    }

    private static Type TagTypeOf(CombatTriggerKind kind) => kind switch
    {
        CombatTriggerKind.OnHit => typeof(IOnHitTrigger),
        _ => throw new DomainException(DomainErrorCode.InvariantViolation, "未知战斗触发器种类。"),
    };
}
