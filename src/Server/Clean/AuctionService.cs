using System.Text.Json;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Npgsql;

namespace Server.Clean;

public sealed record AuctionLotRecord(
    Guid LotId,
    Guid SellerPlayerId,
    string AssetId,
    string Variant,
    double Quantity,
    double StartingPrice,
    double CurrentPrice,
    Guid? HighestBidderId,
    string Status,
    DateTimeOffset StartsAt,
    DateTimeOffset EndsAt,
    DateTimeOffset CreatedAt);

public sealed class AuctionRepository(NpgsqlDataSource dataSource)
{
    public async ValueTask<IReadOnlyList<AuctionLotRecord>> LoadLotsAsync(Guid? sellerId, bool activeOnly, CancellationToken ct)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = new NpgsqlCommand($"""
            SELECT lot_id, seller_player_id, asset_id, variant, quantity, starting_price, current_price,
                   highest_bidder_id, status, starts_at, ends_at, created_at
            FROM market.auction_lots
            WHERE ({(sellerId.HasValue ? "seller_player_id = $1" : "TRUE")})
              AND ({(activeOnly ? "status = 'active'" : "TRUE")})
            ORDER BY ends_at ASC, created_at DESC
            LIMIT 200
            """, connection);
        if (sellerId.HasValue) command.Parameters.AddWithValue(sellerId.Value);
        await using var reader = await command.ExecuteReaderAsync(ct);
        var rows = new List<AuctionLotRecord>();
        while (await reader.ReadAsync(ct))
            rows.Add(new AuctionLotRecord(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3), reader.GetDouble(4), reader.GetDouble(5), reader.GetDouble(6),
                reader.IsDBNull(7) ? null : reader.GetGuid(7), reader.GetString(8), reader.GetFieldValue<DateTimeOffset>(9), reader.GetFieldValue<DateTimeOffset>(10), reader.GetFieldValue<DateTimeOffset>(11)));
        return rows;
    }

    public async ValueTask<AuctionLotRecord?> LoadLotAsync(Guid lotId, CancellationToken ct)
    {
        var rows = await LoadLotsByIdsAsync([lotId], ct);
        return rows.FirstOrDefault();
    }

    public async ValueTask<IReadOnlyList<AuctionLotRecord>> LoadExpiredAsync(DateTimeOffset now, CancellationToken ct)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = new NpgsqlCommand("""
            SELECT lot_id, seller_player_id, asset_id, variant, quantity, starting_price, current_price,
                   highest_bidder_id, status, starts_at, ends_at, created_at
            FROM market.auction_lots WHERE status = 'active' AND ends_at <= $1
            ORDER BY ends_at ASC LIMIT 100
            """, connection);
        command.Parameters.AddWithValue(now);
        await using var reader = await command.ExecuteReaderAsync(ct);
        var rows = new List<AuctionLotRecord>();
        while (await reader.ReadAsync(ct))
            rows.Add(new AuctionLotRecord(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3), reader.GetDouble(4), reader.GetDouble(5), reader.GetDouble(6),
                reader.IsDBNull(7) ? null : reader.GetGuid(7), reader.GetString(8), reader.GetFieldValue<DateTimeOffset>(9), reader.GetFieldValue<DateTimeOffset>(10), reader.GetFieldValue<DateTimeOffset>(11)));
        return rows;
    }

    public async ValueTask<IReadOnlyDictionary<string, int>> LoadShopSoldAsync(string windowKey, CancellationToken ct)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = new NpgsqlCommand("SELECT offer_id, sold_quantity FROM market.auction_shop_windows WHERE window_key = $1", connection);
        command.Parameters.AddWithValue(windowKey);
        await using var reader = await command.ExecuteReaderAsync(ct);
        var result = new Dictionary<string, int>(StringComparer.Ordinal);
        while (await reader.ReadAsync(ct)) result[reader.GetString(0)] = reader.GetInt32(1);
        return result;
    }

    private async ValueTask<IReadOnlyList<AuctionLotRecord>> LoadLotsByIdsAsync(Guid[] ids, CancellationToken ct)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = new NpgsqlCommand("""
            SELECT lot_id, seller_player_id, asset_id, variant, quantity, starting_price, current_price,
                   highest_bidder_id, status, starts_at, ends_at, created_at
            FROM market.auction_lots WHERE lot_id = ANY($1)
            """, connection);
        command.Parameters.AddWithValue(ids);
        await using var reader = await command.ExecuteReaderAsync(ct);
        var rows = new List<AuctionLotRecord>();
        while (await reader.ReadAsync(ct))
            rows.Add(new AuctionLotRecord(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3), reader.GetDouble(4), reader.GetDouble(5), reader.GetDouble(6),
                reader.IsDBNull(7) ? null : reader.GetGuid(7), reader.GetString(8), reader.GetFieldValue<DateTimeOffset>(9), reader.GetFieldValue<DateTimeOffset>(10), reader.GetFieldValue<DateTimeOffset>(11)));
        return rows;
    }
}

public sealed class AuctionService(
    AuctionRepository repository,
    IEconomyTransactionStore economy,
    GameDataCatalog gameData,
    IPlayerSimulationClock clock)
{
    private const string Coins = "currency.spirit-stone";

    public ValueTask<IReadOnlyList<AuctionLotRecord>> GetActiveLotsAsync(CancellationToken ct)
        => repository.LoadLotsAsync(null, true, ct);

    public ValueTask<IReadOnlyList<AuctionLotRecord>> GetMineAsync(Guid playerId, CancellationToken ct)
        => repository.LoadLotsAsync(playerId, false, ct);

    public async ValueTask<AuctionLotRecord> CreateAsync(Guid sellerId, string assetId, string variant, int quantity, double startingPrice, int durationHours, CancellationToken ct)
    {
        if ((!gameData.Items.TryGetValue(new Domain.Common.ItemId(assetId), out var item) && !gameData.RawEquipments.ContainsKey(assetId))
            || (item is not null && !item.IsTradable))
            throw new DomainException(DomainErrorCode.InvalidArgument, "该物品不可进入拍卖行。");
        if (EnhancementRules.ParseLevel(variant) is not { } level || level > EnhancementRules.MaxLevel
            || (level > 0 && !gameData.RawEquipments.ContainsKey(assetId) && !EnhancementRules.CanEnhance(gameData, assetId)))
            throw new DomainException(DomainErrorCode.InvalidArgument, "拍卖变体无效。");
        if (quantity < 1 || !double.IsFinite(startingPrice) || startingPrice < 1 || startingPrice != Math.Floor(startingPrice))
            throw new DomainException(DomainErrorCode.InvalidArgument, "数量和起拍价必须为正整数。");
        AuctionRules.NormalizeDurationHours(durationHours);
        var now = clock.UtcNow;
        var lotId = Guid.NewGuid();
        var request = new EconomyTransactionRequest(
            Guid.NewGuid(), $"auction:create:{sellerId:D}:{lotId:D}", "auction.list", sellerId,
            [new AssetDelta(sellerId, assetId, variant, -quantity), new AssetDelta(sellerId, Coins, string.Empty, -AuctionRules.ListingFee)],
            now, JsonSerializer.SerializeToUtf8Bytes(new { lotId, assetId, quantity, startingPrice }),
            PersistLedger: true,
            Auction: new AuctionMutation("create", lotId, sellerId, assetId, variant, quantity, startingPrice,
                EndsAt: now.AddHours(durationHours)));
        await economy.CommitAsync(request, ct);
        return await repository.LoadLotAsync(lotId, ct) ?? throw new InvalidOperationException("拍品创建后无法读取。");
    }

    public async ValueTask<AuctionLotRecord> BidAsync(Guid bidderId, Guid lotId, double amount, CancellationToken ct)
    {
        var lot = await repository.LoadLotAsync(lotId, ct) ?? throw new DomainException(DomainErrorCode.NotFound, "拍品不存在。");
        if (lot.Status != "active" || lot.EndsAt <= clock.UtcNow) throw new DomainException(DomainErrorCode.Conflict, "拍卖已结束。");
        if (lot.SellerPlayerId == bidderId) throw new DomainException(DomainErrorCode.InvalidArgument, "不能竞价自己的拍品。");
        if (!double.IsFinite(amount) || amount < AuctionRules.NextBid(lot.CurrentPrice) || amount != Math.Floor(amount))
            throw new DomainException(DomainErrorCode.InvalidArgument, $"出价不得低于 {AuctionRules.NextBid(lot.CurrentPrice):0} 灵石。");
        var deltas = new List<AssetDelta> { new(bidderId, Coins, string.Empty, -amount) };
        if (lot.HighestBidderId is { } previous) deltas.Add(new AssetDelta(previous, Coins, string.Empty, lot.CurrentPrice));
        var request = new EconomyTransactionRequest(
            Guid.NewGuid(), $"auction:bid:{bidderId:D}:{lotId:D}:{amount:0}", "auction.bid", bidderId, deltas,
            clock.UtcNow, JsonSerializer.SerializeToUtf8Bytes(new { lotId, amount }), PersistLedger: true,
            Auction: new AuctionMutation("bid", lotId, lot.SellerPlayerId, lot.AssetId, lot.Variant, lot.Quantity, amount,
                bidderId, Guid.NewGuid(), lot.CurrentPrice, lot.HighestBidderId, lot.HighestBidderId is null ? null : lot.CurrentPrice));
        await economy.CommitAsync(request, ct);
        return await repository.LoadLotAsync(lotId, ct) ?? throw new InvalidOperationException("出价后无法读取拍品。");
    }

    public async ValueTask BuyShopAsync(Guid playerId, string offerId, int quantity, CancellationToken ct)
    {
        if (!gameData.AuctionOffers.TryGet(offerId, out var offer) || !offer.IsActive(clock.UtcNow))
            throw new DomainException(DomainErrorCode.NotFound, "商会商品不存在或已下架。");
        if (quantity < 1 || quantity > 999) throw new DomainException(DomainErrorCode.InvalidArgument, "购买数量无效。");
        var total = offer.UnitPrice * quantity;
        var now = clock.UtcNow;
        var mutation = new AuctionMutation("shop", Guid.Empty, playerId, offer.ItemId, string.Empty, quantity, total,
            BidderPlayerId: playerId, OfferId: offer.Id, WindowKey: offer.WindowKey(now), Stock: offer.Stock, PurchaseLimit: offer.PurchaseLimit);
        await economy.CommitAsync(new EconomyTransactionRequest(Guid.NewGuid(), $"auction:shop:{playerId:D}:{Guid.NewGuid():D}", "auction.shop.buy", playerId,
            [new AssetDelta(playerId, Coins, string.Empty, -total), new AssetDelta(playerId, offer.ItemId, string.Empty, quantity)], now,
            JsonSerializer.SerializeToUtf8Bytes(new { offerId, quantity, total }), PersistLedger: true, Auction: mutation), ct);
    }

    public async ValueTask<int> SettleExpiredAsync(CancellationToken ct)
    {
        var lots = await repository.LoadExpiredAsync(clock.UtcNow, ct);
        var settled = 0;
        foreach (var lot in lots)
        {
            try
            {
                var deltas = new List<AssetDelta>();
                var kind = lot.HighestBidderId is { } bidder ? "settle" : "fail";
                if (lot.HighestBidderId is { } winner)
                {
                    deltas.Add(new AssetDelta(winner, lot.AssetId, lot.Variant, lot.Quantity));
                    deltas.Add(new AssetDelta(lot.SellerPlayerId, Coins, string.Empty, AuctionRules.SellerProceeds(lot.CurrentPrice)));
                }
                else deltas.Add(new AssetDelta(lot.SellerPlayerId, lot.AssetId, lot.Variant, lot.Quantity));
                await economy.CommitAsync(new EconomyTransactionRequest(Guid.NewGuid(), $"auction:settle:{lot.LotId:D}", "auction.settle", lot.SellerPlayerId, deltas,
                    clock.UtcNow, JsonSerializer.SerializeToUtf8Bytes(new { lotId = lot.LotId, kind }), PersistLedger: true,
                    Auction: new AuctionMutation(kind, lot.LotId, lot.SellerPlayerId, lot.AssetId, lot.Variant, lot.Quantity, lot.CurrentPrice, lot.HighestBidderId)), ct);
                settled++;
            }
            catch (EconomyIdempotencyConflictException) { throw; }
            catch (Exception) { }
        }
        return settled;
    }
}

public sealed class AuctionSettlementWorker(AuctionService auction, ILogger<AuctionSettlementWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try { await auction.SettleExpiredAsync(stoppingToken); }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception exception) { logger.LogError(exception, "拍卖行到期结算失败"); }
            await Task.Delay(TimeSpan.FromSeconds(5), stoppingToken);
        }
    }
}
