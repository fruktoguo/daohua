using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class JindanReactionsTests
{
    private static readonly CombatantStats Stats = CombatantStats.Create(10_000, 100, 0, 100) with { MaxManapoints = 1000 };
    private static readonly CombatantTemplate Enemy = new(Stats);

    [Theory]
    [InlineData(0)]
    [InlineData(20)]
    public void EquippedPassives_UseFixedInputsAndCarryOnlyWithinBattle(int enhancement)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(new PlayerId(Guid.NewGuid()), new AccountId(Guid.NewGuid()),
            "四珍", DateTimeOffset.UnixEpoch, catalog.Fingerprint);
        player.Progression.RealmLevel = 54;
        foreach (var id in new[] { "equipment.jindan-39", "equipment.jindan-40", "equipment.jindan-41" })
        {
            player.Loadout.EquippedItemIds.Add(new ItemId(id));
            player.Loadout.Equipment.Add(new PlayerEquipmentSlot(id, enhancement));
        }
        var flags = PlayerAttributeResolver.Resolve(player, catalog).ToCombatant(0).EquipmentPassives;
        var skill = JsonSerializer.SerializeToElement(new { id = "ability.test-tongxin", category = "spell",
            targetType = "self", effectType = "heal", flatHealing = 10, castMilliseconds = 1500, cooldownMilliseconds = 30000,
            manaCost = 549 });
        var hero = new CombatantTemplate(Stats with { EquipmentPassives = flags }, [new SkillSlot(skill, Triggers: [])]);
        var battle = CombatEncounterState.Create("four", 1, hero, [Enemy, Enemy, Enemy]);
        CombatActSystem.DecideInitialActions(battle);
        var unit = battle.Player;
        Assert.Equal(451, unit.Manapoints);
        Assert.Equal(164, unit.BuffStacks("buff.ganlu"));
        Assert.Equal(30, unit.EffectiveStats.ActionSpeedPoints);
        Assert.All(battle.Enemies, foe => Assert.Equal(-10, foe.EffectiveStats.ActionSpeedPoints));
        var attacker = battle.Enemies[0];
        unit.Shield = 900;
        CombatDamageSettlement.Apply(battle, attacker, unit, 1000);
        CombatDamageSettlement.Apply(battle, unit, unit, 700);
        CombatDamageSettlement.Apply(battle, attacker, unit, 60);
        CombatDamageSettlement.Apply(battle, attacker, unit, 60);
        Assert.Equal(0, unit.BuffStacks(CombatEquipmentRules.ZhenhaiId));
        CombatDamageSettlement.Apply(battle, attacker, unit, 560);
        Assert.Equal(5, unit.EffectiveStats.PhysicalDamageReductionPoints);
        CombatDamageSettlement.Apply(battle, attacker, unit, 250);
        Assert.Equal(7, unit.EffectiveStats.SpellDamageReductionPoints);

        var restored = CombatEncounterState.Restore("four", 1, hero, CombatEncounterState.Snapshot(unit),
            [Enemy, Enemy, Enemy], battle.Enemies.Select(CombatEncounterState.Snapshot).ToArray(), 0, battle.Outcome, battle.Sequence);
        CombatActSystem.DecideInitialActions(restored);
        Assert.Equal(7, restored.Player.BuffStacks(CombatEquipmentRules.ZhenhaiId));
        Assert.Equal(30, restored.Player.EffectiveStats.ActionSpeedPoints);
        Assert.All(restored.Enemies, foe => Assert.Equal(-10, foe.EffectiveStats.ActionSpeedPoints));
        var carry = PlayerCombatBuffState.FromCombatant(restored.Player, 11);
        Assert.True(AttackConversionRules.WithoutConversion(carry).IsEmpty);
        var next = CombatEncounterState.Create("next", 2, hero, [Enemy]);
        AttackConversionRules.ConversionCarry(carry)!.ApplyTo(next.Player, 0);
        CombatActSystem.DecideInitialActions(next);
        Assert.Equal(0, next.Player.BuffStacks(CombatEquipmentRules.ZhenhaiId));
        Assert.Equal(0, next.Player.EffectiveStats.PhysicalDamageReductionPoints);
        Assert.Equal(0, next.Player.EffectiveStats.SpellDamageReductionPoints);
        Assert.Equal(30, next.Player.EffectiveStats.ActionSpeedPoints);
        Assert.Equal(0, next.Enemies[0].EffectiveStats.ActionSpeedPoints);
    }

    [Fact]
    public void Tongxin_PicksLivingAllyByRatioAndRefreshesStrongerDew()
    {
        var caster = new CombatantTemplate(Stats with { EquipmentPassives = EquipmentPassives.Tongxin });
        var battle = CombatEncounterState.CreateAllied("dew", 3, [caster, new(Stats with { MaxHitpoints = 400 }), Enemy], 0, [Enemy]);
        battle.Player.Hitpoints = 3000;
        var ally = battle.PlayerAllies[1];
        ally.Hitpoints = 200;
        battle.PlayerAllies[2].Hitpoints = 0;
        JindanReactions.Tongxin(battle, battle.Player, 3);
        Assert.Empty(battle.Player.Buffs);
        JindanReactions.Tongxin(battle, battle.Player, 4);
        Assert.Equal(1, battle.Player.BuffStacks("buff.ganlu"));
        ally.Hitpoints = 100;
        JindanReactions.Tongxin(battle, battle.Player, 500);
        battle.ElapsedSeconds = 3;
        JindanReactions.Tongxin(battle, battle.Player, 200);
        Assert.Equal(13, Assert.Single(ally.Buffs).ExpiresAtSeconds);
        Assert.Equal(150, ally.BuffTotal(BuffEffectChannel.HpRegenPerSecond));
    }

    [Fact]
    public void Duel_CombinesBothSidesStealsAndCommitsIndividualHpLossOnlyOnce()
    {
        var hero = new CombatantTemplate(Stats with { EquipmentPassives = EquipmentPassives.Qieying | EquipmentPassives.Zhenhai });
        var battle = CombatEncounterState.CreateSymmetric("duel", 4, [hero, hero], [hero, Enemy, Enemy]);
        CombatActSystem.DecideInitialActions(battle);
        Assert.All(battle.SideA, u => Assert.Equal(20, u.EffectiveStats.ActionSpeedPoints));
        Assert.Equal(0, battle.SideB[0].EffectiveStats.ActionSpeedPoints);
        Assert.Equal(-20, battle.SideB[1].EffectiveStats.ActionSpeedPoints);
        var target = battle.SideA[0];
        var wave = new SimultaneousCombatWave(0);
        battle.ActiveWave = wave;
        wave.BeginActor();
        CombatDamageSettlement.Apply(battle, battle.SideB[0], target, 760);
        wave.BeginActor();
        CombatDamageSettlement.Apply(battle, battle.SideB[1], target, 760);
        Assert.Equal(0, target.EffectiveStats.PhysicalDamageReductionPoints);
        List<CombatEvent>? events = null;
        wave.Commit(battle, ref events);
        battle.ActiveWave = null;
        Assert.Equal(2, target.EffectiveStats.PhysicalDamageReductionPoints);
        Assert.Equal(2, target.BuffStacks(CombatEquipmentRules.ZhenhaiId));
        var carry = PlayerCombatBuffState.FromCombatant(target, battle.ElapsedSeconds);
        Assert.DoesNotContain(carry.Buffs, buff => buff.BuffId == CombatEquipmentRules.ZhenhaiId);
    }
}
