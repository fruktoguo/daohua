using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.World;
using Server.Clean;
using Server.Clean.Redeem;
using Xunit;
using StoredHead = Domain.Persistence.PlayerStateHead;

namespace Server.Tests;

/// <summary>
/// 命石刻印与瞬息传送服务端命令门禁（TASK-20261207-06）：
/// 验证刻印不消耗、传送消耗 1 块与 300s 冷却、未开放槽位拦截、旅途/驻地限制、
/// 战斗中严格禁传、非战斗行动放行与 world 快照投影。
/// </summary>
public sealed class MingshiCommandTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 12, 7, 16, 0, 0, TimeSpan.Zero);
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();

    [Fact]
    public async Task InscribeIsFree_TeleportConsumesOneStoneSetsCooldownClearsTravelAndProjectsSnapshot()
    {
        var playerId = Guid.NewGuid();
        var clock = TestSimulationClock.Fixed(Epoch);
        var ledger = new InMemoryAssetStore(playerId, (MingshiRules.ItemId, 3d));

        var anchorNode = Catalog.WorldGraph.GetNode("node.yunxi-village");
        var otherNode = Catalog.WorldGraph.GetNode("node.cloud-gate");

        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate => aggregate.TravelTo(anchorNode.Id, anchorNode.X, anchorNode.Y)),
            ledger,
            ledger,
            Catalog,
            clock,
            Epoch);

        await runtime.LoadAsync(playerId);

        // 未开放槽位 1 被拒绝
        var lockedRes = await ExecuteMingshiAsync(runtime, playerId, "inscribe", slotIndex: 1);
        Assert.False(lockedRes.Success);
        Assert.Equal("SLOT_LOCKED", lockedRes.Code);

        // 在云溪村刻印槽位 0：成功且不消耗命石、不触发冷却
        var inscribeRes = await ExecuteMingshiAsync(runtime, playerId, "inscribe", slotIndex: 0);
        Assert.True(inscribeRes.Success, $"{inscribeRes.Code}: {inscribeRes.Message}");
        Assert.Equal(3d, ledger.GetBalance(MingshiRules.ItemId), 6);
        Assert.Equal(0d, inscribeRes.Snapshot.State.World.MingshiTeleportCooldownUntilUnixSeconds, 6);
        var anchor = Assert.Single(inscribeRes.Snapshot.State.World.TeleportAnchors!);
        Assert.Equal(0, anchor.SlotIndex);
        Assert.Equal(anchorNode.Id, anchor.NodeId);

        // 原地传送直接拒绝，不消耗命石
        var alreadyHere = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.False(alreadyHere.Success);
        Assert.Equal("ALREADY_AT_TARGET", alreadyHere.Code);
        Assert.Equal(3d, ledger.GetBalance(MingshiRules.ItemId), 6);

        // 发起去青云山门的赶路（进入旅途中）：旅途中禁止刻印，但允许使用命石瞬间传送回锚点并清除在途赶路
        var travelReq = Guid.NewGuid();
        var travelPayload = JsonSerializer.SerializeToElement(new { requestId = travelReq.ToString("D"), targetNodeId = otherNode.Id });
        var travelStart = await runtime.ExecuteAsync(playerId, "world.travel", travelPayload, 0, travelReq);
        Assert.True(travelStart.Success, travelStart.Message);
        clock.Advance(TimeSpan.FromSeconds(2));
        await runtime.AdvanceAllAsync(clock.UtcNow);

        var onEdgeInscribe = await ExecuteMingshiAsync(runtime, playerId, "inscribe", slotIndex: 0);
        Assert.False(onEdgeInscribe.Success);
        Assert.Equal("WRONG_LOCATION", onEdgeInscribe.Code);

        var teleportRes = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.True(teleportRes.Success, $"{teleportRes.Code}: {teleportRes.Message}");
        Assert.Equal(anchorNode.Id, teleportRes.Snapshot.State.World.NodeId);
        Assert.Null(teleportRes.Snapshot.State.World.EdgeId);
        Assert.DoesNotContain(teleportRes.Snapshot.State.Actions, a => a.Intent.ActionId.Value == "world.travel");
        Assert.Equal(2d, ledger.GetBalance(MingshiRules.ItemId), 6);
        Assert.True(teleportRes.Snapshot.State.World.MingshiTeleportCooldownUntilUnixSeconds > clock.UtcNow.ToUnixTimeSeconds());

        // 冷却期内再次传送拒绝且不扣命石
        var moveAgainReq = Guid.NewGuid();
        var moveAgain = await runtime.ExecuteAsync(playerId, "world.travel",
            JsonSerializer.SerializeToElement(new { requestId = moveAgainReq.ToString("D"), targetNodeId = otherNode.Id }), 0, moveAgainReq);
        Assert.True(moveAgain.Success, moveAgain.Message);
        clock.Advance(TimeSpan.FromSeconds(2));
        await runtime.AdvanceAllAsync(clock.UtcNow);

        var cooldownRes = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.False(cooldownRes.Success);
        Assert.Equal("COOLDOWN_ACTIVE", cooldownRes.Code);
        Assert.Equal(2d, ledger.GetBalance(MingshiRules.ItemId), 6);

        // 验证 world 快照投影完整包含多槽位结构与冷却时间
        var dto = ProtocolSnapshotMapper.ToSnapshot(teleportRes.Snapshot, Catalog.Fingerprint, Catalog);
        var worldSection = dto.Sections.Single(s => s.Section == PlayerSectionKinds.World);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(worldSection.Data, Protocol.ProtocolJson.Options));
        Assert.Equal(MingshiRules.DefaultUnlockedSlots, doc.RootElement.GetProperty("teleportAnchorSlots").GetInt32());
        var anchorsJson = doc.RootElement.GetProperty("teleportAnchors");
        Assert.Equal(1, anchorsJson.GetArrayLength());
        Assert.Equal(anchorNode.Id, anchorsJson[0].GetProperty("nodeId").GetString());
        Assert.Equal(anchorNode.Name, anchorsJson[0].GetProperty("nodeName").GetString());
        Assert.True(doc.RootElement.GetProperty("mingshiCooldownUntilUnixSeconds").GetDouble() > 0);
    }

    [Fact]
    public async Task Teleport_BlockedDuringCombatActionOrActiveDuel_AllowedDuringNonCombatAction()
    {
        var playerId = Guid.NewGuid();
        var clock = TestSimulationClock.Fixed(Epoch);
        var ledger = new InMemoryAssetStore(playerId, (MingshiRules.ItemId, 3d));

        var anchorNode = Catalog.WorldGraph.GetNode("node.yunxi-village");
        var combatNode = Catalog.WorldGraph.GetNode("node.cloud-gate");
        var combatAction = Catalog.Actions.All.First(a => a.Kind == ActionKind.Combat || a.ExecutionKind == ActionExecutionKind.CombatEncounter);

        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate =>
            {
                aggregate.SetTeleportAnchor(0, anchorNode.Id, Epoch);
                aggregate.TravelTo(combatNode.Id, combatNode.X, combatNode.Y);
            }),
            ledger,
            ledger,
            Catalog,
            clock,
            Epoch);

        await runtime.LoadAsync(playerId);

        // 入队一个战斗行动：此时必须禁止传送，不耗命石也不进冷却
        var combatReq = Guid.NewGuid();
        var combatEnq = await runtime.ExecuteAsync(playerId, "action.enqueue",
            JsonSerializer.SerializeToElement(new { requestId = combatReq.ToString("D"), actionId = combatAction.Id.Value, repeatCount = 5 }),
            0, combatReq);
        Assert.True(combatEnq.Success, combatEnq.Message);

        var blockedByCombat = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.False(blockedByCombat.Success);
        Assert.Equal("IN_COMBAT", blockedByCombat.Code);
        Assert.Equal(3d, ledger.GetBalance(MingshiRules.ItemId), 6);
        Assert.Equal(0d, blockedByCombat.Snapshot.State.World.MingshiTeleportCooldownUntilUnixSeconds, 6);

        // 移除战斗行动，改为非战斗打坐修炼行动（即便在队伍非战斗态亦同理）：允许传送
        var removeReq = Guid.NewGuid();
        var removeId = combatEnq.Snapshot.State.Actions[0].Id;
        var removed = await runtime.ExecuteAsync(playerId, "action.remove",
            JsonSerializer.SerializeToElement(new { requestId = removeReq.ToString("D"), actionInstanceId = removeId }),
            0, removeReq);
        Assert.True(removed.Success, removed.Message);

        var cultReq = Guid.NewGuid();
        var cultEnq = await runtime.ExecuteAsync(playerId, "action.enqueue",
            JsonSerializer.SerializeToElement(new { requestId = cultReq.ToString("D"), actionId = "cultivation.draw-qi", repeatCount = -1 }),
            0, cultReq);
        Assert.True(cultEnq.Success, cultEnq.Message);

        var allowed = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.True(allowed.Success, $"{allowed.Code}: {allowed.Message}");
        Assert.Equal(anchorNode.Id, allowed.Snapshot.State.World.NodeId);
        Assert.Equal(2d, ledger.GetBalance(MingshiRules.ItemId), 6);
    }

    /// <summary>
    /// 隐藏节点神识门槛按含根基加成的有效神识判定（GA-PEND-039 裁定口径）：
    /// 基础神识 100 + 根基 30 点（+30%）→ 有效 130 &gt; 120 放行焚雷麟墟传送；
    /// 同基础神识而无根基加成时 100 ≤ 120 拒绝且不扣命石。
    /// </summary>
    [Fact]
    public async Task Teleport_HiddenNodeGateUsesEffectiveConsciousnessWithGenjiBonus()
    {
        var hiddenNode = Catalog.WorldGraph.GetNode("node.fenlei-linxu");
        Assert.True(hiddenNode.Hidden && hiddenNode.RequiredConsciousness == 120);
        var homeNode = Catalog.WorldGraph.GetNode("node.yunxi-village");
        var consciousnessExp = Catalog.RealmProgression!.RootCumulativeExpFor(100);

        async Task<(PlayerCommandResult Result, InMemoryAssetStore Ledger)> TeleportWithGenjiAsync(int genjiPoints)
        {
            var playerId = Guid.NewGuid();
            var clock = TestSimulationClock.Fixed(Epoch);
            var ledger = new InMemoryAssetStore(playerId, (MingshiRules.ItemId, 1d));
            await using var runtime = EcsRuntimeFactory.Create(
                new FakeRepository(playerId, aggregate =>
                {
                    aggregate.SkipTutorial();
                    aggregate.Progression.Genji.Apply(genjiPoints, unlocked: true);
                    aggregate.Loadout.CoreAttributes = aggregate.Loadout.CoreAttributes with
                    {
                        ConsciousnessExp = consciousnessExp
                    };
                    aggregate.SetTeleportAnchor(0, hiddenNode.Id, Epoch);
                    aggregate.TravelTo(homeNode.Id, homeNode.X, homeNode.Y);
                }),
                ledger,
                ledger,
                Catalog,
                clock,
                Epoch);
            await runtime.LoadAsync(playerId);
            var result = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
            return (result, ledger);
        }

        // 根基 30 点：有效神识 100 + ⌈100×30%⌉ = 130 > 120，放行并消耗 1 命石
        var (withBonus, ledgerWithBonus) = await TeleportWithGenjiAsync(30);
        Assert.True(withBonus.Success, $"{withBonus.Code}: {withBonus.Message}");
        Assert.Equal(hiddenNode.Id, withBonus.Snapshot.State.World.NodeId);
        Assert.Equal(0d, ledgerWithBonus.GetBalance(MingshiRules.ItemId), 6);

        // 无根基加成：有效神识 = 基础 100 ≤ 120，拒绝且不扣命石
        var (noBonus, ledgerNoBonus) = await TeleportWithGenjiAsync(0);
        Assert.False(noBonus.Success);
        Assert.Equal("CONSCIOUSNESS_TOO_LOW", noBonus.Code);
        Assert.Equal(1d, ledgerNoBonus.GetBalance(MingshiRules.ItemId), 6);
    }

    [Fact]
    public async Task MingshiUse_RefreshesDirtyWallet_RollsBackUncommittedSimOnFailure_AndCommitsPreSimBeforeTeleport()
    {
        var playerId = Guid.NewGuid();
        var clock = TestSimulationClock.Fixed(Epoch);
        // 初始命石为 0：装载后模拟坊市成交外部入账 2 块命石并标记钱包待重读
        var ledger = new InMemoryAssetStore(playerId);
        var anchorNode = Catalog.WorldGraph.GetNode("node.yunxi-village");
        var gatherNode = Catalog.WorldGraph.GetNode("node.herb-valley");
        var gatherAction = Catalog.Actions.All.First(a =>
            a.ExecutionKind == ActionExecutionKind.Timed
            && a.AllowedNodeIds is not null
            && a.AllowedNodeIds.Contains(gatherNode.Id));

        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate =>
            {
                aggregate.SkipTutorial();
                aggregate.SetTeleportAnchor(0, anchorNode.Id, Epoch);
                aggregate.TravelTo(gatherNode.Id, gatherNode.X, gatherNode.Y);
            }),
            ledger,
            ledger,
            Catalog,
            clock,
            Epoch);

        await runtime.LoadAsync(playerId);

        // 0 块命石时无副作用预检直接拒绝
        var zeroStone = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.False(zeroStone.Success);
        Assert.Equal("INSUFFICIENT_RESOURCE", zeroStone.Code);

        // 外部账本入账 2 块命石并通知钱包失效
        ledger.CreditExternal(MingshiRules.ItemId, 2d);
        runtime.NotifyMarketWalletCredited(playerId);

        // 在百草谷入队采集行动，推进时钟但不提前 AdvanceAllAsync，制造命令内前置模拟产出
        var enqReq = Guid.NewGuid();
        var enqRes = await runtime.ExecuteAsync(playerId, "action.enqueue",
            JsonSerializer.SerializeToElement(new { requestId = enqReq.ToString("D"), actionId = gatherAction.Id.Value, repeatCount = -1 }),
            0, enqReq);
        Assert.True(enqRes.Success, enqRes.Message);
        var enqHead = Assert.Single(enqRes.Snapshot.State.Actions);
        Assert.Equal(-1d, enqHead.RemainingRepeats);

        var simStepSeconds = Math.Max(6d, gatherAction.DurationSeconds + 1d);
        clock.Advance(TimeSpan.FromSeconds(simStepSeconds));

        // 1) 故意调用未刻印的空槽（先临时清空锚点或先把角色设在已冷却状态）：
        //    这里测试刻印含 \0 备注（旅途中失败回滚）与冷却失败回滚：
        //    先让一次失败的空锚点/原地传送验证前置模拟未提交产出被完整回滚！
        //    为此另建一名在云溪村挂机打坐的玩家执行 ALREADY_AT_TARGET 失败早退：
        {
            var pRollback = Guid.NewGuid();
            var rollbackClock = TestSimulationClock.Fixed(Epoch);
            var rollbackLedger = new InMemoryAssetStore(pRollback, (MingshiRules.ItemId, 1d));
            await using var rollbackRuntime = EcsRuntimeFactory.Create(
                new FakeRepository(pRollback, agg =>
                {
                    agg.SetTeleportAnchor(0, anchorNode.Id, Epoch);
                    agg.TravelTo(anchorNode.Id, anchorNode.X, anchorNode.Y);
                }),
                rollbackLedger,
                rollbackLedger,
                Catalog,
                rollbackClock,
                Epoch);
            await rollbackRuntime.LoadAsync(pRollback);
            var cultReq = Guid.NewGuid();
            var cultEnq = await rollbackRuntime.ExecuteAsync(pRollback, "action.enqueue",
                JsonSerializer.SerializeToElement(new { requestId = cultReq.ToString("D"), actionId = "cultivation.draw-qi", repeatCount = -1 }),
                0, cultReq);
            Assert.True(cultEnq.Success);
            var expBefore = cultEnq.Snapshot.State.Progression.Experience;

            // 推进 15 秒触发前置模拟产出修为，随后命中 ALREADY_AT_TARGET 失败早退
            rollbackClock.Advance(TimeSpan.FromSeconds(15));
            var failedTeleport = await ExecuteMingshiAsync(rollbackRuntime, pRollback, "teleport", slotIndex: 0);
            Assert.False(failedTeleport.Success);
            Assert.Equal("ALREADY_AT_TARGET", failedTeleport.Code);
            // 回滚后快照时间与修为必须保持命令执行前的已提交基线，不得泄露未落盘模拟状态
            var loadedAfterFail = rollbackRuntime.TryGetLoaded(pRollback)!;
            Assert.Equal(Epoch, loadedAfterFail.LastSimulatedAt);
            Assert.Equal(expBefore, loadedAfterFail.State.Progression.Experience, 6);
            Assert.Equal(1d, rollbackLedger.GetBalance(MingshiRules.ItemId), 6);
        }

        // 2) 回到脏钱包 + 前置模拟采集产出的合法传送：
        //    必须自动重读到 2 块命石、先落盘前置采集产出，再单事务扣减 1 块命石并传送回云溪村
        var teleportOk = await ExecuteMingshiAsync(runtime, playerId, "teleport", slotIndex: 0);
        Assert.True(teleportOk.Success, $"{teleportOk.Code}: {teleportOk.Message}");
        Assert.Equal(anchorNode.Id, teleportOk.Snapshot.State.World.NodeId);
        Assert.Equal(1d, ledger.GetBalance(MingshiRules.ItemId), 6);
        Assert.True(teleportOk.Snapshot.State.Actions[0].CompletedRepeats >= 1, "前置模拟完成的采集轮次应在传送前正常落盘保留");

        // 3) 在云溪村携带含 \0 与控制字符的 label 重新刻印：清洗干净且不耗命石
        var inscribeLabelReq = Guid.NewGuid();
        var inscribeLabelRes = await runtime.ExecuteAsync(playerId, "item.use",
            JsonSerializer.SerializeToElement(new
            {
                requestId = inscribeLabelReq.ToString("D"),
                itemId = MingshiRules.ItemId,
                mode = "inscribe",
                slotIndex = 0,
                label = "云溪\0本阵\u0007"
            }), 0, inscribeLabelReq);
        Assert.True(inscribeLabelRes.Success, inscribeLabelRes.Message);
        Assert.Equal("云溪本阵", Assert.Single(inscribeLabelRes.Snapshot.State.World.TeleportAnchors!).Label);
        Assert.Equal(1d, ledger.GetBalance(MingshiRules.ItemId), 6);
    }

    [Fact]
    public async Task DirtyWalletReloadsBeforeEarlyItemUseAndPillCommands_MingshiRejectsInvalidQuantity_AndOpsContractsHold()
    {
        var playerId = Guid.NewGuid();
        var clock = TestSimulationClock.Fixed(Epoch);
        var anchorNode = Catalog.WorldGraph.GetNode("node.yunxi-village");
        var otherNode = Catalog.WorldGraph.GetNode("node.cloud-gate");
        var ledger = new InMemoryAssetStore(playerId, (MingshiRules.ItemId, 2d));

        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate =>
            {
                aggregate.SkipTutorial();
                aggregate.Progression.RealmLevel = 31;
                aggregate.Progression.Foundation = 1_000_000_000d;
                aggregate.Progression.Experience = 1_000_000_000d;
                aggregate.Progression.HeavenGate.Apply(
                    new LinggenValues(40, 40, 40, 40, 40),
                    new LinggenValues(40, 40, 40, 40, 40),
                    entered: true,
                    rerollCount: 0);
                aggregate.Progression.Genji.Apply(0, unlocked: true);
                aggregate.SetTeleportAnchor(0, anchorNode.Id, Epoch);
                aggregate.TravelTo(otherNode.Id, otherNode.X, otherNode.Y);
            }),
            ledger,
            ledger,
            Catalog,
            clock,
            Epoch);
        await runtime.LoadAsync(playerId);

        // 1) 命石 item.use 传入 quantity != 1 必须返回 INVALID_QUANTITY 且不扣命石
        var badQtyReq = Guid.NewGuid();
        var badQtyRes = await runtime.ExecuteAsync(playerId, "item.use",
            JsonSerializer.SerializeToElement(new
            {
                requestId = badQtyReq.ToString("D"),
                itemId = MingshiRules.ItemId,
                quantity = 2,
                mode = "teleport",
                slotIndex = 0
            }), 0, badQtyReq);
        Assert.False(badQtyRes.Success);
        Assert.Equal("INVALID_QUANTITY", badQtyRes.Code);
        Assert.Equal(2d, ledger.GetBalance(MingshiRules.ItemId), 6);

        // 2) 脏钱包下使用筑基丹（item.use 早期分支）：必须前置重读外部入账的筑基丹并成功增加底蕴
        ledger.CreditExternal(GenjiRules.ZhujiPillItemId, 1d);
        runtime.NotifyMarketWalletCredited(playerId);
        var zhujiUseReq = Guid.NewGuid();
        var zhujiUseRes = await runtime.ExecuteAsync(playerId, "item.use",
            JsonSerializer.SerializeToElement(new
            {
                requestId = zhujiUseReq.ToString("D"),
                itemId = GenjiRules.ZhujiPillItemId,
                quantity = 1
            }), 0, zhujiUseReq);
        Assert.True(zhujiUseRes.Success, $"{zhujiUseRes.Code}: {zhujiUseRes.Message}");
        Assert.Equal(0d, ledger.GetBalance(GenjiRules.ZhujiPillItemId), 6);

        // 3) 脏钱包下逆天改命消耗逆命丹（progression.heaven_gate reroll + usePill=true）
        ledger.CreditExternal(HeavenGateRules.ReverseFatePillItemId, 1d);
        runtime.NotifyMarketWalletCredited(playerId);
        var rerollReq = Guid.NewGuid();
        var rerollRes = await runtime.ExecuteAsync(playerId, "progression.heaven_gate",
            JsonSerializer.SerializeToElement(new
            {
                requestId = rerollReq.ToString("D"),
                action = "reroll",
                usePill = true
            }), 0, rerollReq);
        Assert.True(rerollRes.Success, $"{rerollRes.Code}: {rerollRes.Message}");
        Assert.Equal(0d, ledger.GetBalance(HeavenGateRules.ReverseFatePillItemId), 6);

        // 4) 脏钱包下凝练根基消耗筑基丹（progression.genji + usePill=true）
        ledger.CreditExternal(GenjiRules.ZhujiPillItemId, 1d);
        runtime.NotifyMarketWalletCredited(playerId);
        var genjiReq = Guid.NewGuid();
        var genjiRes = await runtime.ExecuteAsync(playerId, "progression.genji",
            JsonSerializer.SerializeToElement(new
            {
                requestId = genjiReq.ToString("D"),
                count = 1,
                usePill = true
            }), 0, genjiReq);
        Assert.True(genjiRes.Success, $"{genjiRes.Code}: {genjiRes.Message}");
        Assert.Equal(0d, ledger.GetBalance(GenjiRules.ZhujiPillItemId), 6);

        // 5) 公开 Bug 单帖评论窗口上限、PersistenceWorker 角色隔离与发布脚本关键防线静态契约
        Assert.Equal(50, Server.Clean.Social.PostgresGuideRepository.MaxPublicBugCommentsPerPost);
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Game.slnx"))) dir = dir.Parent;
        Assert.NotNull(dir);
        var root = dir!.FullName;

        var forumRepoSrc = await File.ReadAllTextAsync(Path.Combine(root, "src/Server/Clean/Social/PostgresGuideRepository.Forum.cs"));
        Assert.Contains("ROW_NUMBER() OVER (PARTITION BY c.post_id ORDER BY c.created_at DESC, c.comment_id DESC)", forumRepoSrc);

        var programSrc = await File.ReadAllTextAsync(Path.Combine(root, "src/Server/Program.cs"));
        var apiRoleIdx = programSrc.IndexOf("if (processRole == ServerProcessRole.Api)\n{\n    builder.Services.AddHostedService<CommandReceiptCleanupWorker>();", StringComparison.Ordinal);
        if (apiRoleIdx < 0)
            apiRoleIdx = programSrc.IndexOf("if (processRole == ServerProcessRole.Api)\r\n{\r\n    builder.Services.AddHostedService<CommandReceiptCleanupWorker>();", StringComparison.Ordinal);
        Assert.True(apiRoleIdx > 0, "CommandReceiptCleanupWorker 与 PostgresRetentionWorker 必须隔离在 ServerProcessRole.Api 分支内");

        var releaseProdSrc = await File.ReadAllTextAsync(Path.Combine(root, "scripts/release-prod.sh"));
        Assert.Contains("\\\"version\\\":\\\"${APP_BUILD_VERSION}\\\"", releaseProdSrc);
        Assert.DoesNotContain("\\\"version\\\":\\\"${RELEASE_TAG}\\\"", releaseProdSrc);

        var deployHotSrc = await File.ReadAllTextAsync(Path.Combine(root, "scripts/deploy-web-hot.sh"));
        Assert.Contains(".web-hot.new.", deployHotSrc);
        Assert.DoesNotContain("/tmp/daohua-web-hot.new", deployHotSrc);
    }

    [Fact]
    public async Task Round25_SimulationClockRedeemSanitizerAndOpsContractsHold()
    {
        var simEpoch = Epoch.AddDays(5);
        var playerId = Guid.NewGuid();
        var clock = TestSimulationClock.Fixed(simEpoch);
        var ledger = new InMemoryAssetStore(
            playerId,
            ("currency.spirit-stone", 50_000d),
            ("item.gongde", 5_000d),
            (MonthlyCardRules.CardItemId, 1d));

        await using var runtime = EcsRuntimeFactory.Create(
            new FakeRepository(playerId, aggregate => aggregate.SkipTutorial()),
            ledger,
            ledger,
            Catalog,
            clock,
            simEpoch);
        await runtime.LoadAsync(playerId);

        var cardReqId = Guid.NewGuid();
        var cardRes = await runtime.ExecuteAsync(
            playerId,
            "item.use",
            JsonSerializer.SerializeToElement(new
            {
                requestId = cardReqId.ToString("D"),
                itemId = MonthlyCardRules.CardItemId,
                quantity = 1
            }),
            0,
            cardReqId);
        Assert.True(cardRes.Success, $"{cardRes.Code}: {cardRes.Message}");
        Assert.Equal(
            simEpoch.AddDays(MonthlyCardRules.DurationDaysPerCard).ToUnixTimeMilliseconds() / 1000d,
            cardRes.Snapshot.State.Settings.MonthlyCardExpiresAtUnixSeconds,
            3);
        var cardTx = Assert.Single(ledger.Requests, r => r.TransactionType == "monthly_card.activate");
        Assert.Equal(simEpoch, cardTx.OccurredAt);

        var shopReqId = Guid.NewGuid();
        var shopRes = await runtime.ExecuteAsync(
            playerId,
            "shop.buy",
            JsonSerializer.SerializeToElement(new
            {
                requestId = shopReqId.ToString("D"),
                offerId = "shop.awakening-stone.daily-100",
                quantity = 1
            }),
            0,
            shopReqId);
        Assert.True(shopRes.Success, $"{shopRes.Code}: {shopRes.Message}");
        var shopTx = Assert.Single(ledger.Requests, r => r.TransactionType == "shop.buy");
        Assert.Equal(simEpoch, shopTx.OccurredAt);
        Assert.Equal(ShopDailyWindow.CurrentDayIndex(simEpoch), shopTx.ShopPurchase!.DayIndex);

        var redeem = new RedeemRuntime(null!, Catalog);
        var controlOnlyEx = await Assert.ThrowsAsync<RedeemOperationException>(async () =>
            await redeem.CreateUniversalAsync(new OpsCreateUniversalRedeemRequest(
                "DAOHUA2026",
                "\0\u0007\r\n",
                [new Protocol.RedeemRewardDto("currency.spirit-stone", 100, 0)],
                MaxClaims: 10,
                ExpireDays: 7,
                NeverExpire: false)));
        Assert.Equal(RedeemOperationFailure.InvalidArgument, controlOnlyEx.Failure);

        var nullEntryEx = await Assert.ThrowsAsync<RedeemOperationException>(async () =>
            await redeem.CreateUniversalAsync(new OpsCreateUniversalRedeemRequest(
                "DAOHUA2026",
                "测试批次",
                [(Protocol.RedeemRewardDto)null!],
                MaxClaims: 10,
                ExpireDays: 7,
                NeverExpire: false)));
        Assert.Equal(RedeemOperationFailure.InvalidArgument, nullEntryEx.Failure);

        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Game.slnx"))) dir = dir.Parent;
        var root = dir!.FullName;

        var marketRepoSrc = await File.ReadAllTextAsync(Path.Combine(root, "src/Server/Clean/PostgresMarketRepository.cs"));
        Assert.Contains("AND owner_player_id <> $6", marketRepoSrc);
        Assert.Contains("MarketBailoutIdentity.PlayerId", marketRepoSrc);
        var bailoutSrc = await File.ReadAllTextAsync(Path.Combine(root, "src/Server/Clean/MarketBailoutService.cs"));
        Assert.Contains("market.bailout.reclaim:", bailoutSrc);
        var opsPanelSrc = await File.ReadAllTextAsync(Path.Combine(root, "src/Server/Clean/Ops/OpsPanel.cs"));
        Assert.Contains("UnloadTransientOfflineIfNeededAsync(targetId, wasLoaded, CancellationToken.None)", opsPanelSrc);
        var opsInsightsSrc = await File.ReadAllTextAsync(Path.Combine(root, "src/Server/Clean/Ops/OpsInsights.cs"));
        Assert.Contains("'identity', 'game', 'economy', 'market', 'social', 'platform'", opsInsightsSrc);
        var programSrc = await File.ReadAllTextAsync(Path.Combine(root, "src/Server/Program.cs"));
        Assert.Contains("StartsWithSegments(\"/internal/compute-link\")", programSrc);
        var verifyBackupSrc = await File.ReadAllTextAsync(Path.Combine(root, "deploy/verify-backup.sh"));
        Assert.Contains("${VERIFY_BASE_BACKUP:-0}", verifyBackupSrc);
        var pitrRestoreSrc = await File.ReadAllTextAsync(Path.Combine(root, "deploy/pitr-restore.sh"));
        Assert.Contains("$SCRIPT_DIR/archive-wal/wal-archive.sh", pitrRestoreSrc);
        var resetProdSrc = await File.ReadAllTextAsync(Path.Combine(root, "scripts/reset-player-game-data.sh"));
        var resetSql = await File.ReadAllTextAsync(Path.Combine(root, "tools/player-reset/queries.sh"));
        var removeReservation = resetSql.IndexOf("DELETE FROM economy.reservations", StringComparison.Ordinal);
        Assert.True(removeReservation >= 0 && removeReservation <
            resetSql.IndexOf("DELETE FROM economy.player_asset_instances", StringComparison.Ordinal));
        Assert.Contains("psql -U daohua -d daohua -v ON_ERROR_STOP=1 -f -", resetProdSrc);
        Assert.DoesNotContain("--skip-backup", resetProdSrc);
        Assert.Contains("read -r answer <&9", resetProdSrc);
        var verified = resetProdSrc.IndexOf("custom dump 校验通过: $dump", StringComparison.Ordinal);
        Assert.True(verified >= 0 && verified < resetProdSrc.IndexOf("print_player_reset_sql", StringComparison.Ordinal));
        Assert.DoesNotContain("CREATE TABLE IF NOT EXISTS identity.player_preserved_avatars", resetSql);
        Assert.DoesNotContain("DELETE FROM market.trades", resetSql);
        Assert.Contains("INSERT INTO game.player_state_sections", resetSql);
    }

    private static ValueTask<PlayerCommandResult> ExecuteMingshiAsync(
        EcsPlayerRuntimeAdapter runtime,
        Guid playerId,
        string mode,
        int slotIndex = 0)
    {
        var reqId = Guid.NewGuid();
        var payload = JsonSerializer.SerializeToElement(new
        {
            requestId = reqId.ToString("D"),
            itemId = MingshiRules.ItemId,
            mode,
            slotIndex
        });
        return runtime.ExecuteAsync(playerId, "item.use", payload, 0, reqId);
    }

    private sealed class FakeRepository : IPlayerStateRepository
    {
        private readonly PlayerStateBundle _bundle;

        public FakeRepository(Guid playerId, Action<PlayerAggregate> configure)
        {
            var aggregate = PlayerAggregate.Create(new PlayerId(playerId), AccountId.New(), "命石测试", Epoch, Catalog.Fingerprint);
            configure(aggregate);
            var state = aggregate.ExportState();
            var writes = SectionCodec.EncodeAggregateFull(state, Epoch);
            var sections = writes.ToDictionary(
                write => write.SectionKind,
                write => new StoredSection(write.PlayerId, write.SectionKind, write.StateVersion,
                    write.SchemaVersion, write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt),
                StringComparer.Ordinal);
            var head = new StoredHead(playerId, state.StateVersion, SectionCodec.CurrentSchemaVersion,
                Epoch, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), Epoch);
            _bundle = new PlayerStateBundle(new PlayerIdentity(playerId, Guid.NewGuid(), "命石测试", Epoch), head, sections, []);
        }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<PlayerStateBundle?>(_bundle);
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections,
            CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections,
            IReadOnlyCollection<CommandReceipt> receipts, CancellationToken cancellationToken = default) =>
            ValueTask.CompletedTask;
        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease,
            CancellationToken cancellationToken = default) => ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    private sealed class InMemoryAssetStore : IAssetBalanceRepository, IEconomyTransactionStore
    {
        private readonly Guid _playerId;
        private readonly Dictionary<string, double> _balances = new(StringComparer.Ordinal);
        private readonly HashSet<string> _committedKeys = new(StringComparer.Ordinal);
        public readonly List<EconomyTransactionRequest> Requests = [];

        public InMemoryAssetStore(Guid playerId, params (string AssetId, double Qty)[] initial)
        {
            _playerId = playerId;
            foreach (var (assetId, qty) in initial) _balances[assetId] = qty;
        }

        public double GetBalance(string assetId) => _balances.GetValueOrDefault(assetId, 0d);

        public void CreditExternal(string assetId, double delta)
            => _balances[assetId] = _balances.GetValueOrDefault(assetId, 0d) + delta;

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default)
        {
            IReadOnlyList<AssetBalanceRecord> list = _balances
                .Select(kv => new AssetBalanceRecord(_playerId, kv.Key, string.Empty, kv.Value, 1))
                .ToArray();
            return ValueTask.FromResult(list);
        }

        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            if (!_committedKeys.Add(request.IdempotencyKey))
                return ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, true, Epoch, request.ResultPayload, []));
            Requests.Add(request);
            foreach (var delta in request.Deltas)
            {
                var current = _balances.GetValueOrDefault(delta.AssetId, 0d);
                var next = current + delta.Delta;
                if (next < -1e-9) throw new EconomyInsufficientBalanceException(delta, current);
                _balances[delta.AssetId] = Math.Max(0d, next);
            }
            var updated = _balances
                .Select(kv => new AssetBalanceRecord(_playerId, kv.Key, string.Empty, kv.Value, 2))
                .ToArray();
            return ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, Epoch, request.ResultPayload, updated));
        }
    }
}
