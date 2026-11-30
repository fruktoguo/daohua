namespace Ecs.Tests;

/// <summary>第一层重击阻尼平方减伤测试期望 helper（K=1，总纲 §7.7.1）。</summary>
internal static class CombatResistanceTestMath
{
    public static double Damage(double rawDamage, double resistance)
    {
        if (rawDamage <= 0) return 0;
        var baseResistance = resistance + 1;
        var effectiveResistance = Math.Max(baseResistance, 2.0 * Math.Sqrt(rawDamage) * Math.Sqrt(baseResistance));
        return rawDamage * (rawDamage / (rawDamage + effectiveResistance));
    }
}
