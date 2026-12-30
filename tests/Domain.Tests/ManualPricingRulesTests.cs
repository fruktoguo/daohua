using Domain.GameData;
using Domain.Market;
using Domain.Player;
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
    [InlineData(4, 1, 120, 2400)]
    [InlineData(8, 1, 140, 2800)]
    [InlineData(22, 1, 210, 4200)]
    [InlineData(14, 2, 250, 5000)]
    [InlineData(18, 2, 280, 5600)]
    [InlineData(27, 2, 350, 7000)]
    [InlineData(28, 2, 350, 7000)]
    [InlineData(63, 2, 620, 12400)]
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
    public void ExtremeLevelAndTierInputsClampSafelyWithoutOverflowingToZero()
    {
        Assert.Equal(100, ManualPricingRules.ComputeFragmentSellPrice(0, 0));
        Assert.True(ManualPricingRules.ComputeFragmentSellPrice(1, int.MaxValue) > 0);
    }

    [Fact]
    public void AllManualFragmentsAndTomesInCatalogStrictlyMatchFormula()
    {
        var learnableCount = 0;
        foreach (var (abilityId, ability) in Catalog.Abilities)
        {
            var slug = abilityId["ability.".Length..];
            if (ability.TryGetProperty("monsterOnly", out var monsterOnlyEl) && monsterOnlyEl.ValueKind == System.Text.Json.JsonValueKind.True)
            {
                // 怪物/天劫专属技能不可被玩家学习，不得拥有残卷或秘籍物品
                Assert.False(Catalog.Items.ContainsKey(new Domain.Common.ItemId("item.tome." + slug)), $"怪物专属技能 {abilityId} 不应存在秘籍");
                Assert.False(Catalog.Items.ContainsKey(new Domain.Common.ItemId("item.fragment." + slug)), $"怪物专属技能 {abilityId} 不应存在残卷");
                continue;
            }
            learnableCount++;
            Assert.True(Catalog.Items.TryGetValue(new Domain.Common.ItemId("item.tome." + slug), out var tome), $"缺少秘籍 item.tome.{slug}");
            Assert.True(Catalog.Items.TryGetValue(new Domain.Common.ItemId("item.fragment." + slug), out var frag), $"缺少残卷 item.fragment.{slug}");
            var tomeLevel = CraftingRecipeRules.ResolveItemLevel(tome.Id.Value, Catalog);
            var fragLevel = CraftingRecipeRules.ResolveItemLevel(frag.Id.Value, Catalog);
            Assert.Equal(tomeLevel, fragLevel);
            Assert.Equal(tome.Tier, frag.Tier);
            Assert.Equal(frag.SellPrice * 20.0, tome.SellPrice);
        }

        var manuals = Catalog.Items.Values
            .Where(item => string.Equals(item.Category, "manual", StringComparison.OrdinalIgnoreCase)
                || item.Id.Value.StartsWith("item.fragment.", StringComparison.Ordinal)
                || item.Id.Value.StartsWith("item.tome.", StringComparison.Ordinal))
            .ToArray();

        Assert.NotEmpty(manuals);
        Assert.Equal(learnableCount * 2 + 1, manuals.Length);
        var universal = Assert.Single(manuals, item => item.Id.Value == SecretArtRules.UniversalFragmentId);
        Assert.Null(SecretArtRules.ComputeDisassemblyReturns(Catalog, universal.Id.Value));

        foreach (var item in manuals)
        {
            if (item != universal)
            {
                var isTome = item.Id.Value.StartsWith("item.tome.", StringComparison.Ordinal);
                var rule = SecretArtRules.ManualDisassembly(item.Id.Value);
                Assert.Equal(isTome ? 0.40 : 0.35, rule!.Value.Chance);
                var output = Assert.Single(SecretArtRules.ComputeDisassemblyReturns(Catalog, item.Id.Value)!);
                Assert.Equal(universal.Id, output.Key);
                Assert.Equal(isTome ? 20d : 1d, output.Value);
                Assert.True(output.Value * universal.SellPrice <= item.SellPrice);
            }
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
