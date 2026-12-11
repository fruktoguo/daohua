using Domain.Common;
using Domain.GameData;
using Domain.Market;
using Protocol;

namespace Server.Clean;

/// <summary>单轮云游散修巡检执行摘要（供 Ops 面板与单测核验）。</summary>
public sealed record MarketBailoutScanSummary(
    bool Enabled,
    int MainstreamMajorRealm,
    string MainstreamMajorRealmName,
    int NoviceMaxMajorRealm,
    int ScannedOrders,
    int AutoFilledOrders,
    int CreatedOffers,
    int SettledOffers,
    DateTimeOffset ScannedAt);

/// <summary>Ops 面板展示的云游散修托底全景快照。</summary>
public sealed record MarketBailoutOpsStatus(
    bool Enabled,
    int MinMajorRealmGap,
    int MainstreamMajorRealm,
    string MainstreamMajorRealmName,
    int NoviceMaxMajorRealm,
    string NoviceMaxMajorRealmName,
    string DayKey,
    double GlobalBuyNotional,
    double GlobalSellNotional,
    double GlobalNetOutflow,
    double GlobalDailyNetOutflowLimit,
    int GlobalFillCount,
    int DistinctNovicePlayers,
    int PendingOffers,
    int AcceptingOffers,
    DateTimeOffset? LastScanAt,
    IReadOnlyList<MarketBailoutPoolRow> VirtualPoolTop);

/// <summary>
/// 玩家坊市挂单/撤单门闸边界（由宿主 EcsPlayerRuntimeAdapter 实现，隔离 Server.Clean 与 Server 依赖方向）。
/// </summary>
public interface IMarketPlayerOrderGateway
{
    ValueTask<PlacementResult> PlaceMarketOrderAsync(PlaceOrderRequest request, CancellationToken cancellationToken = default);
    ValueTask<CancellationResult> CancelMarketOrderAsync(
        OrderId orderId,
        PlayerId ownerId,
        MarketInstrument fallbackInstrument,
        string idempotencyKey,
        CancellationToken cancellationToken = default,
        bool allowAcceptingBailout = false);
}

/// <summary>
/// 坊市「云游散修」动态新手托底与传音议价引擎。
/// 负责：
/// 1. 定期刷新全服主流大境界并扫描落后的新手冷清非稀有挂单；
/// 2. 价格合理且陈化满时直接按限额吃单，价格不合理时生成带红点的传音议价单；
/// 3. 受理玩家同意/婉拒议价，并在 5 秒持续进度交割期满后复用正常坊市账本原子完成交割。
/// </summary>
public sealed class MarketBailoutService(
    MarketBailoutRepository repository,
    MarketRuntime marketRuntime,
    IEconomyTransactionStore economy,
    IAssetBalanceRepository assetBalances,
    GameDataCatalog gameData,
    IPlayerSimulationClock clock,
    IServiceProvider services,
    ILogger<MarketBailoutService> logger) : IHostedService, IDisposable
{
    private const string CoinsAsset = "currency.spirit-stone";
    private readonly SemaphoreSlim _workGate = new(1, 1);
    private CancellationTokenSource? _lifetime;
    private Task? _loopTask;
    private volatile int _lastMainstreamMajorRealm;
    private long _lastScanAtUnixMs;
    private bool _identityEnsured;

    /// <summary>当前生效的配表调参。</summary>
    public MarketBailoutSettings Settings => gameData.MarketBailout;

    /// <summary>启动后台双节奏循环（每 1s 结算到点 5 秒交割单，每 ScanIntervalSeconds 执行冷清挂单巡检）。</summary>
    public Task StartAsync(CancellationToken cancellationToken)
    {
        _lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        _loopTask = RunLoopAsync(_lifetime.Token);
        return Task.CompletedTask;
    }

    /// <summary>停止后台巡检循环。</summary>
    public async Task StopAsync(CancellationToken cancellationToken)
    {
        _lifetime?.Cancel();
        if (_loopTask is not null)
        {
            try { await _loopTask.ConfigureAwait(false); }
            catch (OperationCanceledException) { }
        }
    }

    /// <summary>释放信号量与取消令牌。</summary>
    public void Dispose()
    {
        _lifetime?.Dispose();
        _workGate.Dispose();
    }

    /// <summary>查询玩家当前所有挂单对应的活跃传音议价映射（orderId -> DTO）。</summary>
    public async ValueTask<IReadOnlyDictionary<Guid, MarketNpcOfferDto>> GetActiveOfferDtosByPlayerAsync(
        Guid playerId,
        CancellationToken cancellationToken = default)
    {
        var now = clock.UtcNow;
        var records = await repository.LoadActiveOffersByPlayerAsync(playerId, now, cancellationToken).ConfigureAwait(false);
        var result = new Dictionary<Guid, MarketNpcOfferDto>(records.Count);
        foreach (var (orderId, record) in records)
            result[orderId] = ToDto(record, now);
        return result;
    }

    /// <summary>查询玩家坊市导航与「我的订单」Tab 所需的议价红点计数。</summary>
    public async ValueTask<MarketNpcOfferSummaryDto> GetOfferSummaryAsync(
        Guid playerId,
        CancellationToken cancellationToken = default)
    {
        if (!Settings.Enabled) return new MarketNpcOfferSummaryDto(0, 0);
        var (pending, accepting) = await repository.CountActiveOffersByPlayerAsync(playerId, clock.UtcNow, cancellationToken).ConfigureAwait(false);
        return new MarketNpcOfferSummaryDto(pending, accepting);
    }

    /// <summary>检查订单当前是否处于 5 秒交割中（用于防止交割瞬间并发撤单）。</summary>
    public async ValueTask<bool> IsOrderAcceptingAsync(Guid orderId, CancellationToken cancellationToken = default)
    {
        if (!Settings.Enabled) return false;
        var offer = await repository.LoadOfferAsync(orderId, cancellationToken).ConfigureAwait(false);
        if (offer is null || !string.Equals(offer.Status, "accepting", StringComparison.Ordinal))
            return false;
        if (offer.SettleAt is { } settleAt
            && clock.UtcNow >= settleAt.AddSeconds(Math.Max(30, Settings.SettleDelaySeconds * 6)))
        {
            return false;
        }
        return true;
    }

    /// <summary>玩家撤单后联动失效其待确认议价单。</summary>
    public ValueTask NotifyOrderCancelledAsync(Guid orderId, CancellationToken cancellationToken = default) =>
        repository.InvalidatePendingOfferForOrderAsync(orderId, clock.UtcNow, cancellationToken);

    /// <summary>
    /// 玩家点击【按此价成交】：校验订单状态、每日限额与补差余额后，立即原子进入 5 秒持续进度交割态。
    /// </summary>
    public async ValueTask<MarketNpcOfferDto> AcceptOfferAsync(
        Guid playerId,
        Guid orderId,
        CancellationToken cancellationToken = default)
    {
        if (!Settings.Enabled)
            throw new DomainException(DomainErrorCode.InvalidArgument, "云游散修托底当前未开启。");
        if (!marketRuntime.IsReady)
            throw new InvalidOperationException("市场分片尚未就绪。");

        var now = clock.UtcNow;
        var offer = await repository.LoadOfferAsync(orderId, cancellationToken).ConfigureAwait(false);
        if (offer is null || offer.PlayerId != playerId)
            throw new DomainException(DomainErrorCode.NotFound, "未找到对应的云游散修传音议价。");

        if (string.Equals(offer.Status, "accepting", StringComparison.Ordinal))
            return ToDto(offer, now);
        if (!string.Equals(offer.Status, "pending", StringComparison.Ordinal) || offer.ExpiresAt <= now)
            throw new DomainException(DomainErrorCode.Conflict, "该条传音议价已过期或已处理。");

        var order = await marketRuntime.GetOrderAsync(orderId, new PlayerId(playerId), cancellationToken).ConfigureAwait(false);
        if (order is null || order.Status is not (MarketOrderStatus.Active or MarketOrderStatus.PartiallyFilled) || order.RemainingQuantity < 1)
        {
            await repository.MarkOfferStatusAsync(orderId, "invalidated", now, cancellationToken).ConfigureAwait(false);
            throw new DomainException(DomainErrorCode.Conflict, "原挂单已成交或撤销，本次议价已自动失效。");
        }

        var fillQty = Math.Floor(Math.Min(offer.MaxQuantity, order.RemainingQuantity));
        if (fillQty < 1)
        {
            await repository.MarkOfferStatusAsync(orderId, "invalidated", now, cancellationToken).ConfigureAwait(false);
            throw new DomainException(DomainErrorCode.Conflict, "原挂单已无剩余可交割数量。");
        }

        // 预先核验限额与买单补差灵石：避免让玩家白白等待 5 秒后才报错。
        var dayKey = DateOnly.FromDateTime(now.UtcDateTime);
        var playerUsage = await repository.LoadDailyUsageAsync(dayKey, playerId, cancellationToken).ConfigureAwait(false);
        var globalUsage = await repository.LoadDailyUsageAsync(dayKey, MarketBailoutRepository.GlobalUsagePlayerId, cancellationToken).ConfigureAwait(false);
        var poolQty = await repository.LoadVirtualPoolQuantityAsync(offer.AssetId, offer.Variant, cancellationToken).ConfigureAwait(false);
        var side = Enum.Parse<MarketSide>(offer.Side, ignoreCase: true);
        var usedNotional = side == MarketSide.Buy ? playerUsage.BuyNotional : playerUsage.SellNotional;
        var allowedQty = MarketBailoutRules.CalculateMaxFillQuantity(
            offer.AssetId, side, fillQty, offer.QuotedPrice,
            usedNotional, playerUsage.BuyEquipmentCount, globalUsage.NetOutflow, poolQty, gameData, Settings);
        if (allowedQty < 1)
            throw new DomainException(DomainErrorCode.Conflict, "今日云游散修交易额度已满，明日再来吧。");

        if (side == MarketSide.Buy)
        {
            var extraCoinsNeeded = Math.Max(0, (offer.QuotedPrice - order.Price) * allowedQty);
            if (extraCoinsNeeded > 0)
            {
                await FlushOnlinePlayerWalletIfLoadedAsync(playerId, cancellationToken).ConfigureAwait(false);
                var balances = await assetBalances.LoadBalancesAsync(playerId, cancellationToken).ConfigureAwait(false);
                var spiritStones = balances
                    .FirstOrDefault(row => string.Equals(row.AssetId, CoinsAsset, StringComparison.Ordinal) && string.IsNullOrEmpty(row.Variant))
                    ?.Quantity ?? 0d;
                if (spiritStones + 1e-6 < extraCoinsNeeded)
                    throw new DomainException(DomainErrorCode.InvalidArgument, $"灵石不足，需额外补足 {Math.Ceiling(extraCoinsNeeded):0} 灵石差价。");
            }
        }

        var settleAt = now.AddSeconds(Settings.SettleDelaySeconds);
        var updated = await repository.TryMarkAcceptingAsync(orderId, playerId, now, settleAt, cancellationToken).ConfigureAwait(false);
        if (updated is null)
        {
            var latest = await repository.LoadOfferAsync(orderId, cancellationToken).ConfigureAwait(false);
            if (latest is not null && string.Equals(latest.Status, "accepting", StringComparison.Ordinal))
                return ToDto(latest, now);
            throw new DomainException(DomainErrorCode.Conflict, "议价状态已变更，请刷新后重试。");
        }

        return ToDto(updated, now);
    }

    /// <summary>玩家点击【婉拒】：永久关闭该订单的传音红点，不再重复打扰。</summary>
    public async ValueTask DeclineOfferAsync(Guid playerId, Guid orderId, CancellationToken cancellationToken = default)
    {
        var ok = await repository.TryDeclineOfferAsync(orderId, playerId, clock.UtcNow, cancellationToken).ConfigureAwait(false);
        if (!ok)
        {
            var existing = await repository.LoadOfferAsync(orderId, cancellationToken).ConfigureAwait(false);
            if (existing is null || existing.PlayerId != playerId)
                throw new DomainException(DomainErrorCode.NotFound, "未找到对应的传音议价。");
            if (string.Equals(existing.Status, "accepting", StringComparison.Ordinal))
                throw new DomainException(DomainErrorCode.Conflict, "云游散修已在点验交割，请稍候完成。");
        }
    }

    /// <summary>
    /// 幂等触发到点交割（前端 5 秒进度条满格时可主动调用，后台 1s 循环也会兜底自动触发）。
    /// </summary>
    public async ValueTask<MarketNpcOfferSettleResponseDto> SettleOfferAsync(
        Guid playerId,
        Guid orderId,
        CancellationToken cancellationToken = default)
    {
        await _workGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var now = clock.UtcNow;
            var offer = await repository.LoadOfferAsync(orderId, cancellationToken).ConfigureAwait(false);
            if (offer is null || offer.PlayerId != playerId)
                throw new DomainException(DomainErrorCode.NotFound, "未找到对应的云游散修传音议价。");

            if (string.Equals(offer.Status, "settled", StringComparison.Ordinal))
            {
                return new MarketNpcOfferSettleResponseDto(true, offer.MaxQuantity, offer.QuotedPrice, "云游散修已完成交割。");
            }
            if (!string.Equals(offer.Status, "accepting", StringComparison.Ordinal))
            {
                throw new DomainException(DomainErrorCode.Conflict, "当前议价未处于交割状态。");
            }
            if (offer.SettleAt is { } settleAt && now < settleAt)
            {
                return new MarketNpcOfferSettleResponseDto(false, 0, offer.QuotedPrice, "云游散修仍在点验交割中。", ToDto(offer, now));
            }

            // 进入多事务交割阶段后脱离客户端请求取消令牌，防止断连绕过每日限额记账或中断余量回挂。
            var execToken = _lifetime?.Token ?? CancellationToken.None;
            return await ExecuteAcceptingSettlementLockedAsync(offer, now, execToken).ConfigureAwait(false);
        }
        finally
        {
            _workGate.Release();
        }
    }

    /// <summary>后台 1s 节拍调用：结算所有已满 5 秒的 accepting 议价单。</summary>
    public async ValueTask<int> SettleDueOffersAsync(CancellationToken cancellationToken = default)
    {
        if (!Settings.Enabled || !marketRuntime.IsReady) return 0;
        await _workGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var now = clock.UtcNow;
            var dueOffers = await repository.LoadDueAcceptingOffersAsync(now, 20, cancellationToken).ConfigureAwait(false);
            var settledCount = 0;
            foreach (var offer in dueOffers)
            {
                try
                {
                    var outcome = await ExecuteAcceptingSettlementLockedAsync(offer, now, cancellationToken).ConfigureAwait(false);
                    if (outcome.Settled) settledCount++;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    logger.LogWarning(ex, "云游散修 5 秒议价交割失败 orderId={OrderId} playerId={PlayerId}", offer.OrderId, offer.PlayerId);
                    await repository.MarkOfferStatusAsync(offer.OrderId, "invalidated", now, cancellationToken).ConfigureAwait(false);
                }
            }
            return settledCount;
        }
        finally
        {
            _workGate.Release();
        }
    }

    /// <summary>执行一轮完整的全盘冷清新手订单扫描（自动吃单 + 生成传音议价 + 清理过期议价）。</summary>
    public async ValueTask<MarketBailoutScanSummary> RunScanOnceAsync(CancellationToken cancellationToken = default)
    {
        var now = clock.UtcNow;
        if (!Settings.Enabled || !marketRuntime.IsReady)
        {
            return new MarketBailoutScanSummary(
                Settings.Enabled,
                _lastMainstreamMajorRealm,
                MarketBailoutRules.MajorRealmNameOf(_lastMainstreamMajorRealm),
                Math.Max(-1, _lastMainstreamMajorRealm - Settings.MinMajorRealmGap),
                0, 0, 0, 0, now);
        }

        await _workGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await EnsureWandererIdentityOnceAsync(cancellationToken).ConfigureAwait(false);
            await repository.MaintainOfferLifecycleAsync(now, cancellationToken).ConfigureAwait(false);

            // 先结清已满 5 秒的在途议价交割。
            var settledCount = 0;
            var dueOffers = await repository.LoadDueAcceptingOffersAsync(now, 20, cancellationToken).ConfigureAwait(false);
            foreach (var due in dueOffers)
            {
                try
                {
                    var res = await ExecuteAcceptingSettlementLockedAsync(due, now, cancellationToken).ConfigureAwait(false);
                    if (res.Settled) settledCount++;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    logger.LogWarning(ex, "巡检期结算到点议价单失败 orderId={OrderId}", due.OrderId);
                    await repository.MarkOfferStatusAsync(due.OrderId, "invalidated", now, cancellationToken).ConfigureAwait(false);
                }
            }

            // 1. 计算当前全服主流大境界。
            var activeLevels = await repository.LoadActiveNonBotLevelsDescendingAsync(
                now.AddDays(-7), Math.Max(Settings.MainstreamRankIndex, 20), cancellationToken).ConfigureAwait(false);
            var mainstreamMajorRealm = MarketBailoutRules.ResolveMainstreamMajorRealm(activeLevels, Settings);
            _lastMainstreamMajorRealm = mainstreamMajorRealm;
            Interlocked.Exchange(ref _lastScanAtUnixMs, now.ToUnixTimeMilliseconds());

            var noviceMaxMajorRealm = mainstreamMajorRealm - Settings.MinMajorRealmGap;
            if (noviceMaxMajorRealm < 0)
            {
                return new MarketBailoutScanSummary(
                    true,
                    mainstreamMajorRealm,
                    MarketBailoutRules.MajorRealmNameOf(mainstreamMajorRealm),
                    noviceMaxMajorRealm,
                    0, 0, 0, settledCount, now);
            }

            // 2. 拉取本分片全部活动挂单，剔除云游散修与系统货架自身订单。
            var activeOrders = marketRuntime.GetAllActiveOrders()
                .Where(order => order.Status is MarketOrderStatus.Active or MarketOrderStatus.PartiallyFilled
                    && order.RemainingQuantity >= 1
                    && !MarketBailoutIdentity.IsWanderer(order.OwnerId.Value)
                    && order.OwnerId.Value != Ops.OpsMarketActions.SystemPlayerId
                    && string.IsNullOrEmpty(order.Instrument.Variant))
                .ToArray();
            if (activeOrders.Length == 0)
            {
                return new MarketBailoutScanSummary(
                    true,
                    mainstreamMajorRealm,
                    MarketBailoutRules.MajorRealmNameOf(mainstreamMajorRealm),
                    noviceMaxMajorRealm,
                    0, 0, 0, settledCount, now);
            }

            var ownerIds = activeOrders.Select(order => order.OwnerId.Value).Distinct().ToArray();
            var profiles = await repository.LoadPlayerProfilesAsync(ownerIds, cancellationToken).ConfigureAwait(false);
            var realTradeCounts = await repository.LoadRealTradeCountsAsync(
                now.AddHours(-Settings.ColdnessWindowHours), cancellationToken).ConfigureAwait(false);

            var dayKey = DateOnly.FromDateTime(now.UtcDateTime);
            var globalUsage = await repository.LoadDailyUsageAsync(dayKey, MarketBailoutRepository.GlobalUsagePlayerId, cancellationToken).ConfigureAwait(false);
            var autoFilled = 0;
            var createdOffers = 0;

            foreach (var order in activeOrders)
            {
                if (!profiles.TryGetValue(order.OwnerId.Value, out var profile) || profile.IsBot)
                    continue;
                if (!MarketBailoutRules.IsEligibleNovice(profile.RealmLevel, mainstreamMajorRealm, Settings))
                    continue;
                if (!MarketBailoutRules.IsEligibleInstrument(
                    order.Instrument.ItemId.Value, order.Instrument.Variant, profile.RealmLevel, mainstreamMajorRealm, gameData, Settings))
                    continue;

                // 冷清度闸门：剔除云游散修后的 24h 真实成交笔数达到阈值即视为活市场，跳过不抢单。
                var realCount = realTradeCounts.GetValueOrDefault(order.Instrument.ItemId.Value);
                var coldThreshold = MarketBailoutRules.ColdnessTradeThreshold(order.Instrument.ItemId.Value, gameData, Settings);
                if (realCount >= coldThreshold)
                    continue;

                // 已有议价记录（pending / accepting / declined / settled）的单子不再重复扫描。
                var existingOffer = await repository.LoadOfferAsync(order.OrderId.Value, cancellationToken).ConfigureAwait(false);
                if (existingOffer is not null)
                    continue;

                var sideText = order.Side == MarketSide.Buy ? "buy" : "sell";
                var hasRecentOffer = await repository.HasRecentOfferForInstrumentAsync(
                    order.OwnerId.Value, order.Instrument.ItemId.Value, sideText, now.AddHours(-Settings.OfferTtlHours), cancellationToken).ConfigureAwait(false);
                var waitSeconds = MarketBailoutRules.CalculateWaitSeconds(order.OrderId.Value, order.Side, hasRecentOffer, Settings);
                if ((now - order.CreatedAt).TotalSeconds < waitSeconds)
                    continue;

                var refPrice = marketRuntime.TryGetReferencePrice(order.Instrument);
                var quote = MarketBailoutRules.CalculateQuote(
                    order.Instrument.ItemId.Value, order.OwnerId.Value, dayKey, refPrice, gameData, Settings);
                if (quote is null)
                    continue;

                var playerUsage = await repository.LoadDailyUsageAsync(dayKey, order.OwnerId.Value, cancellationToken).ConfigureAwait(false);
                var poolQty = await repository.LoadVirtualPoolQuantityAsync(order.Instrument.ItemId.Value, string.Empty, cancellationToken).ConfigureAwait(false);
                var usedNotional = order.Side == MarketSide.Buy ? playerUsage.BuyNotional : playerUsage.SellNotional;

                if (MarketBailoutRules.IsPriceAcceptable(order.Side, order.Price, quote))
                {
                    // 路径 A：价格合理，在四重限额内直接由云游散修按挂单价部分或全部吃单。
                    var fillQty = MarketBailoutRules.CalculateMaxFillQuantity(
                        order.Instrument.ItemId.Value, order.Side, order.RemainingQuantity, order.Price,
                        usedNotional, playerUsage.BuyEquipmentCount, globalUsage.NetOutflow, poolQty, gameData, Settings);
                    if (fillQty < 1) continue;

                    var filled = await ExecuteWandererDirectFillLockedAsync(order, fillQty, now, dayKey, cancellationToken).ConfigureAwait(false);
                    if (filled > 0)
                    {
                        autoFilled++;
                        globalUsage = await repository.LoadDailyUsageAsync(dayKey, MarketBailoutRepository.GlobalUsagePlayerId, cancellationToken).ConfigureAwait(false);
                    }
                }
                else
                {
                    // 路径 B：价格偏离合理区，挂载带红点的云游散修传音议价单（给出真实成交价与最大可吃数量）。
                    var quotedPrice = order.Side == MarketSide.Buy ? quote.SellMinPrice : quote.BuyMaxPrice;
                    var maxQty = MarketBailoutRules.CalculateMaxFillQuantity(
                        order.Instrument.ItemId.Value, order.Side, order.RemainingQuantity, quotedPrice,
                        usedNotional, playerUsage.BuyEquipmentCount, globalUsage.NetOutflow, poolQty, gameData, Settings);
                    if (maxQty < 1) continue;

                    var itemName = ResolveAssetDisplayName(order.Instrument.ItemId.Value);
                    var message = MarketBailoutRules.BuildOfferMessage(
                        order.Side, itemName, order.Price, quotedPrice, order.RemainingQuantity, maxQty);
                    var record = new MarketNpcOfferRecord(
                        order.OrderId.Value,
                        order.OwnerId.Value,
                        sideText,
                        order.Instrument.ItemId.Value,
                        string.Empty,
                        order.Price,
                        quotedPrice,
                        maxQty,
                        "pending",
                        message,
                        now,
                        now.AddHours(Settings.OfferTtlHours),
                        null,
                        null,
                        now);
                    if (await repository.TryInsertPendingOfferAsync(record, cancellationToken).ConfigureAwait(false))
                        createdOffers++;
                }
            }

            return new MarketBailoutScanSummary(
                true,
                mainstreamMajorRealm,
                MarketBailoutRules.MajorRealmNameOf(mainstreamMajorRealm),
                noviceMaxMajorRealm,
                activeOrders.Length,
                autoFilled,
                createdOffers,
                settledCount,
                now);
        }
        finally
        {
            _workGate.Release();
        }
    }

    /// <summary>生成 Ops 面板所需的云游散修托底运行全景快照。</summary>
    public async ValueTask<MarketBailoutOpsStatus> GetOpsStatusAsync(CancellationToken cancellationToken = default)
    {
        var now = clock.UtcNow;
        var dayKey = DateOnly.FromDateTime(now.UtcDateTime);
        var activeLevels = await repository.LoadActiveNonBotLevelsDescendingAsync(
            now.AddDays(-7), Math.Max(Settings.MainstreamRankIndex, 20), cancellationToken).ConfigureAwait(false);
        var mainstream = MarketBailoutRules.ResolveMainstreamMajorRealm(activeLevels, Settings);
        _lastMainstreamMajorRealm = mainstream;
        var noviceMax = mainstream - Settings.MinMajorRealmGap;
        var snap = await repository.LoadOpsSnapshotAsync(dayKey, now, cancellationToken).ConfigureAwait(false);
        var lastScanMs = Interlocked.Read(ref _lastScanAtUnixMs);
        DateTimeOffset? lastScanAt = lastScanMs > 0 ? DateTimeOffset.FromUnixTimeMilliseconds(lastScanMs) : null;

        return new MarketBailoutOpsStatus(
            Settings.Enabled,
            Settings.MinMajorRealmGap,
            mainstream,
            MarketBailoutRules.MajorRealmNameOf(mainstream),
            noviceMax,
            noviceMax < 0 ? "未开启（全服尚在开荒期）" : $"{MarketBailoutRules.MajorRealmNameOf(noviceMax)}及以下",
            dayKey.ToString("yyyy-MM-dd"),
            snap.GlobalUsage.BuyNotional,
            snap.GlobalUsage.SellNotional,
            snap.GlobalUsage.NetOutflow,
            Settings.GlobalDailyNetOutflowLimit,
            snap.GlobalUsage.FillCount,
            snap.DistinctPlayerCount,
            snap.PendingOfferCount,
            snap.AcceptingOfferCount,
            lastScanAt,
            snap.TopPoolItems);
    }

    /// <summary>后台双节奏主循环：每秒检查 5 秒交割单，按 ScanIntervalSeconds 执行全盘巡检。</summary>
    private async Task RunLoopAsync(CancellationToken cancellationToken)
    {
        var nextScanAt = DateTimeOffset.UtcNow.AddSeconds(Math.Min(15, Settings.ScanIntervalSeconds));
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        while (await timer.WaitForNextTickAsync(cancellationToken).ConfigureAwait(false))
        {
            if (!Settings.Enabled || !marketRuntime.IsReady) continue;
            try
            {
                await SettleDueOffersAsync(cancellationToken).ConfigureAwait(false);
                if (DateTimeOffset.UtcNow >= nextScanAt)
                {
                    nextScanAt = DateTimeOffset.UtcNow.AddSeconds(Settings.ScanIntervalSeconds);
                    await RunScanOnceAsync(cancellationToken).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "云游散修后台巡检节拍异常，下一轮自动恢复。");
            }
        }
    }

    /// <summary>路径 A（价格已合理）：云游散修直接向原盘口下精确对手吃单，随后撤销任何残余挂单。</summary>
    private async ValueTask<double> ExecuteWandererDirectFillLockedAsync(
        MarketOrder playerOrder,
        double fillQty,
        DateTimeOffset now,
        DateOnly dayKey,
        CancellationToken cancellationToken)
    {
        await EnsureWandererIdentityOnceAsync(cancellationToken).ConfigureAwait(false);
        await ClearWandererStaleOrderBestEffortAsync(playerOrder.Instrument, cancellationToken).ConfigureAwait(false);
        var counterSide = playerOrder.Side == MarketSide.Buy ? MarketSide.Sell : MarketSide.Buy;
        var counterOrderId = Guid.NewGuid();
        var funding = counterSide == MarketSide.Buy
            ? new AssetDelta(MarketBailoutIdentity.PlayerId, CoinsAsset, string.Empty, playerOrder.Price * fillQty)
            : new AssetDelta(MarketBailoutIdentity.PlayerId, playerOrder.Instrument.ItemId.Value, string.Empty, fillQty);

        await economy.CommitAsync(new EconomyTransactionRequest(
            Guid.NewGuid(),
            $"market.bailout.grant:{counterOrderId:D}",
            "market.bailout",
            MarketBailoutIdentity.PlayerId,
            [funding]), cancellationToken).ConfigureAwait(false);

        PlacementResult placement;
        try
        {
            placement = await marketRuntime.PlaceAsync(new PlaceOrderRequest(
                new OrderId(counterOrderId),
                new PlayerId(MarketBailoutIdentity.PlayerId),
                playerOrder.Instrument,
                counterSide,
                playerOrder.Price,
                fillQty,
                now,
                new IdempotencyKey($"market.bailout.fill:{counterOrderId:D}")),
                cancellationToken,
                allowedCounterpartyOwnerId: playerOrder.OwnerId).ConfigureAwait(false);
        }
        finally
        {
            await CancelWandererResidualOrderBestEffortAsync(counterOrderId, playerOrder.Instrument, CancellationToken.None).ConfigureAwait(false);
        }

        // 严格仅统计与目标新手成交的份额，并脱离可取消令牌完成限额与中转仓记账。
        var targetFills = placement.Fills
            .Where(fill => fill.BuyerId == playerOrder.OwnerId || fill.SellerId == playerOrder.OwnerId)
            .ToArray();
        var actualFilledQty = targetFills.Sum(fill => fill.Quantity);
        var actualNotional = targetFills.Sum(fill => fill.Price * fill.Quantity);
        if (actualFilledQty > 0)
        {
            var isEquip = gameData.RawEquipments.ContainsKey(playerOrder.Instrument.ItemId.Value);
            await repository.RecordDailyUsageAsync(
                dayKey,
                playerOrder.OwnerId.Value,
                playerOrder.Side,
                actualNotional,
                isEquip ? (int)Math.Round(actualFilledQty) : 0,
                now,
                CancellationToken.None).ConfigureAwait(false);

            var poolDelta = playerOrder.Side == MarketSide.Sell ? actualFilledQty : -actualFilledQty;
            await repository.AdjustVirtualPoolAsync(
                playerOrder.Instrument.ItemId.Value, string.Empty, poolDelta, Settings.VirtualPoolMaxPerItem, now, CancellationToken.None).ConfigureAwait(false);
        }

        return actualFilledQty;
    }

    /// <summary>
    /// 路径 B（5 秒交割到期）：撤原单 → 云游散修按议价挂出精确对手单 → 玩家即时吃单成交 → 余量按原价挂回。
    /// 任何一步因余额骤减失败时自动恢复玩家原挂单，绝不吞单。
    /// </summary>
    private async ValueTask<MarketNpcOfferSettleResponseDto> ExecuteAcceptingSettlementLockedAsync(
        MarketNpcOfferRecord offer,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        await EnsureWandererIdentityOnceAsync(cancellationToken).ConfigureAwait(false);
        var playerId = offer.PlayerId;
        var side = Enum.Parse<MarketSide>(offer.Side, ignoreCase: true);
        var instrument = new MarketInstrument(new ItemId(offer.AssetId), offer.Variant);

        var order = await marketRuntime.GetOrderAsync(offer.OrderId, new PlayerId(playerId), cancellationToken).ConfigureAwait(false);
        if (order is null || order.Status is not (MarketOrderStatus.Active or MarketOrderStatus.PartiallyFilled) || order.RemainingQuantity < 1)
        {
            await repository.MarkOfferStatusAsync(offer.OrderId, "invalidated", now, cancellationToken).ConfigureAwait(false);
            return new MarketNpcOfferSettleResponseDto(false, 0, offer.QuotedPrice, "原挂单已被其他道友抢先成交或撤销，议价已失效。");
        }

        var dayKey = DateOnly.FromDateTime(now.UtcDateTime);
        var playerUsage = await repository.LoadDailyUsageAsync(dayKey, playerId, cancellationToken).ConfigureAwait(false);
        var globalUsage = await repository.LoadDailyUsageAsync(dayKey, MarketBailoutRepository.GlobalUsagePlayerId, cancellationToken).ConfigureAwait(false);
        var poolQty = await repository.LoadVirtualPoolQuantityAsync(offer.AssetId, offer.Variant, cancellationToken).ConfigureAwait(false);
        var usedNotional = side == MarketSide.Buy ? playerUsage.BuyNotional : playerUsage.SellNotional;

        var candidateQty = Math.Floor(Math.Min(offer.MaxQuantity, order.RemainingQuantity));
        var fillQty = MarketBailoutRules.CalculateMaxFillQuantity(
            offer.AssetId, side, candidateQty, offer.QuotedPrice,
            usedNotional, playerUsage.BuyEquipmentCount, globalUsage.NetOutflow, poolQty, gameData, Settings);
        if (fillQty < 1)
        {
            await repository.MarkOfferStatusAsync(offer.OrderId, "invalidated", now, cancellationToken).ConfigureAwait(false);
            return new MarketNpcOfferSettleResponseDto(false, 0, offer.QuotedPrice, "今日云游散修交易额度已满，本次议价已取消。");
        }

        // 再次确认买单补差灵石，提前拦截，避免不必要的撤单重挂。
        if (side == MarketSide.Buy)
        {
            var extraCoinsNeeded = Math.Max(0, (offer.QuotedPrice - order.Price) * fillQty);
            if (extraCoinsNeeded > 0)
            {
                await FlushOnlinePlayerWalletIfLoadedAsync(playerId, cancellationToken).ConfigureAwait(false);
                var balances = await assetBalances.LoadBalancesAsync(playerId, cancellationToken).ConfigureAwait(false);
                var spiritStones = balances
                    .FirstOrDefault(row => string.Equals(row.AssetId, CoinsAsset, StringComparison.Ordinal) && string.IsNullOrEmpty(row.Variant))
                    ?.Quantity ?? 0d;
                if (spiritStones + 1e-6 < extraCoinsNeeded)
                {
                    await repository.MarkOfferStatusAsync(offer.OrderId, "invalidated", now, cancellationToken).ConfigureAwait(false);
                    return new MarketNpcOfferSettleResponseDto(false, 0, offer.QuotedPrice, "灵石不足以补足议价差价，原挂单已原样保留。");
                }
            }
        }

        var originalPrice = order.Price;
        await ClearWandererStaleOrderBestEffortAsync(instrument, cancellationToken).ConfigureAwait(false);

        // 一旦开始撤销玩家原单，后续成交、补偿重挂与限额记账必须完整跑完，禁止被外部取消中断。
        var commitToken = CancellationToken.None;

        // 1. 撤掉玩家原价挂单（解冻资金或物品）。
        var playerAdapter = services.GetService<IMarketPlayerOrderGateway>();
        CancellationResult cancellation;
        try
        {
            cancellation = playerAdapter is not null
                ? await playerAdapter.CancelMarketOrderAsync(
                    order.OrderId, order.OwnerId, instrument,
                    $"market-cancel:{order.OwnerId.Value:D}:{order.OrderId.Value:D}", commitToken, allowAcceptingBailout: true).ConfigureAwait(false)
                : await marketRuntime.CancelAsync(
                    order.OrderId, order.OwnerId, instrument,
                    $"market-cancel:{order.OwnerId.Value:D}:{order.OrderId.Value:D}", commitToken).ConfigureAwait(false);
        }
        catch (DomainException ex) when (ex.Code is DomainErrorCode.InvalidTransition or DomainErrorCode.NotFound)
        {
            await repository.MarkOfferStatusAsync(offer.OrderId, "invalidated", now, commitToken).ConfigureAwait(false);
            return new MarketNpcOfferSettleResponseDto(false, 0, offer.QuotedPrice, "原挂单已被其他道友抢先成交或撤销，议价已失效。");
        }

        var actualRemaining = Math.Floor(cancellation.Order.RemainingQuantity);
        if (actualRemaining < 1)
        {
            await repository.MarkOfferStatusAsync(offer.OrderId, "invalidated", now, commitToken).ConfigureAwait(false);
            return new MarketNpcOfferSettleResponseDto(false, 0, offer.QuotedPrice, "原挂单已被其他道友抢先成交或撤销，议价已失效。");
        }
        fillQty = Math.Min(fillQty, actualRemaining);
        if (fillQty < 1)
        {
            await RelistRemainderBestEffortAsync(playerAdapter, order.OwnerId, instrument, side, originalPrice, actualRemaining, now, commitToken).ConfigureAwait(false);
            await repository.MarkOfferStatusAsync(offer.OrderId, "invalidated", now, commitToken).ConfigureAwait(false);
            return new MarketNpcOfferSettleResponseDto(false, 0, offer.QuotedPrice, "当前可交割额度不足，已为你恢复原挂单。");
        }
        var remainder = Math.Floor(actualRemaining - fillQty);

        // 2. 先让云游散修按议价挂出精确数量对手单，再让玩家吃单成交（有更优真实玩家盘口时真实玩家优先）。
        var counterSide = side == MarketSide.Buy ? MarketSide.Sell : MarketSide.Buy;
        var wandererOrderId = Guid.NewGuid();
        var funding = counterSide == MarketSide.Buy
            ? new AssetDelta(MarketBailoutIdentity.PlayerId, CoinsAsset, string.Empty, offer.QuotedPrice * fillQty)
            : new AssetDelta(MarketBailoutIdentity.PlayerId, offer.AssetId, offer.Variant, fillQty);

        PlacementResult? playerPlacement = null;
        var playerOrderId = Guid.NewGuid();
        try
        {
            await economy.CommitAsync(new EconomyTransactionRequest(
                Guid.NewGuid(),
                $"market.bailout.settle-grant:{wandererOrderId:D}",
                "market.bailout",
                MarketBailoutIdentity.PlayerId,
                [funding]), commitToken).ConfigureAwait(false);

            await marketRuntime.PlaceAsync(new PlaceOrderRequest(
                new OrderId(wandererOrderId),
                new PlayerId(MarketBailoutIdentity.PlayerId),
                instrument,
                counterSide,
                offer.QuotedPrice,
                fillQty,
                now,
                new IdempotencyKey($"market.bailout.maker:{wandererOrderId:D}")),
                commitToken,
                allowedCounterpartyOwnerId: order.OwnerId).ConfigureAwait(false);

            var takerReq = new PlaceOrderRequest(
                new OrderId(playerOrderId),
                order.OwnerId,
                instrument,
                side,
                offer.QuotedPrice,
                fillQty,
                now,
                new IdempotencyKey($"market.bailout.taker:{offer.OrderId:D}:{playerOrderId:D}"));

            playerPlacement = playerAdapter is not null
                ? await playerAdapter.PlaceMarketOrderAsync(takerReq, commitToken).ConfigureAwait(false)
                : await marketRuntime.PlaceAsync(takerReq, commitToken).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            // 原单已撤除后任何异常（余额变动、锁竞争、数据库瞬态故障等）均必须先清理散修残单并按原价原剩余量挂回玩家挂单，杜绝吞单。
            logger.LogWarning(ex, "云游散修交割异常，正在原价恢复原单 orderId={OrderId}", offer.OrderId);
            await CancelWandererResidualOrderBestEffortAsync(wandererOrderId, instrument, commitToken).ConfigureAwait(false);
            await RelistRemainderBestEffortAsync(playerAdapter, order.OwnerId, instrument, side, originalPrice, actualRemaining, now, commitToken).ConfigureAwait(false);
            await repository.MarkOfferStatusAsync(offer.OrderId, "invalidated", now, commitToken).ConfigureAwait(false);
            var failureReason = ex is EconomyInsufficientBalanceException or DomainException
                ? "余额变动导致交割失败，已为你恢复原挂单。"
                : "交割遇到异常，已为你恢复原挂单。";
            return new MarketNpcOfferSettleResponseDto(false, 0, offer.QuotedPrice, failureReason);
        }
        finally
        {
            await CancelWandererResidualOrderBestEffortAsync(wandererOrderId, instrument, commitToken).ConfigureAwait(false);
        }

        // 若因极端竞争导致玩家议价单仍有未吃尽残量，先撤掉避免误留新价单，再把未成交部分并入原价余量挂回。
        var actualFilled = playerPlacement.Fills.Sum(fill => fill.Quantity);
        var actualNotional = playerPlacement.Fills.Sum(fill => fill.Price * fill.Quantity);
        var avgExecPrice = actualFilled > 0 ? Math.Round(actualNotional / actualFilled) : offer.QuotedPrice;
        if (playerPlacement.IncomingOrder.Status is MarketOrderStatus.Active or MarketOrderStatus.PartiallyFilled)
        {
            remainder += Math.Floor(playerPlacement.IncomingOrder.RemainingQuantity);
            try
            {
                if (playerAdapter is not null)
                {
                    await playerAdapter.CancelMarketOrderAsync(
                        playerPlacement.IncomingOrder.OrderId, order.OwnerId, instrument,
                        $"market-cancel:{order.OwnerId.Value:D}:{playerPlacement.IncomingOrder.OrderId.Value:D}", commitToken, allowAcceptingBailout: true).ConfigureAwait(false);
                }
                else
                {
                    await marketRuntime.CancelAsync(
                        playerPlacement.IncomingOrder.OrderId, order.OwnerId, instrument,
                        $"market-cancel:{order.OwnerId.Value:D}:{playerPlacement.IncomingOrder.OrderId.Value:D}", commitToken).ConfigureAwait(false);
                }
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "清理议价成交残单失败 orderId={OrderId}", playerOrderId);
            }
        }

        // 3. 将未吃尽的原单余量自动按原价挂回。
        if (remainder >= 1)
        {
            await RelistRemainderBestEffortAsync(playerAdapter, order.OwnerId, instrument, side, originalPrice, remainder, now, commitToken).ConfigureAwait(false);
        }

        if (actualFilled <= 0)
        {
            await repository.MarkOfferStatusAsync(offer.OrderId, "invalidated", now, commitToken).ConfigureAwait(false);
            return new MarketNpcOfferSettleResponseDto(false, 0, offer.QuotedPrice, "盘口变动导致未能完成交割，已为你恢复原挂单。");
        }

        // 4. 记账限额、更新虚拟中转仓并标记议价单已成交（严格仅将与云游散修成交的份额计入托底限额与中转仓）。
        var wandererFills = playerPlacement.Fills
            .Where(fill => MarketBailoutIdentity.IsWanderer(fill.BuyerId.Value) || MarketBailoutIdentity.IsWanderer(fill.SellerId.Value))
            .ToArray();
        var wandererFilled = wandererFills.Sum(fill => fill.Quantity);
        var wandererNotional = wandererFills.Sum(fill => fill.Price * fill.Quantity);
        if (wandererFilled > 0)
        {
            var isEquip = gameData.RawEquipments.ContainsKey(offer.AssetId);
            await repository.RecordDailyUsageAsync(
                dayKey, playerId, side, wandererNotional,
                isEquip ? (int)Math.Round(wandererFilled) : 0, now, commitToken).ConfigureAwait(false);

            var poolDelta = side == MarketSide.Sell ? wandererFilled : -wandererFilled;
            await repository.AdjustVirtualPoolAsync(
                offer.AssetId, offer.Variant, poolDelta, Settings.VirtualPoolMaxPerItem, now, commitToken).ConfigureAwait(false);
        }

        await repository.MarkOfferSettledAsync(offer.OrderId, actualFilled, avgExecPrice, now, commitToken).ConfigureAwait(false);
        var itemName = ResolveAssetDisplayName(offer.AssetId);
        var actionWord = side == MarketSide.Buy ? "购入" : "售出";
        return new MarketNpcOfferSettleResponseDto(
            true,
            actualFilled,
            avgExecPrice,
            $"云游散修已与你完成交割：{actionWord}【{itemName}】×{Math.Round(actualFilled):0}（单价 {avgExecPrice:0} 灵石）。");
    }

    private async ValueTask CancelWandererResidualOrderBestEffortAsync(
        Guid orderId,
        MarketInstrument instrument,
        CancellationToken cancellationToken) =>
        await CancelWandererResidualOrderCoreAsync(
            orderId,
            instrument,
            marketRuntime.GetOrderAsync,
            (id, owner, inst, key, ct) => marketRuntime.CancelAsync(id, owner, inst, key, ct),
            cancellationToken).ConfigureAwait(false);

    private async ValueTask CancelWandererResidualOrderCoreAsync(
        Guid orderId,
        MarketInstrument instrument,
        Func<Guid, PlayerId, CancellationToken, ValueTask<MarketOrder?>> getOrderAsync,
        Func<OrderId, PlayerId, MarketInstrument, string, CancellationToken, ValueTask<CancellationResult>> cancelOrderAsync,
        CancellationToken cancellationToken)
    {
        try
        {
            var active = await getOrderAsync(orderId, new PlayerId(MarketBailoutIdentity.PlayerId), cancellationToken).ConfigureAwait(false);
            if (active is not null && active.Status is MarketOrderStatus.Active or MarketOrderStatus.PartiallyFilled)
            {
                var cancellation = await cancelOrderAsync(
                    active.OrderId,
                    new PlayerId(MarketBailoutIdentity.PlayerId),
                    instrument,
                    $"market-cancel:{MarketBailoutIdentity.PlayerId:D}:{active.OrderId.Value:D}",
                    cancellationToken).ConfigureAwait(false);
                await CommitWandererCancelReclaimIfNeededAsync(cancellation.Order, cancellationToken).ConfigureAwait(false);
            }
            else if (active is { Status: MarketOrderStatus.Cancelled, RemainingQuantity: > 1e-9 })
            {
                // 撤单已提交但前次冲销事务因瞬态故障失败时，按同一确定性幂等键补执行负向冲销（已入账则由账本幂等短路）。
                await CommitWandererCancelReclaimIfNeededAsync(active, cancellationToken).ConfigureAwait(false);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "撤销云游散修残留对手单失败 orderId={OrderId}", orderId);
        }
    }

    private async ValueTask CommitWandererCancelReclaimIfNeededAsync(MarketOrder order, CancellationToken cancellationToken)
    {
        var cancelledRemaining = order.RemainingQuantity;
        if (cancelledRemaining <= 1e-9)
            return;
        var reclaimAmount = order.Side == MarketSide.Buy
            ? order.Price * cancelledRemaining
            : cancelledRemaining;
        if (reclaimAmount <= 1e-9)
            return;
        var reclaimAsset = order.Side == MarketSide.Buy
            ? CoinsAsset
            : order.Instrument.ItemId.Value;
        var reclaimVariant = order.Side == MarketSide.Buy
            ? string.Empty
            : order.Instrument.Variant;
        await economy.CommitAsync(new EconomyTransactionRequest(
            Guid.NewGuid(),
            $"market.bailout.reclaim:{order.OrderId.Value:D}",
            "market.bailout",
            MarketBailoutIdentity.PlayerId,
            [new AssetDelta(MarketBailoutIdentity.PlayerId, reclaimAsset, reclaimVariant, -reclaimAmount)]),
            cancellationToken).ConfigureAwait(false);
    }

    private async ValueTask ClearWandererStaleOrderBestEffortAsync(
        MarketInstrument instrument,
        CancellationToken cancellationToken) =>
        await ClearWandererStaleOrderCoreAsync(
            instrument,
            marketRuntime.GetActiveOrder,
            marketRuntime.GetOrderAsync,
            (id, owner, inst, key, ct) => marketRuntime.CancelAsync(id, owner, inst, key, ct),
            cancellationToken).ConfigureAwait(false);

    private async ValueTask ClearWandererStaleOrderCoreAsync(
        MarketInstrument instrument,
        Func<PlayerId, MarketInstrument, MarketOrder?> getActiveOrder,
        Func<Guid, PlayerId, CancellationToken, ValueTask<MarketOrder?>> getOrderAsync,
        Func<OrderId, PlayerId, MarketInstrument, string, CancellationToken, ValueTask<CancellationResult>> cancelOrderAsync,
        CancellationToken cancellationToken)
    {
        try
        {
            var wandererId = new PlayerId(MarketBailoutIdentity.PlayerId);
            if (getActiveOrder(wandererId, instrument) is { } stale)
            {
                await CancelWandererResidualOrderCoreAsync(
                    stale.OrderId.Value,
                    instrument,
                    getOrderAsync,
                    cancelOrderAsync,
                    cancellationToken).ConfigureAwait(false);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "清理云游散修历史残留挂单失败 item={ItemId}", instrument.ItemId.Value);
        }
    }

    private async ValueTask FlushOnlinePlayerWalletIfLoadedAsync(Guid playerId, CancellationToken cancellationToken)
    {
        if (services.GetService<IPlayerRuntime>() is { } playerRuntime && playerRuntime.TryGetLoaded(playerId) is not null)
        {
            await playerRuntime.FlushAsync(playerId, force: true, cancellationToken).ConfigureAwait(false);
        }
    }

    private async ValueTask RelistRemainderBestEffortAsync(
        IMarketPlayerOrderGateway? playerAdapter,
        PlayerId ownerId,
        MarketInstrument instrument,
        MarketSide side,
        double originalPrice,
        double remainderQuantity,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        if (remainderQuantity < 1) return;
        try
        {
            var relistOrderId = Guid.NewGuid();
            var req = new PlaceOrderRequest(
                new OrderId(relistOrderId),
                ownerId,
                instrument,
                side,
                originalPrice,
                Math.Floor(remainderQuantity),
                now,
                new IdempotencyKey($"market.bailout.relist:{relistOrderId:D}"));
            if (playerAdapter is not null)
                await playerAdapter.PlaceMarketOrderAsync(req, cancellationToken).ConfigureAwait(false);
            else
                await marketRuntime.PlaceAsync(req, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "云游散修部分交割后重挂余量失败 ownerId={OwnerId} item={ItemId} qty={Qty}",
                ownerId.Value, instrument.ItemId.Value, remainderQuantity);
        }
    }

    private async ValueTask EnsureWandererIdentityOnceAsync(CancellationToken cancellationToken)
    {
        if (_identityEnsured) return;
        await repository.EnsureWandererIdentityAsync(cancellationToken).ConfigureAwait(false);
        _identityEnsured = true;
    }

    private string ResolveAssetDisplayName(string assetId)
    {
        if (gameData.Items.TryGetValue(new ItemId(assetId), out var item))
            return item.Name;
        if (gameData.RawEquipments.TryGetValue(assetId, out var eq) && eq.TryGetProperty("name", out var nameEl) && nameEl.ValueKind == System.Text.Json.JsonValueKind.String)
            return nameEl.GetString() ?? assetId;
        return assetId;
    }

    private static MarketNpcOfferDto ToDto(MarketNpcOfferRecord record, DateTimeOffset serverNow) => new(
        record.OrderId.ToString("D"),
        record.Status,
        MarketBailoutIdentity.DisplayName,
        record.Side,
        record.QuotedPrice,
        record.MaxQuantity,
        record.Message,
        record.CreatedAt,
        record.ExpiresAt,
        record.AcceptedAt,
        record.SettleAt,
        serverNow);
}
