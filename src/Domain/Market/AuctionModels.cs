using Domain.Common;

namespace Domain.Market;

/// <summary>拍卖行玩家拍品生命周期。</summary>
public enum AuctionLotStatus : byte
{
    Active = 0,
    Sold = 1,
    Failed = 2,
    Cancelled = 3,
}

/// <summary>商会每日一包，起拍价为单价乘整包数量。</summary>
public sealed record AuctionOfferDefinition(string Id, string ItemId, double UnitPrice, int Quantity, int SortOrder)
{
    public const string IdPrefix = "auction.offer.";
    public double StartingPrice => UnitPrice * Quantity;
}

/// <summary>商会商品只读目录。</summary>
public sealed class AuctionOfferCatalog
{
    private readonly AuctionOfferDefinition[] _ordered;

    public static AuctionOfferCatalog Empty { get; } = new([]);

    public AuctionOfferCatalog(IEnumerable<AuctionOfferDefinition> offers)
    {
        ArgumentNullException.ThrowIfNull(offers);
        _ordered = offers.OrderBy(x => x.SortOrder).ThenBy(x => x.Id, StringComparer.Ordinal).ToArray();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var offer in _ordered)
        {
            if (offer is null || string.IsNullOrWhiteSpace(offer.Id) || offer.Id.Length > 128 || !offer.Id.StartsWith(AuctionOfferDefinition.IdPrefix, StringComparison.Ordinal))
                throw new DomainException(DomainErrorCode.InvalidArgument, "商会商品 ID 无效。");
            if (string.IsNullOrWhiteSpace(offer.ItemId) || offer.Quantity < 1 || !AuctionRules.IsValidPrice(offer.StartingPrice) || !AuctionRules.IsValidPrice(offer.UnitPrice))
                throw new DomainException(DomainErrorCode.InvalidArgument, $"商会商品 {offer.Id} 的数量或价格无效。");
            if (!ids.Add(offer.Id))
                throw new DomainException(DomainErrorCode.Duplicate, $"商会商品 ID 重复：{offer.Id}。");
        }
    }

    public IReadOnlyList<AuctionOfferDefinition> All => _ordered;
    public int Count => _ordered.Length;
}

/// <summary>拍卖规则。</summary>
public static class AuctionRules
{
    public const double ListingFee = 1000d;
    public const double SellerFeeRate = 0.03d;
    public const int DefaultDurationHours = 12;
    public const int MinDurationHours = 1;
    public const int MaxDurationHours = 48;

    public static int NormalizeDurationHours(int durationHours)
        => durationHours is < MinDurationHours or > MaxDurationHours ? throw new DomainException(DomainErrorCode.InvalidArgument, "拍卖时长必须在 1 到 48 小时之间。") : durationHours;

    public static DateTimeOffset DailyStart(DateTimeOffset now)
        => new DateTimeOffset(now.UtcDateTime.AddHours(8).Date.AddHours(-8));

    // 保证相邻整数在服务端与浏览器中均可区分。
    public static bool IsValidPrice(double price) => price is >= 1 and <= 9_007_199_254_740_991d && double.IsInteger(price);

    // 与坊市 getMarketPriceIncrement 共用同一档距规则，按整包总价取首位和数量级。
    private static double BidStep(double price)
    {
        var magnitude = 1d;
        while (price >= magnitude * 10) magnitude *= 10;
        return Math.Max(1d, price < 3 * magnitude ? magnitude / 20
            : price < 5 * magnitude ? magnitude / 10 : magnitude / 5);
    }

    public static double NextBid(double currentPrice)
    {
        var target = currentPrice + BidStep(currentPrice);
        var step = BidStep(target);
        return Math.Ceiling(target / step) * step;
    }

    public static bool IsValidBid(double amount, double minimum, bool first)
        => IsValidPrice(amount) && amount >= minimum && ((first && amount == minimum) || amount % BidStep(amount) == 0);

    public static double SellerProceeds(double salePrice)
        => Math.Floor(salePrice * (1d - SellerFeeRate));
}
