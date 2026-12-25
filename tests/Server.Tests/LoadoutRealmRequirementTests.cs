using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Protocol;
using Server.Clean;
using Xunit;
using StoredHead = Domain.Persistence.PlayerStateHead;

namespace Server.Tests;

/// <summary>
/// 装备境界等级要求与穿戴限制回归门禁：
/// 1. 境界不足的新装备穿戴被严格拦截；
/// 2. 境界达标的新装备允许穿戴；
/// 3. 已穿戴的装备不受境界门槛影响（不强制脱下，豁免保留）。
/// </summary>
public sealed class LoadoutRealmRequirementTests
{
    private const string Fabao = "item.fabao-zijinhulu";

    [Theory]
    [InlineData(42)]
    [InlineData(43)]
    public async Task 金丹装备和排序同时解锁且顺位通过增量和预演档案返回(int level)
    {
        var id = Guid.NewGuid();
        var data = GameDataCatalog.LoadEmbedded();
        await using var runtime = EcsRuntimeFactory.Create(new FakeRepository(id, p => p.Progression.RealmLevel = level),
            new EquipmentAssets(id), new NoopEconomy(), data);
        var loadout = JsonSerializer.SerializeToElement(new
        {
            equipment = new[] { new { itemId = "equipment.jindan-01", enhancementLevel = 0 } },
            abilitySlots = Enumerable.Range(0, 4).Select(_ => new { abilityId = (string?)null, level = 1, triggers = Array.Empty<JsonElement>() })
        });
        var equipped = await runtime.ExecuteAsync(id, "loadout.replace", loadout, 0, Guid.NewGuid());
        Assert.Equal(level == 43, equipped.Success);
        var initial = ProtocolSnapshotMapper.ToSnapshot(equipped.Snapshot, data.Fingerprint, data);
        var order = JsonSerializer.SerializeToElement(initial.Sections.Single(s => s.Section == "loadout").Data, ProtocolJson.Options)
            .GetProperty("equipmentStatOrder").Deserialize<string[]>()!;
        (order[0], order[7]) = (order[7], order[0]);
        var result = await runtime.ExecuteAsync(id, "equipment.stat_order", JsonSerializer.SerializeToElement(new { equipmentStatOrder = order }), 0, Guid.NewGuid());
        Assert.Equal(level == 43, result.Success);
        if (level == 42) return;
        var delta = ProtocolSnapshotMapper.BuildDelta(result.Snapshot, data.Fingerprint, data, result.Snapshot.TouchedSections,
            initial.Sections.ToDictionary(s => s.Section, s => s.Checksum), initial.Assets, out _, out _);
        var changed = JsonSerializer.SerializeToElement(delta.ChangedSections.Single(s => s.Section == "loadout").Data, ProtocolJson.Options);
        Assert.Equal(order, changed.GetProperty("equipmentStatOrder").Deserialize<string[]>());
        Assert.Equal(order, SimulatorProfileCapture.Capture(result.Snapshot.State, [], data).EquipmentStatOrder);
        Assert.Equal(order, ArenaGrowth.From(result.Snapshot.State).CreateMirror(result.Snapshot.State).Loadout.EquipmentStatOrder);
        Assert.True(result.Snapshot.State.Combat.MaxHitpoints > equipped.Snapshot.State.Combat.MaxHitpoints);
    }

    [Fact]
    public async Task 阵盘充能后卸下奇物再读档保留记录但按进队装备结算()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var id = Guid.NewGuid();
        var repo = new FakeRepository(id, player => player.Settings.AutoUseSlots.Add(
            new(AutoUseBar.Combat, 0, "item.juling-formation-disk", 1, true, 30, ConsumableEffectPoints: 12)));
        var restored = PlayerAggregate.Restore(SectionCodec.DecodeAggregate((await repo.LoadAsync(id))!));
        var frozen = restored.CaptureActionParticipantSnapshot(data);
        Assert.Equal(0, frozen.Stats.ConsumableEffectPoints);
        Assert.Equal(12, Assert.Single(frozen.ConsumableSlots!).ConsumableEffectPoints);
        var buff = Assert.Single(frozen.SustainedBuffs!);
        var regen = Assert.Single(buff.Effects!, effect => effect.Channel == BuffEffectChannel.MpRegen);
        Assert.Equal(5, regen.Value, 10);
    }

    [Fact]
    public void 斗法面板按本人镜像而非队长或上场增效展示阵盘()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var stats = CombatantStats.Create(100, 10, 1, 2);
        var captain = new DuelCombatant(PlayerId.New(), "队长", 1, stats, [], [], []);
        var viewer = captain with { PlayerId = PlayerId.New(), Stats = stats with { ConsumableEffectPoints = 10 } };
        var duel = DuelPlaybackState.ForTeamViewer(new(CombatOutcome.Draw, 10, [], [], []), "duel.qiwu",
            [captain, viewer], [captain with { PlayerId = PlayerId.New() }], true, 1);
        var wave = new CombatExpeditionState("encounter.test", CombatExpeditionPhase.Duel, 0, 10, 1, 0,
            100, 0, 0, 0, 0, CombatOutcome.Running) { Duel = duel };
        var buffs = ProtocolSnapshotMapper.ToExpeditionPlayerBuffsDto(wave, null,
            [new(AutoUseBar.Combat, 0, "item.juling-formation-disk", 1, true, 30, ConsumableEffectPoints: 12)], data);
        var effects = JsonSerializer.SerializeToElement(Assert.Single(buffs!)).GetProperty("effects");
        var regen = Assert.Single(effects.EnumerateArray(), e => e.GetProperty("channel").GetString() == BuffEffectRegistry.ChannelName(BuffEffectChannel.MpRegen));
        Assert.Equal(5.5, regen.GetProperty("value").GetDouble(), 10);
    }

    [Fact]
    public void 法宝装配只使用同强化等级未锁定的副本()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "强化中", DateTimeOffset.UnixEpoch, data.Fingerprint);
        player.Progression.RealmLevel = FabaoRules.UnlockLevel;
        var intent = new ActionIntent(new ActionId(EnhancementRules.ActionId), TargetItemId: Fabao,
            Parameters: new Dictionary<string, double> { [EnhancementRules.InitialLevelParameter] = 7 });
        player.Enqueue(intent, DateTimeOffset.UnixEpoch, data.Actions);
        var wallet = new AssetWallet(player.PlayerId);
        var key = EnhancementRules.KeyFor(new ItemId(Fabao), 7);
        wallet.Credit(key, 1, "强化锁定");
        wallet.Credit(EnhancementRules.KeyFor(new ItemId(Fabao), 0), 1, "白板");
        var payload = JsonSerializer.SerializeToElement(new { fabaoItemId = Fabao, fabaoEnhancementLevel = 7,
            jindanThreshold = 50, fabaoThreshold = 60, fabaoEnabled = true });
        Assert.Throws<DomainException>(() => LoadoutCommand.ConfigureFabao(payload, player, wallet, data));
        wallet.Credit(key, 1, "额外副本");
        LoadoutCommand.ConfigureFabao(payload, player, wallet, data);
        Assert.Equal(7, player.Loadout.FabaoEnhancementLevel);
    }

    [Fact]
    public void FrozenFabao_ReservesOnePerKindAcrossSuspendedAndOwnPartyLoadouts()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "占用测试", DateTimeOffset.UnixEpoch, data.Fingerprint);
        player.Progression.RealmLevel = 43;
        var member = player.CaptureActionParticipantSnapshot(data);
        var peer = member with { PlayerId = Guid.NewGuid().ToString(), FabaoItemId = "item.fabao-shixuefan" };
        var self = member with { FabaoItemId = "item.fabao-bihuozhao",
            BossLoadout = member with { FabaoItemId = "item.fabao-wanjianxia", FabaoEnhancementLevel = 19 },
            DuelLoadout = member with { FabaoItemId = "item.fabao-fantianyin" } };
        var spec = new ActionParticipationSpec("party", "encounter", "node", 1, 0, 0, [peer, self]);
        var frozen = PlayerLoadoutPresets.Empty with { FabaoItemId = Fabao,
            BossPreset = PlayerLoadoutPresets.Empty with { FabaoItemId = "item.fabao-xuanbingzhu" },
            DuelPreset = PlayerLoadoutPresets.Empty with { FabaoItemId = "item.fabao-dangmoling" } };
        var saved = PlayerLoadoutPresets.Empty with { FabaoItemId = "item.fabao-sanshengjing" };
        player.Loadout.Presets.Add(new(Guid.NewGuid(), "仅保存", saved));
        var action = new QueuedActionState(Guid.NewGuid(), new(new ActionId("combat.hunt-qi-beast")), DateTimeOffset.UnixEpoch,
            ActionQueueStatus.Running, 0, 1, 0, Participation: new ActionParticipationBinding(spec));
        var state = player.ExportState() with { Actions = [action,
            action with { Id = Guid.NewGuid(), Participation = null, FrozenLoadout = frozen }] };
        foreach (var id in new[] { Fabao, frozen.BossPreset.FabaoItemId, frozen.DuelPreset.FabaoItemId,
            self.FabaoItemId, self.DuelLoadout.FabaoItemId })
            Assert.Equal(1, EnhancementRules.CountEquipped(state, id, 0));
        Assert.Equal(1, EnhancementRules.CountEquipped(state, self.BossLoadout.FabaoItemId, 19));
        Assert.Equal(0, EnhancementRules.CountEquipped(state, self.BossLoadout.FabaoItemId, 0));
        var queue = JsonSerializer.SerializeToElement(ProtocolSnapshotMapper.ToActionQueueSection(state.Actions, data, state: state));
        Assert.Equal(new[] { "item.fabao-bihuozhao#0", "item.fabao-wanjianxia#19", "item.fabao-fantianyin#0" },
            queue[0].GetProperty("frozenFabaoKeys").Deserialize<string[]>());
        Assert.Equal(new[] { Fabao + "#0", "item.fabao-xuanbingzhu#0", "item.fabao-dangmoling#0" },
            queue[1].GetProperty("frozenFabaoKeys").Deserialize<string[]>());
        Assert.Equal(0, EnhancementRules.CountEquipped(state, peer.FabaoItemId, 0));
        Assert.Equal(0, EnhancementRules.CountEquipped(state, saved.FabaoItemId, 0));
        Assert.Equal(1, EnhancementRules.CountEquipped(state with { Loadout = state.Loadout with { FabaoItemId = Fabao } }, Fabao, 0));
        Assert.Throws<DomainException>(() => EnhancementRules.CountEquipped(state with
            { Actions = [action with { Participation = new ActionParticipationBinding(spec.SessionId) }] }, Fabao, 0));
    }

    [Fact]
    public async Task FrozenBossFabao_RejectsSellingLastCopyAfterReload_ButAllowsSurplus()
    {
        var id = Guid.NewGuid();
        var frozen = PlayerLoadoutPresets.Empty with { BossPreset = PlayerLoadoutPresets.Empty with { FabaoItemId = Fabao } };
        var repo = new FakeRepository(id, p => p.Progression.RealmLevel = 43, frozen);
        await using var runtime = EcsRuntimeFactory.Create(repo, new EquipmentAssets(id, 2), new NoopEconomy(),
            GameDataCatalog.LoadEmbedded(), marketRuntime: MarketVariantTests.UnstartedMarket());
        static JsonElement Sell(int quantity) => JsonSerializer.SerializeToElement(new
            { orderId = Guid.NewGuid(), itemId = Fabao, side = "sell", price = 6000, quantity });
        var all = await runtime.ExecuteAsync(id, "market.place", Sell(2), 0, Guid.NewGuid());
        Assert.Equal("ITEM_EQUIPPED", all.Code);
        Assert.Equal("", all.Snapshot.State.Loadout.FabaoItemId);
        var spare = await runtime.ExecuteAsync(id, "market.place", Sell(1), 0, Guid.NewGuid());
        Assert.Equal("MARKET_UNAVAILABLE", spare.Code);
    }

    [Fact]
    public async Task FabaoConfigure_RequiresHeldItem_AndReservesItUntilUnequipped()
    {
        var id = Guid.NewGuid();
        var data = GameDataCatalog.LoadEmbedded();
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(id, p => p.Progression.RealmLevel = FabaoRules.UnlockLevel),
            new EquipmentAssets(id), new NoopEconomy(), data, marketRuntime: MarketVariantTests.UnstartedMarket());
        static JsonElement Configure(string fabaoItemId, int fabaoEnhancementLevel = 0) => JsonSerializer.SerializeToElement(new
        {
            fabaoItemId, fabaoEnhancementLevel, jindanThreshold = -1, fabaoThreshold = 67.5, fabaoEnabled = false, fabaoMana = 9999
        });
        var missing = JsonSerializer.SerializeToElement(new { fabaoItemId = Fabao, jindanThreshold = -1, fabaoThreshold = 67.5, fabaoEnabled = false });
        Assert.False((await runtime.ExecuteAsync(id, "fabao.configure", missing, 0, Guid.NewGuid())).Success);
        Assert.False((await runtime.ExecuteAsync(id, "fabao.configure", Configure(Fabao, 1), 0, Guid.NewGuid())).Success);
        var unheld = await runtime.ExecuteAsync(id, "fabao.configure", Configure("item.fabao-xuanbingzhu"), 0, Guid.NewGuid());
        Assert.False(unheld.Success);
        var worn = await runtime.ExecuteAsync(id, "fabao.configure", Configure(Fabao), 0, Guid.NewGuid());
        Assert.True(worn.Success, worn.Message);
        var snapshot = ProtocolSnapshotMapper.ToSnapshot(worn.Snapshot, data.Fingerprint, data);
        Assert.Equal(new FabaoDto(Fabao, -1, 67.5, false, 0, 0, 0, FabaoRules.MaxMana(Fabao, 0, data)), snapshot.Fabao);
        var discard = JsonSerializer.SerializeToElement(new { itemId = Fabao, quantity = 1 });
        var blocked = await runtime.ExecuteAsync(id, "item.discard", discard, 0, Guid.NewGuid());
        Assert.Equal("ITEM_EQUIPPED", blocked.Code);
        var sell = JsonSerializer.SerializeToElement(new { orderId = Guid.NewGuid(), itemId = Fabao, side = "sell", price = 6000, quantity = 1 });
        var order = await runtime.ExecuteAsync(id, "market.place", sell, 0, Guid.NewGuid());
        Assert.Equal("ITEM_EQUIPPED", order.Code);
        var rejection = await Assert.ThrowsAsync<DomainException>(async () => await runtime.PlaceMarketOrderAsync(new(
            OrderId.New(), new PlayerId(id), new(new ItemId(Fabao)), Domain.Market.MarketSide.Sell,
            6000, 1, DateTimeOffset.UtcNow, new IdempotencyKey($"test:{Guid.NewGuid():N}"))));
        Assert.Contains("已装备", rejection.Message);
        var removed = await runtime.ExecuteAsync(id, "fabao.configure", Configure(""), 0, Guid.NewGuid());
        Assert.True(removed.Success, removed.Message);
        var delta = ProtocolSnapshotMapper.BuildDelta(removed.Snapshot, data.Fingerprint, data,
            removed.Snapshot.TouchedSections, snapshot.Sections.ToDictionary(s => s.Section, s => s.Checksum),
            snapshot.Assets, out _, out _);
        var wire = JsonSerializer.SerializeToElement(delta, ProtocolJson.Options);
        Assert.Equal("", wire.GetProperty("fabao").GetProperty("fabaoItemId").GetString());
        var allowed = await runtime.ExecuteAsync(id, "item.discard", discard, 0, Guid.NewGuid());
        Assert.True(allowed.Success, allowed.Message);
    }

    [Fact]
    public async Task LoadoutReplace_UnderleveledNewEquipment_Rejected()
    {
        var playerId = Guid.NewGuid();
        // 玩家初始为 1 级
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, p => p.Progression.RealmLevel = 1),
            new EquipmentAssets(playerId),
            new NoopEconomy(),
            GameDataCatalog.LoadEmbedded());

        var requestId = Guid.NewGuid();
        // 尝试新穿戴 9 级玄铁长剑
        var payload = JsonSerializer.SerializeToElement(new
        {
            equipment = new[] { new { itemId = "equipment.xuantie-sword", enhancementLevel = 0d } },
            abilitySlots = Enumerable.Range(0, 4)
                .Select(_ => new { abilityId = (string?)null, level = 1d, triggers = Array.Empty<JsonElement>() })
                .ToArray(),
            requestId = requestId.ToString("D"),
        }, ProtocolJson.Options);

        var result = await runtime.ExecuteAsync(playerId, "loadout.replace", payload, 0, requestId);
        Assert.False(result.Success, "1级玩家穿戴9级装备应当被拒绝");
        Assert.Contains("境界不足", result.Message);
    }

    [Fact]
    public async Task LoadoutReplace_LevelMetNewEquipment_Accepted()
    {
        var playerId = Guid.NewGuid();
        // 玩家升至 9 级
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, p => p.Progression.RealmLevel = 9),
            new EquipmentAssets(playerId),
            new NoopEconomy(),
            GameDataCatalog.LoadEmbedded());

        var requestId = Guid.NewGuid();
        var payload = JsonSerializer.SerializeToElement(new
        {
            equipment = new[] { new { itemId = "equipment.xuantie-sword", enhancementLevel = 0d } },
            abilitySlots = Enumerable.Range(0, 4)
                .Select(_ => new { abilityId = (string?)null, level = 1d, triggers = Array.Empty<JsonElement>() })
                .ToArray(),
            requestId = requestId.ToString("D"),
        }, ProtocolJson.Options);

        var result = await runtime.ExecuteAsync(playerId, "loadout.replace", payload, 0, requestId);
        Assert.True(result.Success, $"{result.Code}: {result.Message}");
        Assert.Contains(result.Snapshot.State.Loadout.Equipment, slot => slot.ItemId == "equipment.xuantie-sword");
    }

    [Fact]
    public async Task LoadoutReplace_AlreadyEquippedUnderleveled_NotForcefullyUnequipped()
    {
        var playerId = Guid.NewGuid();
        // 玩家仅 1 级，但历史已穿戴 9 级玄铁长剑（旧装豁免）
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, p =>
            {
                p.Progression.RealmLevel = 1;
                p.Loadout.Equipment.Add(new PlayerEquipmentSlot("equipment.xuantie-sword", 0));
            }),
            new EquipmentAssets(playerId),
            new NoopEconomy(),
            GameDataCatalog.LoadEmbedded());

        var requestId = Guid.NewGuid();
        // 发起 loadout.replace，继续保留已穿戴的玄铁长剑
        var payload = JsonSerializer.SerializeToElement(new
        {
            equipment = new[] { new { itemId = "equipment.xuantie-sword", enhancementLevel = 0d } },
            abilitySlots = Enumerable.Range(0, 4)
                .Select(_ => new { abilityId = (string?)null, level = 1d, triggers = Array.Empty<JsonElement>() })
                .ToArray(),
            requestId = requestId.ToString("D"),
        }, ProtocolJson.Options);

        var result = await runtime.ExecuteAsync(playerId, "loadout.replace", payload, 0, requestId);
        Assert.True(result.Success, $"已穿戴旧装备即使境界不足也应当允许保留，实际被拒: {result.Code} {result.Message}");
        Assert.Contains(result.Snapshot.State.Loadout.Equipment, slot => slot.ItemId == "equipment.xuantie-sword");
    }

    private sealed class FakeRepository : IPlayerStateRepository
    {
        private readonly PlayerStateBundle _bundle;

        public FakeRepository(Guid playerId, Action<PlayerAggregate>? configure = null, PlayerLoadoutPresetConfig? frozen = null)
        {
            var aggregate = PlayerAggregate.Create(new PlayerId(playerId), AccountId.New(), "境界测试", DateTimeOffset.UnixEpoch, "catalog-a");
            configure?.Invoke(aggregate);
            var state = aggregate.ExportState();
            if (frozen is not null)
                state = state with
                {
                    Settings = state.Settings with { QueuePaused = true },
                    Actions = [new(Guid.NewGuid(), new(new ActionId("combat.hunt-qi-beast")), DateTimeOffset.UnixEpoch,
                        ActionQueueStatus.Running, 0, 1, 0, FrozenLoadout: frozen)]
                };
            var writes = Domain.Persistence.SectionCodec.EncodeAggregateFull(state, DateTimeOffset.UtcNow);
            var sections = writes.ToDictionary(
                w => w.SectionKind,
                w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec, w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
                StringComparer.Ordinal);
            var head = new StoredHead(playerId, state.StateVersion, Domain.Persistence.SectionCodec.CurrentSchemaVersion, DateTimeOffset.UtcNow, state.GameDataFingerprint, Domain.Persistence.SectionCodec.ComputeHeadChecksum(sections.Values), DateTimeOffset.UtcNow);
            _bundle = new PlayerStateBundle(new PlayerIdentity(playerId, Guid.NewGuid(), "境界测试", DateTimeOffset.UtcNow), head, sections, []);
        }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<PlayerStateBundle?>(_bundle);
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    private sealed class EquipmentAssets(Guid playerId, int fabaoCount = 1) : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(
            [
                new AssetBalanceRecord(playerId, "equipment.qingfeng-sword", string.Empty, 1, 0),
                new AssetBalanceRecord(playerId, "equipment.jindan-01", string.Empty, 1, 0),
                new AssetBalanceRecord(playerId, "equipment.xuantie-sword", string.Empty, 1, 0),
                new AssetBalanceRecord(playerId, "equipment.pogang-sword", string.Empty, 1, 0),
                new AssetBalanceRecord(playerId, Fabao, string.Empty, fabaoCount, 0),
            ]);
    }

    private sealed class NoopEconomy : IEconomyTransactionStore
    {
        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, DateTimeOffset.UtcNow, request.ResultPayload));
    }
}
