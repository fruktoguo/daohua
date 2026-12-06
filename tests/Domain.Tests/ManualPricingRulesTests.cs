using Domain.GameData;
using Domain.Market;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 功法残卷与完整秘籍通用回收价公式单元测试及全量 manuals.json 守恒门禁：
/// 验证公式仅依赖 (level, tier)、全本严格为残卷 20 倍（对齐 20 倍经验/掉率/5% 转化期望），
/// 且仓库中全部功法物品的 sellPrice 与公式逐条一致。
/// </summary>
public sealed class ManualPricingRulesTests
{
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();

    [Theory]
    [InlineData(1, 1, 100, 2000)]
    [InlineData(2, 1, 110, 2200)]
    [InlineData(8, 1, 140, 2800)]
    [InlineData(14, 2, 250, 5000)]
    [InlineData(18, 2, 280, 5600)]
    [InlineData(28, 2, 350, 7000)]
    [InlineData(30, 3, 550, 11000)]
    [InlineData(35, 3, 610, 12200)]
    [InlineData(42, 3, 690, 13800)]
    [InlineData(54, 4, 1250, 25000)]
    [InlineData(66, 5, 2150, 43000)]
    [InlineData(127, 8, 12500, 250000)]
    public void FormulaMatchesExpectedLevelAndTierAnchors(int level, int tier, double expectedFragment, double expectedTome)
    {
        var frag = ManualPricingRules.ComputeFragmentSellPrice(level, tier);
        var tome = ManualPricingRules.ComputeTomeSellPrice(level, tier);
        Assert.Equal(expectedFragment, frag);
        Assert.Equal(expectedTome, tome);
        Assert.Equal(frag * 20.0, tome);
    }

    [Fact]
    public void AllManualFragmentsAndTomesInCatalogStrictlyMatchFormula()
    {
        var manuals = Catalog.Items.Values
            .Where(item => item.Id.Value.StartsWith("item.fragment.", StringComparison.Ordinal)
                || item.Id.Value.StartsWith("item.tome.", StringComparison.Ordinal))
            .ToArray();

        Assert.NotEmpty(manuals);

        foreach (var item in manuals)
        {
            var level = CraftingRecipeRules.ResolveItemLevel(item.Id.Value, Catalog);
            var expected = item.Id.Value.StartsWith("item.tome.", StringComparison.Ordinal)
                ? ManualPricingRules.ComputeTomeSellPrice(level, item.Tier)
                : ManualPricingRules.ComputeFragmentSellPrice(level, item.Tier);

            Assert.True(
                item.SellPrice == expected,
                $"功法物品 {item.Id.Value} (Lv.{level}, T{item.Tier}) 回收价 {item.SellPrice} 与通用公式推导值 {expected} 不一致。");
        }
    }
}
