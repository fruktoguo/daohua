using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Xunit;

namespace Ecs.Tests;

public sealed class CombatTriggerPipelineTests
{
    [Fact]
    public void HitKeepsTheSameEventUntilAReactionChangesManaOrShield()
    {
        var template = new CombatantTemplate(CombatantStats.Create(100, 20, 5, 2) with { MaxManapoints = 100 });
        var state = CombatEncounterState.Create("hit-resources", 42, template, [template]);
        var attacker = state.Player;
        var target = state.Enemies[0];
        var hit = new CombatHitContext
        {
            Encounter = state, Attacker = attacker, Target = target, AttackStats = attacker.Stats,
            Side = 0, Count = 1, AtSeconds = 1, Hit = true, Damage = 10
        };
        var first = new CombatEvent(1, attacker.Id, target.Id, 10, true, attacker.Stats.DamageKind, target.Hitpoints)
        {
            AttackerManapointsAfter = attacker.Manapoints, TargetManapointsAfter = target.Manapoints,
            AttackerShieldAfter = attacker.Shield, TargetShieldAfter = target.Shield
        };
        var derived = first with { AbilityId = "ability.reflect" };
        hit.Emit(derived);
        var pending = new PendingCombatTrigger(CombatTriggerKind.OnHit, attacker.EntityId, attacker, hit, [first], 0);
        CombatHitEventSettlement.Append(pending);
        Assert.Same(first, pending.Events[0]);
        Assert.Same(derived, pending.Events[1]);
        Assert.Null(hit.DerivedEvents);
        attacker.Manapoints -= 5;
        target.Shield += 10;
        CombatHitEventSettlement.Append(pending);
        Assert.Equal(first with { AttackerManapointsAfter = attacker.Manapoints, TargetShieldAfter = target.Shield }, pending.Events[0]);
        Assert.NotSame(first, pending.Events[0]);
        Assert.Same(derived, pending.Events[1]);
        Assert.Equal(2, pending.Events.Count);
    }

    /// <summary>只注入已落账的受击条目，走正式信箱与回执；把归档后的衍生事件交给阵盘断言。</summary>
    internal static void DispatchTarget(CombatHitContext hit)
    {
        var encounter = hit.Encounter;
        if (encounter.TriggerSink is null) CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ => Dispatch());
        else Dispatch();

        void Dispatch()
        {
            List<CombatEvent> events = [new(hit.AtSeconds, hit.Attacker.Id, hit.Target.Id,
                hit.Damage, hit.Hit, hit.AttackStats.DamageKind, hit.Target.Hitpoints)];
            encounter.PendingTriggers.Add(new PendingCombatTrigger(CombatTriggerKind.OnHit, hit.Target.EntityId,
                hit.Target, hit, events, 0));
            encounter.TriggerSink!.Drain(encounter);
            Assert.Null(hit.DerivedEvents);
            events.RemoveAt(0);
            if (events.Count != 0) hit.DerivedEvents = events;
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void EnemyHitPreservesOwnerOrderAndStopsRollingWhenTargetFalls(bool lethal)
    {
        var template = new CombatantTemplate(CombatantStats.Create(10000, 20, 50, 2) with
        { MaxManapoints = 200, SpellAttack = 200 });
        var encounter = CombatEncounterState.Create("formation-order", 42, template, [template, template]);
        var target = encounter.Player;
        var first = encounter.Enemies[0];
        var second = encounter.Enemies[1];
        if (lethal) target.Hitpoints = 1;
        // 42/0/561 的第 64～67 号通道均小于 0.2，若改成按阵法分批，事件顺序会不同。
        var hit = new CombatHitContext
        {
            Encounter = encounter, Attacker = first, Target = target, AttackStats = first.Stats,
            Side = 0, Count = 561, AtSeconds = 1, Hit = true, Damage = 10, RawDamage = 10
        };
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ =>
        {
            // 在挂接之后才启用，不能依赖入场时的能力快照。
            target.AddBuff(new CombatBuffState("formation.zhenyue", 300, 1));
            foreach (var owner in encounter.Enemies)
            {
                owner.AddBuff(new CombatBuffState("formation.tianlei", 300, 1));
                owner.AddBuff(new CombatBuffState("formation.xuesha", 300, 1));
            }
            DispatchTarget(hit);
        });
        const string tianlei = "item.tianlei-formation-disk";
        const string xuesha = "item.xuesha-formation-disk";
        if (lethal)
        {
            Assert.Equal(tianlei, Assert.Single(hit.DerivedEvents!).AbilityId);
            Assert.Equal(DeterministicRoll.Next(42, 0, 561, 65), hit.NextRoll());
            return;
        }
        Assert.Equal([(first.Id, tianlei), (first.Id, xuesha), (second.Id, tianlei), (second.Id, xuesha),
            (target.Id, "item.zhenyue-formation-disk")], hit.DerivedEvents!.Select(e => (e.AttackerId, e.AbilityId)));
        Assert.Equal(DeterministicRoll.Next(42, 0, 561, 68), hit.NextRoll());
    }
}
