namespace Domain.Tests;

/// <summary>第一层只比较攻击者等级基数与守方对应抗性，单发威力不影响减伤比例。</summary>
public sealed class CombatResistanceFormulaTests
{
    [Theory]
    [InlineData(0, 100, 0)]
    [InlineData(50, 0, 50)]
    [InlineData(50, 100, 25)]
    [InlineData(1000, 100, 500)]
    [InlineData(1200, 200, 400)]
    public void StrikeUsesAttackerBaseForBothDamageKinds(double power, double resistance, double expected)
    {
        var attack = CombatantStats.Create(1_000, power, 0, 1) with { ResistanceBase = 100 };
        var target = new CombatantState("enemy:0", CombatantStats.Create(1_000, 0, resistance, 1) with
        {
            ResistanceBase = 200, MagicResistance = resistance
        });
        Assert.Equal(expected, DeterministicCombatEngine.ResolveStrikeDamage(attack, target), 12);
        Assert.Equal(expected, DeterministicCombatEngine.ResolveStrikeDamage(
            attack with { DamageKind = CombatDamageKind.Spell }, target), 12);
    }
}
