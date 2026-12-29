using System.Text.Json;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Server.Clean;
using Xunit;

namespace Server.Tests;

[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class AuctionIntegrationTests
{
    [Fact]
    public async Task DailyAndPlayerLotsFreezeRefundAndDeliverExactlyOnce()
    {
        await using var source = NpgsqlDataSource.Create(PostgresTestSchema.RequireConnectionString("拍卖集成测试"));
        await PostgresTestSchema.EnsureAsync(source);
        // 与同一测试库内已生成的日场隔离，重复执行仍从未出价的配置开始。
        await using var nextDay = source.CreateCommand("""
            SELECT GREATEST('2091-01-01 16:00:00+00'::timestamptz, MAX(starts_at) + interval '1 day')
            FROM market.auction_lots WHERE offer_id IS NOT NULL
            """);
        var start = new DateTimeOffset((DateTime)(await nextDay.ExecuteScalarAsync())!);
        var clock = new TestSimulationClock(start);
        var catalog = GameDataCatalog.LoadEmbedded();
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var assets = new PostgresAssetRepository(source);
        var economy = new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance, clock: clock);
        await using var runtime = EcsRuntimeFactory.Create(sections, assets, economy, catalog, clock, start);
        var repository = new AuctionRepository(source);
        AuctionService Service() => new(repository, economy, catalog, clock, runtime, NullLogger<AuctionService>.Instance);
        var service = Service();
        var a = Guid.NewGuid();
        var b = Guid.NewGuid();
        const string coins = "currency.spirit-stone";
        const string stone = "item.awakening-stone";
        foreach (var pid in new[] { a, b })
        {
            var name = pid.ToString("N");
            await using var seed = source.CreateCommand("""
                WITH account AS (
                    INSERT INTO identity.accounts(account_id,login_normalized,password_hash,password_salt,password_iterations,created_at,updated_at)
                    VALUES ($1,$2,'\x00','\x00',100000,$3,$3) RETURNING account_id
                ), player AS (
                    INSERT INTO identity.players(player_id,account_id,display_name,display_name_normalized,created_at,last_seen_at)
                    SELECT account_id,account_id,$2,$2,$3,$3 FROM account RETURNING player_id
                )
                INSERT INTO economy.player_asset_balances(player_id,asset_id,variant,quantity,version,updated_at)
                SELECT player_id,'currency.spirit-stone','',50000,1,$3 FROM player
                UNION ALL SELECT player_id,'item.awakening-stone','',2,1,$3 FROM player
                """);
            seed.Parameters.AddWithValue(pid);
            seed.Parameters.AddWithValue(name);
            seed.Parameters.AddWithValue(start);
            await seed.ExecuteNonQueryAsync();
            var aggregate = PlayerAggregate.Create(new(pid), new(pid), name, start, catalog.Fingerprint);
            aggregate.SkipTutorial();
            await sections.EnqueueSectionsAsync(SectionCodec.EncodeAggregateFull(aggregate.ExportState(), start));
            await runtime.AttachConnectionAsync(pid);
        }
        async Task Balance(Guid player, string asset, double expected)
        {
            Assert.Equal(expected, (await runtime.LoadAsync(player)).Assets.Where(x => x.AssetId == asset).Sum(x => x.Quantity));
            Assert.Equal(expected, (await assets.LoadBalancesAsync(player, default)).Where(x => x.AssetId == asset).Sum(x => x.Quantity));
        }

        var lists = await Task.WhenAll(service.GetActiveLotsAsync(true, default).AsTask(), Service().GetActiveLotsAsync(true, default).AsTask());
        var offers = lists[0];
        Assert.Equal(offers, lists[1]);
        Assert.All(offers, offer => Assert.Null(offer.SellerPlayerId));
        Assert.Empty(await service.GetActiveLotsAsync(false, default));
        Assert.Equal([2000d, 2000d, 2000d, 2000d, 2000d, 4000d, 4000d, 4000d, 4000d], offers.Select(x => x.StartingPrice));
        // 首组商会拍品为 2 个装、起拍 2000：首口 2000，次口最低 NextBid(2000)=2050。
        var lot = offers[0];
        Assert.Null(MarketDtoMapper.ToAuctionLot(lot, a).CurrentPrice);
        Assert.Equal(start, lot.StartsAt);
        Assert.Equal(start.AddHours(21), lot.EndsAt);
        async Task<bool> FirstBid(Guid bidder)
        {
            try { await service.BidAsync(bidder, lot.LotId, 2000, default); return true; }
            catch (DomainException) { return false; }
        }
        var bids = await Task.WhenAll(FirstBid(a), FirstBid(b));
        Assert.NotEqual(bids[0], bids[1]);
        var (first, second) = bids[0] ? (a, b) : (b, a);
        await Balance(first, coins, 48000);
        await Balance(second, coins, 50000);
        await Assert.ThrowsAsync<EconomyInsufficientBalanceException>(() => service.BidAsync(second, lot.LotId, 52000, default).AsTask());
        foreach (var invalid in new[] { 2051, 2101 })
            await Assert.ThrowsAsync<DomainException>(() => service.BidAsync(second, lot.LotId, invalid, default).AsTask());
        await service.BidAsync(second, lot.LotId, 2050, default);
        await service.BidAsync(first, lot.LotId, 2000, default);
        await Balance(first, coins, 50000);
        await Balance(second, coins, 47950);
        var requestId = Guid.NewGuid();
        Task<AuctionLotRecord> ListAsync(int hours) => service.CreateAsync(first, requestId, stone, "", 1, 100, hours, default).AsTask();
        var receipts = await Task.WhenAll(ListAsync(1), ListAsync(1));
        var listed = receipts[0];
        Assert.Equal(listed, receipts[1]);
        await Assert.ThrowsAsync<EconomyIdempotencyConflictException>(() => ListAsync(2));
        await Balance(first, stone, 1);
        await Balance(first, coins, 49000);
        var playerLot = await service.BidAsync(second, listed.LotId, 100, default);
        var active = Assert.Single(await service.GetActiveLotsAsync(false, default));
        Assert.Equal(playerLot, active);
        Assert.DoesNotContain(await service.GetActiveLotsAsync(true, default), item => item.LotId == listed.LotId);
        var sellerView = MarketDtoMapper.ToAuctionLot(active, first);
        var bidderView = MarketDtoMapper.ToAuctionLot(active, second);
        var publicView = MarketDtoMapper.ToAuctionLot(active, Guid.NewGuid());
        Assert.True(sellerView.IsSeller);
        Assert.False(sellerView.IsLeading);
        Assert.False(bidderView.IsSeller);
        Assert.True(bidderView.IsLeading);
        Assert.Equal(100, publicView.CurrentPrice);
        Assert.False(publicView.IsSeller || publicView.IsLeading);
        var body = JsonSerializer.SerializeToElement(publicView, JsonSerializerOptions.Web);
        Assert.Equal(["assetId", "currentPrice", "endsAt", "lotId", "quantity", "startingPrice", "status", "variant"],
            body.EnumerateObject().Select(field => field.Name).Order(StringComparer.Ordinal));
        Assert.DoesNotContain(first.ToString("D"), body.GetRawText());
        Assert.DoesNotContain(second.ToString("D"), body.GetRawText());
        clock.Advance(TimeSpan.FromHours(21));
        await Assert.ThrowsAsync<DomainException>(() => service.BidAsync(first, lot.LotId, 17000, default).AsTask());
        Assert.Empty(await service.GetActiveLotsAsync(true, default));
        Assert.Empty(await service.GetActiveLotsAsync(false, default));
        await Task.WhenAll(service.SettleExpiredAsync(default).AsTask(), Service().SettleExpiredAsync(default).AsTask());
        Assert.Equal(0, await service.SettleExpiredAsync(default));
        Assert.Equal("failed", (await repository.LoadLotAsync(offers[1].LotId, default))!.Status);
        Assert.Equal(listed, await ListAsync(1));
        await Balance(first, coins, 49097);
        await Balance(second, coins, 47850);
        // 初始 2 个 + 首组商会 2 个 + 玩家拍品 1 个。
        await Balance(second, stone, 5);
        clock.Advance(TimeSpan.FromHours(3));
        // 玩家拍品先于商会到期且超过列表上限，仍须完整展示商会。
        await using var bulk = source.CreateCommand("""
            INSERT INTO market.auction_lots(lot_id,seller_player_id,asset_id,quantity,starting_price,current_price,
                status,starts_at,ends_at,created_at,updated_at)
            SELECT gen_random_uuid(),$1,'item.awakening-stone',1,1,1,'active',$2,$2 + interval '1 hour',$2,$2
            FROM generate_series(1,201)
            """);
        bulk.Parameters.AddWithValue(a);
        bulk.Parameters.AddWithValue(clock.UtcNow);
        await bulk.ExecuteNonQueryAsync();
        var next = await service.GetActiveLotsAsync(true, default);
        var players = await service.GetActiveLotsAsync(false, default);
        Assert.Equal(players, await service.GetActiveLotsAsync(false, default));
        await using var clear = source.CreateCommand("DELETE FROM market.auction_lots WHERE seller_player_id=$1 AND starts_at=$2");
        clear.Parameters.AddWithValue(a);
        clear.Parameters.AddWithValue(clock.UtcNow);
        await clear.ExecuteNonQueryAsync();
        // 玩家拍品查询上限 200 条（bulk 插入 201 条触发截断），商会拍品须全部保留。
        Assert.Equal(200, players.Count);
        Assert.All(players, row => Assert.Equal(a, row.SellerPlayerId));
        Assert.All(players, row => Assert.Null(row.HighestBidderId));
        Assert.Equal(catalog.AuctionOffers.Count, next.Count);
        Assert.All(next, row => Assert.Null(row.SellerPlayerId));
        Assert.All(next, x => Assert.Null(x.HighestBidderId));
        Assert.DoesNotContain(next, x => x.LotId == lot.LotId);
    }
}
