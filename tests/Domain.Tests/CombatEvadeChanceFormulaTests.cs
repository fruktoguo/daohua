namespace Domain.Tests;

/// <summary>
/// 闪避 vs 命中根号慢尾对抗概率边界门禁（总纲 §7.7.3 第 1 条）：
/// E=0 必中、r = E/(2A+100) = 1 精确 40%、半闪点 r ≈ 1.222、超大数值倒数稳定式无 NaN；
/// 17 位有效数字字面量与前端 combatEvadeChanceFormula.test.mjs 逐字共享，构成跨语言位级一致对拍。
/// </summary>
public sealed class CombatEvadeChanceFormulaTests
{
    [Theory]
    [InlineData(0, 0, 0)]
    [InlineData(0, 500, 0)]
    [InlineData(-50, 100, 0)]
    [InlineData(300, 100, 0.4)] // r = 1 精确 40%
    [InlineData(1000, 1000, 0.091028513389654814)] // 中后期同等对抗压制在 ~9%~10%
    [InlineData(150, 50, 0.25331073074903743)]
    [InlineData(50, 150, 0.0019439587274910110)]
    [InlineData(200, 100, 0.20050638144502012)]
    [InlineData(1e9, 1e9, 0.10301729414332253)]
    [InlineData(1e300, 1e300, 0.10301730706600562)] // 等比放大 r→0.5 收敛，无 NaN
    [InlineData(5, 10000, 1.5392949356467330e-11)]
    [InlineData(1e300, 0, 1.0)] // r 巨大：直接三次方必溢出 Infinity/Infinity = NaN，倒数稳定式收敛 1
    [InlineData(400, 0, 0.79012345679012341)] // r = 4 高闪避端慢尾
    public void EvadeChanceMatchesCrossLanguageLiterals(double evasion, double accuracy, double expected)
    {
        var actual = DeterministicCombatEngine.CalculateEvadeChance(evasion, accuracy);

        Assert.False(double.IsNaN(actual), $"E={evasion} A={accuracy} 不得产出 NaN");
        Assert.Equal(expected, actual);
    }
}
