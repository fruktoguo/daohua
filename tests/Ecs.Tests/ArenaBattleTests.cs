using DaoHua.Ecs;
using Domain.Combat;
using Xunit;

namespace Ecs.Tests;

public sealed class ArenaBattleTests
{
    [Fact]
    public void 截止点计入伤害_按现实十秒加档_反向传参只翻转视角()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var a = DuelTagFixture.Make(3, CombatantStats.Create(1_000_000, 100, 0, 1));
        var b = DuelTagFixture.Make(1, CombatantStats.Create(10_000_000, 50, 0, 1) with
        {
            Traits = [CombatTraitRules.XueqihuadunTraitId]
        });
        var script = runtime.ResolveArena(a, b, 22);
        Assert.Equal(360, script.DurationSeconds);
        // 甲的攻击全部落在乙的盾上；乙开场主动转盾不是伤害，离场还盾也不能抵销甲的得分。
        Assert.Equal(CombatOutcome.PlayerWon, script.Outcome);
        var hits = script.Events.Where(e => e.AttackerIsInitiator && !e.TargetIsInitiator).ToDictionary(e => e.AtSeconds);
        Assert.True(hits[360].TargetShieldAfter > 0);
        Assert.Equal(CombatResistanceTestMath.Damage(100, 0) * 0.25, hits[1].Damage, 8);
        Assert.Equal(8_000_000 - hits[1].Damage, hits[1].TargetShieldAfter, 8);
        foreach (var (time, multiple) in new (int, double)[]
                 { (59, 1), (60, 1.5), (79, 1.5), (80, 1.6), (180, 2.1), (201, 2.1), (202, 2.2), (359, 2.6), (360, 2.7) })
            Assert.Equal(hits[1].Damage * multiple, hits[time].Damage, 8);
        var reverse = runtime.ResolveArena(b, a, 22);
        Assert.Equal(CombatOutcome.EnemyWon, reverse.Outcome);
        Assert.Equal(script.Events.Select(e => e.Damage), reverse.Events.Select(e => e.Damage));
        Assert.Equal(script.Events.Select(e => e.AttackerIsInitiator), reverse.Events.Select(e => !e.AttackerIsInitiator));
        Assert.Equal(script.Events.Select(e => (e.TargetIsInitiator, e.EffectiveDamageAfter)),
            reverse.Events.Select(e => (!e.TargetIsInitiator, e.EffectiveDamageAfter)));
        Assert.All(script.Events, e => Assert.Equal(e.IsResourceSync, e.EffectiveDamageAfter.HasValue));
        var first = script.Events.Last(e => e.AtSeconds == 1 && e.IsResourceSync && e.TargetIsInitiator);
        Assert.Equal(hits[1].Damage, first.EffectiveDamageAfter);
        var final = script.Events.TakeLast(2).ToDictionary(e => e.TargetIsInitiator);
        Assert.All(final.Values, e => Assert.Equal(360, e.AtSeconds));
        Assert.Equal(hits.Values.Sum(e => e.Damage), final[true].EffectiveDamageAfter!.Value, 7);
        Assert.Equal(a.Stats.MaxHitpoints - final[true].TargetHitpointsAfter, final[false].EffectiveDamageAfter!.Value, 7);
    }

    [Fact]
    public void 两侧清空冷却且虚拟补货_开局同归于尽按有效扣血而非过量判胜()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var (left, right, seed) = DuelTagFixture.Build("consumable-lethal");
        var slots = left[0].ConsumableSlots!.Select(s => s with { InitialCooldownRemainingSeconds = 500 }).ToArray();
        var a = left[0] with { ItemBalances = null, ConsumableSlots = slots, Stats = left[0].Stats with { SpellAttack = 5000 } };
        var b = right[0] with { ItemBalances = null, ConsumableSlots = slots, Stats = right[0].Stats with { MaxHitpoints = 50 } };
        var script = runtime.ResolveArena(a, b, seed);
        var hits = script.Events.Where(e => e.AbilityId == "item.leiji-talisman").ToArray();
        Assert.Equal(2, hits.Length);
        Assert.All(hits, e => { Assert.Equal(0, e.AtSeconds); Assert.Equal(0, e.TargetHitpointsAfter); });
        Assert.Equal(CombatOutcome.EnemyWon, script.Outcome);
        var final = script.Events.TakeLast(2).ToDictionary(e => e.TargetIsInitiator);
        Assert.Equal(50d, final[true].EffectiveDamageAfter);
        Assert.Equal(100d, final[false].EffectiveDamageAfter);
        Assert.Empty(script.InitiatorStagedItems);
        Assert.All(slots, s => Assert.Equal(500, s.InitialCooldownRemainingSeconds));
    }

    [Fact]
    public void 持续物品激活帧保留物品标识和使用者资源()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var (left, right, seed) = DuelTagFixture.Build("consumable");
        var script = runtime.ResolveArena(left[0], right[0], seed);
        var frame = Assert.Single(script.Events, e => e.AtSeconds == 0
            && e.AbilityNameOverride == DuelScriptEvent.SustainedActivateMarker);
        Assert.Equal("item.tianlei-formation-disk", frame.AbilityId);
        Assert.True(frame.TargetIsInitiator && frame.AttackerIsInitiator);
        Assert.Equal(left[0].Stats.MaxHitpoints, frame.TargetHitpointsAfter);
        Assert.Equal(left[0].Stats.MaxManapoints, frame.TargetManapointsAfter);
        Assert.Equal(frame.TargetManapointsAfter, frame.AttackerManapointsAfter);
        Assert.Equal(frame.TargetShieldAfter, frame.AttackerShieldAfter);
    }

    [Fact]
    public void 观战逐边界保留燃烧与蓄意真伤_同步帧不冒充出手()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var a = DuelTagFixture.Make(1, CombatantStats.Create(20_000, 40, 0, 1) with
        {
            Traits = [CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId]
        });
        var b = DuelTagFixture.Make(2, CombatantStats.Create(1_000, 10, 0, 1) with
        {
            Traits = [CombatTraitRules.XuyiTraitId], HpRegen = 1_000
        });
        var events = runtime.ResolveArena(a, b, 7).Events;
        Assert.Contains(events, e => e.IsResourceSync && !e.TargetIsInitiator && e.AtSeconds == 1
            && e.TargetBuffsAfter?.Any(buff => buff.BuffId == CombatTraitRules.RanhunBuffId) == true);
        Assert.Contains(events, e => e.AbilityId == CombatTraitRules.RanhunTraitId && e.Damage > 0 && e.AttackerIsInitiator);
        Assert.Contains(events, e => e.AbilityId == CombatTraitRules.XuyiTraitId && e.DamageKind == CombatDamageKind.True
            && e.Damage > 0 && e.TargetIsInitiator);
        Assert.All(events.Zip(events.Skip(1)), pair => Assert.True(pair.First.AtSeconds <= pair.Second.AtSeconds));
    }

    [Fact]
    public void 无伤同血抽签可复现_常规斗法仍判平()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var stats = CombatantStats.Create(200, 10, 0, 400);
        var a = DuelTagFixture.Make(1, stats);
        var b = DuelTagFixture.Make(2, stats);
        var winner = runtime.ResolveArena(a, b, 41).Outcome;
        Assert.True(winner is CombatOutcome.PlayerWon or CombatOutcome.EnemyWon);
        Assert.Equal(winner, runtime.ResolveArena(a, b, 41).Outcome);
        Assert.NotEqual(winner, runtime.ResolveArena(b, a, 41).Outcome);
        Assert.Equal(CombatOutcome.Draw, DuelScriptEngine.Resolve(a, b, 41, DuelTagFixture.Settings).Outcome);
    }
}
