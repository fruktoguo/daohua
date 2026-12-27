using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>来源造成一段直接命中链之外的属性实伤。不冒充普攻或技能命中，不再次触发反击。</summary>
internal interface ICombatExtraElementalDamage : ISystemTag;

/// <summary>携带原伤害段的属性和实扣，不能从当前目标血量、攻击面板或已变化的法宝状态反推。</summary>
internal readonly record struct CombatExtraElementalDamage(CombatEncounterState? Encounter, CombatantState Target,
    CombatElement Element, double Actual, double At)
{
    internal static void Publish(CombatantState source, CombatantState target, CombatElement element,
        double actual, double at, CombatEncounterState? encounter = null)
    {
        if (actual <= 0 || element == CombatElement.None) return;
        var damage = new CombatExtraElementalDamage(encounter, target, element, actual, at);
        CombatUnitDispatch.Send(encounter, source, damage,
            static (inbox, unit, fact) => CombatReactionDispatch<ICombatExtraElementalDamage>.Run(
                inbox, unit, CombatReactionSide.ExtraElementalDamage, ref inbox.ExtraDamage, fact, "属性附伤"));
    }
}

/// <summary>存活目标承伤落账；不同于直接命中，衍生伤害和护盾吸收也会产生结算事实。</summary>
internal interface ICombatDamageSettled : ISystemTag;

internal readonly struct XuyiDamageComponent : IYuoStructComponent;
internal readonly struct JianjueDamageComponent : IYuoStructComponent;
internal readonly struct QingtianDamageComponent : IYuoStructComponent;

internal static class CombatDamageReactions
{
    /// <summary>按事实发布。护盾全吸收仍可能产生有效受击，自伤与追击不计外来受击。</summary>
    internal static CombatDamageSettled Measure(CombatantState attacker, CombatantState target, double actual,
        double absorbed, double totalDealt, bool accumulating, bool rageFollowup, bool countOpposingHit)
    {
        if (!target.IsAlive || !(totalDealt > 0 || actual > 0 || absorbed > 0)) return default;
        var hit = !rageFollowup && !ReferenceEquals(attacker, target) && totalDealt > 0;
        var opposing = countOpposingHit && attacker.Side != target.Side && absorbed + actual > 0;
        return new(actual, absorbed, hit ? 1 : 0, accumulating && actual > 0 ? actual : 0, OpposingHits: opposing ? 1 : 0);
    }

    /// <summary>无遭遇的快照运算只借用临时实体，不改写原单位的实体编号。</summary>
    internal static void Publish(CombatEncounterState? encounter, CombatantState target, CombatDamageSettled damage)
    {
        if (encounter?.TriggerSink is { } sink)
        {
            sink.DamageSettled(encounter, target, damage);
            return;
        }
        CombatUnitDispatch.Send(encounter, target, (Encounter: encounter, Facts: damage),
            static (inbox, unit, work) => Dispatch(inbox, work.Encounter, unit, work.Facts));
    }

    internal static void Dispatch(CombatTriggerInboxComponent inbox, CombatEncounterState? encounter,
        CombatantState target, in CombatDamageSettled damage)
    {
        var side = (damage.HealthLost > 0 ? CombatReactionSide.HealthLoss : 0)
            | (damage.ExternalHits > 0 ? CombatReactionSide.ExternalHit : 0)
            | (damage.OpposingHits > 0 ? CombatReactionSide.OpposingHit : 0);
        CombatReactionDispatch<ICombatDamageSettled>.Run(
            inbox, target, side, ref inbox.Damage, (encounter, damage), "承伤结算");
    }
}

/// <summary>实伤先积蓄意；波末仅响应实伤批次。</summary>
[SystemOrder(100)]
internal sealed class CombatXuyiDamageTakenSystem : CombatReactionSystem<XuyiDamageComponent>, ICombatDamageSettled
{
    internal override CombatReactionSide Side => CombatReactionSide.HealthLoss;
    internal override bool Applies(CombatantState unit)
        => CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.XuyiTraitId);

    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
    {
        var facts = inbox.Damage.Facts;
        if (facts.FirstAccumulatingLoss <= 0) return;
        // 每一击独立取整，不能在合并波末实扣量后再乘特质等级。
        var scale = CombatTraitRules.LevelScale(unit, CombatTraitRules.XuyiTraitId);
        var gain = CombatBuffState.NormalizeStacks(facts.FirstAccumulatingLoss * scale);
        if (facts.FurtherAccumulatingLosses is { } rest)
            for (var i = 0; i < rest.Count; i++) gain += CombatBuffState.NormalizeStacks(rest[i] * scale);
        if (gain > 0) CombatTraitReactions.ApplyXuyiStacks(unit, gain);
    }
}

/// <summary>护盾受击同样积坚决；波末在直接治疗叠层之后响应受击批次。</summary>
[SystemOrder(200)]
internal sealed class JianjueDamageTakenSystem : CombatReactionSystem<JianjueDamageComponent>, ICombatDamageSettled
{
    internal override CombatReactionSide Side => CombatReactionSide.ExternalHit;
    internal override bool Applies(CombatantState unit)
        => (unit.Stats.EquipmentPassives & EquipmentPassives.Jianjue) != 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => CombatEquipmentReactions.ApplyJianjueStacks(inbox.Damage.Encounter, unit, inbox.Damage.Facts.ExternalHits);
}

/// <summary>对侧有效受击给擎天。受击时已满层的单位即使同波被清除，也不会补领该段。</summary>
[SystemOrder(300)]
internal sealed class CombatQingtianDamageTakenSystem : CombatReactionSystem<QingtianDamageComponent>, ICombatDamageSettled
{
    internal override CombatReactionSide Side => CombatReactionSide.OpposingHit;
    internal override bool Applies(CombatantState unit)
        => CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.QingtianZhinuTraitId);

    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
    {
        var facts = inbox.Damage.Facts;
        if (facts.StacksBeforeClear?.GetValueOrDefault(CombatTraitRules.QingtianBuffId) >= CombatQingtianRules.GuardCap) return;
        CombatQingtianRules.AddGuard(inbox.Damage.Encounter, unit, facts.OpposingHits);
    }
}
