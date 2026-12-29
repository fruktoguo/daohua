using System.Reflection;
using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Components;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Microsoft.Extensions.Logging.Abstractions;
using Protocol;
using Server;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 第 37 轮服务端 <c>action.enqueue</c> 隐藏节点有效神识准入、同目标抵站 <c>world.travel</c> 保留活跃战斗实体、
/// <c>item.use</c>（感悟/筑基丹）前置队列结算与 <c>trait.awaken</c> 脏钱包重载回归单测。
/// </summary>
public sealed class Round37ServerFixesTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>action.enqueue</c> 入队 <c>world.travel</c> 前往隐藏节点（<c>node.xuanyuan-ruins</c>，门槛 <c>&gt; 30</c>）时：
    /// 有效神识不足拒绝 <c>CONSCIOUSNESS_TOO_LOW</c>，含根基加成达标后放行；虚拟宗门驻地与未知节点分别以 <c>INVALID_TARGET</c> / <c>NODE_NOT_FOUND</c> 拦截。
    /// </summary>
    [Fact]
    public async Task ActionEnqueue_WorldTravel_EnforcesHiddenNodeEffectiveConsciousnessAndTargetValidity()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        const string hiddenNodeId = "node.xuanyuan-ruins";
        var expFor28 = RootAttributeCurve.ExpForLevel(28, catalog.RealmProgression);

        // 1) 裸神识 28、根基 0（有效神识 28 <= 30）=> CONSCIOUSNESS_TOO_LOW
        {
            var playerId = Guid.NewGuid();
            var clock = new TestSimulationClock(Epoch);
            var repo = new InMemoryStateRepo(playerId, catalog, agg =>
            {
                agg.World.NodeId = "node.astral-rift";
                agg.SkipTutorial();
                agg.Loadout.CoreAttributes = agg.Loadout.CoreAttributes with { ConsciousnessExp = expFor28 };
            });
            await using var adapter = new EcsPlayerRuntimeAdapter(
                new EcsGameRuntime(catalog, Epoch), repo, new MutableAssetRepo(playerId), new RecordingEconomy(),
                catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: clock);
            await adapter.LoadAsync(playerId);

            var lowId = Guid.NewGuid();
            var lowReq = new ActionIntentRequest(lowId.ToString("D"), "world.travel", 1, TargetNodeId: $" {hiddenNodeId} ");
            var lowRes = await adapter.ExecuteAsync(playerId, "action.enqueue",
                JsonSerializer.SerializeToElement(lowReq, ProtocolJson.Options), 0, lowId);
            Assert.False(lowRes.Success);
            Assert.Equal("CONSCIOUSNESS_TOO_LOW", lowRes.Code);

            var residenceId = Guid.NewGuid();
            var residenceReq = new ActionIntentRequest(residenceId.ToString("D"), "world.travel", 1,
                TargetNodeId: $"node.zongmen.{Guid.NewGuid():N}");
            var residenceRes = await adapter.ExecuteAsync(playerId, "action.enqueue",
                JsonSerializer.SerializeToElement(residenceReq, ProtocolJson.Options), 0, residenceId);
            Assert.False(residenceRes.Success);
            Assert.Equal("INVALID_TARGET", residenceRes.Code);

            var missingId = Guid.NewGuid();
            var missingReq = new ActionIntentRequest(missingId.ToString("D"), "world.travel", 1, TargetNodeId: "node.non-existent");
            var missingRes = await adapter.ExecuteAsync(playerId, "action.enqueue",
                JsonSerializer.SerializeToElement(missingReq, ProtocolJson.Options), 0, missingId);
            Assert.False(missingRes.Success);
            Assert.Equal("NODE_NOT_FOUND", missingRes.Code);
        }

        // 2) 裸神识 28、根基 10（有效神识 28 + 3 = 31 > 30）=> 放行且 TargetNodeId 去首尾空白
        {
            var playerId = Guid.NewGuid();
            var clock = new TestSimulationClock(Epoch);
            var repo = new InMemoryStateRepo(playerId, catalog, agg =>
            {
                agg.World.NodeId = "node.astral-rift";
                agg.SkipTutorial();
                agg.Loadout.CoreAttributes = agg.Loadout.CoreAttributes with { ConsciousnessExp = expFor28 };
                agg.Progression.Genji.Apply(10, unlocked: true);
            });
            await using var adapter = new EcsPlayerRuntimeAdapter(
                new EcsGameRuntime(catalog, Epoch), repo, new MutableAssetRepo(playerId), new RecordingEconomy(),
                catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: clock);
            await adapter.LoadAsync(playerId);

            var okId = Guid.NewGuid();
            var okReq = new ActionIntentRequest(okId.ToString("D"), "world.travel", 1, TargetNodeId: $"  {hiddenNodeId}  ");
            var okRes = await adapter.ExecuteAsync(playerId, "action.enqueue",
                JsonSerializer.SerializeToElement(okReq, ProtocolJson.Options), 0, okId);
            Assert.True(okRes.Success, $"{okRes.Code}: {okRes.Message}");
            Assert.Equal(hiddenNodeId, okRes.Snapshot.State.Actions[^1].Intent.TargetNodeId);
        }
    }

    /// <summary>
    /// 玩家在未后台结算窗口内刚走完赶路并在目标节点开启活跃战斗实体后，若再次发送同目标的 <c>world.travel</c>，
    /// 推进后立即刷新 <c>currentAfterExit</c> 判定 <c>alreadyAtTargetNode == true</c>，绝不传 <c>destroyEncounters: true</c> 误毁活跃战斗实体。
    /// </summary>
    [Fact]
    public async Task WorldTravel_SameDestinationAfterUnsettledArrivalAndCombatStart_PreservesLiveEncounterEntity()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        const string startNode = "node.yunxi-village";
        const string targetNode = "node.shuyu-brook";
        var travelPlan = catalog.WorldGraph.Plan(startNode, targetNode);

        var playerId = Guid.NewGuid();
        var clock = new TestSimulationClock(Epoch);
        var repo = new InMemoryStateRepo(playerId, catalog, agg =>
        {
            agg.World.NodeId = startNode;
            agg.SkipTutorial();
            agg.Progression.RealmLevel = 1;
            agg.Loadout.CoreAttributes = agg.Loadout.CoreAttributes with { StaminaExp = 50_000 };
            PlayerAttributeResolver.Apply(agg, catalog);
            agg.Resources.Hitpoints = agg.Resources.MaxHitpoints;
            agg.Resources.Manapoints = agg.Resources.MaxManapoints;
            agg.Enqueue(new ActionIntent(new ActionId("world.travel"), 1, TargetNodeId: targetNode), Epoch, catalog.Actions);
            agg.Enqueue(new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1), Epoch, catalog.Actions);
        });
        var ecsRuntime = new EcsGameRuntime(catalog, Epoch);
        await using var adapter = new EcsPlayerRuntimeAdapter(
            ecsRuntime, repo, new MutableAssetRepo(playerId), new RecordingEconomy(),
            catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: clock);
        await adapter.LoadAsync(playerId);

        // 先通过常规追加一条队尾打坐推进 1 秒，使已提交快照停留在边上（EdgeId != null）；随后跨过剩余路程 + 讨伐搜寻进入交战相位
        clock.Advance(TimeSpan.FromSeconds(1.0));
        var warmReqId = Guid.NewGuid();
        var warmReq = new ActionIntentRequest(warmReqId.ToString("D"), "cultivation.draw-qi", RepeatCount: 1, Priority: false);
        var warmRes = await adapter.ExecuteAsync(playerId, "action.enqueue",
            JsonSerializer.SerializeToElement(warmReq, ProtocolJson.Options), 0, warmReqId);
        Assert.True(warmRes.Success);
        Assert.NotNull(warmRes.Snapshot.State.World.EdgeId);

        var remainingTravel = travelPlan.TotalTravelSeconds - 1.0;
        var initialSearchSeconds = catalog.CombatEncounters["encounter.shuyu-brook"].SearchSeconds;
        clock.Advance(TimeSpan.FromSeconds(remainingTravel + initialSearchSeconds + 0.25));
        var reqId = Guid.NewGuid();
        var payload = JsonSerializer.SerializeToElement(new { targetNodeId = targetNode });
        var res = await adapter.ExecuteAsync(playerId, "world.travel", payload, 0, reqId);

        Assert.True(res.Success, $"{res.Code}: {res.Message}");
        Assert.Equal(targetNode, res.Snapshot.State.World.NodeId);
        Assert.Null(res.Snapshot.State.World.EdgeId);
        var headAction = res.Snapshot.State.Actions[0];
        Assert.Equal(CombatExpeditionPhase.Combat, headAction.Expedition!.Phase);

        // 核验底层 ECS 玩家实体的活跃战斗遭遇引用未被 DestroyPlayerEncounters 清空
        var getShard = typeof(EcsGameRuntime).GetMethod("GetShard", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var shard = getShard.Invoke(ecsRuntime, [playerId])!;
        var getPlayer = shard.GetType().GetMethod("GetPlayer", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var fiber = ecsRuntime.GetFiber(playerId);
        CombatEncounterState? liveEncounter = null;
        long liveEncounterEntityId = 0;
        await fiber.PostAsync(_ =>
        {
            var entity = (YuoCore.Ecs.YuoEntity)getPlayer.Invoke(shard, [playerId])!;
            var combatComp = entity.GetComponent<PlayerCombatComponent>()!;
            liveEncounter = combatComp.Encounter;
            liveEncounterEntityId = combatComp.EncounterEntityId;
        });
        await fiber.DrainMailboxAsync();
        Assert.NotNull(liveEncounter);
        Assert.NotEqual(0L, liveEncounterEntityId);
    }

    /// <summary>
    /// <c>item.use</c> 使用 <c>item.ganwu</c> 与 <c>item.zhuji-pill</c> 前均先结算运行中队列：
    /// 1) 杜绝已流逝打坐时间段回溯吃新注入底蕴的 <c>3×</c> 放大套利；
    /// 2) 刚由采集/制造队列产出的感悟在未跑后台节拍时也可立即使用，不报假性余额不足。
    /// </summary>
    [Fact]
    public async Task ItemUse_GanwuAndZhujiPill_SettlesRunningMeditationAndFreshlyProducedGanwuBeforeUse()
    {
        var catalog = GameDataCatalog.LoadEmbedded();

        // 1) 打坐 20 秒（初始 0 底蕴 => 1x 速率）后使用 500 感悟：已流逝 20 秒不得回溯消耗新注入的 500 底蕴
        {
            var playerId = Guid.NewGuid();
            var clock = new TestSimulationClock(Epoch);
            var assets = new MutableAssetRepo(playerId);
            assets.Set(TechniqueCatalog.GanwuItemId, 500d);
            assets.Set(GenjiRules.ZhujiPillItemId, 1d);
            var repo = new InMemoryStateRepo(playerId, catalog, agg =>
            {
                agg.World.NodeId = "node.yunxi-village";
                agg.SkipTutorial();
                agg.Progression.RealmLevel = 20;
                agg.Enqueue(new ActionIntent(new ActionId("cultivation.draw-qi"), 100), Epoch, catalog.Actions);
            });
            var economy = new RecordingEconomy(assets);
            await using var adapter = new EcsPlayerRuntimeAdapter(
                new EcsGameRuntime(catalog, Epoch), repo, assets, economy,
                catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: clock);
            await adapter.LoadAsync(playerId);

            clock.Advance(TimeSpan.FromSeconds(20));
            var ganwuReqId = Guid.NewGuid();
            var ganwuRes = await adapter.ExecuteAsync(playerId, "item.use",
                JsonSerializer.SerializeToElement(new { itemId = TechniqueCatalog.GanwuItemId, quantity = 500 }), 0, ganwuReqId);
            Assert.True(ganwuRes.Success, $"{ganwuRes.Code}: {ganwuRes.Message}");
            Assert.Equal(500d, ganwuRes.Snapshot.State.Progression.Foundation, 9);
            Assert.True(ganwuRes.Snapshot.State.Progression.Experience > 0d);

            // 独立验证筑基丹：初始 0 底蕴推进 20 秒打坐后服用 1 枚筑基丹，新获底蕴完整保留不被过去 20 秒回溯消耗
            var resetPlayerId = Guid.NewGuid();
            var resetClock = new TestSimulationClock(Epoch);
            var resetAssets = new MutableAssetRepo(resetPlayerId);
            resetAssets.Set(GenjiRules.ZhujiPillItemId, 1d);
            var resetRepo = new InMemoryStateRepo(resetPlayerId, catalog, agg =>
            {
                agg.World.NodeId = "node.yunxi-village";
                agg.SkipTutorial();
                agg.Progression.RealmLevel = 30;
                agg.Enqueue(new ActionIntent(new ActionId("cultivation.draw-qi"), 100), Epoch, catalog.Actions);
            });
            await using var pillAdapter = new EcsPlayerRuntimeAdapter(
                new EcsGameRuntime(catalog, Epoch), resetRepo, resetAssets, new RecordingEconomy(resetAssets),
                catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: resetClock);
            await pillAdapter.LoadAsync(resetPlayerId);

            resetClock.Advance(TimeSpan.FromSeconds(20));
            var pillReqId = Guid.NewGuid();
            var pillRes = await pillAdapter.ExecuteAsync(resetPlayerId, "item.use",
                JsonSerializer.SerializeToElement(new { itemId = GenjiRules.ZhujiPillItemId, quantity = 1 }), 0, pillReqId);
            Assert.True(pillRes.Success, $"{pillRes.Code}: {pillRes.Message}");
            Assert.Equal(GenjiRules.ZhujiPillFoundationGrant, pillRes.Snapshot.State.Progression.Foundation, 9);
        }

        // 2) 初始 0 感悟，运行采集行动跨过整轮产出伴生感悟后立即 item.use 消耗感悟 => 前置结算入账后成功转化
        {
            var gatherAction = catalog.Actions.All.First(a =>
                a.ExecutionKind == ActionExecutionKind.Timed
                && a.Technique == TechniqueCatalog.Gathering
                && a.Inputs.Count == 0
                && (a.AllowedNodeIds is null || a.AllowedNodeIds.Count == 0 || a.AllowedNodeIds.Contains("node.herb-valley")));
            var playerId = Guid.NewGuid();
            var clock = new TestSimulationClock(Epoch);
            var assets = new MutableAssetRepo(playerId);
            var repo = new InMemoryStateRepo(playerId, catalog, agg =>
            {
                agg.World.NodeId = "node.herb-valley";
                agg.SkipTutorial();
                agg.Progression.RealmLevel = 30;
                agg.Enqueue(new ActionIntent(gatherAction.Id, 5), Epoch, catalog.Actions);
            });
            await using var adapter = new EcsPlayerRuntimeAdapter(
                new EcsGameRuntime(catalog, Epoch), repo, assets, new RecordingEconomy(assets),
                catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: clock);
            await adapter.LoadAsync(playerId);

            clock.Advance(TimeSpan.FromSeconds(gatherAction.DurationSeconds + 2.0));
            var useReqId = Guid.NewGuid();
            var useRes = await adapter.ExecuteAsync(playerId, "item.use",
                JsonSerializer.SerializeToElement(new { itemId = TechniqueCatalog.GanwuItemId, quantity = 1 }), 0, useReqId);
            Assert.True(useRes.Success, $"{useRes.Code}: {useRes.Message}");
        }
    }

    /// <summary>
    /// <c>trait.awaken</c> 入口先结算运行中队列并重载脏钱包（<c>_walletReloadRequired</c>），
    /// 消除外部发放觉醒石或瞬态余额异常后的假性余额不足死锁。
    /// </summary>
    [Fact]
    public async Task TraitAwaken_SettlesRunningQueueAndReloadsDirtyWalletBeforeCheckingBalance()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var playerId = Guid.NewGuid();
        var clock = new TestSimulationClock(Epoch);
        var assets = new MutableAssetRepo(playerId);
        var economy = new RecordingEconomy(assets) { FailNextWithInsufficientBalance = true };
        // 初始给内存加载 1 颗以进入首次 Commit 触发 EconomyInsufficientBalanceException 置位 _walletReloadRequired，随后外部补入 3 颗
        assets.Set(StorageBagOpenRules.AwakeningStoneItemId.Value, 1d);
        var repo = new InMemoryStateRepo(playerId, catalog, agg =>
        {
            agg.World.NodeId = "node.yunxi-village";
            agg.SkipTutorial();
            agg.Progression.RealmLevel = 20;
            agg.Enqueue(new ActionIntent(new ActionId("cultivation.draw-qi"), 50), Epoch, catalog.Actions);
        });
        await using var adapter = new EcsPlayerRuntimeAdapter(
            new EcsGameRuntime(catalog, Epoch), repo, assets, economy,
            catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: clock);
        await adapter.LoadAsync(playerId);

        // 首次调用因库侧余额不足失败并置位 _walletReloadRequired；同时把内存旧余额在库侧改为 0 再外部发放到 3 颗（请求觉醒 2 颗验证确系重载了新余额 3 颗而非旧 1 颗）
        var firstId = Guid.NewGuid();
        var firstPayload = JsonSerializer.SerializeToElement(new
        {
            requestId = firstId.ToString("D"),
            quantity = 1,
            catalogRevision = TraitAwakeningCatalog.Value.Revision,
            mainTagIds = Array.Empty<string>()
        });
        var firstRes = await adapter.ExecuteAsync(playerId, TraitAwakeningCatalog.Command, firstPayload, 0, firstId);
        Assert.False(firstRes.Success);

        assets.Set(StorageBagOpenRules.AwakeningStoneItemId.Value, 3d);
        clock.Advance(TimeSpan.FromSeconds(10));

        var secondId = Guid.NewGuid();
        var secondPayload = JsonSerializer.SerializeToElement(new
        {
            requestId = secondId.ToString("D"),
            quantity = 2,
            catalogRevision = TraitAwakeningCatalog.Value.Revision,
            mainTagIds = Array.Empty<string>()
        });
        var secondRes = await adapter.ExecuteAsync(playerId, TraitAwakeningCatalog.Command, secondPayload, 0, secondId);
        Assert.True(secondRes.Success, $"{secondRes.Code}: {secondRes.Message}");
        Assert.Equal(Epoch.AddSeconds(10), secondRes.Snapshot.LastSimulatedAt);
        Assert.True(secondRes.Snapshot.State.Progression.Experience > 0d);
    }

    [Fact]
    public async Task TraitAwakenChoice_UsesOneSelectedTraitForEveryStoneInBatch()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var playerId = Guid.NewGuid();
        var clock = new TestSimulationClock(Epoch);
        var assets = new MutableAssetRepo(playerId);
        assets.Set(StorageBagOpenRules.ChoiceAwakeningStoneItemId.Value, 3d);
        var traitId = Domain.Combat.CombatTraitRules.ThreatOnTakenTraitId;
        var repo = new InMemoryStateRepo(playerId, catalog, agg =>
        {
            agg.World.NodeId = "node.yunxi-village";
            agg.SkipTutorial();
            agg.Progression.RealmLevel = 20;
        });
        await using var adapter = new EcsPlayerRuntimeAdapter(
            new EcsGameRuntime(catalog, Epoch), repo, assets, new RecordingEconomy(assets),
            catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: clock);
        await adapter.LoadAsync(playerId);

        var requestId = Guid.NewGuid();
        var result = await adapter.ExecuteAsync(playerId, TraitAwakeningCatalog.ChoiceCommand,
            JsonSerializer.SerializeToElement(new
            {
                requestId = requestId.ToString("D"),
                quantity = 3,
                catalogRevision = TraitAwakeningCatalog.Value.Revision,
                traitId,
            }), 0, requestId);

        Assert.True(result.Success, $"{result.Code}: {result.Message}");
        Assert.NotNull(result.Snapshot.State.Progression.UnlockedTraits);
        var progress = Assert.Single(result.Snapshot.State.Progression.UnlockedTraits, item => item.Id == traitId);
        Assert.Equal(2, progress.Level);
        Assert.Equal(1, progress.Exp);
        Assert.DoesNotContain(result.Snapshot.Assets, item => item.AssetId == StorageBagOpenRules.ChoiceAwakeningStoneItemId.Value && item.Quantity > 0);
    }

    private sealed class InMemoryStateRepo : IPlayerStateRepository
    {
        private PlayerStateBundle _bundle;
        private readonly Guid _accountId = Guid.NewGuid();
        private readonly string _displayName = "第37轮网关测试";

        public InMemoryStateRepo(Guid playerId, GameDataCatalog catalog, Action<PlayerAggregate> configure)
        {
            var agg = PlayerAggregate.Create(new PlayerId(playerId), new AccountId(_accountId), _displayName, Epoch, catalog.Fingerprint);
            configure(agg);
            _bundle = BuildBundle(playerId, _accountId, _displayName, agg.ExportState());
        }

        private static PlayerStateBundle BuildBundle(Guid playerId, Guid accountId, string displayName, PlayerAggregateState state)
        {
            var writes = SectionCodec.EncodeAggregateFull(state, state.LastSimulatedAt);
            var sections = writes.ToDictionary(
                w => w.SectionKind,
                w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                    w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
                StringComparer.Ordinal);
            var head = new PlayerStateHead(playerId, state.StateVersion, SectionCodec.CurrentSchemaVersion,
                state.LastSimulatedAt, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), state.LastSimulatedAt);
            return new PlayerStateBundle(new PlayerIdentity(playerId, accountId, displayName, Epoch), head, sections, []);
        }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<PlayerStateBundle?>(_bundle);

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) =>
            EnqueueSectionsAsync(sections, [], cancellationToken);

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts,
            CancellationToken cancellationToken = default)
        {
            var updated = new Dictionary<string, StoredSection>(_bundle.Sections, StringComparer.Ordinal);
            var maxVersion = _bundle.Head.StateVersion;
            var updatedAt = _bundle.Head.LastSimulatedAt;
            foreach (var w in sections)
            {
                updated[w.SectionKind] = new StoredSection(
                    w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                    w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt);
                if (w.StateVersion > maxVersion) maxVersion = w.StateVersion;
                if (w.UpdatedAt > updatedAt) updatedAt = w.UpdatedAt;
            }
            var head = _bundle.Head with
            {
                StateVersion = maxVersion,
                LastSimulatedAt = updatedAt,
                Checksum = SectionCodec.ComputeHeadChecksum(updated.Values),
                UpdatedAt = updatedAt
            };
            _bundle = _bundle with { Head = head, Sections = updated };
            return ValueTask.CompletedTask;
        }

        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    private sealed class MutableAssetRepo(Guid playerId) : IAssetBalanceRepository
    {
        private readonly Dictionary<(string AssetId, string Variant), (double Qty, long Ver)> _balances = new();

        public void Set(string assetId, double quantity, string variant = "")
        {
            var cur = _balances.GetValueOrDefault((assetId, variant));
            _balances[(assetId, variant)] = (quantity, cur.Ver + 1);
        }

        public void ApplyDelta(string assetId, string variant, double delta)
        {
            var cur = _balances.GetValueOrDefault((assetId, variant));
            var next = cur.Qty + delta;
            if (next < -1e-9)
                throw new EconomyInsufficientBalanceException(new Server.Clean.AssetDelta(playerId, assetId, variant, delta), cur.Qty);
            _balances[(assetId, variant)] = (Math.Max(0d, next), cur.Ver + 1);
        }

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid id, CancellationToken cancellationToken = default)
        {
            var list = _balances
                .Where(kv => kv.Value.Qty > 0d)
                .Select(kv => new AssetBalanceRecord(playerId, kv.Key.AssetId, kv.Key.Variant, kv.Value.Qty, kv.Value.Ver))
                .ToArray();
            return ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(list);
        }
    }

    private sealed class RecordingEconomy(MutableAssetRepo? backingAssets = null) : IEconomyTransactionStore
    {
        public bool FailNextWithInsufficientBalance { get; set; }

        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            if (FailNextWithInsufficientBalance)
            {
                FailNextWithInsufficientBalance = false;
                var first = request.Deltas.First();
                throw new EconomyInsufficientBalanceException(first, 0d);
            }
            if (backingAssets is not null)
            {
                foreach (var d in request.Deltas)
                    backingAssets.ApplyDelta(d.AssetId, d.Variant, d.Delta);
            }
            return ValueTask.FromResult(new EconomyTransactionResult(
                request.TransactionId, request.IdempotencyKey, true, false, Epoch, request.ResultPayload));
        }
    }
}
