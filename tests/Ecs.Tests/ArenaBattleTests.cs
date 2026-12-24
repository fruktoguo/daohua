using System.Text.Json;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

public sealed class ArenaBattleTests
{
    [Fact]
    public void 本体先倒下仍由同主元神独立出手决胜()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var body = DuelTagFixture.Make(1, CombatantStats.Create(1, 1, 0, 1));
        var spirit = body with { DisplayName = "元神", Stats = CombatantStats.Create(100000, 3000, 0, 10, accuracy: 1000000) };
        var enemy = DuelTagFixture.Make(2, CombatantStats.Create(500, 100, 0, 1, accuracy: 1000000));
        var fight = runtime.ResolveArena(body, enemy, 22, spirit);
        Assert.Equal(CombatOutcome.PlayerWon, fight.Outcome);
        Assert.Contains(fight.Events, e => e.TargetIsInitiator && e.TargetUnitIndex == 0 && e.TargetHitpointsAfter == 0 && e.AtSeconds < fight.DurationSeconds);
        Assert.Contains(fight.Events, e => e.AttackerIsInitiator && e.AttackerUnitIndex == 1 && e.Damage > 0);
        Assert.Contains(fight.Events, e => e.TargetIsInitiator && e.TargetUnitIndex == 1 && e.IsResourceSync && e.AtSeconds == fight.DurationSeconds);
        Assert.Equal(CombatOutcome.EnemyWon, runtime.ResolveArena(enemy, body, 22, null, spirit).Outcome);
    }

    [Fact]
    public void 竞技场有效伤害相同时按两席总血比裁决()
    {
        var body = new CombatantTemplate(CombatantStats.Create(100, 1, 0, 1), []);
        var spirit = new CombatantTemplate(CombatantStats.Create(50, 1, 0, 1), []);
        var arena = CombatEncounterState.CreateSymmetricRoster("arena", 22, [body, spirit], [body, spirit]);
        arena.ArenaEffectiveDamage = [10, 10];
        arena.SideA[0].Hitpoints = 0;
        arena.SideB[0].Hitpoints = 40;
        arena.SideB[1].Hitpoints = 0;
        Assert.Equal(CombatOutcome.PlayerWon, ArenaBattle.Decide(arena));
        arena.SideB[0].Hitpoints = 60;
        Assert.Equal(CombatOutcome.EnemyWon, ArenaBattle.Decide(arena));
    }

    [Fact]
    public void 满灵三生镜分身出手不占本体资源与队员统计槽()
    {
        var stats = CombatantStats.Create(100000, 100, 0, 1, accuracy: 1000000);
        var a = DuelTagFixture.Make(3, stats) with
        {
            FabaoMana = FabaoRules.MaxMana("item.fabao-sanshengjing", 20), FabaoEnhancementLevel = 20,
            FabaoItemId = "item.fabao-sanshengjing", FabaoThreshold = -1
        };
        var b = DuelTagFixture.Make(1, stats);
        var script = DuelScriptEngine.Resolve(a, b, 31, DuelTagFixture.Settings with { MaxDuelSeconds = 6 });
        Assert.Contains(script.Events, e => e.TargetIsInitiator && e.TargetUnitIndex == 0 && e.FabaoManaAfter == 0);
        Assert.Contains(script.Events, e => e.AttackerIsInitiator && e.AttackerUnitIndex == 2 && !e.TargetIsInitiator);
        Assert.Single(script.InitiatorMemberStats!);
        Assert.Contains(script.InitiatorRecord!.Units!, u => u.Name == "分身2");
        Assert.True(script.InitiatorRecord.IsValid);
    }

    [Fact]
    public void 独立镜像每局金丹满法宝空且不改原身()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var stats = CombatantStats.Create(1000, 100, 0, 1) with { MaxManapoints = 100000 };
        var a = DuelTagFixture.Make(3, stats) with
        {
            JindanMana = 100, MaxJindanMana = 1500, FabaoMana = 7000,
            FabaoItemId = "item.fabao-wanjianxia", FabaoEnhancementLevel = 1, FabaoThreshold = 60, FabaoEnabled = false
        };
        var b = DuelTagFixture.Make(1, stats);
        foreach (var seed in new[] { 31, 32 })
        {
            var frames = runtime.ResolveArena(a, b, seed).Events.Where(e => e.TargetIsInitiator && e.IsResourceSync).ToArray();
            Assert.Contains(frames, e => e.AtSeconds == 0 && e.JindanManaAfter == 1500 && e.FabaoManaAfter == 0);
            Assert.Contains(frames, e => e.AtSeconds == 1 && e.FabaoManaAfter == 8662.5);
        }
        Assert.Equal(100, a.JindanMana);
        Assert.Equal(7000, a.FabaoMana);
    }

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
        Assert.Equal("basic", hits[1].ArenaKind);
        Assert.Equal(0, hits[1].HpLost);
        Assert.Equal(hits[1].Damage, hits[1].ShieldAbsorbed);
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
        Assert.All(hits, e => Assert.Equal("item", e.ArenaKind));
        Assert.Equal(50, hits.Single(e => e.AttackerIsInitiator).HpLost);
        Assert.Equal(100, hits.Single(e => !e.AttackerIsInitiator).HpLost);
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
        Assert.Equal("item", frame.ArenaKind);
        Assert.Null(frame.DamageKind);
        Assert.Contains(script.Events, e => e.AbilityId == frame.AbilityId && e.ArenaKind == "passive" && e.HpLost > 0);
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
        Assert.Contains(events, e => e.ArenaKind == "periodic" && e.AbilityId == CombatTraitRules.RanhunTraitId && e.HpLost > 0 && e.AttackerIsInitiator);
        Assert.Contains(events, e => e.ArenaKind == "passive" && e.AbilityId == CombatTraitRules.XuyiTraitId && e.DamageKind == CombatDamageKind.True
            && e.Damage > 0 && e.TargetIsInitiator);
        Assert.All(events.Zip(events.Skip(1)), pair => Assert.True(pair.First.AtSeconds <= pair.Second.AtSeconds));
    }

    [Fact]
    public void 同刻汲取反弹按实际落账展示且不改变普通斗法记录()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var (left, right, seed) = DuelTagFixture.Build("wave-odd");
        var a = left[0];
        var b = right[0];
        var events = runtime.ResolveArena(a, b, seed).Events;
        Assert.Contains(events, e => e.ArenaKind == "hpDrain" && e.Healing > 0 && e.AttackerIsInitiator == e.TargetIsInitiator);
        Assert.Contains(events, e => e.ArenaKind == "mpDrain" && e.ManaDrained > 0 && e.AttackerIsInitiator != e.TargetIsInitiator);
        var opener = Assert.Single(events, e => e.AtSeconds == 1 && e.AttackerIsInitiator && e.ArenaKind == "basic");
        var drain = Assert.Single(events, e => e.AtSeconds == 1 && e.AttackerIsInitiator && e.ArenaKind == "mpDrain");
        Assert.Equal(opener.Damage * 0.12, drain.ManaDrained!.Value, 8);
        Assert.Equal(opener.TargetManapointsAfter, drain.TargetManapointsAfter);
        Assert.Equal(opener.AttackerManapointsAfter, drain.AttackerManapointsAfter);
        Assert.Equal(0, drain.Damage);
        Assert.Contains(events, e => e.ArenaKind == "reflect" && e.DamageKind == CombatDamageKind.Physical && e.HpLost > 0);
        Assert.All(events, e => Assert.Equal(e.IsResourceSync, e.ArenaKind == "sync"));
        foreach (var side in new[] { true, false })
        {
            var dealt = events.Where(e => e.AttackerIsInitiator == side && e.TargetIsInitiator != side)
                .Sum(e => (e.HpLost ?? 0) + (e.ShieldAbsorbed ?? 0));
            Assert.Equal(events.Last(e => e.IsResourceSync && e.TargetIsInitiator == side).EffectiveDamageAfter!.Value, dealt, 7);
        }
        var duel = DuelScriptEngine.Resolve(a, b, seed, DuelTagFixture.Settings, DuelTagFixture.Catalog);
        Assert.All(duel.Events, e => Assert.Null(e.ArenaKind));
        var serialized = JsonSerializer.Serialize(events);
        foreach (var name in new[] { "ArenaKind", "ManaDrained", "ManaRestored", "HpLost", "ShieldAbsorbed", "HpCost" })
            Assert.DoesNotContain(name, serialized);
    }

    [Theory]
    [InlineData(1, 0)]
    [InlineData(2, 0)]
    [InlineData(1, 5)]
    public void 满蓝汲取仅计实际接收量_同刻互吸按波末上限裁剪(double interval, double otherDrain)
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var stats = CombatantStats.Create(1000, 100, 0, 1, accuracy: 1_000_000) with
            { MaxManapoints = 100, Effects = new CombatEffectProfile(MpDrainPoints: 30) };
        var a = DuelTagFixture.Make(1, stats);
        var b = DuelTagFixture.Make(2, stats with { AttackIntervalSeconds = interval,
            Effects = new CombatEffectProfile(MpDrainPoints: otherDrain) });
        var events = runtime.ResolveArena(a, b, 17).Events;
        var drains = events.Where(e => e.AtSeconds == 1 && e.ArenaKind == "mpDrain").ToArray();
        var first = Assert.Single(drains, e => e.AttackerIsInitiator);
        Assert.True(first.ManaDrained > 0);
        var spent = otherDrain == 0 ? 0 : Assert.Single(drains, e => !e.AttackerIsInitiator).ManaDrained!.Value;
        Assert.Equal(spent, first.ManaRestored!.Value, 8);
        Assert.Equal(100, first.AttackerManapointsAfter, 8);
    }

    [Fact]
    public void 罡气护体落账后迸裂起手只记录实际扣血而不提前公开技能()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var stats = CombatantStats.Create(1000, 100, 0, 4, accuracy: 1_000_000) with { MaxManapoints = 10_000 };
        var a = DuelTagFixture.Make(1, stats, [new(DuelTagFixture.Catalog.Abilities["ability.gangqi-huti"]),
            new(DuelTagFixture.Catalog.Abilities["ability.benglie"])]);
        var events = runtime.ResolveArena(a, DuelTagFixture.Make(2, stats), 17).Events;
        var shield = events.First(e => e.AbilityId == "ability.gangqi-huti");
        Assert.True(shield.TargetShieldAfter > 0);
        Assert.Equal(1000, shield.TargetHitpointsAfter);
        Assert.Null(shield.DamageKind);
        var cost = Assert.Single(events, e => e.AtSeconds == shield.AtSeconds && e.ArenaKind == "hpCost");
        Assert.Equal(50, cost.HpCost);
        Assert.Equal(950, cost.TargetHitpointsAfter);
        Assert.Equal(shield.TargetShieldAfter, cost.TargetShieldAfter);
        var synced = events.Where(e => e.AtSeconds == cost.AtSeconds && e.TargetIsInitiator && e.IsResourceSync).ToArray();
        Assert.Contains(synced, e => e.CastingId == "ability.benglie");
        Assert.All(synced, e =>
        {
            Assert.Equal(cost.TargetHitpointsAfter, e.TargetHitpointsAfter);
            Assert.Null(e.HpCost);
        });
        Assert.True(cost.AttackerIsInitiator && cost.TargetIsInitiator);
        Assert.Null(cost.AbilityId);
        Assert.Null(cost.CastingId);
        Assert.Contains(events, e => e.AtSeconds > 0 && e.ArenaKind == "skill" && e.AbilityId == "ability.benglie");
    }

    [Fact]
    public void 血剑符与迸裂同刻消耗不混记()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var stats = CombatantStats.Create(1000, 100, 0, 4) with { MaxManapoints = 10_000 };
        var a = DuelTagFixture.Make(1, stats, [new(DuelTagFixture.Catalog.Abilities["ability.benglie"])]) with
        {
            ConsumableSlots = [new(0, Domain.Player.AutoUseSlotState.SlotGroupGeneral, "item.jian-talisman", 0, 0)]
        };
        var costs = runtime.ResolveArena(a, DuelTagFixture.Make(2, stats), 17).Events
            .Where(e => e.AtSeconds == 0 && e.ArenaKind == "hpCost").ToArray();
        Assert.Equal(2, costs.Length);
        Assert.Equal(50d, Assert.Single(costs, e => e.AbilityId is null).HpCost);
        Assert.Equal(47.5, Assert.Single(costs, e => e.AbilityId == "item.jian-talisman").HpCost);
    }

    [Fact]
    public void 零伤暴击与化解仍保留攻击属性()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var a = DuelTagFixture.Make(1, CombatantStats.Create(100, 0, 0, 1) with { Critical = 1_000_000 });
        var b = DuelTagFixture.Make(2, CombatantStats.Create(100, 1000, 0, 2) with { ParryResolve = 1_000_000 });
        var hit = Assert.Single(runtime.ResolveArena(a, b, 22).Events, e => e.AtSeconds == 1 && e.ArenaKind == "basic");
        Assert.True(hit.Critical && hit.Parried);
        Assert.Equal(CombatDamageKind.Physical, hit.DamageKind);
        Assert.Equal(0, hit.Damage);
        Assert.Equal(0, hit.HpLost);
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
