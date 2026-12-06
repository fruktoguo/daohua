using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Domain.GameData;
using Domain.Player;

namespace Domain.Market;

/// <summary>
/// 云游散修系统身份常量（独立保留 UUID，与 Ops 市场货架 SystemPlayerId 隔离）。
/// 凡涉及该身份的成交一律不污染坊市参考价与真实成交活跃度统计。
/// </summary>
public static class MarketBailoutIdentity
{
    /// <summary>云游散修保留账号 ID（is_bot = true，不可登录、不入榜、不入附近修士）。</summary>
    public static readonly Guid AccountId = new("f0000000-0000-4000-8000-000000000011");

    /// <summary>云游散修保留角色 ID（坊市买方/卖方主体）。</summary>
    public static readonly Guid PlayerId = new("f0000000-0000-4000-8000-000000000012");

    /// <summary>云游散修账号归一化登录名。</summary>
    public const string LoginNormalized = "wanderer-market@daohua.internal";

    /// <summary>云游散修统一展示道号。</summary>
    public const string DisplayName = "云游散修";

    /// <summary>判断玩家标识是否为云游散修身份。</summary>
    public static bool IsWanderer(Guid playerId) => playerId == PlayerId;
}

/// <summary>
/// 坊市云游散修托底与传音议价调参（config/game-data/market.json -> bailout）。
/// </summary>
public sealed record MarketBailoutSettings(
    bool Enabled = true,
    int MinMajorRealmGap = 2,
    int MainstreamRankIndex = 10,
    int MinPlayerLevel = 3,
    int BuyWaitMinutesMin = 30,
    int BuyWaitMinutesMax = 60,
    int SellWaitMinutesMin = 60,
    int SellWaitMinutesMax = 150,
    int RelistFastWaitSeconds = 20,
    int OfferTtlHours = 24,
    int SettleDelaySeconds = 5,
    double MaxBuyPriceRatio = 1.45,
    double MaxCraftBuyPriceRatio = 1.40,
    double MaxCraftRawCostMultiplier = 2.10,
    double MinSellPriceRatio = 2.00,
    double MinCraftRawCostMultiplier = 2.30,
    double ReferencePriceBuyDiscount = 0.90,
    double ReferencePriceSellPremium = 1.10,
    double PriceJitterRatio = 0.06,
    int ColdnessWindowHours = 24,
    int ColdnessMaxTradesEquipment = 2,
    int ColdnessMaxTradesOther = 5,
    double MaxFillQtyEquipment = 1,
    double MaxFillQtyMaterial = 120,
    double MaxFillQtyConsumable = 30,
    double MaxFillNotionalPerOrder = 3000,
    double PlayerDailySellNotionalLimit = 8000,
    double PlayerDailyBuyNotionalLimit = 12000,
    int PlayerDailyBuyEquipmentLimit = 3,
    double GlobalDailyNetOutflowLimit = 200000,
    double VirtualPoolMaxPerItem = 500,
    int ScanIntervalSeconds = 60)
{
    /// <summary>配表缺省时的默认配置。</summary>
    public static MarketBailoutSettings Default { get; } = new();

    /// <summary>market.json -> bailout 节允许出现的全部配置键白名单。</summary>
    public static readonly IReadOnlySet<string> AllowedKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        "enabled", "minMajorRealmGap", "mainstreamRankIndex", "minPlayerLevel",
        "buyWaitMinutesMin", "buyWaitMinutesMax", "sellWaitMinutesMin", "sellWaitMinutesMax",
        "relistFastWaitSeconds", "offerTtlHours", "settleDelaySeconds",
        "maxBuyPriceRatio", "maxCraftBuyPriceRatio", "maxCraftRawCostMultiplier",
        "minSellPriceRatio", "minCraftRawCostMultiplier",
        "referencePriceBuyDiscount", "referencePriceSellPremium", "priceJitterRatio",
        "coldnessWindowHours", "coldnessMaxTradesEquipment", "coldnessMaxTradesOther",
        "maxFillQtyEquipment", "maxFillQtyMaterial", "maxFillQtyConsumable",
        "maxFillNotionalPerOrder", "playerDailySellNotionalLimit", "playerDailyBuyNotionalLimit",
        "playerDailyBuyEquipmentLimit", "globalDailyNetOutflowLimit", "virtualPoolMaxPerItem",
        "scanIntervalSeconds"
    };

    /// <summary>从 market.json 根节点解析 bailout 节；缺失时返回默认配置。</summary>
    public static MarketBailoutSettings Parse(JsonElement root)
    {
        if (!root.TryGetProperty("bailout", out var block) || block.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
            return Default;
        if (block.ValueKind != JsonValueKind.Object)
            throw new DomainException(DomainErrorCode.InvalidArgument, "坊市云游散修托底配置（market.json -> bailout）必须为 JSON 对象。");

        foreach (var prop in block.EnumerateObject())
        {
            if (!AllowedKeys.Contains(prop.Name))
                throw new DomainException(DomainErrorCode.InvalidArgument, $"坊市云游散修托底配置存在未知属性：{prop.Name}。");
        }

        var settings = new MarketBailoutSettings(
            Enabled: ReadStrictBool(block, "enabled", true),
            MinMajorRealmGap: ReadStrictInt(block, "minMajorRealmGap", 2),
            MainstreamRankIndex: ReadStrictInt(block, "mainstreamRankIndex", 10),
            MinPlayerLevel: ReadStrictInt(block, "minPlayerLevel", 3),
            BuyWaitMinutesMin: ReadStrictInt(block, "buyWaitMinutesMin", 30),
            BuyWaitMinutesMax: ReadStrictInt(block, "buyWaitMinutesMax", 60),
            SellWaitMinutesMin: ReadStrictInt(block, "sellWaitMinutesMin", 60),
            SellWaitMinutesMax: ReadStrictInt(block, "sellWaitMinutesMax", 150),
            RelistFastWaitSeconds: ReadStrictInt(block, "relistFastWaitSeconds", 20),
            OfferTtlHours: ReadStrictInt(block, "offerTtlHours", 24),
            SettleDelaySeconds: ReadStrictInt(block, "settleDelaySeconds", 5),
            MaxBuyPriceRatio: ReadStrictNumber(block, "maxBuyPriceRatio", 1.45),
            MaxCraftBuyPriceRatio: ReadStrictNumber(block, "maxCraftBuyPriceRatio", 1.40),
            MaxCraftRawCostMultiplier: ReadStrictNumber(block, "maxCraftRawCostMultiplier", 2.10),
            MinSellPriceRatio: ReadStrictNumber(block, "minSellPriceRatio", 2.00),
            MinCraftRawCostMultiplier: ReadStrictNumber(block, "minCraftRawCostMultiplier", 2.30),
            ReferencePriceBuyDiscount: ReadStrictNumber(block, "referencePriceBuyDiscount", 0.90),
            ReferencePriceSellPremium: ReadStrictNumber(block, "referencePriceSellPremium", 1.10),
            PriceJitterRatio: ReadStrictNumber(block, "priceJitterRatio", 0.06),
            ColdnessWindowHours: ReadStrictInt(block, "coldnessWindowHours", 24),
            ColdnessMaxTradesEquipment: ReadStrictInt(block, "coldnessMaxTradesEquipment", 2),
            ColdnessMaxTradesOther: ReadStrictInt(block, "coldnessMaxTradesOther", 5),
            MaxFillQtyEquipment: ReadStrictNumber(block, "maxFillQtyEquipment", 1),
            MaxFillQtyMaterial: ReadStrictNumber(block, "maxFillQtyMaterial", 120),
            MaxFillQtyConsumable: ReadStrictNumber(block, "maxFillQtyConsumable", 30),
            MaxFillNotionalPerOrder: ReadStrictNumber(block, "maxFillNotionalPerOrder", 3000),
            PlayerDailySellNotionalLimit: ReadStrictNumber(block, "playerDailySellNotionalLimit", 8000),
            PlayerDailyBuyNotionalLimit: ReadStrictNumber(block, "playerDailyBuyNotionalLimit", 12000),
            PlayerDailyBuyEquipmentLimit: ReadStrictInt(block, "playerDailyBuyEquipmentLimit", 3),
            GlobalDailyNetOutflowLimit: ReadStrictNumber(block, "globalDailyNetOutflowLimit", 200000),
            VirtualPoolMaxPerItem: ReadStrictNumber(block, "virtualPoolMaxPerItem", 500),
            ScanIntervalSeconds: ReadStrictInt(block, "scanIntervalSeconds", 60));

        if (settings.MinMajorRealmGap < 1 || settings.MinMajorRealmGap > 10
            || settings.MainstreamRankIndex < 1
            || settings.MinPlayerLevel < 1
            || settings.BuyWaitMinutesMin < 0 || settings.BuyWaitMinutesMax < settings.BuyWaitMinutesMin
            || settings.SellWaitMinutesMin < 0 || settings.SellWaitMinutesMax < settings.SellWaitMinutesMin
            || settings.RelistFastWaitSeconds < 1
            || settings.OfferTtlHours < 1
            || settings.SettleDelaySeconds < 1 || settings.SettleDelaySeconds > 60
            || !double.IsFinite(settings.MaxBuyPriceRatio) || settings.MaxBuyPriceRatio <= 1.0 || settings.MaxBuyPriceRatio >= 2.8
            || !double.IsFinite(settings.MaxCraftBuyPriceRatio) || settings.MaxCraftBuyPriceRatio <= 1.0 || settings.MaxCraftBuyPriceRatio >= 2.8
            || !double.IsFinite(settings.MaxCraftRawCostMultiplier) || settings.MaxCraftRawCostMultiplier <= 1.0
            || !double.IsFinite(settings.MinSellPriceRatio) || settings.MinSellPriceRatio <= settings.MaxBuyPriceRatio
            || !double.IsFinite(settings.MinCraftRawCostMultiplier) || settings.MinCraftRawCostMultiplier <= 1.0
            || !double.IsFinite(settings.ReferencePriceBuyDiscount) || settings.ReferencePriceBuyDiscount is <= 0.3 or >= 1.0
            || !double.IsFinite(settings.ReferencePriceSellPremium) || settings.ReferencePriceSellPremium < 1.0
            || !double.IsFinite(settings.PriceJitterRatio) || settings.PriceJitterRatio is < 0 or > 0.25
            || settings.ColdnessWindowHours < 1
            || settings.ColdnessMaxTradesEquipment < 1 || settings.ColdnessMaxTradesOther < 1
            || !double.IsFinite(settings.MaxFillQtyEquipment) || settings.MaxFillQtyEquipment < 1
            || !double.IsFinite(settings.MaxFillQtyMaterial) || settings.MaxFillQtyMaterial < 1
            || !double.IsFinite(settings.MaxFillQtyConsumable) || settings.MaxFillQtyConsumable < 1
            || !double.IsFinite(settings.MaxFillNotionalPerOrder) || settings.MaxFillNotionalPerOrder <= 0
            || !double.IsFinite(settings.PlayerDailySellNotionalLimit) || settings.PlayerDailySellNotionalLimit <= 0
            || !double.IsFinite(settings.PlayerDailyBuyNotionalLimit) || settings.PlayerDailyBuyNotionalLimit <= 0
            || settings.PlayerDailyBuyEquipmentLimit < 1
            || !double.IsFinite(settings.GlobalDailyNetOutflowLimit) || settings.GlobalDailyNetOutflowLimit <= 0
            || !double.IsFinite(settings.VirtualPoolMaxPerItem) || settings.VirtualPoolMaxPerItem < 0
            || settings.ScanIntervalSeconds < 5)
        {
            throw new DomainException(DomainErrorCode.InvalidArgument, "坊市云游散修托底配置（market.json -> bailout）无效。");
        }

        return settings;
    }

    internal static int ReadInt(JsonElement element, string propertyName, int fallback) =>
        element.TryGetProperty(propertyName, out var prop) && prop.ValueKind == JsonValueKind.Number && prop.TryGetInt32(out var value)
            ? value
            : fallback;

    private static int ReadStrictInt(JsonElement element, string propertyName, int fallback)
    {
        if (!element.TryGetProperty(propertyName, out var prop) || prop.ValueKind == JsonValueKind.Undefined)
            return fallback;
        if (prop.ValueKind == JsonValueKind.Number && prop.TryGetInt32(out var value))
            return value;
        throw new DomainException(DomainErrorCode.InvalidArgument, $"坊市云游散修托底配置 {propertyName} 必须为 32 位整数。");
    }

    private static bool ReadStrictBool(JsonElement element, string propertyName, bool fallback)
    {
        if (!element.TryGetProperty(propertyName, out var prop) || prop.ValueKind == JsonValueKind.Undefined)
            return fallback;
        if (prop.ValueKind is JsonValueKind.True or JsonValueKind.False)
            return prop.GetBoolean();
        throw new DomainException(DomainErrorCode.InvalidArgument, $"坊市云游散修托底配置 {propertyName} 必须为布尔值。");
    }

    private static double ReadStrictNumber(JsonElement element, string propertyName, double fallback)
    {
        if (!element.TryGetProperty(propertyName, out var prop) || prop.ValueKind == JsonValueKind.Undefined)
            return fallback;
        if (prop.ValueKind == JsonValueKind.Number && prop.TryGetDouble(out var value) && double.IsFinite(value))
            return value;
        throw new DomainException(DomainErrorCode.InvalidArgument, $"坊市云游散修托底配置 {propertyName} 必须为有限数值。");
    }
}

/// <summary>
/// 云游散修对单一新手在当日单一标的上的确定性报价区间。
/// </summary>
/// <param name="VendorSellPrice">系统商店基础回收底价。</param>
/// <param name="RawMaterialCost">制造/锻造配方原材料回收总价；无配方为 null。</param>
/// <param name="BuyMaxPrice">系统收购玩家卖单的最高出价（向下取整，整数灵石）。</param>
/// <param name="SellMinPrice">系统向玩家买单供货的最低要价（向上取整，整数灵石，严格高于 BuyMaxPrice）。</param>
public sealed record MarketBailoutQuote(
    double VendorSellPrice,
    double? RawMaterialCost,
    double BuyMaxPrice,
    double SellMinPrice);

/// <summary>
/// 坊市云游散修托底与传音议价纯领域规则引擎（零 IO、完全确定性）。
/// </summary>
public static class MarketBailoutRules
{
    private const int MaxRecipeDepth = 4;

    /// <summary>
    /// 将角色小境界等级（Lv.1~127）映射为大境界索引：
    /// 0=凡俗(Lv1~18)、1=练气(Lv19~30)、2=筑基(Lv31~42)、3=金丹(Lv43~54)…10=飞升(Lv127)。
    /// </summary>
    public static int MajorRealmIndexOf(int level)
    {
        if (level <= 18) return 0;
        if (level >= 127) return 10;
        return Math.Min(9, 1 + (level - 19) / 12);
    }

    /// <summary>大境界索引对应的中文名号（用于运维观测与日志）。</summary>
    public static string MajorRealmNameOf(int majorRealmIndex) => majorRealmIndex switch
    {
        <= 0 => "凡俗",
        1 => "练气",
        2 => "筑基",
        3 => "金丹",
        4 => "元婴",
        5 => "化神",
        6 => "炼虚",
        7 => "合体",
        8 => "大乘",
        9 => "渡劫",
        _ => "飞升"
    };

    /// <summary>大境界对应的内容最高等阶上限（0=凡俗→T1，1=练气→T2，2=筑基→T3…）。</summary>
    public static int MaxItemTierForMajorRealm(int majorRealmIndex) => Math.Clamp(majorRealmIndex + 1, 1, 12);

    /// <summary>
    /// 从降序排列的活跃非机器人玩家等级列表中计算全服主流大境界。
    /// 列表为空时返回 0（凡俗），避免冷启动误触发。
    /// </summary>
    public static int ResolveMainstreamMajorRealm(IReadOnlyList<int> activeLevelsDescending, MarketBailoutSettings settings)
    {
        if (activeLevelsDescending.Count == 0) return 0;
        // 活跃人数充足时取第 mainstreamRankIndex 名；人数偏少时取 min(3, count) 避免单人测试号带偏。
        var targetRank = activeLevelsDescending.Count >= settings.MainstreamRankIndex
            ? settings.MainstreamRankIndex
            : Math.Min(3, activeLevelsDescending.Count);
        var anchorLevel = activeLevelsDescending[Math.Clamp(targetRank - 1, 0, activeLevelsDescending.Count - 1)];
        return MajorRealmIndexOf(anchorLevel);
    }

    /// <summary>判定角色是否属于当前受云游散修扶助的落后新手。</summary>
    public static bool IsEligibleNovice(int playerLevel, int mainstreamMajorRealm, MarketBailoutSettings settings)
    {
        if (!settings.Enabled) return false;
        if (playerLevel < settings.MinPlayerLevel) return false;
        var playerMajorRealm = MajorRealmIndexOf(playerLevel);
        return playerMajorRealm <= mainstreamMajorRealm - settings.MinMajorRealmGap;
    }

    /// <summary>
    /// 判定挂单标的是否允许进入云游散修托底范围：
    /// 仅限 +0 白板、可交易、非货币、非特殊、非功法全本、非稀有（tier &lt;= 1），
    /// 且标的等阶不超过新手自身大境界且严格低于主流大境界等阶。
    /// </summary>
    public static bool IsEligibleInstrument(
        string assetId,
        string? variant,
        int playerLevel,
        int mainstreamMajorRealm,
        GameDataCatalog gameData,
        MarketBailoutSettings settings)
    {
        if (!settings.Enabled || string.IsNullOrWhiteSpace(assetId)) return false;
        // 严格仅限基础变体（+0 白板），禁止干预任何强化装备盘口。
        if (!string.IsNullOrEmpty(variant)) return false;
        if (string.Equals(assetId, "currency.spirit-stone", StringComparison.Ordinal)) return false;

        var isEquipment = gameData.RawEquipments.ContainsKey(assetId);
        if (!isEquipment)
        {
            if (!gameData.Items.TryGetValue(new ItemId(assetId), out var item)) return false;
            if (!item.IsTradable) return false;
            if (string.Equals(item.Category, "currency", StringComparison.OrdinalIgnoreCase)
                || string.Equals(item.Category, "special", StringComparison.OrdinalIgnoreCase))
                return false;
            // 功法全本秘籍永不托底；稀有材料/稀有道具（tier >= 2）永不托底。
            if (assetId.StartsWith("item.tome.", StringComparison.Ordinal)
                || string.Equals(item.SubCategory, "manualTome", StringComparison.OrdinalIgnoreCase))
                return false;
            if (item.Tier >= 2) return false;
        }
        else
        {
            // 装备品质与来源校验：仅允许凡品/黄品/玄品基础过渡装，排除地品及以上（quality/tier >= 4）、
            // 带专属护符/特殊词条机制的首领/追忆特装，以及配方投入含稀有材料（tier >= 2）的稀有装备。
            if (gameData.RawEquipments.TryGetValue(assetId, out var rawEq))
            {
                var eqTier = MarketBailoutSettings.ReadInt(rawEq, "tier", 1);
                var eqQuality = MarketBailoutSettings.ReadInt(rawEq, "quality", MarketBailoutSettings.ReadInt(rawEq, "rarity", 1));
                if (eqQuality >= 4 || eqTier >= 4) return false;
                if (HasNonEmptyMarker(rawEq, "enhanceProtectionItems") || HasNonEmptyMarker(rawEq, "specialMechanics"))
                    return false;
            }
            if (HasRareRecipeInput(gameData, assetId, 0))
                return false;
        }

        var vendorPrice = SecretArtRules.ResolveRecycleUnitPrice(gameData, assetId, 0);
        if (!double.IsFinite(vendorPrice) || vendorPrice <= 0) return false;

        // 等阶隔离锁：按物品显式等级归算等阶，不得超过新手所处大境界，且必须低于主流大境界。
        var itemLevel = CraftingRecipeRules.ResolveItemLevel(assetId, gameData);
        var itemTier = ResolveTierForLevel(itemLevel, gameData);
        var playerMajorRealm = MajorRealmIndexOf(playerLevel);
        var playerMaxTier = MaxItemTierForMajorRealm(playerMajorRealm);
        var mainstreamTier = MaxItemTierForMajorRealm(mainstreamMajorRealm);
        return itemTier <= playerMaxTier && itemTier < mainstreamTier;
    }

    /// <summary>计算标的冷清度允许的最大 24h 真实成交笔数阈值（低于此值才视为冷清）。</summary>
    public static int ColdnessTradeThreshold(string assetId, GameDataCatalog gameData, MarketBailoutSettings settings)
    {
        return gameData.RawEquipments.ContainsKey(assetId)
            ? settings.ColdnessMaxTradesEquipment
            : settings.ColdnessMaxTradesOther;
    }

    /// <summary>
    /// 计算云游散修对指定新手当日指定标的的确定性报价（收购最高价 &amp; 供货最低价）。
    /// 同一玩家同一自然日内同一标的恒得同一报价，杜绝撤单重挂 SL 刷价；
    /// 且强制维持 SellMinPrice &gt;= ceil(BuyMaxPrice * 1.20) 安全剪刀差，彻底封死自循环套利。
    /// </summary>
    public static MarketBailoutQuote? CalculateQuote(
        string assetId,
        Guid playerId,
        DateOnly utcDay,
        double? realReferencePrice,
        GameDataCatalog gameData,
        MarketBailoutSettings settings)
    {
        var vendorPrice = ReferencePriceRules.CalculateMinimumOrderPrice(assetId, string.Empty, gameData);
        if (!double.IsFinite(vendorPrice) || vendorPrice <= 0) return null;

        var rawMaterialCost = ComputeRecipeRawMaterialCost(gameData, assetId, 0);
        var jitter = DeterministicSignedRatio(
            $"daohua:bailout-quote:v1:{playerId:D}|{assetId}|{utcDay:yyyy-MM-dd}",
            settings.PriceJitterRatio);

        // 1. 收购最高价（吃新手卖单）：卡在卖店 (1x) 与化灵 (3x) 之间。
        double buyCeiling;
        if (rawMaterialCost is > 0)
        {
            var byProduct = vendorPrice * settings.MaxCraftBuyPriceRatio * (1.0 + jitter);
            var byRaw = rawMaterialCost.Value * settings.MaxCraftRawCostMultiplier;
            buyCeiling = Math.Min(byProduct, byRaw);
        }
        else
        {
            buyCeiling = vendorPrice * settings.MaxBuyPriceRatio * (1.0 + jitter);
        }

        if (realReferencePrice is { } refPrice && double.IsFinite(refPrice) && refPrice > 0)
        {
            buyCeiling = Math.Min(buyCeiling, refPrice * settings.ReferencePriceBuyDiscount);
        }

        var buyFloor = Math.Max(vendorPrice, Math.Ceiling(vendorPrice * 1.05));
        // 无论参考价多低，收购价不得低于回收底价，且不超过化灵收益的 65%（确保化灵仍有存在意义）。
        var buyMaxPrice = Math.Max(buyFloor, Math.Floor(buyCeiling));
        buyMaxPrice = Math.Min(buyMaxPrice, Math.Floor(vendorPrice * 2.0));
        if (buyMaxPrice < vendorPrice) buyMaxPrice = Math.Ceiling(vendorPrice);

        // 2. 供货最低价（吃新手买单）：兼顾原料成本、真实参考价溢价与安全剪刀差。
        var sellBase = rawMaterialCost is > 0
            ? Math.Max(vendorPrice * settings.MinSellPriceRatio, rawMaterialCost.Value * settings.MinCraftRawCostMultiplier)
            : vendorPrice * settings.MinSellPriceRatio;
        var sellCandidate = sellBase * (1.0 + jitter);
        if (realReferencePrice is { } refPriceSell && double.IsFinite(refPriceSell) && refPriceSell > 0)
        {
            sellCandidate = Math.Max(sellCandidate, refPriceSell * settings.ReferencePriceSellPremium);
        }

        // 材料品类必须严格遵守 MarketRuntime 的 50 × SellPrice 挂单单价硬上限，防止传音报价在交割时触发超上限异常。
        double? materialHardCap = null;
        if (gameData.Items.TryGetValue(new ItemId(assetId), out var itemConfig)
            && string.Equals(itemConfig.Category, "material", StringComparison.OrdinalIgnoreCase))
        {
            var basePrice = itemConfig.SellPrice > 0 ? itemConfig.SellPrice : 1.0;
            materialHardCap = Math.Floor(basePrice * 50.0);
            if (buyMaxPrice >= materialHardCap.Value)
                buyMaxPrice = Math.Max(vendorPrice, Math.Floor(materialHardCap.Value / 1.25));
            sellCandidate = Math.Min(sellCandidate, materialHardCap.Value);
        }

        var scissorFloor = Math.Ceiling(buyMaxPrice * 1.20);
        var sellMinPrice = Math.Max(Math.Ceiling(sellCandidate), scissorFloor);
        if (sellMinPrice <= buyMaxPrice) sellMinPrice = buyMaxPrice + Math.Max(1.0, Math.Ceiling(buyMaxPrice * 0.20));
        if (materialHardCap is { } cap && sellMinPrice > cap)
            return null;

        return new MarketBailoutQuote(vendorPrice, rawMaterialCost, buyMaxPrice, sellMinPrice);
    }

    /// <summary>判断订单挂单价是否落在云游散修可直接吃单的合理区间内。</summary>
    public static bool IsPriceAcceptable(MarketSide side, double orderPrice, MarketBailoutQuote quote) => side switch
    {
        // 玩家买单（求购）：玩家出价 >= 云游散修最低卖价，直接供货成交。
        MarketSide.Buy => orderPrice >= quote.SellMinPrice,
        // 玩家卖单（挂售）：玩家要价 <= 云游散修最高收价，直接收购成交。
        MarketSide.Sell => orderPrice <= quote.BuyMaxPrice,
        _ => false
    };

    /// <summary>计算挂单需要经历的陈化等待秒数（按 OrderId 确定性抖动；命中近期议价重挂走快速通道）。</summary>
    public static int CalculateWaitSeconds(Guid orderId, MarketSide side, bool hasRecentMatchingOffer, MarketBailoutSettings settings)
    {
        if (hasRecentMatchingOffer)
            return settings.RelistFastWaitSeconds;

        var minSec = (side == MarketSide.Buy ? settings.BuyWaitMinutesMin : settings.SellWaitMinutesMin) * 60;
        var maxSec = (side == MarketSide.Buy ? settings.BuyWaitMinutesMax : settings.SellWaitMinutesMax) * 60;
        if (maxSec <= minSec) return minSec;
        var unit = DeterministicUnitDouble($"daohua:bailout-wait:v1:{orderId:D}");
        return minSec + (int)Math.Floor(unit * (maxSec - minSec + 1));
    }

    /// <summary>
    /// 计算本次允许云游散修吃单的最大整数数量（综合单笔品类上限、单笔金额上限、单人日限额、
    /// 全服日净灵石流出上限与虚拟中转仓容量上限）。返回 0 表示额度已耗尽、本次不介入。
    /// </summary>
    public static double CalculateMaxFillQuantity(
        string assetId,
        MarketSide side,
        double remainingOrderQuantity,
        double executionPrice,
        double playerDailyUsedNotional,
        int playerDailyUsedEquipCount,
        double globalDailyNetOutflow,
        double currentVirtualPoolQty,
        GameDataCatalog gameData,
        MarketBailoutSettings settings)
    {
        if (!double.IsFinite(remainingOrderQuantity) || remainingOrderQuantity < 1
            || !double.IsFinite(executionPrice) || executionPrice <= 0)
            return 0;

        var isEquipment = gameData.RawEquipments.ContainsKey(assetId);
        var category = ReferencePriceRules.ResolveCategory(assetId, string.Empty, gameData);
        var perOrderQtyCap = category switch
        {
            ReferencePriceRules.CategoryEquipment => settings.MaxFillQtyEquipment,
            ReferencePriceRules.CategoryConsumable => settings.MaxFillQtyConsumable,
            _ => settings.MaxFillQtyMaterial
        };

        var limit = Math.Min(Math.Floor(remainingOrderQuantity), Math.Floor(perOrderQtyCap));

        // 单笔金额上限（装备至少允许 1 件，避免略高于 MaxFillNotionalPerOrder 的过渡装备永不成交）。
        var byPerOrderNotional = Math.Floor(settings.MaxFillNotionalPerOrder / executionPrice);
        if (isEquipment && byPerOrderNotional < 1 && executionPrice <= settings.PlayerDailyBuyNotionalLimit)
            byPerOrderNotional = 1;
        limit = Math.Min(limit, byPerOrderNotional);

        if (side == MarketSide.Buy)
        {
            // 玩家买单（系统供货）：检查单人日供货金额上限与装备件数上限。
            var remainPlayerBuy = Math.Max(0, settings.PlayerDailyBuyNotionalLimit - playerDailyUsedNotional);
            limit = Math.Min(limit, Math.Floor(remainPlayerBuy / executionPrice));
            if (isEquipment)
            {
                var remainEquip = Math.Max(0, settings.PlayerDailyBuyEquipmentLimit - playerDailyUsedEquipCount);
                limit = Math.Min(limit, remainEquip);
            }
        }
        else
        {
            // 玩家卖单（系统收购）：检查单人日收购金额上限、全服日净灵石流出熔断与虚拟中转仓满仓上限。
            var remainPlayerSell = Math.Max(0, settings.PlayerDailySellNotionalLimit - playerDailyUsedNotional);
            limit = Math.Min(limit, Math.Floor(remainPlayerSell / executionPrice));

            var remainGlobalOutflow = Math.Max(0, settings.GlobalDailyNetOutflowLimit - globalDailyNetOutflow);
            limit = Math.Min(limit, Math.Floor(remainGlobalOutflow / executionPrice));

            if (settings.VirtualPoolMaxPerItem > 0)
            {
                var remainPool = Math.Max(0, Math.Floor(settings.VirtualPoolMaxPerItem - currentVirtualPoolQty));
                limit = Math.Min(limit, remainPool);
            }
        }

        return Math.Max(0, Math.Floor(limit));
    }

    /// <summary>生成统一署名「云游散修」的传音议价话术（按买/卖方向与是否部分吃单区分）。</summary>
    public static string BuildOfferMessage(
        MarketSide side,
        string itemName,
        double originalPrice,
        double quotedPrice,
        double originalRemainingQuantity,
        double maxQuantity)
    {
        var origPriceText = Math.Round(originalPrice).ToString("0", CultureInfo.InvariantCulture);
        var quotedPriceText = Math.Round(quotedPrice).ToString("0", CultureInfo.InvariantCulture);
        var qtyText = Math.Round(maxQuantity).ToString("0", CultureInfo.InvariantCulture);
        var partial = maxQuantity < originalRemainingQuantity;

        if (side == MarketSide.Buy)
        {
            return partial
                ? $"道友，这【{itemName}】出价 {origPriceText} 灵石实在偏低，最低需 {quotedPriceText} 灵石我才肯割爱，手头余货不多，最多出你 {qtyText} 件。"
                : $"道友，这【{itemName}】出价 {origPriceText} 灵石实在偏低，最低需 {quotedPriceText} 灵石我才肯让给你，若肯加价我这就备货交割。";
        }

        return partial
            ? $"道友，这批【{itemName}】标价 {origPriceText} 灵石坊市实在走不动，最高给你 {quotedPriceText} 灵石；我囊中有限，先收你 {qtyText} 件可好？"
            : $"道友，这【{itemName}】标价 {origPriceText} 灵石坊市实在走不动，最高给你 {quotedPriceText} 灵石，若肯让价我这就点验灵石收下。";
    }

    private static int ResolveTierForLevel(int level, GameDataCatalog gameData)
    {
        if (gameData.BaseAttributes is not null)
            return gameData.BaseAttributes.TierAt(level);
        if (gameData.ExpectedAttributes is not null)
            return gameData.ExpectedAttributes.TierAt(level);
        // 兜底对齐 1/18/30/42/.../126/127 等阶边界。
        if (level < 18) return 1;
        if (level >= 127) return 12;
        return Math.Clamp(2 + (level - 18) / 12, 1, 12);
    }

    /// <summary>递归展开制造/锻造配方并汇总原材料回收总价；无配方时返回 null。</summary>
    public static double? ComputeRecipeRawMaterialCost(GameDataCatalog gameData, string assetId, int depth)
    {
        if (depth > MaxRecipeDepth) return null;
        var recipe = gameData.Actions.All.FirstOrDefault(action =>
            action.Kind == ActionKind.Alchemy
            && action.Inputs.Count > 0
            && action.Yields.Any(yield =>
                yield.Kind == ActionYieldKind.Item
                && yield.Item is { } product
                && string.Equals(product.Value, assetId, StringComparison.Ordinal)));
        if (recipe is null) return null;

        var outputAmount = recipe.Yields
            .Where(yield => yield.Kind == ActionYieldKind.Item && yield.Item is { } product
                && string.Equals(product.Value, assetId, StringComparison.Ordinal))
            .Sum(yield => yield.Amount);
        if (!double.IsFinite(outputAmount) || outputAmount <= 0) return null;

        double totalCost = 0;
        foreach (var (inputId, inputAmount) in recipe.Inputs)
        {
            if (string.Equals(inputId.Value, assetId, StringComparison.Ordinal)) return null;
            var perOutput = inputAmount / outputAmount;
            double unitCost;
            if (inputId.Value.StartsWith("equipment.", StringComparison.Ordinal))
            {
                unitCost = ComputeRecipeRawMaterialCost(gameData, inputId.Value, depth + 1)
                    ?? SecretArtRules.ResolveRecycleUnitPrice(gameData, inputId.Value, 0);
            }
            else
            {
                unitCost = SecretArtRules.ResolveRecycleUnitPrice(gameData, inputId.Value, 0);
            }
            if (!double.IsFinite(unitCost) || unitCost <= 0) return null;
            totalCost += unitCost * perOutput;
        }
        return totalCost > 0 ? totalCost : null;
    }

    private static bool HasNonEmptyMarker(JsonElement element, string propertyName)
    {
        if (!element.TryGetProperty(propertyName, out var prop)) return false;
        return prop.ValueKind switch
        {
            JsonValueKind.Array => prop.GetArrayLength() > 0,
            JsonValueKind.Object => prop.EnumerateObject().Any(),
            _ => false
        };
    }

    private static bool HasRareRecipeInput(GameDataCatalog gameData, string equipmentId, int depth)
    {
        if (depth > MaxRecipeDepth) return false;
        var recipe = gameData.Actions.All.FirstOrDefault(action =>
            action.Kind == ActionKind.Alchemy
            && action.Inputs.Count > 0
            && action.Yields.Any(yield =>
                yield.Kind == ActionYieldKind.Item
                && yield.Item is { } product
                && string.Equals(product.Value, equipmentId, StringComparison.Ordinal)));
        if (recipe is null) return false;

        foreach (var (inputId, _) in recipe.Inputs)
        {
            if (string.Equals(inputId.Value, equipmentId, StringComparison.Ordinal))
                continue;
            if (inputId.Value.StartsWith("equipment.", StringComparison.Ordinal))
            {
                if (gameData.RawEquipments.TryGetValue(inputId.Value, out var nestedEq))
                {
                    var eqQuality = MarketBailoutSettings.ReadInt(nestedEq, "quality", MarketBailoutSettings.ReadInt(nestedEq, "rarity", 1));
                    if (eqQuality >= 4 || HasNonEmptyMarker(nestedEq, "enhanceProtectionItems") || HasNonEmptyMarker(nestedEq, "specialMechanics"))
                        return true;
                }
                if (HasRareRecipeInput(gameData, inputId.Value, depth + 1))
                    return true;
            }
            else if (gameData.Items.TryGetValue(inputId, out var mat) && mat.Tier >= 2)
            {
                return true;
            }
        }
        return false;
    }

    private static double DeterministicUnitDouble(string seedText)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(seedText));
        var value = BitConverter.ToUInt64(hash, 0);
        return value / (double)ulong.MaxValue;
    }

    private static double DeterministicSignedRatio(string seedText, double maxAmplitude)
    {
        if (maxAmplitude <= 0) return 0;
        return (DeterministicUnitDouble(seedText) * 2.0 - 1.0) * maxAmplitude;
    }
}
