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

/// <summary>商会商品重复周期。</summary>
public enum AuctionOfferPeriod : byte
{
    Once = 0,
    Daily = 1,
    Weekly = 2,
}

/// <summary>商会固定价格商品定义。</summary>
public sealed record AuctionOfferDefinition(
    string Id,
    string ItemId,
    double UnitPrice,
    int Stock,
    AuctionOfferPeriod Period = AuctionOfferPeriod.Once,
    DateTimeOffset? StartsAt = null,
    DateTimeOffset? EndsAt = null,
    int? PurchaseLimit = null,
    int SortOrder = 0)
{
    public const string IdPrefix = "auction.offer.";

    public bool IsActive(DateTimeOffset now)
        => (!StartsAt.HasValue || now >= StartsAt.Value)
            && (!EndsAt.HasValue || now < EndsAt.Value);

    public string WindowKey(DateTimeOffset now)
    {
        if (Period == AuctionOfferPeriod.Once) return "once";
        var utc = now.UtcDateTime;
        return Period == AuctionOfferPeriod.Daily
            ? utc.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture)
            : System.Globalization.ISOWeek.GetYear(utc).ToString("0000", System.Globalization.CultureInfo.InvariantCulture) + "-W" + System.Globalization.ISOWeek.GetWeekOfYear(utc).ToString("00", System.Globalization.CultureInfo.InvariantCulture);
    }
}

/// <summary>商会商品只读目录。</summary>
public sealed class AuctionOfferCatalog
{
    private readonly AuctionOfferDefinition[] _ordered;
    private readonly Dictionary<string, AuctionOfferDefinition> _byId;

    public static AuctionOfferCatalog Empty { get; } = new([]);

    public AuctionOfferCatalog(IEnumerable<AuctionOfferDefinition> offers)
    {
        ArgumentNullException.ThrowIfNull(offers);
        _ordered = offers.OrderBy(x => x.SortOrder).ThenBy(x => x.Id, StringComparer.Ordinal).ToArray();
        _byId = new Dictionary<string, AuctionOfferDefinition>(StringComparer.Ordinal);
        foreach (var offer in _ordered)
        {
            if (offer is null || string.IsNullOrWhiteSpace(offer.Id) || !offer.Id.StartsWith(AuctionOfferDefinition.IdPrefix, StringComparison.Ordinal))
                throw new DomainException(DomainErrorCode.InvalidArgument, "商会商品 ID 无效。");
            if (string.IsNullOrWhiteSpace(offer.ItemId) || offer.Stock < 1 || !double.IsFinite(offer.UnitPrice) || offer.UnitPrice <= 0 || offer.UnitPrice != Math.Floor(offer.UnitPrice))
                throw new DomainException(DomainErrorCode.InvalidArgument, $"商会商品 {offer.Id} 的库存或价格无效。");
            if (offer.PurchaseLimit is <= 0 || (offer.PurchaseLimit is { } limit && limit > offer.Stock))
                throw new DomainException(DomainErrorCode.InvalidArgument, $"商会商品 {offer.Id} 的购买限制无效。");
            if (offer.StartsAt is { } start && offer.EndsAt is { } end && end <= start)
                throw new DomainException(DomainErrorCode.InvalidArgument, $"商会商品 {offer.Id} 的有效时间无效。");
            if (!_byId.TryAdd(offer.Id, offer))
                throw new DomainException(DomainErrorCode.Duplicate, $"商会商品 ID 重复：{offer.Id}。");
        }
    }

    public IReadOnlyList<AuctionOfferDefinition> All => _ordered;
    public int Count => _ordered.Length;

    public bool TryGet(string? id, out AuctionOfferDefinition offer)
    {
        if (!string.IsNullOrWhiteSpace(id) && _byId.TryGetValue(id, out var found))
        {
            offer = found;
            return true;
        }
        offer = null!;
        return false;
    }
}

/// <summary>玩家拍卖规则。</summary>
public static class AuctionRules
{
    public const double ListingFee = 1000d;
    public const double SellerFeeRate = 0.03d;
    public const int DefaultDurationHours = 12;
    public const int MinDurationHours = 1;
    public const int MaxDurationHours = 48;
    public const double MinBidIncrement = 1d;

    public static int NormalizeDurationHours(int durationHours)
        => durationHours is < MinDurationHours or > MaxDurationHours ? throw new DomainException(DomainErrorCode.InvalidArgument, "拍卖时长必须在 1 到 48 小时之间。") : durationHours;

    public static double NextBid(double currentPrice)
        => checked(currentPrice + MinBidIncrement);

    public static double SellerProceeds(double salePrice)
        => Math.Floor(salePrice * (1d - SellerFeeRate));
}
