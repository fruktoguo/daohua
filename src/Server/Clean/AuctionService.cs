using System.Text.Json;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Npgsql;

namespace Server.Clean;

public sealed record AuctionLotRecord(
    Guid LotId,
    Guid? SellerPlayerId,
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
    private const string Columns = """
        lot_id, seller_player_id, asset_id, variant, quantity, starting_price, current_price,
        highest_bidder_id, status, starts_at, ends_at, created_at
        """;

    public async ValueTask EnsureDailyAsync(IReadOnlyList<AuctionOfferDefinition> offers, DateTimeOffset start, CancellationToken ct)
    {
        await using var command = dataSource.CreateCommand("""
            INSERT INTO market.auction_lots
                (lot_id, offer_id, asset_id, quantity, starting_price, current_price, status,
                 starts_at, ends_at, listing_fee, created_at, updated_at)
            SELECT gen_random_uuid(), id, item, qty, price, price, 'active', $5, $6, 0, $5, $5
            FROM unnest($1, $2, $3, $4) AS offers(id, item, qty, price)
            ON CONFLICT (offer_id, starts_at) WHERE offer_id IS NOT NULL DO NOTHING
            """);
        command.Parameters.AddWithValue(offers.Select(x => x.Id).ToArray());
        command.Parameters.AddWithValue(offers.Select(x => x.ItemId).ToArray());
        command.Parameters.AddWithValue(offers.Select(x => x.Quantity).ToArray());
        command.Parameters.AddWithValue(offers.Select(x => x.StartingPrice).ToArray());
        command.Parameters.AddWithValue(start);
        command.Parameters.AddWithValue(start.AddHours(21));
        await command.ExecuteNonQueryAsync(ct);
    }

    public ValueTask<IReadOnlyList<AuctionLotRecord>> LoadActiveGuildAsync(DateTimeOffset now, string[] offerIds, CancellationToken ct)
        => QueryAsync($"""
            SELECT {Columns} FROM market.auction_lots
            WHERE seller_player_id IS NULL AND status='active' AND starts_at <= $1 AND ends_at > $1
            ORDER BY array_position($2, offer_id::text) NULLS LAST, ends_at, created_at DESC, lot_id
            """, ct, now, offerIds);

    public ValueTask<IReadOnlyList<AuctionLotRecord>> LoadActivePlayersAsync(DateTimeOffset now, CancellationToken ct)
        => QueryAsync($"""
            SELECT {Columns} FROM market.auction_lots
            WHERE seller_player_id IS NOT NULL AND status='active' AND starts_at <= $1 AND ends_at > $1
            ORDER BY ends_at, created_at DESC, lot_id LIMIT 200
            """, ct, now);

    public ValueTask<IReadOnlyList<AuctionLotRecord>> LoadMineAsync(Guid sellerId, CancellationToken ct)
        => QueryAsync($"SELECT {Columns} FROM market.auction_lots WHERE seller_player_id=$1 ORDER BY ends_at, created_at DESC, lot_id LIMIT 200", ct, sellerId);

    public async ValueTask<AuctionLotRecord?> LoadLotAsync(Guid lotId, CancellationToken ct)
        => (await QueryAsync($"SELECT {Columns} FROM market.auction_lots WHERE lot_id=$1", ct, lotId)).SingleOrDefault();

    public async ValueTask<bool> HasBidAsync(Guid lotId, Guid bidder, double amount, CancellationToken ct)
    {
        await using var command = dataSource.CreateCommand("SELECT 1 FROM market.auction_bids WHERE lot_id=$1 AND bidder_player_id=$2 AND amount=$3");
        command.Parameters.AddWithValue(lotId);
        command.Parameters.AddWithValue(bidder);
        command.Parameters.AddWithValue(amount);
        return await command.ExecuteScalarAsync(ct) is not null;
    }

    public ValueTask<IReadOnlyList<AuctionLotRecord>> LoadExpiredAsync(DateTimeOffset now, CancellationToken ct)
        => QueryAsync($"SELECT {Columns} FROM market.auction_lots WHERE status='active' AND ends_at <= $1 ORDER BY ends_at LIMIT 100", ct, now);

    // 无人竞买的商会拍品没有任何玩家资产或账本行，条件更新即为完整流拍事务。
    public async ValueTask<int> FailUnsoldOfferAsync(Guid lotId, DateTimeOffset now, CancellationToken ct)
    {
        await using var command = dataSource.CreateCommand("""
            UPDATE market.auction_lots SET status='failed', updated_at=$2, settled_at=$2
            WHERE lot_id=$1 AND status='active' AND ends_at <= $2 AND seller_player_id IS NULL AND highest_bidder_id IS NULL
            """);
        command.Parameters.AddWithValue(lotId);
        command.Parameters.AddWithValue(now);
        return await command.ExecuteNonQueryAsync(ct);
    }

    private async ValueTask<IReadOnlyList<AuctionLotRecord>> QueryAsync(string sql, CancellationToken ct, params object[] values)
    {
        await using var command = dataSource.CreateCommand(sql);
        foreach (var value in values) command.Parameters.AddWithValue(value);
        await using var reader = await command.ExecuteReaderAsync(ct);
        var rows = new List<AuctionLotRecord>();
        while (await reader.ReadAsync(ct))
            rows.Add(new(reader.GetGuid(0), reader.IsDBNull(1) ? null : reader.GetGuid(1), reader.GetString(2), reader.GetString(3),
                reader.GetDouble(4), reader.GetDouble(5), reader.GetDouble(6), reader.IsDBNull(7) ? null : reader.GetGuid(7),
                reader.GetString(8), reader.GetFieldValue<DateTimeOffset>(9), reader.GetFieldValue<DateTimeOffset>(10), reader.GetFieldValue<DateTimeOffset>(11)));
        return rows;
    }
}

/// <summary>主动扣款进入玩家单写者；退款和交割在提交并释放玩家门后刷新收款方。</summary>
public interface IAuctionPlayerGateway
{
    ValueTask CommitAuctionAsync(EconomyTransactionRequest request, CancellationToken ct);
    ValueTask ReloadWalletAndNotifyAsync(Guid playerId, CancellationToken cancellationToken = default);
}

public sealed class AuctionService(
    AuctionRepository repository,
    IEconomyTransactionStore economy,
    GameDataCatalog gameData,
    IPlayerSimulationClock clock,
    IAuctionPlayerGateway players,
    ILogger<AuctionService> logger)
{
    private const string Coins = MarketInstrumentRules.SettlementCurrencyItemId;
    private readonly string[] _offerIds = gameData.AuctionOffers.All.Select(offer => offer.Id).ToArray();
    private long _generatedDay;

    private async ValueTask EnsureDailyAsync(DateTimeOffset now, CancellationToken ct)
    {
        var start = AuctionRules.DailyStart(now);
        if (Volatile.Read(ref _generatedDay) == start.UtcTicks || gameData.AuctionOffers.Count == 0) return;
        await repository.EnsureDailyAsync(gameData.AuctionOffers.All, start, ct);
        Volatile.Write(ref _generatedDay, start.UtcTicks);
    }

    public async ValueTask<IReadOnlyList<AuctionLotRecord>> GetActiveLotsAsync(bool guild, CancellationToken ct)
    {
        var now = clock.UtcNow;
        await EnsureDailyAsync(now, ct);
        return guild
            ? await repository.LoadActiveGuildAsync(now, _offerIds, ct)
            : await repository.LoadActivePlayersAsync(now, ct);
    }

    public ValueTask<IReadOnlyList<AuctionLotRecord>> GetMineAsync(Guid playerId, CancellationToken ct)
        => repository.LoadMineAsync(playerId, ct);

    public async ValueTask<AuctionLotRecord> CreateAsync(Guid sellerId, Guid requestId, string assetId, string variant, int quantity, double startingPrice, int durationHours, CancellationToken ct)
    {
        if (requestId == Guid.Empty) throw new DomainException(DomainErrorCode.InvalidArgument, "缺少上架请求标识。");
        if (string.IsNullOrWhiteSpace(assetId) || assetId.Length > 128 || (!gameData.Items.TryGetValue(new Domain.Common.ItemId(assetId), out var item) && !gameData.RawEquipments.ContainsKey(assetId))
            || (item is not null && !item.IsTradable))
            throw new DomainException(DomainErrorCode.InvalidArgument, "该物品不可进入拍卖行。");
        if (EnhancementRules.ParseLevel(variant) is not { } level || level > EnhancementRules.MaxLevel || variant != EnhancementRules.VariantForLevel(level)
            || (level > 0 && !gameData.RawEquipments.ContainsKey(assetId) && !EnhancementRules.CanEnhance(gameData, assetId)))
            throw new DomainException(DomainErrorCode.InvalidArgument, "拍卖变体无效。");
        if (quantity < 1 || !AuctionRules.IsValidPrice(startingPrice))
            throw new DomainException(DomainErrorCode.InvalidArgument, "数量和起拍价必须为正整数。");
        AuctionRules.NormalizeDurationHours(durationHours);
        var key = $"auction:create:{sellerId:D}:{requestId:D}";
        var lotId = new Guid(SHA256.HashData(Encoding.UTF8.GetBytes(key)).AsSpan(0, 16));
        // 原拍品保留上架条件。已成交、装备占用变化或流水过期都不应导致重试再次扣款。
        if (await repository.LoadLotAsync(lotId, ct) is { } existing)
        {
            if (existing.SellerPlayerId != sellerId || existing.AssetId != assetId || existing.Variant != variant
                || existing.Quantity != quantity || existing.StartingPrice != startingPrice
                || existing.EndsAt - existing.StartsAt != TimeSpan.FromHours(durationHours))
                throw new EconomyIdempotencyConflictException(key);
            return existing with { Status = "active", HighestBidderId = null, CurrentPrice = startingPrice };
        }
        var now = clock.UtcNow;
        var request = new EconomyTransactionRequest(
            Guid.NewGuid(), key, "auction.list", sellerId,
            [new AssetDelta(sellerId, assetId, variant, -quantity), new AssetDelta(sellerId, Coins, string.Empty, -AuctionRules.ListingFee)],
            now, JsonSerializer.SerializeToUtf8Bytes(new { lotId, assetId, variant, quantity, startingPrice, durationHours }),
            PersistLedger: true,
            Auction: new AuctionMutation("create", lotId, sellerId, assetId, variant, quantity, startingPrice,
                EndsAt: now.AddHours(durationHours)));
        await players.CommitAuctionAsync(request, ct);
        var created = await repository.LoadLotAsync(lotId, ct) ?? throw new InvalidOperationException("拍品创建后无法读取。");
        return created with { Status = "active", HighestBidderId = null, CurrentPrice = startingPrice };
    }

    public async ValueTask<AuctionLotRecord> BidAsync(Guid bidderId, Guid lotId, double amount, CancellationToken ct)
    {
        var lot = await repository.LoadLotAsync(lotId, ct) ?? throw new DomainException(DomainErrorCode.NotFound, "拍品不存在。");
        if (lot.SellerPlayerId == bidderId) throw new DomainException(DomainErrorCode.InvalidArgument, "不能竞价自己的拍品。");
        var minimum = lot.HighestBidderId is null ? lot.StartingPrice : AuctionRules.NextBid(lot.CurrentPrice);
        if (!AuctionRules.IsValidBid(amount, minimum, lot.HighestBidderId is null))
        {
            // 同一人、拍品和总价唯一标识一次出价；被超价后重试也只返回原回执。
            if (AuctionRules.IsValidPrice(amount) && await repository.HasBidAsync(lotId, bidderId, amount, ct))
                return lot with { CurrentPrice = amount, HighestBidderId = bidderId, Status = "active" };
            throw new DomainException(DomainErrorCode.InvalidArgument, $"请按坊市档位出价，最低 {minimum:0} 灵石。");
        }
        if (lot.Status != "active" || lot.EndsAt <= clock.UtcNow) throw new DomainException(DomainErrorCode.Conflict, "拍卖已结束。");
        var deltas = new List<AssetDelta> { new(bidderId, Coins, string.Empty, -amount) };
        if (lot.HighestBidderId is { } previous) deltas.Add(new AssetDelta(previous, Coins, string.Empty, lot.CurrentPrice));
        var request = new EconomyTransactionRequest(
            Guid.NewGuid(), $"auction:bid:{bidderId:D}:{lotId:D}:{amount:0}", "auction.bid", bidderId, deltas,
            clock.UtcNow, JsonSerializer.SerializeToUtf8Bytes(new { lotId, amount }), PersistLedger: true,
            Auction: new AuctionMutation("bid", lotId, lot.SellerPlayerId, lot.AssetId, lot.Variant, lot.Quantity, amount,
                bidderId, Guid.NewGuid(), lot.CurrentPrice, lot.HighestBidderId));
        await players.CommitAuctionAsync(request, ct);
        if (lot.HighestBidderId is { } refunded && refunded != bidderId)
            await players.ReloadWalletAndNotifyAsync(refunded);
        return lot with { CurrentPrice = amount, HighestBidderId = bidderId };
    }

    public async ValueTask<int> SettleExpiredAsync(CancellationToken ct)
    {
        var now = clock.UtcNow;
        await EnsureDailyAsync(now, ct);
        var lots = await repository.LoadExpiredAsync(now, ct);
        var settled = 0;
        foreach (var lot in lots)
        {
            try
            {
                if (lot.SellerPlayerId is null && lot.HighestBidderId is null)
                {
                    settled += await repository.FailUnsoldOfferAsync(lot.LotId, now, ct);
                    continue;
                }
                var deltas = new List<AssetDelta>();
                var kind = lot.HighestBidderId.HasValue ? "settle" : "fail";
                if (lot.HighestBidderId is { } winner)
                {
                    deltas.Add(new(winner, lot.AssetId, lot.Variant, lot.Quantity));
                    if (lot.SellerPlayerId is { } seller && AuctionRules.SellerProceeds(lot.CurrentPrice) is > 0 and var proceeds)
                        deltas.Add(new(seller, Coins, string.Empty, proceeds));
                }
                else deltas.Add(new(lot.SellerPlayerId!.Value, lot.AssetId, lot.Variant, lot.Quantity));
                var result = await economy.CommitAsync(new EconomyTransactionRequest(Guid.NewGuid(), $"auction:settle:{lot.LotId:D}",
                    "auction.settle", lot.SellerPlayerId ?? lot.HighestBidderId!.Value, deltas, now,
                    JsonSerializer.SerializeToUtf8Bytes(new { lotId = lot.LotId, kind }), PersistLedger: true,
                    Auction: new AuctionMutation(kind, lot.LotId, lot.SellerPlayerId, lot.AssetId, lot.Variant, lot.Quantity, lot.CurrentPrice, lot.HighestBidderId)), ct);
                if (result.AlreadyCommitted) continue;
                settled++;
                foreach (var delta in deltas) await players.ReloadWalletAndNotifyAsync(delta.PlayerId);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Exception exception) { logger.LogError(exception, "拍品结算失败，下一轮重试 lot={LotId}", lot.LotId); }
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
