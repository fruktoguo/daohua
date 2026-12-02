using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>气血汲取：命中后攻击方按实伤比例回血（原 HpDrainHook 等价位）。</summary>
[SystemOrder(100)]
public sealed class OnHitLeechSystem : YuoSystem<CombatantComponent, OnHitLeechComponent>, IOnHitTrigger
{
    /// <summary>Tag 派发入口：信箱负载宿主为攻击方时按实伤比例回血。</summary>
    public override void Run(CombatantComponent unit, OnHitLeechComponent leech)
    {
        var trigger = unit.Entity.GetComponent<CombatTriggerInboxComponent>()?.Trigger;
        // 汲取系只响应宿主为攻击方的命中条目；非本单元消费交由其他 system 判定。
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatTriggerMath.HpDrain(trigger.Context, unit.State!.Stats.Effects.HpDrainPoints);
    }
}

/// <summary>灵力汲取：命中后攻击方按实伤从目标灵力池偷取（原 ManaDrainHook 等价位）。</summary>
[SystemOrder(110)]
public sealed class ManaLeechSystem : YuoSystem<CombatantComponent, ManaLeechComponent>, IOnHitTrigger
{
    /// <summary>Tag 派发入口：信箱负载宿主为攻击方时按实伤从目标灵力池偷取。</summary>
    public override void Run(CombatantComponent unit, ManaLeechComponent leech)
    {
        var trigger = unit.Entity.GetComponent<CombatTriggerInboxComponent>()?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatTriggerMath.ManaDrain(trigger.Context, unit.State!.Stats.Effects.MpDrainPoints);
    }
}

/// <summary>伤害反弹：受击方把实收伤害按比例弹回攻击方（原 DamageReflectHook 等价位）。</summary>
[SystemOrder(200)]
public sealed class ThornsSystem : YuoSystem<CombatantComponent, ThornsComponent>, IOnHitTrigger
{
    /// <summary>Tag 派发入口：信箱负载宿主为受击方时把实收伤害按比例弹回攻击方。</summary>
    public override void Run(CombatantComponent unit, ThornsComponent thorns)
    {
        var trigger = unit.Entity.GetComponent<CombatTriggerInboxComponent>()?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Target, unit.State)) return;
        CombatTriggerMath.DamageReflect(trigger.Context, unit.State!.EffectiveStats.Effects.DamageReflectPoints);
    }
}

/// <summary>受击涨威胁：受击方按攻击方面板原始伤害累积自身威胁（力微饭否类嘲讽）。</summary>
[SystemOrder(300)]
public sealed class ThreatOnTakenSystem : YuoSystem<CombatantComponent, ThreatOnTakenComponent>, IOnHitTrigger
{
    /// <summary>Tag 派发入口：信箱负载宿主为受击方时按攻击方面板原始伤害累积自身威胁。</summary>
    public override void Run(CombatantComponent unit, ThreatOnTakenComponent marker)
    {
        var trigger = unit.Entity.GetComponent<CombatTriggerInboxComponent>()?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Target, unit.State)) return;
        CombatTriggerMath.ThreatOnTaken(trigger.Context, unit.State!.Stats.Effects.ThreatOnTakenPoints);
    }
}

/// <summary>阵盘反击：受击方为敌对单位时由己方存活天雷阵/血煞阵持有者反击。</summary>
[SystemOrder(400)]
public sealed class FormationReactiveStrikeSystem : YuoSystem<CombatantComponent, FormationReactiveStrikeComponent>, IOnHitTrigger
{
    /// <summary>Tag 派发入口：信箱负载宿主为受击方时派发己方阵盘反击。</summary>
    public override void Run(CombatantComponent unit, FormationReactiveStrikeComponent marker)
    {
        var trigger = unit.Entity.GetComponent<CombatTriggerInboxComponent>()?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Target, unit.State)) return;
        CombatTriggerMath.FormationReactiveStrike(trigger.Context);
    }
}

/// <summary>特质命中反应的实体入口，与内联路径共用唯一规则。</summary>
[SystemOrder(50)]
public sealed class TraitReactionSystem : YuoSystem<CombatantComponent, TraitReactionComponent>, IOnHitTrigger
{
    /// <summary>只在攻击方结算特质反应。</summary>
    public override void Run(CombatantComponent unit, TraitReactionComponent marker)
    {
        var trigger = unit.Entity.GetComponent<CombatTriggerInboxComponent>()?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatTraitReactions.OnHit(trigger.Context);
    }
}

/// <summary>追忆装备命中反应（恶雷）的实体入口，与内联路径共用唯一规则。</summary>
[SystemOrder(60)]
public sealed class EquipmentReactionSystem : YuoSystem<CombatantComponent, EquipmentReactionComponent>, IOnHitTrigger
{
    /// <summary>只在攻击方结算装备命中反应。</summary>
    public override void Run(CombatantComponent unit, EquipmentReactionComponent marker)
    {
        var trigger = unit.Entity.GetComponent<CombatTriggerInboxComponent>()?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatEquipmentReactions.OnHit(trigger.Context);
    }
}
