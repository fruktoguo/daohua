using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>气血汲取：命中后攻击方按实伤比例回血（原 HpDrainHook 等价位）。</summary>
[SystemOrder(100)]
public sealed class OnHitLeechSystem : YuoHybridSystem<CombatantComponent, OnHitLeechComponent>, IOnHitTrigger
{
    /// <summary>Tag 派发入口：信箱负载宿主为攻击方时按实伤比例回血。</summary>
    public override void Run(CombatantComponent unit, ref OnHitLeechComponent leech)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        // 汲取系只响应宿主为攻击方的命中条目；非本单元消费交由其他 system 判定。
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatTriggerMath.HpDrain(trigger.Context, unit.State!.Stats.Effects.HpDrainPoints);
        inbox!.HitCompleted |= CombatHitConsumers.OnHitLeechSystem;
    }
}

/// <summary>灵力汲取：命中后攻击方按实伤从目标灵力池偷取（原 ManaDrainHook 等价位）。</summary>
[SystemOrder(110)]
public sealed class ManaLeechSystem : YuoHybridSystem<CombatantComponent, ManaLeechComponent>, IOnHitTrigger
{
    /// <summary>Tag 派发入口：信箱负载宿主为攻击方时按实伤从目标灵力池偷取。</summary>
    public override void Run(CombatantComponent unit, ref ManaLeechComponent leech)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatTriggerMath.ManaDrain(trigger.Context, unit.State!.Stats.Effects.MpDrainPoints);
        inbox!.HitCompleted |= CombatHitConsumers.ManaLeechSystem;
    }
}

/// <summary>伤害反弹：受击方按自身有效双抗反弹物理伤害。</summary>
[SystemOrder(200)]
public sealed class ThornsSystem : YuoHybridSystem<CombatantComponent, ThornsComponent>, IOnHitTrigger
{
    /// <summary>Tag 派发入口：信箱负载宿主为受击方时交由共用规则结算反伤。</summary>
    public override void Run(CombatantComponent unit, ref ThornsComponent thorns)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Target, unit.State)) return;
        CombatTriggerMath.DamageReflect(trigger.Context);
        inbox!.HitCompleted |= CombatHitConsumers.ThornsSystem;
    }
}

/// <summary>受击涨威胁：受击方按攻击方面板原始伤害累积自身威胁（力微饭否类嘲讽）。</summary>
[SystemOrder(300)]
public sealed class ThreatOnTakenSystem : YuoHybridSystem<CombatantComponent, ThreatOnTakenComponent>, IOnHitTrigger
{
    /// <summary>Tag 派发入口：信箱负载宿主为受击方时按攻击方面板原始伤害累积自身威胁。</summary>
    public override void Run(CombatantComponent unit, ref ThreatOnTakenComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Target, unit.State)) return;
        CombatTriggerMath.ThreatOnTaken(trigger.Context, unit.State!.Stats.Effects.ThreatOnTakenPoints);
        inbox!.HitCompleted |= CombatHitConsumers.ThreatOnTakenSystem;
    }
}

/// <summary>阵盘反击：受击方为敌对单位时由己方存活天雷阵/血煞阵持有者反击。</summary>
[SystemOrder(400)]
public sealed class FormationReactiveStrikeSystem : YuoHybridSystem<CombatantComponent, FormationReactiveStrikeComponent>, IOnHitTrigger
{
    /// <summary>Tag 派发入口：信箱负载宿主为受击方时派发己方阵盘反击。</summary>
    public override void Run(CombatantComponent unit, ref FormationReactiveStrikeComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Target, unit.State)) return;
        CombatTriggerMath.FormationReactiveStrike(trigger.Context);
        inbox!.HitCompleted |= CombatHitConsumers.FormationReactiveStrikeSystem;
    }
}

/// <summary>特质命中反应的实体入口，与内联路径共用唯一规则。</summary>
[SystemOrder(50)]
public sealed class TraitReactionSystem : YuoHybridSystem<CombatantComponent, TraitReactionComponent>, IOnHitTrigger
{
    /// <summary>只在攻击方结算特质反应。</summary>
    public override void Run(CombatantComponent unit, ref TraitReactionComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatTraitReactions.OnHit(trigger.Context);
        inbox!.HitCompleted |= CombatHitConsumers.TraitReactionSystem;
    }
}

/// <summary>追忆装备命中反应（恶雷）的实体入口，与内联路径共用唯一规则。</summary>
[SystemOrder(60)]
public sealed class EquipmentReactionSystem : YuoHybridSystem<CombatantComponent, EquipmentReactionComponent>, IOnHitTrigger
{
    /// <summary>只在攻击方结算装备命中反应。</summary>
    public override void Run(CombatantComponent unit, ref EquipmentReactionComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Attacker, unit.State)) return;
        CombatEquipmentReactions.OnHit(trigger.Context);
        inbox!.HitCompleted |= CombatHitConsumers.EquipmentReactionSystem;
    }
}

/// <summary>坚决受击：不是 OnHit 附带效果，衍生伤害与护盾承伤也在原伤害落账处触发。</summary>
internal interface ICombatJianjueDamageTaken : ISystemTag;

/// <summary>在存活受击者上应用坚决层数；斗法同刻伤害只在波末提交时消费。</summary>
internal sealed class JianjueDamageTakenSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>, ICombatJianjueDamageTaken
{
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        var (encounter, hits) = inbox.JianjueDamage!.Value;
        CombatEquipmentReactions.ApplyJianjueStacks(encounter, unit.State!, hits);
        inbox.JianjueDamageConsumed = true;
    }
}
