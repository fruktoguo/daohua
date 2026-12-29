namespace Domain.Tests;

/// <summary>
/// 市场测试：价格时间优先撮合、所有权撤单、恢复投影与版本锁定不变量。
/// </summary>
public sealed class MarketTests
{
    /// <summary>
    /// 价格-时间优先撮合：高价买单按更优的挂单价成交，剩余量留在盘口。
    /// </summary>
    [Fact]
    public void PriceTimePriorityProducesDeterministicFill()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var book = new OrderBook(instrument);
        var seller = PlayerId.New();
        var buyer = PlayerId.New();
        var now = DateTimeOffset.UtcNow;
        book.Place(new PlaceOrderRequest(OrderId.New(), seller, instrument, MarketSide.Sell, 5, 3, now, new IdempotencyKey("sell-1")));
        var result = book.Place(new PlaceOrderRequest(OrderId.New(), buyer, instrument, MarketSide.Buy, 6, 2, now.AddMilliseconds(1), new IdempotencyKey("buy-1")));

        var fill = Assert.Single(result.Fills);
        Assert.Equal(5, fill.Price);
        Assert.Equal(2, fill.Quantity);
        var active = Assert.Single(book.ExportActiveOrders());
        Assert.Equal(1, active.RemainingQuantity);
    }

    /// <summary>
    /// 撤单校验所有者身份：非订单所属玩家撤单必须抛错。
    /// </summary>
    [Fact]
    public void OwnerCannotCancelAnotherPlayersOrder()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var book = new OrderBook(instrument);
        var owner = PlayerId.New();
        var order = new PlaceOrderRequest(OrderId.New(), owner, instrument, MarketSide.Sell, 5, 1, DateTimeOffset.UtcNow, new IdempotencyKey("sell-1"));
        book.Place(order);
        Assert.Throws<DomainException>(() => book.Cancel(order.OrderId, PlayerId.New()));
    }

    /// <summary>
    /// Restore 只重建盘口投影与版本号，不得触发撮合产生意外成交。
    /// </summary>
    [Fact]
    public void RestoreRebuildsProjectionWithoutMatching()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var seller = PlayerId.New();
        var now = DateTimeOffset.UtcNow;
        var source = new OrderBook(instrument);
        var placed = source.Place(new PlaceOrderRequest(OrderId.New(), seller, instrument, MarketSide.Sell, 5, 3, now, new IdempotencyKey("sell-1")));
        var restored = new OrderBook(instrument);
        restored.Restore(new[] { placed.IncomingOrder }, version: placed.BookVersion);

        Assert.Single(restored.ActiveOrders);
        Assert.Equal(placed.IncomingOrder.OrderId, restored.ActiveOrders.Single().OrderId);
        Assert.Equal(placed.BookVersion, restored.Version);
    }

    /// <summary>
    /// 恢复时未定义的订单状态码、以及低于订单 Sequence 的盘口版本均必须拒绝。
    /// </summary>
    [Fact]
    public void RestoreRejectsInvalidStatusAndSequence()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var restored = new OrderBook(instrument);
        var invalid = new MarketOrder(OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, 1, 1, 1, 1, DateTimeOffset.UtcNow, null, (MarketOrderStatus)99);

        var error = Assert.Throws<DomainException>(() => restored.Restore([invalid], version: 1));

        Assert.Equal(DomainErrorCode.InvalidArgument, error.Code);
    }

    /// <summary>锁定不变量：盘口 version 与订单 sequence 是独立计数空间，但每次挂单同步递增、
    /// 撤单/过期只递增 version，且数据库恢复路径以 max(Sequence) 播种 version，因此恢复时恒有 version ≥ max(sequence)。</summary>
    [Fact]
    public void RestoreLocksVersionNotBelowOrderSequence()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var book = new OrderBook(instrument);
        var placed = book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, 5, 1, DateTimeOffset.UtcNow, new IdempotencyKey("sell-1")));
        var restored = new OrderBook(instrument);

        var error = Assert.Throws<DomainException>(() => restored.Restore([placed.IncomingOrder], version: placed.IncomingOrder.Sequence - 1));

        Assert.Equal(DomainErrorCode.InvalidArgument, error.Code);
        restored.Restore([placed.IncomingOrder], version: placed.IncomingOrder.Sequence);
        Assert.Equal(placed.IncomingOrder.Sequence, restored.Version);
    }

    [Fact]
    public void PlaceRejectsDecimalQuantity()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var book = new OrderBook(instrument);
        var error = Assert.Throws<DomainException>(() =>
            book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, 5, 1.5, DateTimeOffset.UtcNow, new IdempotencyKey("sell-decimal"))));
        Assert.Equal(DomainErrorCode.InvalidArgument, error.Code);
    }

    /// <summary>
    /// 每标的单笔约束：同一玩家在本簿已有活动挂单时，同向第二笔与反向买卖都被拒绝；
    /// 撤单把订单移出属主索引后立即可换向重挂，其他玩家与其他标的/变体不受影响。
    /// </summary>
    [Fact]
    public void PlaceRejectsSecondActiveOrderOfSameOwnerOnly()
    {
        var instrument = new MarketInstrument(new ItemId("item.single-order"));
        var book = new OrderBook(instrument);
        var owner = PlayerId.New();
        var other = PlayerId.New();
        var now = DateTimeOffset.UtcNow;
        var sell = book.Place(new PlaceOrderRequest(OrderId.New(), owner, instrument, MarketSide.Sell, 5, 2, now, new IdempotencyKey("sell-1")));

        var sameSide = Assert.Throws<DomainException>(() =>
            book.Place(new PlaceOrderRequest(OrderId.New(), owner, instrument, MarketSide.Sell, 7, 1, now, new IdempotencyKey("sell-2"))));
        Assert.Equal(DomainErrorCode.OwnerOrderExists, sameSide.Code);
        var opposite = Assert.Throws<DomainException>(() =>
            book.Place(new PlaceOrderRequest(OrderId.New(), owner, instrument, MarketSide.Buy, 9, 1, now, new IdempotencyKey("buy-1"))));
        Assert.Equal(DomainErrorCode.OwnerOrderExists, opposite.Code);

        // 被拒绝的请求不留痕：盘口仍只有原卖单，且没有任何资产冻结类副作用由簿侧产生。
        var active = Assert.Single(book.ExportActiveOrders());
        Assert.Equal(sell.IncomingOrder.OrderId, active.OrderId);
        Assert.Equal(1, book.Version);

        // 其他玩家可正常挂同标的反向单（并撮合），不受他人活动单约束。
        Assert.Single(book.Place(new PlaceOrderRequest(OrderId.New(), other, instrument, MarketSide.Buy, 5, 1, now, new IdempotencyKey("other-buy"))).Fills);

        // 撤单后立即可换向重挂；换向单不再被拒。
        book.Cancel(sell.IncomingOrder.OrderId, owner);
        var rebid = book.Place(new PlaceOrderRequest(OrderId.New(), owner, instrument, MarketSide.Buy, 4, 1, now, new IdempotencyKey("buy-after-cancel")));
        Assert.Equal(MarketOrderStatus.Active, rebid.IncomingOrder.Status);
        Assert.Empty(rebid.Fills);
        Assert.Null(book.ActiveOrderOf(PlayerId.New()));
    }

    /// <summary>
    /// 每标的约束的作用域是单本订单簿：同一玩家在基础簿与 "+3" 强化簿可各挂一笔，
    /// 与钱包按 (itemId, variant) 行冻结互不挤占的口径一致。
    /// </summary>
    [Fact]
    public void PlaceAllowsOneOrderPerInstrumentAcrossVariants()
    {
        var baseInstrument = new MarketInstrument(new ItemId("equipment.qingfeng-sword"));
        var enhanced = new MarketInstrument(new ItemId("equipment.qingfeng-sword"), "+3");
        var owner = PlayerId.New();
        var now = DateTimeOffset.UtcNow;
        var baseBook = new OrderBook(baseInstrument);
        var enhancedBook = new OrderBook(enhanced);

        baseBook.Place(new PlaceOrderRequest(OrderId.New(), owner, baseInstrument, MarketSide.Sell, 10, 1, now, new IdempotencyKey("base-sell")));
        enhancedBook.Place(new PlaceOrderRequest(OrderId.New(), owner, enhanced, MarketSide.Sell, 100, 1, now, new IdempotencyKey("plus3-sell")));

        Assert.NotNull(baseBook.ActiveOrderOf(owner));
        Assert.NotNull(enhancedBook.ActiveOrderOf(owner));
        Assert.Equal(enhanced, enhancedBook.ActiveOrderOf(owner)!.Instrument);
    }

    /// <summary>
    /// 恢复重建后约束依旧生效：Restore 按活动订单重造属主索引，
    /// 重启前已存在的单在重启后继续阻止同标的新增挂单。
    /// </summary>
    [Fact]
    public void RestoreRebuildsOwnerIndexSoConstraintSurvivesRestart()
    {
        var instrument = new MarketInstrument(new ItemId("item.restored-owner"));
        var owner = PlayerId.New();
        var now = DateTimeOffset.UtcNow;
        var source = new OrderBook(instrument);
        var placed = source.Place(new PlaceOrderRequest(OrderId.New(), owner, instrument, MarketSide.Sell, 5, 3, now, new IdempotencyKey("sell")));

        var restored = new OrderBook(instrument);
        restored.Restore(source.ExportActiveOrders(), source.Version);

        Assert.Equal(placed.IncomingOrder.OrderId, restored.ActiveOrderOf(owner)?.OrderId);
        var error = Assert.Throws<DomainException>(() =>
            restored.Place(new PlaceOrderRequest(OrderId.New(), owner, instrument, MarketSide.Buy, 6, 1, now, new IdempotencyKey("buy"))));
        Assert.Equal(DomainErrorCode.OwnerOrderExists, error.Code);
    }

    [Fact]
    public void PlaceSkipsProhibitedCrossTradePartnersWithoutMatching()
    {
        var instrument = new MarketInstrument(new ItemId("item.material.iron"));
        var book = new OrderBook(instrument);
        var bigAccount = PlayerId.New();
        var normalSeller = PlayerId.New();
        var botAccount = PlayerId.New();
        var now = DateTimeOffset.UtcNow;

        // 大号挂天价卖单 20000 灵石，正常玩家挂正常卖单 100 灵石
        var bigSell = book.Place(new PlaceOrderRequest(OrderId.New(), bigAccount, instrument, MarketSide.Sell, 20000, 10, now, new IdempotencyKey("big-sell")));
        var normalSell = book.Place(new PlaceOrderRequest(OrderId.New(), normalSeller, instrument, MarketSide.Sell, 100, 5, now, new IdempotencyKey("norm-sell")));

        // 小号发起买单（最高愿意出 20000 灵石，但设置了禁止与大号成交的谓词）
        var botBuy = book.Place(
            new PlaceOrderRequest(OrderId.New(), botAccount, instrument, MarketSide.Buy, 20000, 10, now, new IdempotencyKey("bot-buy")),
            journal: null,
            isProhibitedCrossTrade: (incoming, maker) => maker == bigAccount);

        // 断言：小号只吃了正常卖家的 5 个，大号的 10 个被完全跳过！
        Assert.Single(botBuy.Fills);
        Assert.Equal(normalSeller, botBuy.Fills[0].SellerId);
        Assert.Equal(5, botBuy.Fills[0].Quantity);
        Assert.Equal(100, botBuy.Fills[0].Price);

        // 大号的订单完好无损挂在盘口
        var bigActive = book.ActiveOrderOf(bigAccount);
        Assert.NotNull(bigActive);
        Assert.Equal(10, bigActive.RemainingQuantity);
    }

    [Fact]
    public void PlaceRejectsExcessPricePrecisionProducesDeterministicFillIdAndAllowsExpiredRePlacement()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var bookA = new OrderBook(instrument);
        var bookB = new OrderBook(instrument);
        var seller = PlayerId.New();
        var buyer = PlayerId.New();
        var now = new DateTimeOffset(2026, 11, 20, 0, 0, 0, TimeSpan.Zero);

        var error = Assert.Throws<DomainException>(() =>
            bookA.Place(new PlaceOrderRequest(OrderId.New(), seller, instrument, MarketSide.Sell, 10.12345, 1, now, new IdempotencyKey("bad-tick"))));
        Assert.Equal(DomainErrorCode.InvalidArgument, error.Code);

        var sellId = OrderId.New();
        var buyId = OrderId.New();
        bookA.Place(new PlaceOrderRequest(sellId, seller, instrument, MarketSide.Sell, 5.25, 2, now, new IdempotencyKey("s-a")));
        var fillA = bookA.Place(new PlaceOrderRequest(buyId, buyer, instrument, MarketSide.Buy, 6, 1, now.AddSeconds(1), new IdempotencyKey("b-a"))).Fills.Single();

        bookB.Place(new PlaceOrderRequest(sellId, seller, instrument, MarketSide.Sell, 5.25, 2, now, new IdempotencyKey("s-b")));
        var fillB = bookB.Place(new PlaceOrderRequest(buyId, buyer, instrument, MarketSide.Buy, 6, 1, now.AddSeconds(1), new IdempotencyKey("b-b"))).Fills.Single();
        Assert.Equal(fillA.TradeId, fillB.TradeId);

        // 卖单 30 天到期后，即使尚未调用 Expire()，卖家仍可直接挂新单而不受过期旧单阻塞。
        var renewed = bookA.Place(new PlaceOrderRequest(OrderId.New(), seller, instrument, MarketSide.Sell, 8, 1, now.AddDays(30), new IdempotencyKey("s-renew")));
        Assert.Equal(8, renewed.IncomingOrder.Price);
    }

    /// <summary>单价与挂单总金额受 IEEE-754 安全整数上限（10^15）约束，防止超大额失真。</summary>
    [Fact]
    public void PlaceEnforcesMaxSafeNotionalCap()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var book = new OrderBook(instrument);
        var now = new DateTimeOffset(2026, 12, 6, 0, 0, 0, TimeSpan.Zero);

        var priceTooHigh = Assert.Throws<DomainException>(() =>
            book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, OrderBook.MaxOrderNotional + 1, 1, now, new IdempotencyKey("over-price"))));
        Assert.Equal(DomainErrorCode.InvalidArgument, priceTooHigh.Code);

        var totalTooHigh = Assert.Throws<DomainException>(() =>
            book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Buy, 500_000_000_000_000d, 3, now, new IdempotencyKey("over-total"))));
        Assert.Equal(DomainErrorCode.InvalidArgument, totalTooHigh.Code);

        var exactCap = book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, OrderBook.MaxOrderNotional, 1, now, new IdempotencyKey("exact-cap")));
        Assert.Equal(OrderBook.MaxOrderNotional, exactCap.IncomingOrder.Price);
    }

    /// <summary>散修专属对手方挂单实行双向隔离：既不误吃公共盘口，也不被非目标玩家截胡。</summary>
    [Fact]
    public void ExclusiveCounterpartyId_EnforcesBidirectionalIsolation()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var book = new OrderBook(instrument);
        var publicSeller = PlayerId.New();
        var targetSeller = PlayerId.New();
        var strangerSeller = PlayerId.New();
        var wandererBuyer = PlayerId.New();
        var now = new DateTimeOffset(2026, 12, 8, 0, 0, 0, TimeSpan.Zero);

        book.Place(new PlaceOrderRequest(OrderId.New(), publicSeller, instrument, MarketSide.Sell, 50, 2, now, new IdempotencyKey("pub-sell")));

        var wandererBuy = book.Place(new PlaceOrderRequest(
            OrderId.New(), wandererBuyer, instrument, MarketSide.Buy, 100, 2, now.AddSeconds(1), new IdempotencyKey("wan-buy"),
            ExclusiveCounterpartyId: targetSeller));
        Assert.Empty(wandererBuy.Fills);
        Assert.Equal(2, book.ActiveOrderOf(publicSeller)?.RemainingQuantity);

        var strangerAttempt = book.Place(new PlaceOrderRequest(
            OrderId.New(), strangerSeller, instrument, MarketSide.Sell, 60, 2, now.AddSeconds(2), new IdempotencyKey("stranger-sell")));
        Assert.Empty(strangerAttempt.Fills);

        var targetMatch = book.Place(new PlaceOrderRequest(
            OrderId.New(), targetSeller, instrument, MarketSide.Sell, 80, 2, now.AddSeconds(3), new IdempotencyKey("target-sell"),
            ExclusiveCounterpartyId: wandererBuyer));
        var fill = Assert.Single(targetMatch.Fills);
        Assert.Equal(targetSeller, fill.SellerId);
        Assert.Equal(wandererBuyer, fill.BuyerId);
        Assert.Equal(2, fill.Quantity);
    }

    /// <summary>盘口深度快照直接按序聚合活跃档位并截断，终态订单淘汰不影响任何活跃挂单。</summary>
    [Fact]
    public void SnapshotAggregatesDepthDirectlyAndPruneTerminalOrdersPreservesActiveOrders()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var book = new OrderBook(instrument);
        var now = new DateTimeOffset(2026, 12, 8, 1, 0, 0, TimeSpan.Zero);

        for (var i = 0; i < 3; i++)
        {
            book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, 10, 1, now.AddSeconds(i * 2), new IdempotencyKey($"ts-{i}")));
            book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Buy, 10, 1, now.AddSeconds(i * 2 + 1), new IdempotencyKey($"tb-{i}")));
        }

        book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, 10, 2, now.AddMinutes(1), new IdempotencyKey("ask-10a")));
        book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, 10, 3, now.AddMinutes(2), new IdempotencyKey("ask-10b")));
        book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, 12, 1, now.AddMinutes(3), new IdempotencyKey("ask-12")));
        book.Place(new PlaceOrderRequest(OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, 15, 4, now.AddMinutes(4), new IdempotencyKey("ask-15")));

        var snapshot = book.Snapshot(depth: 2, now: now.AddMinutes(5));
        Assert.Equal(2, snapshot.Asks.Count);
        Assert.Equal(10, snapshot.Asks[0].Price);
        Assert.Equal(5, snapshot.Asks[0].Quantity);
        Assert.Equal(12, snapshot.Asks[1].Price);
        Assert.Equal(1, snapshot.Asks[1].Quantity);

        var pruned = book.PruneTerminalOrders(maxRetainedTerminal: 2);
        Assert.Equal(4, pruned);
        Assert.Equal(4, book.ActiveOrders.Count);
        Assert.Equal(4, book.ExportActiveOrders().Count);
    }

    /// <summary>定向对手专属单不计入公开卖一价与盘口聚合深度，避免云游散修瞬态对手单污染公共行情。</summary>
    [Fact]
    public void ExclusiveCounterpartyId_IsExcludedFromPublicBestAskAndSnapshotLevels()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var book = new OrderBook(instrument);
        var targetBuyer = PlayerId.New();
        var targetSeller = PlayerId.New();
        var now = new DateTimeOffset(2026, 12, 9, 0, 0, 0, TimeSpan.Zero);

        book.Place(new PlaceOrderRequest(
            OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, 5, 10, now, new IdempotencyKey("exc-ask"),
            ExclusiveCounterpartyId: targetBuyer));
        book.Place(new PlaceOrderRequest(
            OrderId.New(), PlayerId.New(), instrument, MarketSide.Buy, 200, 10, now.AddSeconds(1), new IdempotencyKey("exc-bid"),
            ExclusiveCounterpartyId: targetSeller));

        Assert.Null(book.BestAskPrice);
        Assert.Null(book.BestLevelPrices.Ask);
        Assert.Null(book.BestLevelPrices.Bid);
        var emptyPublicSnapshot = book.Snapshot(depth: 5, now: now.AddSeconds(2));
        Assert.Empty(emptyPublicSnapshot.Asks);
        Assert.Empty(emptyPublicSnapshot.Bids);
        Assert.Equal(2, book.ActiveOrders.Count);

        book.Place(new PlaceOrderRequest(
            OrderId.New(), PlayerId.New(), instrument, MarketSide.Sell, 18, 3, now.AddSeconds(3), new IdempotencyKey("pub-ask")));
        Assert.Equal(18, book.BestAskPrice);
        var snapshot = book.Snapshot(depth: 5, now: now.AddSeconds(4));
        var ask = Assert.Single(snapshot.Asks);
        Assert.Equal(18, ask.Price);
        Assert.Equal(3, ask.Quantity);
        Assert.Empty(snapshot.Bids);
        book.Place(new PlaceOrderRequest(
            OrderId.New(), PlayerId.New(), instrument, MarketSide.Buy, 12, 2, now.AddSeconds(5), new IdempotencyKey("pub-bid")));
        Assert.Equal(18, book.BestLevelPrices.Ask);
        Assert.Equal(12, book.BestLevelPrices.Bid);
        Assert.Equal(4, book.ActiveOrderCount);
    }

    [Fact]
    public void RestoredIndexes_KeepLevelPrecisionOwnerOrderAndCountsAcrossUndoAndExpiry()
    {
        var instrument = new MarketInstrument(new ItemId("item.ningxue-grass"));
        var book = new OrderBook(instrument);
        var owner = PlayerId.New();
        var now = DateTimeOffset.UtcNow;
        var first = new MarketOrder(OrderId.New(), owner, instrument, MarketSide.Sell, 10.123456, 1, 1, 1,
            now, now.AddMinutes(1), MarketOrderStatus.Active);
        var second = first with { OrderId = OrderId.New(), Sequence = 2, Price = 10.123452 };
        var bid = first with { OrderId = OrderId.New(), OwnerId = PlayerId.New(), Side = MarketSide.Buy, Price = 8.876543, Sequence = 3 };
        book.Restore([bid, second, first], 3);
        var depth = book.Snapshot(1);
        Assert.Equal(Assert.Single(depth.Asks).Price, book.BestLevelPrices.Ask);
        Assert.Equal(Assert.Single(depth.Bids).Price, book.BestLevelPrices.Bid);
        Assert.Equal(second, Assert.Single(book.OrdersByOwner(owner, 1)));
        Assert.Equal(3, book.ActiveOrderCount);
        Assert.Empty(book.GetExpiredOrders(now));

        var journal = new OrderBookJournal();
        book.Cancel(second.OrderId, owner, journal);
        Assert.Equal(2, book.ActiveOrderCount);
        Assert.Equal(first, Assert.Single(book.OrdersByOwner(owner)));
        book.Undo(journal);
        var restored = new List<MarketOrder>();
        book.AppendActiveOrders(restored);
        Assert.Equal(new[] { second, first, bid }, restored);
        Assert.Equal(restored.Count, book.ActiveOrderCount);
        Assert.Equal(new[] { first, second, bid }, book.Expire(now.AddMinutes(1)));
        Assert.Equal(0, book.ActiveOrderCount);
        Assert.Empty(book.ExportActiveOrders());
        Assert.Empty(book.GetExpiredOrders(now.AddMinutes(2)));
    }
}
