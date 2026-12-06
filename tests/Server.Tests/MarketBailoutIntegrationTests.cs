using Domain.Common;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 坊市「云游散修」动态新手托底与传音议价 PostgreSQL 集成测试：
/// 覆盖：
/// 1. 非新手（未落后 2 个大境界）挂单零介入；
/// 2. 落后新手挂价格不合理卖单/买单 → 巡检生成 pending 传音议价 → Accept 进入 5 秒交割态 → 推进 5 秒 Settle 完成交割，
///    校验资产余额、2% 卖方税、大额单余量自动按原价挂回、成交对手为云游散修、参考价与真实成交量零污染、每日限额与虚拟中转仓落账；
/// 3. 落后新手挂价格合理订单 → 巡检直接自动吃单。
/// </summary>
[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class MarketBailoutIntegrationTests
{
    private sealed class MutableTestClock(DateTimeOffset initial) : IPlayerSimulationClock
    {
        public DateTimeOffset UtcNow { get; set; } = initial;
        public bool IsDeterministic => true;
        public void AdvanceTo(DateTimeOffset target) => UtcNow = target;
    }

    [Fact]
    public async Task NoviceUnreasonableOrdersTriggerNpcOfferAccept5sSettleAndKeepItemStatsClean()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("云游散修托底集成测试");
        await using var source = NpgsqlDataSource.Create(connectionString);
        await PostgresTestSchema.EnsureAsync(source);
        await CleanupBailoutStateAsync(source);

        var baseCatalog = GameDataCatalog.LoadEmbedded();
        var fastSettings = baseCatalog.MarketBailout with
        {
            Enabled = true,
            MinMajorRealmGap = 2,
            MainstreamRankIndex = 3,
            BuyWaitMinutesMin = 10,
            BuyWaitMinutesMax = 10,
            SellWaitMinutesMin = 10,
            SellWaitMinutesMax = 10,
            SettleDelaySeconds = 5,
            MaxFillQtyMaterial = 20,
            MaxFillNotionalPerOrder = 10_000,
        };
        var catalog = CloneCatalogWithBailout(baseCatalog, fastSettings);

        // 选取一件真实 T1 普通材料（sellPrice >= 10，便于清晰验证买卖剪刀差与 2% 税）。
        var testItem = catalog.Items.Values.First(item =>
            item.IsTradable && item.SellPrice >= 10 && item.Tier == 1
            && string.Equals(item.Category, "material", StringComparison.OrdinalIgnoreCase)
            && CraftingRecipeRules.ResolveItemLevel(item.Id.Value, catalog) < 18);
        var instrument = new MarketInstrument(testItem.Id, string.Empty);

        // 选取未来整秒干净时间窗：既隔离共享临时 PG 中历史测试数据，又与 PostgreSQL timestamptz 微秒精度完全对齐。
        var future = DateTimeOffset.UtcNow.AddDays(30);
        var startTime = new DateTimeOffset(future.Year, future.Month, future.Day, future.Hour, future.Minute, future.Second, TimeSpan.Zero);
        var clock = new MutableTestClock(startTime);

        // 构造 3 名筑基期 (Lv.35，大境界 2) 活跃玩家确立全服主流大境界 = 筑基 (2)。
        var mainstreamIds = new[] { Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid() };
        foreach (var id in mainstreamIds)
            await SeedPlayerAsync(source, id, level: 35, isBot: false, activeAt: startTime, testItem.Id.Value, 100, coins: 100_000);

        // 构造 1 名凡俗新手 (Lv.10，大境界 0，落后 2 档) 与 1 名练气期玩家 (Lv.22，大境界 1，仅落后 1 档，不应被介入)。
        var noviceId = Guid.NewGuid();
        var lianqiId = Guid.NewGuid();
        await SeedPlayerAsync(source, noviceId, level: 10, isBot: false, activeAt: startTime, testItem.Id.Value, 100, coins: 10_000);
        await SeedPlayerAsync(source, lianqiId, level: 22, isBot: false, activeAt: startTime, testItem.Id.Value, 100, coins: 10_000);

        var options = ServerOptions.From(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Storage:ConnectionString"] = connectionString,
        }).Build()) with { MarketPartitionId = 0, MarketPartitionCount = 1 };

        var marketRepo = new PostgresMarketRepository(source, options, NullLogger<PostgresMarketRepository>.Instance, catalog);
        var economy = new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance);
        var assetRepo = new PostgresAssetRepository(source);
        var bailoutRepo = new MarketBailoutRepository(source);
        await using var marketRuntime = new MarketRuntime(marketRepo, options, NullLogger<MarketRuntime>.Instance, gameData: catalog);
        await marketRuntime.StartAsync(default);

        using var serviceProvider = new ServiceCollection().BuildServiceProvider();
        using var bailoutService = new MarketBailoutService(
            bailoutRepo, marketRuntime, economy, assetRepo, catalog, clock, serviceProvider, NullLogger<MarketBailoutService>.Instance);

        try
        {
            // 先计算该新手当日确定性报价，并刻意挂一个偏贵卖单（50 个，高于 MaxFillQtyMaterial=20 以同时验证部分成交与余量回挂）。
            var dayKey = DateOnly.FromDateTime(startTime.UtcDateTime);
            var quote = MarketBailoutRules.CalculateQuote(testItem.Id.Value, noviceId, dayKey, null, catalog, fastSettings)!;
            var overpricedSell = quote.BuyMaxPrice + 50;

            var noviceOrderId = OrderId.New();
            await marketRuntime.PlaceAsync(new PlaceOrderRequest(
                noviceOrderId, new PlayerId(noviceId), instrument, MarketSide.Sell, overpricedSell, 50,
                startTime, new IdempotencyKey($"test-novice-sell:{noviceOrderId.Value:D}")));

            // 练气玩家也挂同价卖单，用于验证「Gap=2 只帮凡俗、不碰练气」。
            var lianqiOrderId = OrderId.New();
            await marketRuntime.PlaceAsync(new PlaceOrderRequest(
                lianqiOrderId, new PlayerId(lianqiId), instrument, MarketSide.Sell, overpricedSell, 10,
                startTime, new IdempotencyKey($"test-lianqi-sell:{lianqiOrderId.Value:D}")));

            // 1. 陈化时间未满（只过 2 分钟）：巡检不生成议价也不吃单。
            clock.AdvanceTo(startTime.AddMinutes(2));
            var earlyScan = await bailoutService.RunScanOnceAsync();
            Assert.Equal(2, earlyScan.MainstreamMajorRealm);
            Assert.Equal(0, earlyScan.CreatedOffers);
            Assert.Equal(0, earlyScan.AutoFilledOrders);

            // 2. 陈化时间满（过 12 分钟）：仅新手单生成 pending 传音议价，练气单完全无视！
            clock.AdvanceTo(startTime.AddMinutes(12));
            var scan = await bailoutService.RunScanOnceAsync();
            Assert.Equal(1, scan.CreatedOffers);
            Assert.Equal(0, scan.AutoFilledOrders);

            var noviceOffers = await bailoutService.GetActiveOfferDtosByPlayerAsync(noviceId);
            Assert.Single(noviceOffers);
            var offerDto = noviceOffers[noviceOrderId.Value];
            Assert.Equal("pending", offerDto.Status);
            Assert.Equal(MarketBailoutIdentity.DisplayName, offerDto.NpcName);
            Assert.Equal(quote.BuyMaxPrice, offerDto.QuotedPrice);
            Assert.Equal(20d, offerDto.MaxQuantity); // 大额 50 个被裁剪为单次最多收 20 个

            var lianqiOffers = await bailoutService.GetActiveOfferDtosByPlayerAsync(lianqiId);
            Assert.Empty(lianqiOffers);

            // 3. 新手同意议价：立刻进入 5 秒交割态 accepting；未满 5 秒前调 settle 返回 settled=false。
            var accepted = await bailoutService.AcceptOfferAsync(noviceId, noviceOrderId.Value);
            Assert.Equal("accepting", accepted.Status);
            Assert.NotNull(accepted.SettleAt);
            Assert.Equal(clock.UtcNow.AddSeconds(5), accepted.SettleAt);

            clock.AdvanceTo(clock.UtcNow.AddSeconds(3));
            var earlySettle = await bailoutService.SettleOfferAsync(noviceId, noviceOrderId.Value);
            Assert.False(earlySettle.Settled);

            // 4. 满 5 秒到点：完成原子交割！
            clock.AdvanceTo(clock.UtcNow.AddSeconds(3));
            var settled = await bailoutService.SettleOfferAsync(noviceId, noviceOrderId.Value);
            Assert.True(settled.Settled);
            Assert.Equal(20d, settled.FilledQuantity);
            Assert.Equal(quote.BuyMaxPrice, settled.ExecutionPrice);

            // 验证余额：原 10,000 灵石 + (20 * BuyMaxPrice - ceil(2% 税))；
            var gross = 20d * quote.BuyMaxPrice;
            var expectedTax = Math.Ceiling(gross * 0.02d);
            var balances = await assetRepo.LoadBalancesAsync(noviceId);
            var coins = balances.First(b => b.AssetId == "currency.spirit-stone").Quantity;
            Assert.Equal(10_000d + gross - expectedTax, coins);

            // 验证大额单未吃尽的 30 个余量已自动按原价 overpricedSell 挂回盘口！
            var remainingOrders = marketRuntime.GetOrders(new PlayerId(noviceId), 10);
            var relisted = Assert.Single(remainingOrders);
            Assert.Equal(overpricedSell, relisted.Price);
            Assert.Equal(30d, relisted.RemainingQuantity);

            // 验证云游散修盘口零残留：不会在订单簿留下任何系统幽灵单。
            Assert.Empty(marketRuntime.GetOrders(new PlayerId(MarketBailoutIdentity.PlayerId), 10));

            // 验证指标零污染：market.item_stats 的 day_volume 与 reference_price 仍为 0 / null！
            var stats = Assert.Single(await marketRepo.LoadItemStatsAsync(testItem.Id.Value));
            Assert.Equal(0d, stats.DayVolume);
            Assert.Null(stats.ReferencePrice);
            Assert.Null(marketRuntime.TryGetReferencePrice(instrument));

            // 验证虚拟中转仓已入库 20 个，每日限额已记账。
            Assert.Equal(20d, await bailoutRepo.LoadVirtualPoolQuantityAsync(testItem.Id.Value, string.Empty));
            var usage = await bailoutRepo.LoadDailyUsageAsync(dayKey, noviceId);
            Assert.Equal(gross, usage.SellNotional);
            Assert.Equal(1, usage.FillCount);

            // 验证第二路径：另一名凡俗新手按合理价求购 5 个，满陈化后由云游散修直接自动吃单，并扣减虚拟中转仓。
            // 同时让主流筑基玩家挂出更高价同品种买单，验证云游散修定向吃单绝不误吃主流大号挂单、亦不错扣新手限额。
            var veteranSnipeOrderId = OrderId.New();
            await marketRuntime.PlaceAsync(new PlaceOrderRequest(
                veteranSnipeOrderId, new PlayerId(mainstreamIds[0]), instrument, MarketSide.Buy,
                Math.Min(testItem.SellPrice * 50.0, buyerQuoteAnchorPrice(testItem.SellPrice)), 5,
                clock.UtcNow, new IdempotencyKey($"test-veteran-snipe:{veteranSnipeOrderId.Value:D}")));

            var noviceBuyerId = Guid.NewGuid();
            await SeedPlayerAsync(source, noviceBuyerId, level: 8, isBot: false, activeAt: clock.UtcNow, testItem.Id.Value, 0, coins: 20_000);
            var buyerQuote = MarketBailoutRules.CalculateQuote(testItem.Id.Value, noviceBuyerId, dayKey, null, catalog, fastSettings)!;
            var buyerOrderId = OrderId.New();
            await marketRuntime.PlaceAsync(new PlaceOrderRequest(
                buyerOrderId, new PlayerId(noviceBuyerId), instrument, MarketSide.Buy, buyerQuote.SellMinPrice, 5,
                clock.UtcNow, new IdempotencyKey($"test-novice-buy:{buyerOrderId.Value:D}")));

            clock.AdvanceTo(clock.UtcNow.AddMinutes(12));
            var autoScan = await bailoutService.RunScanOnceAsync();
            Assert.Equal(1, autoScan.AutoFilledOrders);

            var buyerBalances = await assetRepo.LoadBalancesAsync(noviceBuyerId);
            var boughtQty = buyerBalances.First(b => b.AssetId == testItem.Id.Value).Quantity;
            Assert.Equal(5d, boughtQty);
            var veteranOrderAfter = await marketRuntime.GetOrderAsync(veteranSnipeOrderId.Value, new PlayerId(mainstreamIds[0]));
            Assert.NotNull(veteranOrderAfter);
            Assert.Equal(5d, veteranOrderAfter.RemainingQuantity);
            // 中转仓从 20 消耗 5 变为 15，实现跨玩家库存平滑！
            Assert.Equal(15d, await bailoutRepo.LoadVirtualPoolQuantityAsync(testItem.Id.Value, string.Empty));
        }
        finally
        {
            await CleanupBailoutStateAsync(source);
            await marketRuntime.StopAsync(default);
        }

        static double buyerQuoteAnchorPrice(double sellPrice) => sellPrice * 4.0;
    }

    private static GameDataCatalog CloneCatalogWithBailout(GameDataCatalog src, MarketBailoutSettings bailout) =>
        new(
            src.ContentVersion,
            src.Fingerprint,
            src.Actions,
            src.Items,
            src.Maps,
            src.Encounters,
            src.Monsters,
            src.RawItems,
            src.RawEquipments,
            src.CombatMonsters,
            src.CombatEncounters,
            src.WorldGraph,
            src.BaseAttributes,
            src.ExpectedAttributes,
            null,
            src.Duel,
            src.RealmProgression,
            src.Buildings,
            src.ShopOffers,
            src.MarketReferencePrice,
            bailout,
            src.RawDungeons,
            src.Dungeons);

    private static async Task CleanupBailoutStateAsync(NpgsqlDataSource source)
    {
        await using var conn = await source.OpenConnectionAsync();
        await using var cmd = new NpgsqlCommand("""
            DELETE FROM market.npc_offers;
            DELETE FROM market.npc_bailout_daily_usage;
            DELETE FROM market.npc_virtual_pool;
            """, conn);
        await cmd.ExecuteNonQueryAsync();
    }

    private static async Task SeedPlayerAsync(
        NpgsqlDataSource source,
        Guid playerId,
        int level,
        bool isBot,
        DateTimeOffset activeAt,
        string itemAssetId,
        double itemQty,
        double coins)
    {
        var accountId = Guid.NewGuid();
        await using var conn = await source.OpenConnectionAsync();
        await using (var a = new NpgsqlCommand("""
            INSERT INTO identity.accounts(account_id, login_normalized, password_hash, password_salt, password_iterations, status, is_bot, created_at, updated_at)
            VALUES ($1, $2, $3, $4, 100000, 1, $5, now(), now())
            """, conn))
        {
            a.Parameters.Add(new NpgsqlParameter { Value = accountId });
            a.Parameters.Add(new NpgsqlParameter { Value = $"bailout-{accountId:N}@test.local" });
            a.Parameters.Add(new NpgsqlParameter { Value = new byte[32] });
            a.Parameters.Add(new NpgsqlParameter { Value = new byte[32] });
            a.Parameters.Add(new NpgsqlParameter { Value = isBot });
            await a.ExecuteNonQueryAsync();
        }
        await using (var p = new NpgsqlCommand("""
            INSERT INTO identity.players(player_id, account_id, display_name, display_name_normalized, created_at, last_seen_at, status)
            VALUES ($1, $2, $3, $3, now(), now(), 1)
            """, conn))
        {
            p.Parameters.Add(new NpgsqlParameter { Value = playerId });
            p.Parameters.Add(new NpgsqlParameter { Value = accountId });
            p.Parameters.Add(new NpgsqlParameter { Value = $"修士{playerId.ToString("N")[..6]}" });
            await p.ExecuteNonQueryAsync();
        }
        await using (var proj = new NpgsqlCommand("""
            INSERT INTO game.player_projection(player_id, realm_rank, last_active_at, updated_at)
            VALUES ($1, $2, $3, now())
            ON CONFLICT (player_id) DO UPDATE SET realm_rank = EXCLUDED.realm_rank, last_active_at = EXCLUDED.last_active_at
            """, conn))
        {
            proj.Parameters.Add(new NpgsqlParameter { Value = playerId });
            proj.Parameters.Add(new NpgsqlParameter { Value = (double)level });
            proj.Parameters.Add(new NpgsqlParameter { Value = activeAt });
            await proj.ExecuteNonQueryAsync();
        }
        if (coins > 0)
        {
            await using var b1 = new NpgsqlCommand("""
                INSERT INTO economy.player_asset_balances(player_id, asset_id, variant, quantity, version, updated_at)
                VALUES ($1, 'currency.spirit-stone', '', $2, 1, now())
                ON CONFLICT (player_id, asset_id, variant) DO UPDATE SET quantity = EXCLUDED.quantity
                """, conn);
            b1.Parameters.Add(new NpgsqlParameter { Value = playerId });
            b1.Parameters.Add(new NpgsqlParameter { Value = coins });
            await b1.ExecuteNonQueryAsync();
        }
        if (itemQty > 0)
        {
            await using var b2 = new NpgsqlCommand("""
                INSERT INTO economy.player_asset_balances(player_id, asset_id, variant, quantity, version, updated_at)
                VALUES ($1, $2, '', $3, 1, now())
                ON CONFLICT (player_id, asset_id, variant) DO UPDATE SET quantity = EXCLUDED.quantity
                """, conn);
            b2.Parameters.Add(new NpgsqlParameter { Value = playerId });
            b2.Parameters.Add(new NpgsqlParameter { Value = itemAssetId });
            b2.Parameters.Add(new NpgsqlParameter { Value = itemQty });
            await b2.ExecuteNonQueryAsync();
        }
    }
}
