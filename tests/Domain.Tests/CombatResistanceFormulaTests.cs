namespace Domain.Tests;

/// <summary>
/// 第一层大类抗性重击阻尼平方减伤边界门禁（总纲 §7.7.1，A1 k=4）：
/// 常规段与原平方公式逐位一致，高额段走 2√(D×R) 有效抗性。
/// </summary>
public sealed class CombatResistanceFormulaTests
{
    [Theory]
    [InlineData(0, 0)]
    [InlineData(62.5, 12.5)]
    [InlineData(1000, 500)]
    public void StrikeDamageUsesHeavyHitDampingBoundary(double rawDamage, double expected)
    {
        // R = 249 × 1 + 1 = 250；D=62.5 正好为 0.25R，D=1000 时 R_eff=2√(1000×250)=1000。
        var attack = CombatantStats.Create(1_000, rawDamage, 0, 1);
        var target = new CombatantState("enemy:0", CombatantStats.Create(1_000, 0, 249, 1));

        var damage = DeterministicCombatEngine.ResolveStrikeDamage(attack, target);

        Assert.Equal(expected, damage, 12);
    }
}
