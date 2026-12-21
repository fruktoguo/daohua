using System.Text.Json;
using Domain.GameData;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server.Clean;
using Xunit;
using StoredHead = Domain.Persistence.PlayerStateHead;

namespace Server.Tests;

/// <summary>
/// 坊市装备强化变体盘口契约门禁（TASK-20261004-09）：
/// 1. market.place 的 variant 仅接受 "+N"（1 ≤ N ≤ EnhancementRules.MaxLevel）且仅限装备资产；
/// 2. 已装备出售拦截收窄为「同 itemId + 同强化等级」——钱包按变体行冻结，不同级变体互不挤占。
/// 市场运行时不启动（未就绪）：通过命令层校验的 WS 请求由 PlaceAsync 的 EnsureReady 抛出
/// InvalidOperationException 并被适配器收敛为 MARKET_UNAVAILABLE（HTTP 直调仍透出异常），无需真实数据库。
/// </summary>
public sealed class MarketVariantTests
{
    /// <summary>非 "+N" 变体、超上限等级与非装备 "+N" 一律 INVALID_VARIANT；装备 "+N" 与 "+0" 归一后放行。</summary>
    [Fact]
    public async Task MarketPlace_RejectsNonCanonicalOrUnsupportedVariant()
    {
        var playerId = Guid.NewGuid();
        var catalog = LoadCatalogFiles("equipment/weapons.json");
        await using var runtime = Create(catalog, playerId);
        await runtime.LoadAsync(playerId);

        foreach (var variant in new[] { "abc", "+21", "+", "-1" })
        {
            var rejected = await runtime.ExecuteAsync(playerId, "market.place",
                PlacePayload("equipment.qingfeng-sword", "buy", variant), 0, Guid.NewGuid());
            Assert.False(rejected.Success);
            Assert.Equal("INVALID_VARIANT", rejected.Code);
        }

        // 非装备资产不允许 "+N" 盘口（强化变体是装备专属）。
        var nonEquipment = await runtime.ExecuteAsync(playerId, "market.place",
            PlacePayload("item.soul-talisman", "buy", "+3"), 0, Guid.NewGuid());
        Assert.False(nonEquipment.Success);
        Assert.Equal("INVALID_VARIANT", nonEquipment.Code);

        // 装备 "+N"（含 "+03" 异形写法归一 "+3"）与 "+0"（归一基础簿）通过命令层校验，
        // 由未就绪市场运行时的 EnsureReady 拒绝并收敛为 MARKET_UNAVAILABLE——证明已越过 INVALID_VARIANT 防线。
        foreach (var variant in new[] { "+3", "+03", "+0" })
        {
            var allowed = await runtime.ExecuteAsync(playerId, "market.place",
                PlacePayload("equipment.qingfeng-sword", "buy", variant), 0, Guid.NewGuid());
            Assert.False(allowed.Success);
            Assert.Equal("MARKET_UNAVAILABLE", allowed.Code);
        }

        var claimRes = await runtime.ExecuteAsync(playerId, "market.claim",
            JsonSerializer.SerializeToElement(new { }, ProtocolJson.Options), 0, Guid.NewGuid());
        Assert.False(claimRes.Success);
        Assert.Equal("MARKET_UNAVAILABLE", claimRes.Code);
    }

    /// <summary>+2 已装备时同级变体出售被 ITEM_EQUIPPED 拦截；基础簿与相邻等级簿不受挤占。</summary>
    [Fact]
    public async Task MarketPlace_EquippedCheckMatchesSameEnhancementLevel()
    {
        var playerId = Guid.NewGuid();
        var assets = new VariantAssets(playerId, ("equipment.qingfeng-sword", "+2"));
        var catalog = LoadCatalogFiles("equipment/weapons.json");
        await using var runtime = Create(catalog, playerId, assets);
        await runtime.LoadAsync(playerId);

        var equip = await runtime.ExecuteAsync(playerId, "loadout.replace",
            JsonSerializer.SerializeToElement(new
            {
                equipment = new[] { new { itemId = "equipment.qingfeng-sword", enhancementLevel = 2d } },
                abilitySlots = Array.Empty<object>()
            }, ProtocolJson.Options), 0, Guid.NewGuid());
        Assert.True(equip.Success, $"{equip.Code}: {equip.Message}");

        var sameLevel = await runtime.ExecuteAsync(playerId, "market.place",
            PlacePayload("equipment.qingfeng-sword", "sell", "+2"), 0, Guid.NewGuid());
        Assert.False(sameLevel.Success);
        Assert.Equal("ITEM_EQUIPPED", sameLevel.Code);

        // 已装备 +2 不挤占其他变体行：基础簿（""/"+0"）与 +3 均越过装备拦截进入市场层。
        foreach (var variant in new[] { null, "", "+0", "+3" })
        {
            var allowed = await runtime.ExecuteAsync(playerId, "market.place",
                PlacePayload("equipment.qingfeng-sword", "sell", variant), 0, Guid.NewGuid());
            Assert.False(allowed.Success);
            Assert.Equal("MARKET_UNAVAILABLE", allowed.Code);
        }
    }

    /// <summary>持有 2 件且已装备 1 件时，卖出 1 件不被 ITEM_EQUIPPED 拦截，放行进入市场层。</summary>
    [Fact]
    public async Task MarketPlace_AllowsSellingSurplusEquippedLevel()
    {
        var playerId = Guid.NewGuid();
        var assets = new VariantAssets(playerId, ("equipment.qingfeng-sword", "+2", 2d));
        var catalog = LoadCatalogFiles("equipment/weapons.json");
        await using var runtime = Create(catalog, playerId, assets);
        await runtime.LoadAsync(playerId);

        var equip = await runtime.ExecuteAsync(playerId, "loadout.replace",
            JsonSerializer.SerializeToElement(new
            {
                equipment = new[] { new { itemId = "equipment.qingfeng-sword", enhancementLevel = 2d } },
                abilitySlots = Array.Empty<object>()
            }, ProtocolJson.Options), 0, Guid.NewGuid());
        Assert.True(equip.Success, $"{equip.Code}: {equip.Message}");

        // 持有 2 件、穿戴 1 件，卖出 1 件：未超出未装备可用量，放行进入市场层返回 MARKET_UNAVAILABLE
        var surplus = await runtime.ExecuteAsync(playerId, "market.place",
            PlacePayload("equipment.qingfeng-sword", "sell", "+2"), 0, Guid.NewGuid());
        Assert.False(surplus.Success);
        Assert.Equal("MARKET_UNAVAILABLE", surplus.Code);

        // 若卖出 2 件，超出可用量（2 - 1 = 1 < 2），被 ITEM_EQUIPPED 拦截
        var exceed = await runtime.ExecuteAsync(playerId, "market.place",
            JsonSerializer.SerializeToElement(new
            {
                orderId = Guid.NewGuid().ToString("D"),
                itemId = "equipment.qingfeng-sword",
                side = "sell",
                variant = "+2",
                price = 10d,
                quantity = 2d
            }, ProtocolJson.Options), 0, Guid.NewGuid());
        Assert.False(exceed.Success);
        Assert.Equal("ITEM_EQUIPPED", exceed.Code);
    }

    /// <summary>觉醒石为天品（Tier 5）且 IsTradable 为 true，允许通过 market.place 挂单买卖。</summary>
    [Fact]
    public async Task MarketPlace_AwakeningStone_AllowsSellAndBuy()
    {
        var playerId = Guid.NewGuid();
        var assets = new VariantAssets(playerId, ("item.awakening-stone", string.Empty, 2d));
        var catalog = LoadCatalogFiles("items/materials.json");
        await using var runtime = Create(catalog, playerId, assets);
        await runtime.LoadAsync(playerId);

        Assert.True(catalog.Items.TryGetValue(new Domain.Common.ItemId("item.awakening-stone"), out var stone));
        Assert.True(stone.IsTradable);
        Assert.True(catalog.RawItems.TryGetValue("item.awakening-stone", out var rawStone));
        Assert.Equal(5, rawStone.GetProperty("tier").GetInt32());

        // 挂单价格低于系统回收价（100 灵石）：被 PRICE_BELOW_VENDOR_FLOOR 拦截
        var cheap = await runtime.ExecuteAsync(playerId, "market.place",
            PlacePayload("item.awakening-stone", "sell", null, price: 10d), 0, Guid.NewGuid());
        Assert.False(cheap.Success);
        Assert.Equal("PRICE_BELOW_VENDOR_FLOOR", cheap.Code);

        // 挂卖单：持有 2 颗卖 1 颗，价格合规（100 >= 100），通过命令层检验进入 PlaceAsync
        var sellAllowed = await runtime.ExecuteAsync(playerId, "market.place",
            PlacePayload("item.awakening-stone", "sell", null, price: 100d), 0, Guid.NewGuid());
        Assert.False(sellAllowed.Success);
        Assert.Equal("MARKET_UNAVAILABLE", sellAllowed.Code);

        // 挂买单：价格合规，通过命令层检验进入 PlaceAsync
        var buyAllowed = await runtime.ExecuteAsync(playerId, "market.place",
            PlacePayload("item.awakening-stone", "buy", null, price: 100d), 0, Guid.NewGuid());
        Assert.False(buyAllowed.Success);
        Assert.Equal("MARKET_UNAVAILABLE", buyAllowed.Code);
    }

    /// <summary>已穿戴工具（tool-*）与处于强化锁定队列中的装备在 market.place 挂单卖出时分别返回 ITEM_EQUIPPED 与 ITEM_ENHANCE_LOCKED。</summary>
    [Fact]
    public async Task MarketPlace_Sell_RejectsEquippedToolAndEnhanceLockedEquipment()
    {
        var playerId = Guid.NewGuid();
        var assets = new VariantAssets(playerId,
            ("equipment.tool-herb-hoe", string.Empty, 1d),
            ("equipment.qingfeng-sword", "+2", 1d));
        var catalog = LoadCatalogFiles("actions/enhancement.json", "equipment/weapons.json", "equipment/tools.json");
        await using var runtime = Create(catalog, playerId, assets);
        await runtime.LoadAsync(playerId);

        var equipTool = await runtime.ExecuteAsync(playerId, "loadout.replace",
            JsonSerializer.SerializeToElement(new
            {
                equipment = new[] { new { itemId = "equipment.tool-herb-hoe", enhancementLevel = 0d } },
                abilitySlots = Array.Empty<object>()
            }, ProtocolJson.Options), 0, Guid.NewGuid());
        Assert.True(equipTool.Success, $"{equipTool.Code}: {equipTool.Message}");

        var sellTool = await runtime.ExecuteAsync(playerId, "market.place",
            PlacePayload("equipment.tool-herb-hoe", "sell", string.Empty, price: 1000d), 0, Guid.NewGuid());
        Assert.False(sellTool.Success);
        Assert.Equal("ITEM_EQUIPPED", sellTool.Code);

        var enqueueId = Guid.NewGuid();
        var enqueued = await runtime.ExecuteAsync(playerId, "action.enqueue",
            JsonSerializer.SerializeToElement(new ActionIntentRequest(
                enqueueId.ToString("D"), "enhance.equipment", 1,
                Parameters: new Dictionary<string, double> { [Domain.Player.EnhancementRules.InitialLevelParameter] = 2 },
                TargetItemId: "equipment.qingfeng-sword"), ProtocolJson.Options),
            0, enqueueId);
        Assert.True(enqueued.Success, $"{enqueued.Code}: {enqueued.Message}");

        var sellLockedSword = await runtime.ExecuteAsync(playerId, "market.place",
            PlacePayload("equipment.qingfeng-sword", "sell", "+2", price: 1000d), 0, Guid.NewGuid());
        Assert.False(sellLockedSword.Success);
        Assert.Equal("ITEM_ENHANCE_LOCKED", sellLockedSword.Code);
    }

    /// <summary>
    /// 本位币灵石（currency.spirit-stone）与绑定功德（item.gongde-bound）在 WS 与 HTTP 单写者门闸均被拦截为不可交易，
    /// 而可流通功德（item.gongde）虽属 currency 类别但 IsTradable=true，允许正常在坊市挂单买卖。
    /// </summary>
    [Fact]
    public async Task MarketPlace_RejectsSpiritStoneAndBoundMerit_AllowsTradableMerit()
    {
        var playerId = Guid.NewGuid();
        var assets = new VariantAssets(playerId,
            ("currency.spirit-stone", string.Empty, 10_000d),
            ("item.gongde", string.Empty, 500d),
            ("item.gongde-bound", string.Empty, 500d));
        var catalog = LoadCatalogFiles("items/materials.json");
        await using var runtime = Create(catalog, playerId, assets);
        await runtime.LoadAsync(playerId);

        Assert.True(catalog.Items.TryGetValue(new Domain.Common.ItemId("currency.spirit-stone"), out var stoneDef));
        Assert.False(stoneDef.IsTradable);
        Assert.True(catalog.Items.TryGetValue(new Domain.Common.ItemId("item.gongde"), out var tradableMeritDef));
        Assert.True(tradableMeritDef.IsTradable);
        Assert.True(catalog.Items.TryGetValue(new Domain.Common.ItemId("item.gongde-bound"), out var boundMeritDef));
        Assert.False(boundMeritDef.IsTradable);

        Assert.False(Domain.Market.MarketInstrumentRules.IsTradable("currency.spirit-stone", catalog));
        Assert.False(Domain.Market.MarketInstrumentRules.IsTradable("item.gongde-bound", catalog));
        Assert.True(Domain.Market.MarketInstrumentRules.IsTradable("item.gongde", catalog));

        foreach (var itemId in new[] { "currency.spirit-stone", "item.gongde-bound" })
        {
            var wsResult = await runtime.ExecuteAsync(playerId, "market.place",
                PlacePayload(itemId, "sell", null, price: 10d), 0, Guid.NewGuid());
            Assert.False(wsResult.Success);
            Assert.Equal("ITEM_NOT_TRADABLE", wsResult.Code);

            var httpEx = await Assert.ThrowsAsync<Domain.Common.DomainException>(async () =>
                await runtime.PlaceMarketOrderAsync(new Domain.Market.PlaceOrderRequest(
                    Domain.Common.OrderId.New(),
                    new Domain.Common.PlayerId(playerId),
                    new Domain.Market.MarketInstrument(new Domain.Common.ItemId(itemId)),
                    Domain.Market.MarketSide.Sell,
                    10d,
                    1d,
                    DateTimeOffset.UtcNow,
                    new Domain.Common.IdempotencyKey($"test:{Guid.NewGuid():N}"))));
            Assert.Equal(Domain.Common.DomainErrorCode.InvalidArgument, httpEx.Code);
        }

        // 流通功德（item.gongde）：WS 与 HTTP 入口的买卖方向均越过不可交易防线，到达未就绪市场运行时的 EnsureReady。
        foreach (var side in new[] { "sell", "buy" })
        {
            var wsAllowed = await runtime.ExecuteAsync(playerId, "market.place",
                PlacePayload("item.gongde", side, null, price: 10d), 0, Guid.NewGuid());
            Assert.False(wsAllowed.Success);
            Assert.Equal("MARKET_UNAVAILABLE", wsAllowed.Code);

            var marketSide = side == "sell" ? Domain.Market.MarketSide.Sell : Domain.Market.MarketSide.Buy;
            await Assert.ThrowsAsync<InvalidOperationException>(async () =>
                await runtime.PlaceMarketOrderAsync(new Domain.Market.PlaceOrderRequest(
                    Domain.Common.OrderId.New(),
                    new Domain.Common.PlayerId(playerId),
                    new Domain.Market.MarketInstrument(new Domain.Common.ItemId("item.gongde")),
                    marketSide,
                    10d,
                    1d,
                    DateTimeOffset.UtcNow,
                    new Domain.Common.IdempotencyKey($"test:{Guid.NewGuid():N}"))));
        }
    }

    /// <summary>公共地图节点发起 building.build 时必须通过 NodeBuildingRules.ResolveBuildableIds 校验。</summary>
    [Fact]
    public async Task BuildingBuild_OnPublicNode_EnforcesResolveBuildableIds()
    {
        var playerId = Guid.NewGuid();
        var mapAndBuildingJson = System.Text.Encoding.UTF8.GetBytes("""
            [
              {
                "id": "map.test",
                "name": "测试域",
                "nodes": [
                  { "id": "node.yunxi-village", "name": "云溪村", "x": 10, "y": 10, "buildableList": ["building.allowed-hut"] }
                ],
                "edges": []
              },
              {
                "id": "building.allowed-hut",
                "name": "许可草庐",
                "group": "production",
                "durationSeconds": 60,
                "materials": [{"itemId": "item.ningxue-grass", "quantity": 1}]
              },
              {
                "id": "building.forbidden-tower",
                "name": "禁建剑塔",
                "group": "combat",
                "durationSeconds": 60,
                "materials": [{"itemId": "item.ningxue-grass", "quantity": 1}]
              }
            ]
            """);
        var catalog = GameDataCatalog.Parse([mapAndBuildingJson]);
        await using var runtime = EcsRuntimeFactory.Create(new FakeRepository(playerId), new EmptyAssets(), new NoopEconomy(), catalog);
        await runtime.LoadAsync(playerId);

        var rejected = await runtime.ExecuteAsync(playerId, "building.build",
            JsonSerializer.SerializeToElement(new { buildingId = "building.forbidden-tower" }, ProtocolJson.Options),
            0, Guid.NewGuid());
        Assert.False(rejected.Success);
        Assert.Equal("WRONG_LOCATION", rejected.Code);

        // 位于节点可建清单内的建筑通过静态可建集校验，才推进至建筑宿主层（无存储装配时返回 BUILDING_UNAVAILABLE）。
        var allowed = await runtime.ExecuteAsync(playerId, "building.build",
            JsonSerializer.SerializeToElement(new { buildingId = "building.allowed-hut" }, ProtocolJson.Options),
            0, Guid.NewGuid());
        Assert.False(allowed.Success);
        Assert.Equal("BUILDING_UNAVAILABLE", allowed.Code);
    }

    /// <summary>装配带未启动市场运行时的适配器：未就绪状态由 PlaceAsync 的 EnsureReady 暴露，不触库。</summary>
    private static EcsPlayerRuntimeAdapter Create(GameDataCatalog catalog, Guid playerId, IAssetBalanceRepository? assets = null)
        => EcsRuntimeFactory.Create(new FakeRepository(playerId), assets ?? new EmptyAssets(), new NoopEconomy(), catalog,
            marketRuntime: UnstartedMarket());

    internal static MarketRuntime UnstartedMarket()
    {
        var options = ServerOptions.From(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Storage:ConnectionString"] = "Host=unused;Database=unused",
        }).Build()) with { MarketPartitionId = 0, MarketPartitionCount = 1 };
        return new MarketRuntime(
            new PostgresMarketRepository(NpgsqlDataSource.Create("Host=unused;Database=unused"), options, NullLogger<PostgresMarketRepository>.Instance),
            options, NullLogger<MarketRuntime>.Instance);
    }

    private static JsonElement PlacePayload(string itemId, string side, string? variant, double price = 100d) =>
        JsonSerializer.SerializeToElement(new
        {
            orderId = Guid.NewGuid().ToString("D"),
            itemId,
            side,
            variant,
            price,
            quantity = 1d
        }, ProtocolJson.Options);

    /// <summary>按配置相对路径过滤 Domain 程序集内嵌的游戏数据并走正式解析链构建目录。</summary>
    private static GameDataCatalog LoadCatalogFiles(params string[] relativePaths)
    {
        var assembly = typeof(GameDataCatalog).Assembly;
        var documents = assembly.GetManifestResourceNames()
            .Select(name => name.Replace('\\', '/'))
            .Zip(assembly.GetManifestResourceNames())
            .Where(pair => relativePaths.Any(path =>
                pair.First.EndsWith(path, StringComparison.OrdinalIgnoreCase)
                || pair.First.EndsWith(path.Replace('/', '.'), StringComparison.OrdinalIgnoreCase)))
            .Select(pair => pair.Second)
            .Select(name =>
            {
                using var stream = assembly.GetManifestResourceStream(name)!;
                var bytes = new byte[stream.Length];
                var read = stream.Read(bytes, 0, bytes.Length);
                return (ReadOnlyMemory<byte>)bytes.AsMemory(0, read);
            }).ToArray();
        Assert.True(documents.Length == relativePaths.Length,
            $"未找到全部内嵌配置：{string.Join(", ", relativePaths)}");
        return GameDataCatalog.Parse(documents);
    }

    private sealed class FakeRepository(Guid playerId) : IPlayerStateRepository
    {
        private readonly PlayerStateBundle _bundle = new(
            new PlayerIdentity(playerId, Guid.NewGuid(), "坊市变体", DateTimeOffset.UtcNow),
            new StoredHead(playerId, 0, 1, DateTimeOffset.UtcNow, string.Empty, string.Empty, DateTimeOffset.UtcNow),
            new Dictionary<string, StoredSection>(), []);

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<PlayerStateBundle?>(_bundle);
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    private sealed class EmptyAssets : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>([]);
    }

    /// <summary>持有指定资产变体行的钱包假实现；支持指定数量（未指定默认 1）。</summary>
    private sealed class VariantAssets(Guid playerId, params (string AssetId, string Variant, double Quantity)[] rows) : IAssetBalanceRepository
    {
        public VariantAssets(Guid playerId, params (string AssetId, string Variant)[] simpleRows)
            : this(playerId, simpleRows.Select(r => (r.AssetId, r.Variant, 1d)).ToArray()) { }

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(
                rows.Select(row => new AssetBalanceRecord(playerId, row.AssetId, row.Variant, row.Quantity, 0)).ToArray());
    }

    private sealed class NoopEconomy : IEconomyTransactionStore
    {
        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, DateTimeOffset.UtcNow, request.ResultPayload));
    }
}
