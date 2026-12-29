using Domain.Market;
using Protocol;

namespace Server.Clean;

/// <summary>
/// 市场领域对象到协议 DTO 的映射器：标识转字符串、Side/Status 枚举转协议 snake_case 口径。
/// </summary>
public static class MarketDtoMapper
{
    /// <summary>公开列表和操作回执采用相同的当前角色视图，不返回其他玩家的卖家或竞买人标识。</summary>
    public static AuctionLotDto ToAuctionLot(AuctionLotRecord lot, Guid viewer) => new(
        lot.LotId, lot.AssetId, lot.Variant, lot.Quantity, lot.StartingPrice, lot.Status, lot.EndsAt,
        lot.HighestBidderId is null ? null : lot.CurrentPrice,
        lot.SellerPlayerId == viewer, lot.HighestBidderId == viewer);

    /// <summary>
    /// 把一笔领域订单投影为协议订单 DTO（可选附带云游散修传音议价）。
    /// </summary>
    /// <param name="order">市场订单。</param>
    /// <param name="npcOffer">关联的云游散修议价单；无则为 null。</param>
    public static MarketOrderDto ToOrder(MarketOrder order, MarketNpcOfferDto? npcOffer = null) => new(
        order.OrderId.Value.ToString("D"),
        order.OwnerId.Value.ToString("D"),
        order.Instrument.ItemId.Value,
        string.IsNullOrEmpty(order.Instrument.Variant) ? null : order.Instrument.Variant,
        order.Side == MarketSide.Buy ? "buy" : "sell",
        order.Price,
        order.OriginalQuantity,
        order.RemainingQuantity,
        order.Status switch
        {
            MarketOrderStatus.Active => "active",
            MarketOrderStatus.PartiallyFilled => "partially_filled",
            MarketOrderStatus.Filled => "filled",
            MarketOrderStatus.Cancelled => "cancelled",
            MarketOrderStatus.Expired => "expired",
            _ => "unknown"
        },
        order.Sequence,
        order.CreatedAt,
        order.ExpiresAt,
        npcOffer);

    /// <summary>保持单参委托签名兼容（供 Linq Select 直接引用）。</summary>
    public static MarketOrderDto ToOrder(MarketOrder order) => ToOrder(order, null);

    /// <summary>
    /// 把挂单结果中的新订单投影为协议 DTO。
    /// </summary>
    /// <param name="result">挂单结算结果。</param>
    public static MarketOrderDto ToPlacement(PlacementResult result) => ToOrder(result.IncomingOrder);
    /// <summary>
    /// 把撤单结果中的订单投影为协议 DTO。
    /// </summary>
    /// <param name="result">撤单结算结果。</param>
    public static MarketOrderDto ToCancellation(CancellationResult result) => ToOrder(result.Order);

    /// <summary>
    /// 把行情统计行投影为协议 DTO：基础变体空串归一为 null。
    /// </summary>
    /// <param name="stats">品种行情统计快照。</param>
    public static MarketItemStatsDto ToStats(MarketItemStatsSnapshot stats) => new(
        stats.AssetId,
        string.IsNullOrEmpty(stats.Variant) ? null : stats.Variant,
        stats.BestAskPrice,
        stats.AskQuantity,
        stats.BestBidPrice,
        stats.BidQuantity,
        stats.DayVolume,
        stats.WeekVolume,
        stats.ReferencePrice);
}
