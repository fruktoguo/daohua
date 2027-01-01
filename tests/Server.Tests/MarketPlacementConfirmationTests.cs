using Domain.Common;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Server.Clean;
using Xunit;

namespace Server.Tests;

[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class MarketPlacementConfirmationTests
{
    private const string Coins = "currency.spirit-stone";

    public enum CommitFault { ReplyLost, SerializationFailure, ReplyLostThenLeaseLost }

    [Theory]
    [InlineData(CommitFault.ReplyLost)]
    [InlineData(CommitFault.SerializationFailure)]
    [InlineData(CommitFault.ReplyLostThenLeaseLost)]
    public async Task FilledOrderKeepsBookReceiptAndBothWalletsConsistent(CommitFault failure)
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("坊市挂单提交核实测试");
        await using var source = NpgsqlDataSource.Create(connectionString);
        await PostgresTestSchema.EnsureAsync(source);
        var options = ServerOptions.From(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Storage:ConnectionString"] = connectionString
        }).Build());
        var now = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        var catalog = GameDataCatalog.LoadEmbedded();
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var assets = new PostgresAssetRepository(source);
        var economy = new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance);
        var item = $"item.market-ack-{Guid.NewGuid():N}";
        var instrument = new MarketInstrument(new ItemId(item));
        var buyer = await SeedAsync(Coins, 300);
        var seller = await SeedAsync(item, 1);
        var sell = Order(seller, MarketSide.Sell);
        var buy = Order(buyer, MarketSide.Buy);
        var loseReply = failure != CommitFault.SerializationFailure;
        var loseLease = failure == CommitFault.ReplyLostThenLeaseLost;
        var otherWriter = Guid.NewGuid();
        var fault = new LoseCommitReply(loseReply ? buy.OrderId.Value : null, loseLease ? TakeLease : null);
        var repository = new PostgresMarketRepository(source, options, fault);
        await using var market = new MarketRuntime(repository, options, NullLogger<MarketRuntime>.Instance);
        await using var players = EcsRuntimeFactory.Create(sections, assets, economy, catalog, TestSimulationClock.Fixed(now), now, market);
        var credited = new List<Guid>();
        market.WalletCredited += players.NotifyMarketWalletCredited;
        market.WalletCredited += credited.Add;
        await market.StartAsync(default);
        var marker = $"rollback_{buy.OrderId.Value:N}";
        try
        {
            await players.AttachConnectionAsync(seller.Value);
            await players.AttachConnectionAsync(buyer.Value);
            await players.PlaceMarketOrderAsync(sell);
            if (!loseReply)
            {
                // 延迟约束在第一次 COMMIT 时抛 40001；序列不随事务回滚，第二次自然放行。
                await SqlAsync($"""
                    CREATE SEQUENCE market.{marker};
                    CREATE FUNCTION market.{marker}() RETURNS trigger LANGUAGE plpgsql AS $$
                    BEGIN
                        IF nextval('market.{marker}') = 1 THEN
                            RAISE EXCEPTION '测试强制回滚' USING ERRCODE = '40001';
                        END IF;
                        RETURN NEW;
                    END $$;
                    CREATE CONSTRAINT TRIGGER {marker} AFTER INSERT ON market.trades
                    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.buy_order_id = '{buy.OrderId.Value:D}')
                    EXECUTE FUNCTION market.{marker}();
                    """);
            }
            if (loseLease)
            {
                // 已提交但新连接拿不到原 fence，不能回报成交；只有重新取得写权后才可恢复接单。
                await Assert.ThrowsAnyAsync<InvalidOperationException>(async () => await players.PlaceMarketOrderAsync(buy));
                Assert.True(fault.Injected);
                Assert.False(market.IsReady);
                Assert.Empty(credited);
                Assert.Equal("filled", (await repository.LoadOrderAsync(buy.OrderId.Value))!.Status);
                await ReleaseLeaseAsync();
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
                while (!market.IsReady) await Task.Delay(100, timeout.Token);
                Assert.Equal((1, 1), (credited.Count(id => id == buyer.Value), credited.Count(id => id == seller.Value)));
                await players.AdvanceAllAsync(now.AddSeconds(1));
                Assert.Empty(market.GetBook(instrument).Asks);
                Assert.Equal((1d, 98d), (Cached(buyer, item), Cached(seller, Coins)));
                Assert.Empty((await players.PlaceMarketOrderAsync(buy)).Fills);
                Assert.Equal(0L, market.GetMetrics().MatchCount);
                Assert.Equal(1L, await SqlAsync("SELECT count(*) FROM market.trades WHERE asset_id=$1", item));
                return;
            }
            var result = await players.PlaceMarketOrderAsync(buy);
            if (loseReply) Assert.True(fault.Injected);
            else Assert.Equal(2L, await SqlAsync($"SELECT last_value FROM market.{marker}"));
            var tradeId = Assert.IsType<Guid>(await SqlAsync(
                "SELECT trade_id FROM market.trades WHERE sell_order_id=$1 AND buy_order_id=$2", sell.OrderId.Value, buy.OrderId.Value));
            Assert.Equal("filled", (await repository.LoadOrderAsync(sell.OrderId.Value))!.Status);
            Assert.Equal("filled", (await repository.LoadOrderAsync(buy.OrderId.Value))!.Status);
            Assert.Equal(98d, await BalanceAsync(seller, Coins));
            Assert.Equal(200d, await BalanceAsync(buyer, Coins));
            Assert.Equal(1d, await BalanceAsync(buyer, item));
            await players.AdvanceAllAsync(now.AddSeconds(1));
            Assert.True(market.IsReady);
            Assert.Empty(market.GetBook(instrument).Asks);
            Assert.Equal(MarketOrderStatus.Filled, result.IncomingOrder.Status);
            Assert.Equal(tradeId, Assert.Single(result.Fills).TradeId.Value);
            Assert.Equal((1d, 98d), (Cached(buyer, item), Cached(seller, Coins)));

            // 同 ID 的独立重放仍然不产生新成交；下一笔同价买单不应撞上已成交的旧卖单。
            var replay = await players.PlaceMarketOrderAsync(buy);
            Assert.Empty(replay.Fills);
            Assert.Equal(1L, market.GetMetrics().MatchCount);
            Assert.Equal((1, 1), (credited.Count(id => id == buyer.Value), credited.Count(id => id == seller.Value)));
            var next = await players.PlaceMarketOrderAsync(Order(buyer, MarketSide.Buy));
            Assert.Equal(MarketOrderStatus.Active, next.IncomingOrder.Status);
            Assert.Empty(next.Fills);
            Assert.Equal(1L, await SqlAsync("SELECT count(*) FROM market.trades WHERE asset_id=$1", item));
            Assert.Equal(100d, await BalanceAsync(buyer, Coins));
            await market.CancelAsync(next.IncomingOrder.OrderId, buyer, instrument, $"market-cancel:{buyer.Value:D}:{next.IncomingOrder.OrderId.Value:D}");
        }
        finally
        {
            await market.StopAsync(default);
            if (loseLease) await ReleaseLeaseAsync();
            if (!loseReply)
                await SqlAsync($"DROP TRIGGER IF EXISTS {marker} ON market.trades; DROP FUNCTION IF EXISTS market.{marker}(); DROP SEQUENCE IF EXISTS market.{marker};");
        }

        void TakeLease()
        {
            using var cmd = source.CreateCommand("""
                UPDATE market.partition_leases SET owner_instance_id=$1, fence_token=fence_token+1,
                    expires_at=now()+interval '1 minute' WHERE partition_id=$2
                """);
            cmd.Parameters.AddWithValue(otherWriter);
            cmd.Parameters.AddWithValue(options.MarketPartitionId);
            Assert.Equal(1, cmd.ExecuteNonQuery());
        }

        Task ReleaseLeaseAsync() => SqlAsync(
            "UPDATE market.partition_leases SET expires_at=now() WHERE partition_id=$1 AND owner_instance_id=$2",
            options.MarketPartitionId, otherWriter);

        PlaceOrderRequest Order(PlayerId owner, MarketSide side) => new(OrderId.New(), owner, instrument, side,
            100, 1, now, new IdempotencyKey(Guid.NewGuid().ToString("D")));

        double Cached(PlayerId player, string asset) => players.TryGetLoaded(player.Value)!.Assets
            .Where(row => row.AssetId == asset).Sum(row => row.Quantity);

        async Task<double> BalanceAsync(PlayerId player, string asset) => (await assets.LoadBalancesAsync(player.Value))
            .Where(row => row.AssetId == asset).Sum(row => row.Quantity);

        async Task<PlayerId> SeedAsync(string asset, double amount)
        {
            var id = PlayerId.New();
            var name = id.Value.ToString("N");
            await SqlAsync("INSERT INTO identity.accounts VALUES ($1,$2,'\\x00','\\x00',100000,1,now(),now())", id.Value, name);
            await SqlAsync("""
                INSERT INTO identity.players(player_id,account_id,display_name,display_name_normalized,invite_code,created_at,last_seen_at,status)
                VALUES ($1,$1,$2,$2,left(replace($1::text,'-',''),16),$3,$3,1)
                """, id.Value, name, now);
            await SqlAsync("INSERT INTO economy.player_asset_balances VALUES ($1,$2,'',$3,1,now())", id.Value, asset, amount);
            var aggregate = PlayerAggregate.Create(id, new AccountId(id.Value), name, now, catalog.Fingerprint);
            await sections.EnqueueSectionsAsync(SectionCodec.EncodeAggregateFull(aggregate.ExportState(), now));
            return id;
        }

        async Task<object?> SqlAsync(string sql, params object[] values)
        {
            await using var cmd = source.CreateCommand(sql);
            foreach (var value in values) cmd.Parameters.Add(new NpgsqlParameter { Value = value });
            return await cmd.ExecuteScalarAsync();
        }
    }

    // 在真实事务提交之后、仓储返回之前的唯一日志点注入一次与回包超时相同的异常，不改生产接口。
    private sealed class LoseCommitReply(Guid? targetOrder, Action? beforeConfirmation) : ILogger<PostgresMarketRepository>
    {
        public bool Injected { get; private set; }
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => true;
        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? error, Func<TState, Exception?, string> format)
        {
            if (targetOrder is null || Injected || level != LogLevel.Debug
                || state is not IEnumerable<KeyValuePair<string, object?>> fields
                || !fields.Any(field => field.Key == "OrderId" && field.Value is Guid value && value == targetOrder)) return;
            Injected = true;
            beforeConfirmation?.Invoke();
            throw new NpgsqlException("模拟成交提交回包丢失", new TimeoutException());
        }
    }
}
