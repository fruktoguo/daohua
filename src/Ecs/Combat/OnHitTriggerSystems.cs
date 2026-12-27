using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>气血汲取系统（order 100）：命中后攻击方按实伤比例回血并产出治疗衍生事件。</summary>
[SystemOrder(100)]
public sealed class OnHitLeechSystem : CombatReactionSystem<OnHitLeechComponent>, IOnHitTrigger
{
    internal override CombatReactionSide Side => CombatReactionSide.Attacker;
    internal override bool Applies(CombatantState unit) => unit.Stats.Effects.HpDrainPoints > 0
            || unit.Skills.Any(static slot => DeterministicCombatEngine.AbilityText(slot.Ability, "id") == "ability.zhuyingjue")
            || unit.BuffStacks("buff.zhuyingjue") > 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => CombatTriggerMath.HpDrain(inbox.Trigger!.Context, unit.Stats.Effects.HpDrainPoints);
}

/// <summary>灵力汲取系统（order 110）：命中后攻击方按实伤比例从目标灵力池偷取灵力。</summary>
[SystemOrder(110)]
public sealed class ManaLeechSystem : CombatReactionSystem<ManaLeechComponent>, IOnHitTrigger
{
    internal override CombatReactionSide Side => CombatReactionSide.Attacker;
    internal override bool Applies(CombatantState unit) => unit.Stats.Effects.MpDrainPoints > 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => CombatTriggerMath.ManaDrain(inbox.Trigger!.Context, unit.Stats.Effects.MpDrainPoints);
}

/// <summary>伤害反弹系统（order 200）：受击方按自身有效双抗总和与实时反伤点数反弹物理伤害。</summary>
[SystemOrder(200)]
public sealed class ThornsSystem : CombatReactionSystem<ThornsComponent>, IOnHitTrigger
{
    internal override CombatReactionSide Side => CombatReactionSide.Target;
    internal override bool Applies(CombatantState unit) => true; // 负岳可在战中赋予反伤，常驻订阅读取当次面板。
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => CombatTriggerMath.DamageReflect(inbox.Trigger!.Context);
}

/// <summary>受击涨威胁系统（order 300）：受击方按攻击方面板原始伤害累积自身威胁（如力微饭否类嘲讽机制）。</summary>
[SystemOrder(300)]
public sealed class ThreatOnTakenSystem : CombatReactionSystem<ThreatOnTakenComponent>, IOnHitTrigger
{
    internal override CombatReactionSide Side => CombatReactionSide.Target;
    internal override bool Applies(CombatantState unit) => unit.Stats.Effects.ThreatOnTakenPoints > 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => CombatTriggerMath.ThreatOnTaken(inbox.Trigger!.Context, unit.Stats.Effects.ThreatOnTakenPoints);
}

/// <summary>受击方结算反伤和威胁后，先由敌方逐人响应，最后才轮到自身反击。</summary>
[SystemOrder(350)]
public sealed class CombatEnemyHitDispatchSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>,
    IOnHitTrigger, ICombatReactionBinding
{
    private ulong _bit;
    CombatReactionSide ICombatReactionBinding.Side => CombatReactionSide.Target;
    bool ICombatReactionBinding.Dynamic => false;
    ulong ICombatReactionBinding.Bit { get => _bit; set => _bit = value; }
    bool ICombatReactionBinding.Sync(YuoEntity entity, CombatantState unit) => true;
    void ICombatReactionBinding.Remove(YuoEntity entity) { }

    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        if ((inbox.Pending & _bit) == 0) return;
        var trigger = inbox.Trigger!;
        ((EcsCombatTriggerSink)trigger.Context.Encounter.TriggerSink!).DispatchEnemyHit(trigger);
        inbox.Pending &= ~_bit;
    }
}

/// <summary>敌方受击：当前持有者先判天雷，再判血煞。</summary>
[SystemOrder(100)]
internal sealed class CombatTianleiCounterstrikeSystem : CombatReactionSystem<TianleiCounterstrikeComponent>, ICombatEnemyHit
{
    internal override CombatReactionSide Side => CombatReactionSide.EnemyHit;
    internal override bool Dynamic => true;
    internal override bool Applies(CombatantState unit) => unit.BuffStacks("formation.tianlei") > 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => CombatTriggerMath.ApplyTianleiCounterstrike(inbox.Trigger!.Context, unit);
}

/// <summary>天雷可能已经击倒受击者；此时仍回执，但不掷血煞随机数。</summary>
[SystemOrder(110)]
internal sealed class CombatXueshaCounterstrikeSystem : CombatReactionSystem<XueshaCounterstrikeComponent>, ICombatEnemyHit
{
    internal override CombatReactionSide Side => CombatReactionSide.EnemyHit;
    internal override bool Dynamic => true;
    internal override bool Applies(CombatantState unit) => unit.BuffStacks("formation.xuesha") > 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
    {
        var hit = inbox.Trigger!.Context;
        if (CombatDamageSettlement.IsTargetAlive(hit.Encounter, hit.Target))
            CombatTriggerMath.ApplyXueshaCounterstrike(hit, unit);
    }
}

/// <summary>自身受击：敌方响应结束后，镇岳持有者再按当前存活状态反震。</summary>
[SystemOrder(400)]
internal sealed class CombatZhenyueCounterstrikeSystem : CombatReactionSystem<ZhenyueCounterstrikeComponent>, IOnHitTrigger
{
    internal override CombatReactionSide Side => CombatReactionSide.Target;
    internal override bool Dynamic => true;
    internal override bool Applies(CombatantState unit) => unit.BuffStacks("formation.zhenyue") > 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => CombatTriggerMath.ApplyZhenyueCounterstrike(inbox.Trigger!.Context);
}

/// <summary>首个命中反应按实扣气血施加燃魂，不计稍后蓄意爆发的衍生伤害。</summary>
[SystemOrder(50)]
internal sealed class RanhunOnHitSystem : CombatReactionSystem<RanhunOnHitComponent>, IOnHitTrigger, ICombatExtraElementalDamage
{
    internal override CombatReactionSide Side => CombatReactionSide.Attacker | CombatReactionSide.ExtraElementalDamage;
    internal override bool Applies(CombatantState unit) => CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.RanhunTraitId);

    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
    {
        if (RunType == typeof(ICombatExtraElementalDamage))
        {
            var damage = inbox.ExtraDamage;
            CombatTraitReactions.ApplyRanhun(unit, damage.Target, damage.Element, damage.Actual, damage.At, damage.Encounter);
            return;
        }
        var hit = inbox.Trigger!.Context;
        if (hit.Hit && unit.IsAlive)
            CombatTraitReactions.ApplyRanhun(unit, hit.Target, hit.AttackStats.Element, hit.ActualDamage, hit.AtSeconds, hit.Encounter);
    }
}

/// <summary>燃魂之后、装备反应之前判断蓄意阈值。</summary>
[SystemOrder(55)]
internal sealed class XuyiOnHitSystem : CombatReactionSystem<XuyiOnHitComponent>, IOnHitTrigger
{
    internal override CombatReactionSide Side => CombatReactionSide.Attacker;
    internal override bool Applies(CombatantState unit) => CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.XuyiTraitId);
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => CombatTraitReactions.TryReleaseXuyi(inbox.Trigger!.Context);
}

/// <summary>追忆装备命中被动系统（order 60）：紧随特质反应之后、汲取与反伤之前执行，结算恶雷暴击附加术伤。</summary>
[SystemOrder(60)]
public sealed class EquipmentReactionSystem : CombatReactionSystem<EquipmentReactionComponent>, IOnHitTrigger
{
    internal override CombatReactionSide Side => CombatReactionSide.Attacker;
    internal override bool Applies(CombatantState unit) => (unit.Stats.EquipmentPassives & EquipmentPassives.Elei) != 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => CombatEquipmentReactions.OnHit(inbox.Trigger!.Context);
}
