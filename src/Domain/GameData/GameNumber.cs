namespace Domain.GameData;

/// <summary>经验需求、基准属性和技能消耗共用的非负配表数值规则。</summary>
public static class GameNumber
{
    /// <summary>最小步长为一，千以上保留三位有效数字，半值向上取整。</summary>
    public static double Round(double value)
    {
        if (!double.IsFinite(value) || value <= 0) return 0;
        var step = value < 1000 ? 1 : Math.Pow(10, Math.Floor(Math.Log10(value)) - 2);
        return Math.Round(value / step, MidpointRounding.AwayFromZero) * step;
    }
}
