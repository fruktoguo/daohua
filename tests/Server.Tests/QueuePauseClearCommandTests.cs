using System.Text.Json;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Protocol;
using Server.Clean;
using Xunit;
using StoredHead = Domain.Persistence.PlayerStateHead;

namespace Server.Tests;

/// <summary>
/// 队列暂停开关与一键清空的命令路径门禁：
/// queue.configure 载荷 paused 校验布尔且三键至少其一；
/// queue.clear 空队列返回 QUEUE_EMPTY，中队列清空后快照队列为空并携带 ActionQueue 触及段。
/// </summary>
public sealed class QueuePauseClearCommandTests
{
    [Fact]
    public async Task Yuanshen_TravelsWithoutMovingBody_AndCannotReplaceBodyGear()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var start = DateTimeOffset.UnixEpoch.AddDays(20000);
        var clock = new TestSimulationClock(start);
        var id = Guid.NewGuid();
        await using var runtime = EcsRuntimeFactory.Create(new TrackingFlushRepository(id, start), new EmptyAssets(),
            new NoopEconomy(), data, simulationClock: clock, startAt: start);
        await runtime.LoadAsync(id);
        await runtime.MutateOwnedAsync(id, p =>
        {
            p.Progression.RealmLevel = 67;
            p.TravelTo("node.yunxi-village");
            p.Touch(PlayerSectionKind.Progression);
        });
        var move = await runtime.ExecuteAsync(id, "world.travel", JsonSerializer.SerializeToElement(
            new { yuanshen = true, targetNodeId = "node.shuyu-brook" }), 0, Guid.NewGuid());
        Assert.True(move.Success, move.Message);
        Assert.Empty(move.Snapshot.State.Actions);
        Assert.NotNull(Assert.Single(move.Snapshot.State.World.Yuanshen!.Actions).Travel);
        clock.Advance(TimeSpan.FromHours(1));
        var result = await runtime.ExecuteAsync(id, "queue.configure", JsonSerializer.SerializeToElement(
            new { yuanshen = true, paused = true }), 0, Guid.NewGuid());
        Assert.True(result.Success, result.Message);
        Assert.Equal("node.yunxi-village", result.Snapshot.State.World.NodeId);
        Assert.Equal("node.shuyu-brook", result.Snapshot.State.World.Yuanshen!.World.NodeId);
        Assert.False(result.Snapshot.State.Settings.QueuePaused);
        Assert.True(result.Snapshot.State.World.Yuanshen.QueuePaused);
        Assert.False(YuanshenRules.CanJoin(result.Snapshot.State));
        var invalid = await runtime.ExecuteAsync(id, "loadout.replace", JsonSerializer.SerializeToElement(
            new { yuanshen = true, equipment = new[] { new { itemId = "equipment.qingfeng-sword", enhancementLevel = 0 } },
                abilitySlots = Array.Empty<object>() }), 0, Guid.NewGuid());
        Assert.False(invalid.Success);
        Assert.Empty(runtime.TryGetLoaded(id)!.State.Loadout.Equipment);
    }

    [Fact]
    public async Task Breakthrough_StartsOnePaidGate_LocksLoadout_AndKeepsFeeOnClear()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var start = DateTimeOffset.UnixEpoch.AddDays(20000);
        var clock = new TestSimulationClock(start);
        var id = Guid.NewGuid();
        await using var runtime = EcsRuntimeFactory.Create(new TrackingFlushRepository(id, start), new EmptyAssets(),
            new NoopEconomy(), catalog, simulationClock: clock, startAt: start);
        await runtime.LoadAsync(id);
        var roots = new LinggenValues(100, 100, 100, 100, 100);
        var cap = HeavenGateRules.ResolveExpCapWithLinggen(54, roots, true, catalog.RealmProgression!);
        await runtime.MutateOwnedAsync(id, p =>
        {
            p.Progression.RealmLevel = 54;
            p.Progression.HeavenGate.Apply(roots, roots, true, 0);
            p.Progression.Experience = cap;
            p.RecordJindanTribulationClear(JindanRules.PathTianzhu, 5);
            p.SelectJindanPath(JindanRules.PathTianzhu);
            p.Touch(PlayerSectionKind.Progression);
        });
        clock.Advance(TimeSpan.FromSeconds(3));
        var payload = JsonSerializer.SerializeToElement(new { });
        var request = Guid.NewGuid();
        var opened = await runtime.ExecuteAsync(id, "progression.breakthrough", payload, 0, request);
        Assert.True(opened.Success, opened.Message);
        Assert.Equal(cap / 2, opened.Snapshot.State.Progression.Experience);
        Assert.Equal(clock.UtcNow, opened.Snapshot.State.LastSimulatedAt);
        Assert.Equal("suidan", Assert.Single(opened.Snapshot.State.Actions).Expedition!.PoJing!.Stage);
        var replay = await runtime.ExecuteAsync(id, "progression.breakthrough", payload, 0, request);
        Assert.True(replay.Success, replay.Message);
        var blocked = await runtime.ExecuteAsync(id, "loadout.replace", payload, 0, Guid.NewGuid());
        Assert.Equal("CONFLICT", blocked.Code);
        var clear = await runtime.ExecuteAsync(id, "queue.clear", payload, 0, Guid.NewGuid());
        Assert.True(clear.Success, clear.Message);
        Assert.Empty(clear.Snapshot.State.Actions);
        Assert.Equal(cap / 2, clear.Snapshot.State.Progression.Experience);
    }

    /// <summary>
    /// queue.configure 携带 paused 布尔键即合法：同值翻转落进快照 settings，
    /// 非布尔或三键全缺一律 INVALID_PAYLOAD。
    /// </summary>
    [Fact]
    public async Task QueueConfigure_PausedKeyValidatesAndApplies()
    {
        var playerId = Guid.NewGuid();
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId), new EmptyAssets(), new NoopEconomy(), GameDataCatalog.BuiltIn);
        await runtime.LoadAsync(playerId);

        var applied = await runtime.ExecuteAsync(playerId, "queue.configure",
            JsonSerializer.SerializeToElement(new { paused = true }), 0, Guid.NewGuid());
        Assert.Equal("OK", applied.Code);
        Assert.True(applied.Snapshot.State.Settings.QueuePaused);
        var touched = Assert.IsAssignableFrom<IReadOnlySet<PlayerSectionKind>>(applied.Snapshot.TouchedSections);
        Assert.Contains(PlayerSectionKind.Settings, touched);

        var badType = await runtime.ExecuteAsync(playerId, "queue.configure",
            JsonSerializer.SerializeToElement(new { paused = "yes" }), 0, Guid.NewGuid());
        Assert.False(badType.Success);
        Assert.Equal("INVALID_PAYLOAD", badType.Code);

        var noKeys = await runtime.ExecuteAsync(playerId, "queue.configure",
            JsonSerializer.SerializeToElement(new { }), 0, Guid.NewGuid());
        Assert.False(noKeys.Success);
        Assert.Equal("INVALID_PAYLOAD", noKeys.Code);
    }

    /// <summary>
    /// player.set_avatar 指令更新玩家形象标识并标脏 Settings 分段。
    /// </summary>
    [Fact]
    public async Task PlayerSetAvatar_DefaultMaleAllowed_LockedAvatarRejected()
    {
        var playerId = Guid.NewGuid();
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId), new EmptyAssets(), new NoopEconomy(), GameDataCatalog.BuiltIn);
        await runtime.LoadAsync(playerId);

        // 默认男剑修：已解锁，允许直接设置
        var applied = await runtime.ExecuteAsync(playerId, "player.set_avatar",
            JsonSerializer.SerializeToElement(new { avatar = "male" }), 0, Guid.NewGuid());
        Assert.Equal("OK", applied.Code);
        Assert.Equal("player-male", applied.Snapshot.State.Settings.Avatar);
        var touched = Assert.IsAssignableFrom<IReadOnlySet<PlayerSectionKind>>(applied.Snapshot.TouchedSections);
        Assert.Contains(PlayerSectionKind.Settings, touched);

        // 未解锁形象（如 gothic-lolita）：直接切换被拒绝
        var locked = await runtime.ExecuteAsync(playerId, "player.set_avatar",
            JsonSerializer.SerializeToElement(new { avatar = "gothic-lolita" }), 0, Guid.NewGuid());
        Assert.False(locked.Success);
        Assert.Equal("AVATAR_LOCKED", locked.Code);
        Assert.Equal("player-male", locked.Snapshot.State.Settings.Avatar);
    }

    /// <summary>
    /// 功德不足时调用 player.unlock_avatar 失败返回 INSUFFICIENT_MERIT。
    /// </summary>
    [Fact]
    public async Task PlayerUnlockAvatar_InsufficientMerit_Fails()
    {
        var playerId = Guid.NewGuid();
        var assets = new MeritTestAssetStore(playerId, boundMerit: 1000, normalMerit: 2000);
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId), assets, assets, GameDataCatalog.BuiltIn);
        await runtime.LoadAsync(playerId);

        var res = await runtime.ExecuteAsync(playerId, "player.unlock_avatar",
            JsonSerializer.SerializeToElement(new { avatar = "gothic-lolita" }), 0, Guid.NewGuid());
        Assert.False(res.Success);
        Assert.Equal("INSUFFICIENT_MERIT", res.Code);
        Assert.Equal("player", res.Snapshot.State.Settings.Avatar);
        Assert.False(res.Snapshot.State.Settings.IsAvatarUnlocked("gothic-lolita"));
    }

    /// <summary>
    /// 功德充足时调用 player.unlock_avatar：优先扣除绑定功德，不够由非绑定功德补齐，解锁并佩戴形象。
    /// </summary>
    [Fact]
    public async Task PlayerUnlockAvatar_DeductsBoundMeritFirst_AndUnlocksAvatar()
    {
        var playerId = Guid.NewGuid();
        // 绑定功德 3000 + 流通功德 4000 = 7000，扣除 5000（3000 绑定 + 2000 流通）
        var assets = new MeritTestAssetStore(playerId, boundMerit: 3000, normalMerit: 4000);
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId), assets, assets, GameDataCatalog.BuiltIn);
        await runtime.LoadAsync(playerId);

        var res = await runtime.ExecuteAsync(playerId, "player.unlock_avatar",
            JsonSerializer.SerializeToElement(new { avatar = "gothic-lolita" }), 0, Guid.NewGuid());
        Assert.True(res.Success);
        Assert.Equal("OK", res.Code);
        Assert.Equal("gothic-lolita", res.Snapshot.State.Settings.Avatar);
        Assert.True(res.Snapshot.State.Settings.IsAvatarUnlocked("gothic-lolita"));

        // 扣除后余额：绑定功德 0，流通功德 2000
        Assert.Equal(0, assets.GetBalance("item.gongde-bound"));
        Assert.Equal(2000, assets.GetBalance("item.gongde"));

        // 解锁后，自由切回女剑修与切回哥特萝莉均成功
        var switchDefault = await runtime.ExecuteAsync(playerId, "player.set_avatar",
            JsonSerializer.SerializeToElement(new { avatar = "default" }), 0, Guid.NewGuid());
        Assert.True(switchDefault.Success);
        Assert.Equal("player", switchDefault.Snapshot.State.Settings.Avatar);

        var switchBack = await runtime.ExecuteAsync(playerId, "player.set_avatar",
            JsonSerializer.SerializeToElement(new { avatar = "gothic-lolita" }), 0, Guid.NewGuid());
        Assert.True(switchBack.Success);
        Assert.Equal("gothic-lolita", switchBack.Snapshot.State.Settings.Avatar);
    }

    [Fact]
    public async Task ShopBuy_DeductsBoundMeritFirst_AndGrantsItem()
    {
        var playerId = Guid.NewGuid();
        var catalog = GameDataCatalog.LoadEmbedded();
        // 绑定功德 60 + 流通功德 80 = 140，购买 100 功德的每日觉醒石（扣除 60 绑定 + 40 流通）
        var assets = new MeritTestAssetStore(playerId, boundMerit: 60, normalMerit: 80);
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId), assets, assets, catalog);
        await runtime.LoadAsync(playerId);

        var res = await runtime.ExecuteAsync(playerId, "shop.buy",
            JsonSerializer.SerializeToElement(new { offerId = "shop.awakening-stone.daily-100", quantity = 1 }), 0, Guid.NewGuid());
        Assert.True(res.Success);
        Assert.Equal("OK", res.Code);

        // 扣除后余额：绑定功德 0，流通功德 40，获得觉醒石 1
        Assert.Equal(0, assets.GetBalance("item.gongde-bound"));
        Assert.Equal(40, assets.GetBalance("item.gongde"));
        Assert.Equal(1, assets.GetBalance("item.awakening-stone"));

        // 尝试买 500 功德档（限购 2 个）：功德不足（仅剩 40），应拒绝
        var failRes500 = await runtime.ExecuteAsync(playerId, "shop.buy",
            JsonSerializer.SerializeToElement(new { offerId = "shop.awakening-stone.daily-500", quantity = 1 }), 0, Guid.NewGuid());
        Assert.False(failRes500.Success);
        Assert.Equal("INSUFFICIENT_RESOURCE", failRes500.Code);
        Assert.Equal("功德不足。", failRes500.Message);

        // 尝试再买 1000 功德的不限购觉醒石：功德不足（仅剩 40），应拒绝
        var failRes = await runtime.ExecuteAsync(playerId, "shop.buy",
            JsonSerializer.SerializeToElement(new { offerId = "shop.awakening-stone.open", quantity = 1 }), 0, Guid.NewGuid());
        Assert.False(failRes.Success);
        Assert.Equal("INSUFFICIENT_RESOURCE", failRes.Code);
        Assert.Equal("功德不足。", failRes.Message);
    }

    [Fact]
    public async Task ShopBuy_DailyLimitTwo_AllowsPurchasingTwoAndRejectsSingleOrderExceedingLimit()
    {
        var playerId = Guid.NewGuid();
        var catalog = GameDataCatalog.LoadEmbedded();
        var assets = new MeritTestAssetStore(playerId, boundMerit: 500, normalMerit: 1500);
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId), assets, assets, catalog);
        await runtime.LoadAsync(playerId);

        // 单次购买 3 件直接超出限购 2 件上限，提前拒绝
        var exceedRes = await runtime.ExecuteAsync(playerId, "shop.buy",
            JsonSerializer.SerializeToElement(new { offerId = "shop.awakening-stone.daily-500", quantity = 3 }), 0, Guid.NewGuid());
        Assert.False(exceedRes.Success);
        Assert.Equal("SHOP_LIMIT_REACHED", exceedRes.Code);
        Assert.Equal("该商品今日限购已达上限。", exceedRes.Message);

        // 单次购买 2 件成功：总价 1000 功德（扣 500 绑定 + 500 流通），获得 2 颗觉醒石
        var res = await runtime.ExecuteAsync(playerId, "shop.buy",
            JsonSerializer.SerializeToElement(new { offerId = "shop.awakening-stone.daily-500", quantity = 2 }), 0, Guid.NewGuid());
        Assert.True(res.Success);
        Assert.Equal("OK", res.Code);
        Assert.Equal(0, assets.GetBalance("item.gongde-bound"));
        Assert.Equal(1000, assets.GetBalance("item.gongde"));
        Assert.Equal(2, assets.GetBalance("item.awakening-stone"));
    }

    /// <summary>
    /// queue.clear 空队列直接拒绝：code QUEUE_EMPTY、消息「队列已为空。」，不产生任何变更。
    /// </summary>
    [Fact]
    public async Task QueueClear_EmptyQueueRejected()
    {
        var playerId = Guid.NewGuid();
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId), new EmptyAssets(), new NoopEconomy(), GameDataCatalog.BuiltIn);
        await runtime.LoadAsync(playerId);

        var requestId = Guid.NewGuid();
        var result = await runtime.ExecuteAsync(playerId, "queue.clear",
            JsonSerializer.SerializeToElement(new { requestId = requestId.ToString("D") }), 0, requestId);

        Assert.False(result.Success);
        Assert.Equal("QUEUE_EMPTY", result.Code);
        Assert.Equal("队列已为空。", result.Message);
    }

    /// <summary>
    /// queue.clear 中队列：先补算再整队清空，回执快照队列为空、触及差集含 ActionQueue；
    /// 幂等清单已收录 queue.clear，重放路径返回既有回执。
    /// </summary>
    [Fact]
    public async Task QueueClear_NonEmptyQueueClearsAll()
    {
        var playerId = Guid.NewGuid();
        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId), new EmptyAssets(), new NoopEconomy(), GameDataCatalog.BuiltIn);
        await runtime.LoadAsync(playerId);

        var enqueueRequestId = Guid.NewGuid();
        var enqueued = await runtime.ExecuteAsync(playerId, "action.enqueue",
            JsonSerializer.SerializeToElement(
                new ActionIntentRequest(enqueueRequestId.ToString("D"), "cultivation.draw-qi", 3), ProtocolJson.Options),
            0, enqueueRequestId);
        Assert.True(enqueued.Success);

        var clearRequestId = Guid.NewGuid();
        var cleared = await runtime.ExecuteAsync(playerId, "queue.clear",
            JsonSerializer.SerializeToElement(new { requestId = clearRequestId.ToString("D") }), 0, clearRequestId);

        Assert.True(cleared.Success);
        Assert.Empty(cleared.Snapshot.State.Actions);
        var touched = Assert.IsAssignableFrom<IReadOnlySet<PlayerSectionKind>>(cleared.Snapshot.TouchedSections);
        Assert.Contains(PlayerSectionKind.ActionQueue, touched);
    }

    /// <summary>
    /// GA-FIX-20261210-02, 03, 06, 08 回归：
    /// 1) 运行中队列在 trait.set 修改前先按旧配置结算已流逝窗口，若校验失败则完整回滚未提交模拟；
    /// 2) DisposeAsync 并行卸载玩家并以有界令牌排空 FlushPendingAsync；
    /// 3) MonthlyCardMailTemplate.FormatBody 输出三段标准富文本标记 {{item:item.gongde|功德|N}}。
    /// </summary>
    [Fact]
    public async Task ConfigMutationSettlesElapsedWindowAndRollsBackOnFailure_AndDisposeDrainsFlushQueue()
    {
        var startAt = new DateTimeOffset(2026, 12, 10, 0, 0, 0, TimeSpan.Zero);
        var clock = new TestSimulationClock(startAt);
        var playerId = Guid.NewGuid();
        var repo = new TrackingFlushRepository(playerId, startAt);
        var runtime = EcsRuntimeFactory.Create(
            repo, new EmptyAssets(), new NoopEconomy(), GameDataCatalog.BuiltIn, simulationClock: clock, startAt: startAt);
        await runtime.LoadAsync(playerId);

        var enqueueReq = Guid.NewGuid();
        var enqueued = await runtime.ExecuteAsync(
            playerId,
            "action.enqueue",
            JsonSerializer.SerializeToElement(
                new ActionIntentRequest(enqueueReq.ToString("D"), "cultivation.draw-qi", 5),
                ProtocolJson.Options),
            0,
            enqueueReq);
        Assert.True(enqueued.Success);
        var versionAfterEnqueue = enqueued.Snapshot.StateVersion;

        // 推进时钟 2 秒后发送非法 trait.set：前置模拟被触发后因 DomainException 回滚，LastSimulatedAt 与进度必须回到原位
        clock.Advance(TimeSpan.FromSeconds(2));
        var badTrait = await runtime.ExecuteAsync(
            playerId,
            "trait.set",
            JsonSerializer.SerializeToElement(new { traitIds = new[] { "trait.non-existent-test" } }),
            versionAfterEnqueue,
            Guid.NewGuid());
        Assert.False(badTrait.Success);
        Assert.Equal(startAt, runtime.TryGetLoaded(playerId)!.State.LastSimulatedAt);

        // 发送合法空特质列表：前置已流逝 2 秒必须按旧配置先行推进结算，LastSimulatedAt 对齐至 clock.UtcNow
        var okTrait = await runtime.ExecuteAsync(
            playerId,
            "trait.set",
            JsonSerializer.SerializeToElement(new { traitIds = Array.Empty<string>() }),
            versionAfterEnqueue,
            Guid.NewGuid());
        Assert.True(okTrait.Success);
        Assert.Equal(clock.UtcNow, okTrait.Snapshot.State.LastSimulatedAt);
        Assert.True(okTrait.Snapshot.State.Actions[0].ProgressSeconds > 0);

        // MutateOwnedAsync 保持快照通知与触及分段合并
        PlayerRuntimeSnapshot? pushedSnapshot = null;
        runtime.SnapshotUpdated += snap =>
        {
            pushedSnapshot = snap;
            return ValueTask.CompletedTask;
        };
        var mutated = await runtime.MutateOwnedAsync(playerId, agg =>
        {
            agg.Progression.Foundation += 100;
            agg.Touch(PlayerSectionKind.Progression);
        });
        Assert.NotNull(pushedSnapshot);
        Assert.Contains(PlayerSectionKind.Progression, mutated.TouchedSections!);

        // DisposeAsync 排空 FlushPendingAsync
        await runtime.DisposeAsync();
        Assert.True(repo.FlushPendingCalls >= 1);

        // 月卡邮件模板输出三段带数量标记
        var body = Server.Clean.Social.MonthlyCardMailTemplate.FormatBody(
            new Domain.Economy.MonthlyCardPendingMail(1, 4, 400, 20797, 20800, startAt, false),
            startAt.AddDays(10),
            startAt);
        Assert.Contains("{{item:item.gongde|功德|400}}", body);
    }

    [Fact]
    public async Task Breakthrough_And_LoadoutPresetApply_SettleElapsedRunningQueue_AndEmitStructuredSkippedIds()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var startAt = new DateTimeOffset(2026, 12, 10, 1, 0, 0, TimeSpan.Zero);
        var clock = new TestSimulationClock(startAt);
        var playerId = Guid.NewGuid();
        var repo = new TrackingFlushRepository(playerId, startAt);
        await using var runtime = EcsRuntimeFactory.Create(
            repo, new EmptyAssets(), new NoopEconomy(), catalog, simulationClock: clock, startAt: startAt);
        await runtime.LoadAsync(playerId);

        // 准备满修为 + 冲突预设
        await runtime.MutateOwnedAsync(playerId, agg =>
        {
            agg.Progression.Experience = catalog.RealmProgression!.UpgradeExpCapFor(agg.Progression.RealmLevel);
            agg.Progression.Foundation = 100_000;
            agg.Progression.AwakenTrait(Domain.Combat.CombatTraitRules.PipelineTraitId);
            agg.Progression.AwakenTrait(Domain.Combat.CombatTraitRules.SlowCraftTraitId);
            var conflictingPreset = new PlayerLoadoutPresetConfig(
                [new PlayerLoadoutPresetEquipment("weapon", "equipment.wooden-sword", 0)],
                [],
                [Domain.Combat.CombatTraitRules.PipelineTraitId, Domain.Combat.CombatTraitRules.SlowCraftTraitId],
                []);
            agg.Loadout.Presets.Add(new PlayerLoadoutPreset(Guid.Parse("32000000-0000-4000-8000-000000000022"), "冲突预设", conflictingPreset));
            agg.Touch(PlayerSectionKind.Progression, PlayerSectionKind.Loadout);
        });

        var enqueueReqId = Guid.NewGuid();
        var enqueued = await runtime.ExecuteAsync(
            playerId,
            "action.enqueue",
            JsonSerializer.SerializeToElement(
                new ActionIntentRequest(enqueueReqId.ToString("D"), "cultivation.draw-qi", 5),
                ProtocolJson.Options),
            0,
            enqueueReqId);
        Assert.True(enqueued.Success, enqueued.Message);

        // 流逝 2 秒后执行突破：必须先按旧境界推进结算运行中队列，再完成突破晋升
        clock.Advance(TimeSpan.FromSeconds(2));
        var btResult = await runtime.ExecuteAsync(
            playerId,
            "progression.breakthrough",
            JsonSerializer.SerializeToElement(new { }),
            enqueued.Snapshot.StateVersion,
            Guid.NewGuid());
        Assert.True(btResult.Success, btResult.Message);
        Assert.Equal(2, btResult.Snapshot.State.Progression.RealmLevel);
        Assert.Equal(clock.UtcNow, btResult.Snapshot.State.LastSimulatedAt);
        Assert.True(btResult.Snapshot.State.Actions[0].ProgressSeconds > 0);

        // 应用含缺失装备与互斥特质的配装预设：返回结构化原始 ID 列表（含 trait.* 而非中文名）
        var applyResult = await runtime.ExecuteAsync(
            playerId,
            "loadout.preset.apply",
            JsonSerializer.SerializeToElement(new { id = Guid.Parse("32000000-0000-4000-8000-000000000022") }),
            btResult.Snapshot.StateVersion,
            Guid.NewGuid());
        Assert.True(applyResult.Success, applyResult.Message);
        Assert.NotNull(applyResult.Data);
        var dataJson = JsonSerializer.SerializeToElement(applyResult.Data, Protocol.ProtocolJson.Options);
        var rawSkipped = dataJson.GetProperty("loadoutPresetSkipped").EnumerateArray().Select(e => e.GetString()!).ToArray();
        Assert.Contains("equipment.wooden-sword", rawSkipped);
        Assert.Contains(Domain.Combat.CombatTraitRules.SlowCraftTraitId, rawSkipped);
        Assert.DoesNotContain("慢工出细活", rawSkipped);
    }

    private sealed class TrackingFlushRepository(Guid playerId, DateTimeOffset now) : IPlayerStateRepository
    {
        private readonly PlayerStateBundle _bundle = new(
            new PlayerIdentity(playerId, Guid.NewGuid(), "停泊", now),
            new StoredHead(playerId, 0, 1, now, string.Empty, string.Empty, now),
            new Dictionary<string, StoredSection>(),
            []);
        private int _pendingBatches = 1;
        public int FlushPendingCalls { get; private set; }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<PlayerStateBundle?>(_bundle);
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) =>
            ValueTask.CompletedTask;
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts, CancellationToken cancellationToken = default) =>
            ValueTask.CompletedTask;
        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default)
        {
            FlushPendingCalls++;
            if (Interlocked.Exchange(ref _pendingBatches, 0) > 0)
                return ValueTask.FromResult(new FlushBatchResult(1, 1, 0, TimeSpan.FromMilliseconds(1)));
            return ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
        }
    }

    /// <summary>单玩家假仓库。</summary>
    private sealed class FakeRepository(Guid playerId) : IPlayerStateRepository
    {
        private readonly PlayerStateBundle _bundle = new(
            new PlayerIdentity(playerId, Guid.NewGuid(), "停泊", DateTimeOffset.UtcNow),
            new StoredHead(playerId, 0, 1, DateTimeOffset.UtcNow, string.Empty, string.Empty, DateTimeOffset.UtcNow),
            new Dictionary<string, StoredSection>(), []);

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<PlayerStateBundle?>(_bundle);
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) => ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    private sealed class EmptyAssets : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>([]);
    }

    private sealed class NoopEconomy : IEconomyTransactionStore
    {
        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, DateTimeOffset.UtcNow, request.ResultPayload));
    }
    private sealed class MeritTestAssetStore : IAssetBalanceRepository, IEconomyTransactionStore
    {
        private readonly Guid _playerId;
        private readonly Dictionary<string, double> _balances = new(StringComparer.Ordinal);

        public MeritTestAssetStore(Guid playerId, double boundMerit, double normalMerit)
        {
            _playerId = playerId;
            _balances["item.gongde-bound"] = boundMerit;
            _balances["item.gongde"] = normalMerit;
        }

        public double GetBalance(string assetId) => _balances.GetValueOrDefault(assetId, 0d);

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default)
        {
            var list = _balances.Select(kv => new AssetBalanceRecord(playerId, kv.Key, string.Empty, kv.Value, 1)).ToList();
            return ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(list);
        }

        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            foreach (var delta in request.Deltas)
            {
                var current = _balances.GetValueOrDefault(delta.AssetId, 0d);
                _balances[delta.AssetId] = current + delta.Delta;
            }
            return ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, DateTimeOffset.UtcNow, request.ResultPayload));
        }
    }
}
