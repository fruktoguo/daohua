namespace Ecs.Tests;

/// <summary>第一层境界基准减伤测试期望 helper（K=1，总纲 §7.7.1）。</summary>
internal static class CombatResistanceTestMath
{
    public static double Damage(double rawDamage, double resistance)
    {
        if (rawDamage <= 0) return 0;
        return rawDamage / (1 + resistance);
    }
}
