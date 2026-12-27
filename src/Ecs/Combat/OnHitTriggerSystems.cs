using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>气血汲取系统（order 100）：命中后攻击方按实伤比例回血并产出治疗衍生事件。</summary>
[SystemOrder(100)]
public sealed class OnHitLeechSystem : YuoHybridSystem<CombatantComponent, OnHitLeechComponent>, IOnHitTrigger
{
    /// <summary>命中 Tag 消费入口：仅当信箱负载宿主为攻击方时按实时 <c>HpDrainPoints</c> 结算气血汲取并回执。</summary>
    public override void Run(CombatantComponent unit, ref OnHitLeechComponent leech)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        // 汲取类反应只响应宿主为攻击方的命中条目，受击方条目留给防御侧系统消费。
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatTriggerMath.HpDrain(trigger.Context, unit.State!.Stats.Effects.HpDrainPoints);
        inbox!.HitCompleted |= CombatHitConsumers.OnHitLeechSystem;
    }
}

/// <summary>灵力汲取系统（order 110）：命中后攻击方按实伤比例从目标灵力池偷取灵力。</summary>
[SystemOrder(110)]
public sealed class ManaLeechSystem : YuoHybridSystem<CombatantComponent, ManaLeechComponent>, IOnHitTrigger
{
    /// <summary>命中 Tag 消费入口：仅当信箱负载宿主为攻击方时按实时 <c>MpDrainPoints</c> 结算灵力汲取并回执。</summary>
    public override void Run(CombatantComponent unit, ref ManaLeechComponent leech)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatTriggerMath.ManaDrain(trigger.Context, unit.State!.Stats.Effects.MpDrainPoints);
        inbox!.HitCompleted |= CombatHitConsumers.ManaLeechSystem;
    }
}

/// <summary>伤害反弹系统（order 200）：受击方按自身有效双抗总和与实时反伤点数反弹物理伤害。</summary>
[SystemOrder(200)]
public sealed class ThornsSystem : YuoHybridSystem<CombatantComponent, ThornsComponent>, IOnHitTrigger
{
    /// <summary>命中 Tag 消费入口：仅当信箱负载宿主为受击方时结算双抗反伤并回执。</summary>
    public override void Run(CombatantComponent unit, ref ThornsComponent thorns)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Target, unit.State)) return;
        CombatTriggerMath.DamageReflect(trigger.Context);
        inbox!.HitCompleted |= CombatHitConsumers.ThornsSystem;
    }
}

/// <summary>受击涨威胁系统（order 300）：受击方按攻击方面板原始伤害累积自身威胁（如力微饭否类嘲讽机制）。</summary>
[SystemOrder(300)]
public sealed class ThreatOnTakenSystem : YuoHybridSystem<CombatantComponent, ThreatOnTakenComponent>, IOnHitTrigger
{
    /// <summary>命中 Tag 消费入口：仅当信箱负载宿主为受击方时按实时 <c>ThreatOnTakenPoints</c> 结算威胁累积并回执。</summary>
    public override void Run(CombatantComponent unit, ref ThreatOnTakenComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Target, unit.State)) return;
        CombatTriggerMath.ThreatOnTaken(trigger.Context, unit.State!.Stats.Effects.ThreatOnTakenPoints);
        inbox!.HitCompleted |= CombatHitConsumers.ThreatOnTakenSystem;
    }
}

/// <summary>受击方结算反伤和威胁后，先由敌方逐人响应，最后才轮到自身反击。</summary>
[SystemOrder(350)]
public sealed class CombatEnemyHitDispatchSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>, IOnHitTrigger
{
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        var trigger = inbox.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Target, unit.State)) return;
        ((EcsCombatTriggerSink)trigger.Context.Encounter.TriggerSink!).DispatchEnemyHit(trigger);
        inbox.HitCompleted |= CombatHitConsumers.CombatEnemyHitDispatchSystem;
    }
}

/// <summary>敌方受击：当前持有者先判天雷，再判血煞。</summary>
[SystemOrder(100)]
internal sealed class CombatTianleiCounterstrikeSystem : YuoHybridSystem<CombatantComponent, FormationReactiveStrikeComponent>, ICombatEnemyHit
{
    public override void Run(CombatantComponent unit, ref FormationReactiveStrikeComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>()!;
        if ((inbox.HitCapabilities & CombatHitConsumers.CombatTianleiCounterstrikeSystem) == 0) return;
        CombatTriggerMath.ApplyTianleiCounterstrike(inbox.Trigger!.Context, unit.State!);
        inbox.HitCompleted |= CombatHitConsumers.CombatTianleiCounterstrikeSystem;
    }
}

/// <summary>天雷可能已经击倒受击者；此时仍回执，但不掷血煞随机数。</summary>
[SystemOrder(110)]
internal sealed class CombatXueshaCounterstrikeSystem : YuoHybridSystem<CombatantComponent, FormationReactiveStrikeComponent>, ICombatEnemyHit
{
    public override void Run(CombatantComponent unit, ref FormationReactiveStrikeComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>()!;
        if ((inbox.HitCapabilities & CombatHitConsumers.CombatXueshaCounterstrikeSystem) == 0) return;
        var hit = inbox.Trigger!.Context;
        if (CombatDamageSettlement.IsTargetAlive(hit.Encounter, hit.Target))
            CombatTriggerMath.ApplyXueshaCounterstrike(hit, unit.State!);
        inbox.HitCompleted |= CombatHitConsumers.CombatXueshaCounterstrikeSystem;
    }
}

/// <summary>自身受击：敌方响应结束后，镇岳持有者再按当前存活状态反震。</summary>
[SystemOrder(400)]
internal sealed class CombatZhenyueCounterstrikeSystem : YuoHybridSystem<CombatantComponent, FormationReactiveStrikeComponent>, IOnHitTrigger
{
    public override void Run(CombatantComponent unit, ref FormationReactiveStrikeComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>()!;
        var hit = inbox.Trigger?.Context;
        if (hit is null || !ReferenceEquals(hit.Target, unit.State)
            || (inbox.HitCapabilities & CombatHitConsumers.CombatZhenyueCounterstrikeSystem) == 0) return;
        CombatTriggerMath.ApplyZhenyueCounterstrike(hit);
        inbox.HitCompleted |= CombatHitConsumers.CombatZhenyueCounterstrikeSystem;
    }
}

/// <summary>特质命中反应系统（order 50）：先于装备被动、汲取与反伤执行，结算燃魂施加与蓄意阈值爆发。</summary>
[SystemOrder(50)]
public sealed class TraitReactionSystem : YuoHybridSystem<CombatantComponent, TraitReactionComponent>, IOnHitTrigger
{
    /// <summary>命中 Tag 消费入口：仅在攻击方实体上结算特质命中反应并回执。</summary>
    public override void Run(CombatantComponent unit, ref TraitReactionComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatTraitReactions.OnHit(trigger.Context);
        inbox!.HitCompleted |= CombatHitConsumers.TraitReactionSystem;
    }
}

/// <summary>追忆装备命中被动系统（order 60）：紧随特质反应之后、汲取与反伤之前执行，结算恶雷暴击附加术伤。</summary>
[SystemOrder(60)]
public sealed class EquipmentReactionSystem : YuoHybridSystem<CombatantComponent, EquipmentReactionComponent>, IOnHitTrigger
{
    /// <summary>命中 Tag 消费入口：仅在攻击方实体上结算装备命中被动并回执。</summary>
    public override void Run(CombatantComponent unit, ref EquipmentReactionComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatEquipmentReactions.OnHit(trigger.Context);
        inbox!.HitCompleted |= CombatHitConsumers.EquipmentReactionSystem;
    }
}
