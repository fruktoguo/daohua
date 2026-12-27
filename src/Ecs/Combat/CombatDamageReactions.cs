using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>存活目标承伤落账；不同于直接命中，衍生伤害和护盾吸收也会产生结算事实。</summary>
internal interface ICombatDamageSettled : ISystemTag;

internal readonly struct XuyiDamageComponent : IYuoStructComponent;
internal readonly struct JianjueDamageComponent : IYuoStructComponent;

[Flags]
internal enum CombatDamageConsumers : byte
{
    None = 0,
    CombatXuyiDamageTakenSystem = 1,
    JianjueDamageTakenSystem = 2
}

internal static class CombatDamageReactions
{
    /// <summary>按当前面板挂摘承伤能力；不缓存等级与层数。</summary>
    internal static void Sync(YuoEntity entity, CombatantState target, CombatTriggerInboxComponent inbox)
    {
        inbox.DamageSubscriptions = (
            Subscribe<XuyiDamageComponent>(entity, TracksLoss(target), CombatDamageConsumers.CombatXuyiDamageTakenSystem),
            Subscribe<JianjueDamageComponent>(entity, TracksHits(target), CombatDamageConsumers.JianjueDamageTakenSystem));
    }

    private static CombatDamageConsumers Subscribe<T>(YuoEntity entity, bool enabled, CombatDamageConsumers consumer)
        where T : struct, IYuoStructComponent
    {
        if (enabled)
        {
            entity.GetOrAddStructComponent<T>();
            return consumer;
        }
        entity.RemoveStructComponent<T>();
        return CombatDamageConsumers.None;
    }

    private static bool TracksLoss(CombatantState target)
        => CombatTraitRules.ContainsTrait(target.Stats.Traits, CombatTraitRules.XuyiTraitId);

    private static bool TracksHits(CombatantState target)
        => (target.Stats.EquipmentPassives & EquipmentPassives.Jianjue) != 0;

    /// <summary>直接结算和同刻波均以最终扣血逐击折算，不能先加总再取整。自伤与追击不计外来受击。</summary>
    internal static CombatDamageSettled Measure(CombatantState attacker, CombatantState target, double actual,
        double totalDealt, bool accumulateXuyi, bool rageFollowup)
    {
        if (!target.IsAlive) return default;
        var loss = accumulateXuyi && actual > 0 && TracksLoss(target)
            ? CombatBuffState.NormalizeStacks(actual * CombatTraitRules.LevelScale(target, CombatTraitRules.XuyiTraitId)) : 0;
        var hit = !rageFollowup && !ReferenceEquals(attacker, target) && totalDealt > 0 && TracksHits(target);
        return new(loss, hit ? 1 : 0);
    }

    /// <summary>无遭遇的快照运算只借用临时实体，不改写原单位的实体编号。</summary>
    internal static void Publish(CombatEncounterState? encounter, CombatantState target, CombatDamageSettled damage)
    {
        if (encounter?.TriggerSink is { } sink)
        {
            sink.DamageSettled(encounter, target, damage);
            return;
        }
        PublishIsolated(encounter, target, damage);
    }

    private static void PublishIsolated(CombatEncounterState? encounter, CombatantState target, CombatDamageSettled damage)
    {
        if (encounter is null)
        {
            CombatEventAdvanceSystem.RunOnIsolatedEntity(entity =>
            {
                entity.AddComponent<CombatantComponent>().State = target;
                var inbox = entity.AddComponent<CombatTriggerInboxComponent>();
                Sync(entity, target, inbox);
                Dispatch(entity, inbox, null, damage);
                return true;
            });
            return;
        }
        if (target.EntityId != -1 || encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少承伤派发器。");
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter,
            _ => encounter.TriggerSink!.DamageSettled(encounter, target, damage));
    }

    internal static void Dispatch(YuoEntity entity, CombatTriggerInboxComponent inbox, CombatEncounterState? encounter,
        in CombatDamageSettled damage)
    {
        var expected = (damage.LossStacks > 0 ? inbox.DamageSubscriptions.Loss : CombatDamageConsumers.None)
            | (damage.ExternalHits > 0 ? inbox.DamageSubscriptions.ExternalHit : CombatDamageConsumers.None);
        var previous = inbox.Damage;
        var completed = inbox.DamageCompleted;
        inbox.Damage = (encounter, damage);
        inbox.DamageCompleted = CombatDamageConsumers.None;
        try
        {
            YuoWorld.RunSystem<ICombatDamageSettled>(entity);
            var missing = expected & ~inbox.DamageCompleted;
            if (missing != CombatDamageConsumers.None)
                throw new InvalidOperationException($"承伤结算 Tag 未被消费：{missing}。");
        }
        finally
        {
            inbox.Damage = previous;
            inbox.DamageCompleted = completed;
        }
    }
}

/// <summary>实伤先积蓄意；波末仅响应实伤批次。</summary>
[SystemOrder(100)]
internal sealed class CombatXuyiDamageTakenSystem : YuoHybridSystem<CombatantComponent, XuyiDamageComponent>, ICombatDamageSettled
{
    public override void Run(CombatantComponent unit, ref XuyiDamageComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>()!;
        var gain = inbox.Damage.Facts.LossStacks;
        if (gain <= 0) return;
        CombatTraitReactions.ApplyXuyiStacks(unit.State, gain);
        inbox.DamageCompleted |= CombatDamageConsumers.CombatXuyiDamageTakenSystem;
    }
}

/// <summary>护盾受击同样积坚决；波末在直接治疗叠层之后响应受击批次。</summary>
[SystemOrder(200)]
internal sealed class JianjueDamageTakenSystem : YuoHybridSystem<CombatantComponent, JianjueDamageComponent>, ICombatDamageSettled
{
    public override void Run(CombatantComponent unit, ref JianjueDamageComponent marker)
    {
        var inbox = unit.Entity.GetComponent<CombatTriggerInboxComponent>()!;
        var (encounter, facts) = inbox.Damage;
        if (facts.ExternalHits <= 0) return;
        CombatEquipmentReactions.ApplyJianjueStacks(encounter, unit.State, facts.ExternalHits);
        inbox.DamageCompleted |= CombatDamageConsumers.JianjueDamageTakenSystem;
    }
}
