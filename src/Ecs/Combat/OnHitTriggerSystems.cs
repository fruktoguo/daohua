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

/// <summary>阵盘受击反击系统（order 400）：单位受到有效伤害后触发敌对阵营天雷阵/血煞阵及自身镇岳阵的反击判定。</summary>
[SystemOrder(400)]
public sealed class FormationReactiveStrikeSystem : YuoHybridSystem<CombatantComponent, FormationReactiveStrikeComponent>, IOnHitTrigger
{
    /// <summary>命中 Tag 消费入口：仅当信箱负载宿主为受击方时驱动阵盘反击判定并回执。</summary>
    public override void Run(CombatantComponent unit, ref FormationReactiveStrikeComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>();
        var trigger = inbox?.Trigger;
        if (trigger is null || !ReferenceEquals(trigger.Context.Target, unit.State)) return;
        CombatTriggerMath.FormationReactiveStrike(trigger.Context);
        inbox!.HitCompleted |= CombatHitConsumers.FormationReactiveStrikeSystem;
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

/// <summary>「坚决」受击叠层 Tag：独立于 <see cref="IOnHitTrigger"/>，衍生伤害与护盾承伤也在伤害落账点触发。</summary>
internal interface ICombatJianjueDamageTaken : ISystemTag;

/// <summary>消费 <see cref="ICombatJianjueDamageTaken"/>，在存活受击者实体上写入「坚决」层数并在满层时授予「参天决意」。</summary>
internal sealed class JianjueDamageTakenSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>, ICombatJianjueDamageTaken
{
    /// <summary>执行坚决叠层逻辑并回执完成；对称同刻波次下仅在波末提交时消费。</summary>
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        var (encounter, hits) = inbox.JianjueDamage!.Value;
        CombatEquipmentReactions.ApplyJianjueStacks(encounter, unit.State!, hits);
        inbox.JianjueDamageConsumed = true;
    }
}
