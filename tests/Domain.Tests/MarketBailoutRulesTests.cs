using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 坊市云游散修托底与传音议价纯领域规则单元测试：
/// 覆盖大境界映射、Gap=2 动态新手判定、标的准入红线、买卖剪刀差防套利、
/// 确定性日内报价防 SL 刷价以及四重限额裁剪。
/// </summary>
public sealed class MarketBailoutRulesTests
{
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();

    [Theory]
    [InlineData(1, 0)]
    [InlineData(18, 0)]
    [InlineData(19, 1)]
    [InlineData(30, 1)]
    [InlineData(31, 2)]
    [InlineData(42, 2)]
    [InlineData(43, 3)]
    [InlineData(54, 3)]
    [InlineData(126, 9)]
    [InlineData(127, 10)]
    public void MajorRealmIndexAlignsWithRealmHierarchy(int level, int expectedMajorRealm)
    {
        Assert.Equal(expectedMajorRealm, MarketBailoutRules.MajorRealmIndexOf(level));
    }

    [Fact]
    public void NoviceEligibilityRequiresTwoMajorRealmsBehindMainstream()
    {
        var settings = Catalog.MarketBailout;
        Assert.True(settings.Enabled);
        Assert.Equal(2, settings.MinMajorRealmGap);

        // 主流尚在凡俗 (0) 或练气 (1)：无落后 2 个大境界的玩家，全服自动休眠。
        Assert.False(MarketBailoutRules.IsEligibleNovice(10, mainstreamMajorRealm: 0, settings));
        Assert.False(MarketBailoutRules.IsEligibleNovice(10, mainstreamMajorRealm: 1, settings));

        // 主流进入筑基 (2，如 Lv.35)：凡俗 Lv.3~18 为受扶助新手，Lv.1~2 空壳号与练气/筑基玩家不介入。
        Assert.False(MarketBailoutRules.IsEligibleNovice(2, mainstreamMajorRealm: 2, settings));
        Assert.True(MarketBailoutRules.IsEligibleNovice(3, mainstreamMajorRealm: 2, settings));
        Assert.True(MarketBailoutRules.IsEligibleNovice(18, mainstreamMajorRealm: 2, settings));
        Assert.False(MarketBailoutRules.IsEligibleNovice(19, mainstreamMajorRealm: 2, settings));
        Assert.False(MarketBailoutRules.IsEligibleNovice(35, mainstreamMajorRealm: 2, settings));

        // 主流进入金丹 (3)：凡俗 (0) 与练气 (1) 均进入扶助范围。
        Assert.True(MarketBailoutRules.IsEligibleNovice(25, mainstreamMajorRealm: 3, settings));
        Assert.False(MarketBailoutRules.IsEligibleNovice(31, mainstreamMajorRealm: 3, settings));
    }

    [Fact]
    public void MainstreamMajorRealmIgnoresSingleOutlierWhenEnoughActivePlayersExist()
    {
        var settings = MarketBailoutSettings.Default with { MainstreamRankIndex = 10 };
        // 1 个 60 级肝帝 + 15 个 22 级练气玩家：第 10 名仍是练气 (1)，不被单人拉偏。
        var levels = new List<int> { 60 };
        levels.AddRange(Enumerable.Repeat(22, 15));
        Assert.Equal(1, MarketBailoutRules.ResolveMainstreamMajorRealm(levels, settings));

        // 至少 10 名玩家到达筑基 (35 级)：主流锚点正式推进至筑基 (2)。
        var zhujiLevels = Enumerable.Repeat(35, 10).Concat(Enumerable.Repeat(12, 20)).ToArray();
        Assert.Equal(2, MarketBailoutRules.ResolveMainstreamMajorRealm(zhujiLevels, settings));
    }

    [Fact]
    public void InstrumentEligibilityBlocksRareEnhancedTomesAndHigherTierAssets()
    {
        var settings = Catalog.MarketBailout;

        // 1. T1 普通材料（tier == 1, sellPrice > 0, isTradable）：凡俗新手在筑基主流期允许进入托底。
        var commonMaterial = Catalog.Items.Values.First(item =>
            item.IsTradable && item.SellPrice > 0 && item.Tier == 1
            && string.Equals(item.Category, "material", StringComparison.OrdinalIgnoreCase)
            && CraftingRecipeRules.ResolveItemLevel(item.Id.Value, Catalog) < 18);
        Assert.True(MarketBailoutRules.IsEligibleInstrument(commonMaterial.Id.Value, string.Empty, 10, 2, Catalog, settings));

        // 2. 稀有材料（tier >= 2）：严格拒绝。
        var rareMaterial = Catalog.Items.Values.First(item => item.IsTradable && item.Tier >= 2);
        Assert.False(MarketBailoutRules.IsEligibleInstrument(rareMaterial.Id.Value, string.Empty, 10, 2, Catalog, settings));

        // 3. 功法全本秘籍：严格拒绝。
        var tome = Catalog.Items.Values.First(item => item.Id.Value.StartsWith("item.tome.", StringComparison.Ordinal));
        Assert.False(MarketBailoutRules.IsEligibleInstrument(tome.Id.Value, string.Empty, 10, 2, Catalog, settings));

        // 4. 初期白板装备 (+0) 放行，但 +1 强化变体严格拒绝。
        var starterEquipId = Catalog.RawEquipments.Keys.First(id =>
            CraftingRecipeRules.ResolveItemLevel(id, Catalog) < 18
            && SecretArtRules.ResolveRecycleUnitPrice(Catalog, id, 0) > 0
            && MarketBailoutSettings.ReadInt(Catalog.RawEquipments[id], "quality", 1) < 4
            && !Catalog.RawEquipments[id].TryGetProperty("enhanceProtectionItems", out _)
            && MarketBailoutSettings.ReadInt(Catalog.RawEquipments[id], "tier", 1) < 4);
        Assert.True(MarketBailoutRules.IsEligibleInstrument(starterEquipId, string.Empty, 10, 2, Catalog, settings));
        Assert.False(MarketBailoutRules.IsEligibleInstrument(starterEquipId, "+1", 10, 2, Catalog, settings));

        // 4b. 首领与追忆秘境稀有特装（如伥虎镇魂佩、融灵妖丹佩）即使处于 Lv.12 凡俗段也严格拒绝托底供货/收购。
        Assert.False(MarketBailoutRules.IsEligibleInstrument("equipment.changhu-pendant", string.Empty, 15, 2, Catalog, settings));
        Assert.False(MarketBailoutRules.IsEligibleInstrument("equipment.rongling-pendant", string.Empty, 15, 2, Catalog, settings));

        // 5. 高阶装备（Lv.30 筑基装）对凡俗新手严格拒绝，杜绝 1 级小号替大号倒卖。
        var highEquipId = Catalog.RawEquipments.Keys.First(id => CraftingRecipeRules.ResolveItemLevel(id, Catalog) >= 30);
        Assert.False(MarketBailoutRules.IsEligibleInstrument(highEquipId, string.Empty, 10, 3, Catalog, settings));
    }

    [Fact]
    public void MaterialQuoteNeverExceedsFiftyTimesVendorHardCapAndSettingsRejectUnknownOrMistypedKeys()
    {
        var settings = Catalog.MarketBailout;
        var playerA = Guid.Parse("22222222-2222-4222-8222-222222222222");
        var day = new DateOnly(2026, 12, 7);
        var commonMaterial = Catalog.Items.Values.First(item =>
            item.IsTradable && item.SellPrice >= 5 && item.Tier == 1
            && string.Equals(item.Category, "material", StringComparison.OrdinalIgnoreCase));

        var extremeRefQuote = MarketBailoutRules.CalculateQuote(
            commonMaterial.Id.Value, playerA, day, commonMaterial.SellPrice * 49.0, Catalog, settings);
        Assert.NotNull(extremeRefQuote);
        Assert.True(extremeRefQuote.SellMinPrice <= commonMaterial.SellPrice * 50.0);

        using var unknownKeyDoc = System.Text.Json.JsonDocument.Parse("""{"bailout":{"enable":false}}""");
        Assert.Throws<Domain.Common.DomainException>(() => MarketBailoutSettings.Parse(unknownKeyDoc.RootElement));

        using var wrongTypeDoc = System.Text.Json.JsonDocument.Parse("""{"bailout":{"enabled":"false"}}""");
        Assert.Throws<Domain.Common.DomainException>(() => MarketBailoutSettings.Parse(wrongTypeDoc.RootElement));
    }

    [Fact]
    public void QuoteEnforcesSafeScissorGapAndDeterministicDailyPricing()
    {
        var settings = Catalog.MarketBailout;
        var playerA = Guid.Parse("11111111-1111-4111-8111-111111111111");
        var day = new DateOnly(2026, 12, 6);

        var commonMaterial = Catalog.Items.Values.First(item =>
            item.IsTradable && item.SellPrice >= 5 && item.Tier == 1
            && string.Equals(item.Category, "material", StringComparison.OrdinalIgnoreCase));

        var quote1 = MarketBailoutRules.CalculateQuote(commonMaterial.Id.Value, playerA, day, null, Catalog, settings);
        var quote2 = MarketBailoutRules.CalculateQuote(commonMaterial.Id.Value, playerA, day, null, Catalog, settings);
        Assert.NotNull(quote1);
        Assert.Equal(quote1, quote2); // 同一玩家同一天完全确定，防撤单重挂 SL 刷价。

        // 安全剪刀差：收购最高价远低于化灵 3×，且供货最低价至少高出收购最高价 20%，扣完 2% 税绝无自循环套利。
        Assert.True(quote1.BuyMaxPrice >= quote1.VendorSellPrice);
        Assert.True(quote1.BuyMaxPrice <= quote1.VendorSellPrice * 2.0);
        Assert.True(quote1.SellMinPrice >= Math.Ceiling(quote1.BuyMaxPrice * 1.20));
        Assert.True(quote1.BuyMaxPrice * 0.98 < quote1.SellMinPrice);

        // 价格达标判定：买单价 >= SellMinPrice 达标；卖单价 <= BuyMaxPrice 达标。
        Assert.False(MarketBailoutRules.IsPriceAcceptable(MarketSide.Buy, quote1.SellMinPrice - 1, quote1));
        Assert.True(MarketBailoutRules.IsPriceAcceptable(MarketSide.Buy, quote1.SellMinPrice, quote1));
        Assert.True(MarketBailoutRules.IsPriceAcceptable(MarketSide.Sell, quote1.BuyMaxPrice, quote1));
        Assert.False(MarketBailoutRules.IsPriceAcceptable(MarketSide.Sell, quote1.BuyMaxPrice + 1, quote1));
    }

    [Fact]
    public void MaxFillQuantityEnforcesPerOrderPlayerGlobalAndPoolLimits()
    {
        var settings = Catalog.MarketBailout;
        var commonMaterial = Catalog.Items.Values.First(item =>
            item.IsTradable && item.SellPrice > 0 && item.Tier == 1
            && string.Equals(item.Category, "material", StringComparison.OrdinalIgnoreCase));

        // 挂 5000 个材料（单价 10）：受单笔材料上限 120 裁剪，绝不通吃。
        var qty = MarketBailoutRules.CalculateMaxFillQuantity(
            commonMaterial.Id.Value, MarketSide.Sell, 5000, 10,
            playerDailyUsedNotional: 0, playerDailyUsedEquipCount: 0,
            globalDailyNetOutflow: 0, currentVirtualPoolQty: 0, Catalog, settings);
        Assert.Equal(settings.MaxFillQtyMaterial, qty);

        // 虚拟中转仓已满（500）时收购返回 0，不再继续囤积垃圾。
        var blockedByPool = MarketBailoutRules.CalculateMaxFillQuantity(
            commonMaterial.Id.Value, MarketSide.Sell, 50, 10,
            playerDailyUsedNotional: 0, playerDailyUsedEquipCount: 0,
            globalDailyNetOutflow: 0, currentVirtualPoolQty: settings.VirtualPoolMaxPerItem, Catalog, settings);
        Assert.Equal(0, blockedByPool);

        // 全服净灵石流出触顶时暂停收购。
        var blockedByGlobal = MarketBailoutRules.CalculateMaxFillQuantity(
            commonMaterial.Id.Value, MarketSide.Sell, 50, 10,
            playerDailyUsedNotional: 0, playerDailyUsedEquipCount: 0,
            globalDailyNetOutflow: settings.GlobalDailyNetOutflowLimit, currentVirtualPoolQty: 0, Catalog, settings);
        Assert.Equal(0, blockedByGlobal);
    }
}
