namespace Domain.Market;

/// <summary>
/// 功法残卷（item.fragment.*）与完整秘籍（item.tome.*）通用系统回收价推导公式。
/// 仅依赖功法等级（level）与品阶（tier），由全库同怪材料掉率期望标定基数：
/// - 残卷：RoundNice(100 × (1 + 0.05 × (level − 1)) × 1.5^(tier − 1))
/// - 完整秘籍：20 × 残卷（与 20 倍经验 10,000:500、20 倍掉率 0.1%:2% 与 5% 转化期望三线合一）。
/// </summary>
public static class ManualPricingRules
{
    /// <summary>Lv.1 T1 残卷通用回收基数（灵石）。</summary>
    public const double FragmentBaseSellPrice = 100.0;

    /// <summary>每提升 1 级功法等级的线性价格增幅（+5%/级）。</summary>
    public const double LevelLinearSlope = 0.05;

    /// <summary>每提升 1 档品阶（tier）的指数倍率（×1.5/阶）。</summary>
    public const double TierExponentialBase = 1.5;

    /// <summary>完整秘籍相对于同功法残卷的固定价格倍率（严格对齐 20 倍经验与掉率）。</summary>
    public const double TomeToFragmentMultiplier = 20.0;

    /// <summary>计算指定等级与品阶的功法残卷标准回收价（灵石）。</summary>
    public static double ComputeFragmentSellPrice(int level, int tier)
    {
        var clampedLevel = Math.Clamp(level, 1, 1000);
        var clampedTier = Math.Clamp(tier, 1, 30);
        // 100 × (1 + 0.05 × (L - 1)) === 100 + 5 × (L - 1)，使用十进制精确幂消除 IEEE-754 0.05 二进制中点下漂。
        var raw = (100m + 5m * (clampedLevel - 1)) * PowOnePointFive(clampedTier - 1);
        return (double)RoundNiceDecimal(raw);
    }

    /// <summary>计算指定等级与品阶的完整功法秘籍标准回收价（灵石，严格为残卷的 20 倍）。</summary>
    public static double ComputeTomeSellPrice(int level, int tier) =>
        ComputeFragmentSellPrice(level, tier) * TomeToFragmentMultiplier;

    /// <summary>
    /// 美化取整：&lt; 100 按 5 的倍数、100~999 按 10 的倍数、1,000~9,999 按 50 的倍数、&gt;= 10,000 按 100 的倍数。
    /// 使用十进制远离零四舍五入，确保 C# 与前端/脚本计算逐位一致。
    /// </summary>
    public static double RoundNice(double value)
    {
        if (!double.IsFinite(value) || value <= 0) return 0;
        if (value >= (double)(decimal.MaxValue / 100m))
            return Math.Round(value / 100.0, MidpointRounding.AwayFromZero) * 100.0;
        return (double)RoundNiceDecimal((decimal)value);
    }

    private static decimal RoundNiceDecimal(decimal value)
    {
        if (value <= 0m) return 0m;
        var step = value < 100m ? 5m
            : value < 1000m ? 10m
            : value < 10000m ? 50m
            : 100m;
        return decimal.Round(value / step, 0, MidpointRounding.AwayFromZero) * step;
    }

    private static decimal PowOnePointFive(int exponent)
    {
        var result = 1m;
        for (var i = 0; i < exponent; i++) result *= 1.5m;
        return result;
    }
}
