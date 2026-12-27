using DaoHua.Ecs;
using Domain.Combat;
using Xunit;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class CombatDamageSettledTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void CombinedSubscriptionsSeparateShieldAndHealthAndKeepPerStrikeRounding(bool simultaneous)
    {
        var stats = CombatantStats.Create(500, 10, 0, 1);
        var encounter = CombatEncounterState.Create("damage-facts", 1, new(stats with
        {
            Traits = [CombatTraitRules.XuyiTraitId], EquipmentPassives = EquipmentPassives.Jianjue
        }), [new(stats)]);
        var target = encounter.Player;
        var enemy = encounter.Enemies[0];
        target.Shield = 10;
        var wave = simultaneous ? new SimultaneousCombatWave(0) : null;
        encounter.ActiveWave = wave;
        CombatDamageSettlement.Apply(encounter, enemy, target, 10); // 全盾，只计受击。
        CombatDamageSettlement.Apply(encounter, enemy, target, 2.75); // 同时响应两种事实。
        CombatDamageSettlement.Apply(encounter, target, target, 3.75); // 自伤只积实伤。
        CombatDamageSettlement.Apply(encounter, enemy, target, 4, rageFollowup: true);
        CombatDamageSettlement.Apply(encounter, enemy, target, 5, accumulateXuyi: false);
        if (wave is not null)
        {
            Assert.Equal(0, target.BuffStacks(CombatTraitRules.XuyiBuffId));
            Assert.Equal(0, target.BuffStacks(CombatEquipmentRules.JianjueBuffId));
            List<CombatEvent>? events = null;
            wave.Commit(encounter, ref events);
            encounter.ActiveWave = null;
        }
        Assert.Equal(9, target.BuffStacks(CombatTraitRules.XuyiBuffId));
        Assert.Equal(3, target.BuffStacks(CombatEquipmentRules.JianjueBuffId));
    }
}
