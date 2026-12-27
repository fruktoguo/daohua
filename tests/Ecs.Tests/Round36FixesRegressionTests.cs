using System.Text;
using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 第 36 轮后端调度边界、同刻阵盘虚拟存活、强化确认版本推进、PvE 周期跳点倒地/吟唱打断与旅行路线自愈回归单测。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round36FixesRegressionTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 11, 12, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// GA-FIX-20261211-18：<c>SimulationSchedule.NextVisibleBoundaryUtc</c> 对非整 tick 正余差（如 <c>8.0 / 1.5 - 5.0</c> 及亚半 tick 尾差）
    /// 进位 1 tick，消除 <c>NextVisibleBoundaryUtc == LastSimulatedAt</c> 零步长不动点，同时保持 <c>boundedSeconds == 0</c> 立即唤醒不变。
    /// </summary>
    [Fact]
    public void SimulationSchedule_SubHalfTickPositiveRemainder_CarriesOneTickAndPreservesZeroImmediateWake()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "亚Tick修士", Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        var map = catalog.WorldGraph;
        var edge = map.Edges.First(e => e.FromNodeId == player.World.NodeId || e.ToNodeId == player.World.NodeId);
        var destNode = edge.FromNodeId == player.World.NodeId ? edge.ToNodeId : edge.FromNodeId;

        player.Enqueue(new ActionIntent(new ActionId("world.travel"), 1, TargetNodeId: destNode), Baseline, catalog.Actions);
        var head = player.Actions[0];

        // 0) Pending 行动 boundedSeconds == 0：仍严格返回 from 立即唤醒
        Assert.Equal(Baseline, SimulationSchedule.NextVisibleBoundaryUtc(player, catalog));

        // 1) 8.0 / 1.5 = 5.333333333333333s 经过 5.0s 切窗后剩余 0.33333333333333304s（3_333_333.333... ticks）：
        // 进位守卫将其推进到 3_333_334 ticks，使单拍差值 + 1e-9 >= remaining，一步完结零尾差。
        const double nonTickDuration = 8.0 / 1.5;
        var seg = new TravelSegment(edge.Id, player.World.NodeId, destNode, 0, 1, nonTickDuration);
        head.Status = ActionQueueStatus.Running;
        head.ProgressSeconds = 5.0;
        head.Travel = new TravelActionState(destNode, nonTickDuration, [edge.Id], [seg], 0, 5.0, 5.0);
        var fiveSecMark = Baseline.AddSeconds(5);
        player = PlayerAggregate.Restore(player.ExportState() with { LastSimulatedAt = fiveSecMark });

        var nextBoundary = SimulationSchedule.NextVisibleBoundaryUtc(player, catalog)!.Value;
        var remaining = nonTickDuration - 5.0;
        Assert.True((nextBoundary - fiveSecMark).TotalSeconds + 1e-9 >= remaining);

        // 2) 直接构造 < 0.5 tick（3.33e-8s）的正余差：绝不能退化为 candidate == from 的零步长不动点
        head = player.Actions[0];
        head.ProgressSeconds = 5.3333333;
        head.Travel = head.Travel! with { SegmentElapsedSeconds = 5.3333333, ProgressSeconds = 5.3333333 };
        var subHalfTickMark = fiveSecMark.AddTicks(3_333_333);
        player = PlayerAggregate.Restore(player.ExportState() with { LastSimulatedAt = subHalfTickMark });

        var carriedBoundary = SimulationSchedule.NextVisibleBoundaryUtc(player, catalog)!.Value;
        Assert.Equal(subHalfTickMark.AddTicks(1), carriedBoundary);
    }

    /// <summary>
    /// GA-FIX-20261211-19：对称同刻波次 <c>SimultaneousCombatWave</c> 中，已被虚拟致死的己方阵盘持有者不再触发天雷/血煞追击，
    /// 已被虚拟致死的受击者亦不再触发镇岳反震。
    /// </summary>
    [Fact]
    public async Task FormationReactiveStrike_SimultaneousWave_SkipsVirtuallyDeadCounterstrikerAndDefender()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var ownerId = new PlayerId(Guid.Parse("36190000-0000-4000-8000-000000000001"));
        runtime.CreatePlayer(PlayerAggregate.Create(ownerId, AccountId.New(), "阵盘同刻校验", Baseline, catalog.Fingerprint), []);
        var fiber = runtime.GetFiber(ownerId.Value);

        var statsA0 = CombatantStats.Create(100, 100, 10, 2.0, accuracy: 1_000_000) with { MaxManapoints = 1_000, SpellAttack = 400 };
        var statsA1 = CombatantStats.Create(500, 100, 10, 2.0, accuracy: 1_000_000);
        var statsB0 = CombatantStats.Create(200, 100, 500, 2.0, accuracy: 1_000_000) with { MagicResistance = 500 };
        var encounter = CombatEncounterState.CreateSymmetricRoster(
            "duel.r36-formation", 77L,
            [new CombatantTemplate(statsA0), new CombatantTemplate(statsA1)],
            [new CombatantTemplate(statsB0)]);

        await fiber.PostAsync(_ =>
        {
            using var entities = new DuelTagBattle(fiber, encounter);
            var ally0 = encounter.SideA[0];
            var ally1 = encounter.SideA[1];
            var foe0 = encounter.SideB[0];
            ally0.SetBuff(new CombatBuffState("formation.tianlei", 60, 1, "天雷阵"));
            ally0.SetBuff(new CombatBuffState("formation.xuesha", 60, 1, "血煞阵"));
            foe0.SetBuff(new CombatBuffState("formation.zhenyue", 60, 1, "镇岳阵"));

            var wave = new SimultaneousCombatWave(0);
            wave.BeginActor();
            encounter.ActiveWave = wave;

            // A0 在同刻波次内先被虚拟致死（物理 Hitpoints 仍为 100，IsAlive 仍为 true，但 IsTargetAlive 为 false）
            CombatDamageSettlement.Apply(encounter, foe0, ally0, 150);
            Assert.True(ally0.IsAlive);
            Assert.False(CombatDamageSettlement.IsTargetAlive(encounter, ally0));

            // A1 命中仍存活的 B0（多次投掷覆盖 20% 概率）：已虚拟阵亡的 A0 绝不能触发天雷或血煞追击
            for (var roll = 0; roll < 30; roll++)
            {
                var ctx = new CombatHitContext
                {
                    Encounter = encounter,
                    Attacker = ally1,
                    Target = foe0,
                    AttackStats = ally1.EffectiveStats,
                    Side = 0UL,
                    Count = roll,
                    AtSeconds = 2.0 + roll * 2.0,
                    Hit = true,
                    Damage = 10
                };
                CombatTriggerPipelineTests.DispatchTarget(ctx);
            }
            Assert.True(ally0.LastTianleiTriggerAtSeconds < 0);
            Assert.True(ally0.LastXueshaTriggerAtSeconds < 0);

            // 再将 B0 虚拟致死（物理 Hitpoints 仍为 200，IsAlive 为 true，IsTargetAlive 为 false）：B0 绝不再触发镇岳反震
            foe0.LastZhenyueTriggerAtSeconds = -1;
            CombatDamageSettlement.Apply(encounter, ally1, foe0, 500);
            Assert.True(foe0.IsAlive);
            Assert.False(CombatDamageSettlement.IsTargetAlive(encounter, foe0));

            var deadDefenderCtx = new CombatHitContext
            {
                Encounter = encounter,
                Attacker = ally1,
                Target = foe0,
                AttackStats = ally1.EffectiveStats,
                Side = 0UL,
                Count = 99,
                AtSeconds = 100.0,
                Hit = true,
                Damage = 50
            };
            CombatTriggerPipelineTests.DispatchTarget(deadDefenderCtx);
            CombatTriggerMath.ApplyZhenyueCounterstrike(deadDefenderCtx);
            Assert.True(foe0.LastZhenyueTriggerAtSeconds < 0);
        });
        await fiber.DrainMailboxAsync();
    }

    /// <summary>
    /// GA-FIX-20261211-20：<c>PlayerAggregate.RemoveCompletedEnhancementRecords</c> 在实际删除记录时调用 <c>Touch</c>，
    /// 同步递增 <c>StateVersion</c> 并标记 <c>Progression</c> 分段为脏。
    /// </summary>
    [Fact]
    public void PlayerAggregate_RemoveCompletedEnhancementRecords_IncrementsStateVersion()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "强化回执修士", Baseline, catalog.Fingerprint);
        var actionId = Guid.NewGuid();
        Assert.True(player.Progression.RecordEnhancementAttempt(actionId, "equipment.qingfeng-sword", 1, true, 100));
        Assert.True(player.Progression.MarkEnhancementCompleted(actionId, 105));
        _ = player.ConsumeDirtySections();

        var versionBefore = player.StateVersion;
        var removed = player.RemoveCompletedEnhancementRecords([actionId]);
        Assert.Equal(1, removed);
        Assert.Equal(versionBefore + 1, player.StateVersion);
        Assert.Contains(PlayerSectionKind.Progression, player.DirtySections);

        // 空删不推进版本号
        _ = player.ConsumeDirtySections();
        var removedAgain = player.RemoveCompletedEnhancementRecords([actionId]);
        Assert.Equal(0, removedAgain);
        Assert.Equal(versionBefore + 1, player.StateVersion);
    }

    /// <summary>
    /// GA-FIX-20261211-21 &amp; GA-FIX-20261211-22（周期跳点侧）：
    /// 1) 燃烧 DoT 击杀最后一名存活队友构成全灭时，原地复活遭遇（含 <c>AllAlliesReady</c> 协同复活）仍正常登记 <c>RespawnAtSeconds</c>，既不误判 <c>EnemyWon</c> 也不卡死至 <c>2 × PlayerRespawnSeconds</c>；
    /// 2) 燃烧 DoT 击杀正在读条的敌怪且同边界有盟友起身时，敌怪吟唱已先行中断并退还灵力。
    /// </summary>
    [Fact]
    public void PvePeriodicDotKill_RegistersRespawnForLastAllyAndInterruptsDeadChannelingEnemy()
    {
        using var castAbilityDoc = JsonDocument.Parse("""
            {
              "id": "ability.test-r36-cast",
              "name": "玄冥蓄咒",
              "category": "spell",
              "element": "water",
              "cooldownMilliseconds": 20000,
              "castMilliseconds": 8000,
              "manaCost": 60,
              "damageRatio": 1.5,
              "flatDamage": 50
            }
            """);
        var castSlot = new SkillSlot(castAbilityDoc.RootElement.Clone(), 1, []);

        // 1) 双盟友 AllAlliesReady（WaitAll），复活读条 5.0s：
        // Ally 0 在 t=0.5s 被敌方普攻打死（RespawnAt=5.5, Deadline=10.5）；Ally 1 在 t=1.0s 被燃烧 DoT 跳死（全灭）。
        var ally0Stats = CombatantStats.Create(30, 10, 0, 10.0);
        var ally1Stats = CombatantStats.Create(10, 10, 0, 10.0) with { MaxManapoints = 200 };
        var dotEnemyStats = CombatantStats.Create(5_000, 100, 10, 0.5, accuracy: 1_000_000) with
        {
            SpellAttack = 300,
            Traits = [CombatTraitRules.RanhunTraitId]
        };
        var wipeEncounter = CombatEncounterState.CreateAllied(
            "pve.r36-waitall-dot", 301L,
            [new CombatantTemplate(ally0Stats), new CombatantTemplate(ally1Stats, [castSlot])],
            selfIndex: 0,
            enemies: [new CombatantTemplate(dotEnemyStats)],
            playerRespawnSeconds: 5.0,
            wipeEndsBattle: false);
        wipeEncounter.PlayerAllies[0].RespawnPolicy = CombatRespawnPolicy.AllAlliesReady;
        wipeEncounter.PlayerAllies[1].RespawnPolicy = CombatRespawnPolicy.AllAlliesReady;
        wipeEncounter.PlayerAllies[0].Threat = 10_000;
        CombatActSystem.DecideInitialActions(wipeEncounter);
        Assert.Equal(0, wipeEncounter.PlayerAllies[1].PendingSkillIndex);

        // t=0.5s 敌方首击打死 Ally 0；随后给 Ally 1 挂致死燃烧（将在 t=1.0s 跳死 Ally 1），并把敌方下次普攻推远避免干扰
        CombatEventAdvanceSystem.AdvanceTo(wipeEncounter, 0.5);
        Assert.False(wipeEncounter.PlayerAllies[0].IsAlive);
        Assert.Equal(5.5, wipeEncounter.PlayerAllies[0].RespawnAtSeconds, 6);
        wipeEncounter.Enemies[0].NextAttackAtSeconds = 50.0;
        CombatTraitReactions.AddRanhunStacks(wipeEncounter.Enemies[0], wipeEncounter.PlayerAllies[1], 50, 0.5, wipeEncounter);

        // t=1.5s > 1.0s? 注意 AddRanhunStacks 在 0.5s 挂上，周期网格在 t=1.0s 结算跳死 Ally 1！
        CombatEventAdvanceSystem.AdvanceTo(wipeEncounter, 1.0);
        Assert.True(wipeEncounter.IsAllAlliesDowned);
        Assert.Equal(CombatOutcome.Running, wipeEncounter.Outcome);
        Assert.Equal(6.0, wipeEncounter.PlayerAllies[1].RespawnAtSeconds, 6);
        Assert.Equal(-1, wipeEncounter.PlayerAllies[1].PendingSkillIndex);

        // 推进至 t=6.0s（远早于 Ally 0 的硬上限 10.5s）：双人协同复活同时满血起身！
        CombatEventAdvanceSystem.AdvanceTo(wipeEncounter, 6.0);
        Assert.True(wipeEncounter.PlayerAllies[0].IsAlive);
        Assert.True(wipeEncounter.PlayerAllies[1].IsAlive);

        // 2) DoT 击杀读条敌怪 0 与盟友复活同在 t=5.0s 发生（敌怪 1 存活使战斗继续）：敌怪 0 必须中断吟唱并退还 60 灵力
        var playerCaster = CombatantStats.Create(1_000, 10, 10, 10.0) with
        {
            SpellAttack = 300,
            Traits = [CombatTraitRules.RanhunTraitId]
        };
        var dyingCastingEnemy = CombatantStats.Create(10, 10, 0, 10.0) with { MaxManapoints = 200 };
        var tankEnemy = CombatantStats.Create(10_000, 10, 10, 10.0);
        var sameTickEncounter = CombatEncounterState.Create(
            "pve.r36-dot-enemy-cast", 302L,
            new CombatantTemplate(playerCaster),
            [new CombatantTemplate(dyingCastingEnemy, [castSlot]), new CombatantTemplate(tankEnemy)],
            playerRespawnSeconds: 5.0,
            wipeEndsBattle: false);
        CombatActSystem.DecideInitialActions(sameTickEncounter);
        Assert.Equal(0, sameTickEncounter.Enemies[0].PendingSkillIndex);
        Assert.Equal(140d, sameTickEncounter.Enemies[0].Manapoints, 9);

        // 令玩家处于倒地待 t=5.0s 复活，并令敌怪 0 在 t=5.0s 被燃烧跳死
        sameTickEncounter.Player.Hitpoints = 0;
        sameTickEncounter.Player.RespawnAtSeconds = 5.0;
        sameTickEncounter.Player.RespawnDeadlineSeconds = 10.0;
        sameTickEncounter.ElapsedSeconds = 4.0;
        CombatTraitReactions.AddRanhunStacks(sameTickEncounter.Player, sameTickEncounter.Enemies[0], 50, 4.0, sameTickEncounter);

        CombatEventAdvanceSystem.AdvanceTo(sameTickEncounter, 5.0);
        Assert.True(sameTickEncounter.Player.IsAlive);
        Assert.False(sameTickEncounter.Enemies[0].IsAlive);
        Assert.Equal(-1, sameTickEncounter.Enemies[0].PendingSkillIndex);
        Assert.Equal(200d, sameTickEncounter.Enemies[0].Manapoints, 9);
        Assert.Equal(0d, sameTickEncounter.Enemies[0].SkillCooldownUntil![0], 9);
    }

    /// <summary>
    /// GA-FIX-20261211-22（即时进攻符箓侧）：单人 PVE <c>liveBattle</c> 与组队 PVE <c>ActionParticipationSessionEngine</c>
    /// 在多怪波次中用即时进攻符箓击杀正在读条的某只敌怪后，立即中断其吟唱，<c>CaptureCombatState</c> 不导出「0 血仍在读条」脏快照。
    /// </summary>
    [Fact]
    public void PveInstantStrikeTalisman_MultiMonsterWave_InterruptsKilledChannelingEnemyInSoloAndParty()
    {
        var catalog = BuildCatalogWithMultiMonsterChannelingWave();
        const string talismanId = "item.leiji-talisman";
        var talismanKey = new AssetKey(new ItemId(talismanId));

        // 1) 单人 PVE liveBattle 路径
        var solo = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "单人符击修士", Baseline, catalog.Fingerprint);
        solo.World.NodeId = "node.yunxi-village";
        solo.SkipTutorial();
        solo.Progression.RealmLevel = 60;
        PlayerAttributeResolver.Apply(solo, catalog);
        solo.Resources.Hitpoints = solo.Resources.MaxHitpoints;
        solo.Resources.Manapoints = solo.Resources.MaxManapoints;
        solo.ConfigureAutoUse(AutoUseBar.Combat, 0, talismanId, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        solo.Loadout.ConsumableTriggers[talismanId] = [];
        solo.Enqueue(new ActionIntent(new ActionId("combat.test-r36-multi"), 1), Baseline, catalog.Actions);

        var soloAction = solo.Actions[0];
        var def = catalog.Actions.Get(soloAction.Intent.ActionId);
        var encDef = CombatActionRules.ResolveEncounter(catalog, "encounter.test-r36-multi");
        var search = CombatActionRules.CreateCombatSearchState(solo, soloAction, encDef, CombatExpeditionPhase.InitialSearch, catalog, 88L, 1);
        search = search with { PhaseElapsedSeconds = search.PhaseDurationSeconds };
        var entry = CombatActionRules.PrepareCombatEntry(solo, soloAction, def, encDef, search, catalog, null, Baseline);
        var liveBattle = entry.Battle!;
        Assert.True(liveBattle.Enemies.Count >= 2);
        Assert.All(liveBattle.Enemies, e => Assert.Equal(0, e.PendingSkillIndex));
        liveBattle.Enemies[0].Hitpoints = 1;
        liveBattle.Enemies[0].Threat = 1_000_000;
        soloAction.Expedition = CombatActionRules.CaptureCombatState(liveBattle, entry.Expedition);
        soloAction.Status = ActionQueueStatus.Running;

        var wallet = new AssetWallet(solo.PlayerId);
        wallet.Credit(talismanKey, 1, "test");
        var events = new SimulationEngine.SimulationEventTail();
        _ = ActionExecutionRules.ActivateInstantConsumables(solo, catalog, wallet, Baseline.AddSeconds(1), events, liveState: liveBattle);

        var deadSoloEnemy = Assert.Single(liveBattle.Enemies, e => !e.IsAlive);
        Assert.Contains(liveBattle.Enemies, e => e.IsAlive);
        Assert.Equal(CombatOutcome.Running, liveBattle.Outcome);
        Assert.Equal(-1, deadSoloEnemy.PendingSkillIndex);
        var capturedSolo = CombatActionRules.CaptureCombatState(liveBattle, soloAction.Expedition!);
        var capturedDeadSolo = Assert.Single(capturedSolo.Enemies!, e => e.State.Hitpoints <= 0);
        Assert.Equal(-1, capturedDeadSolo.State.PendingSkillIndex);

        // 2) 组队 PVE ActionParticipationSessionEngine 路径
        var member0 = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "队长符修", Baseline, catalog.Fingerprint);
        var member1 = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "队员剑修", Baseline, catalog.Fingerprint);
        var memberStats = CombatantStats.Create(20_000, 50, 200, 5.0, accuracy: 1_000_000) with
        {
            SpellAttack = 200_000,
            MaxManapoints = 5_000
        };
        var snap0 = new ActionParticipantSnapshot(
            member0.PlayerId.Value.ToString("D"), member0.DisplayName, 35, 0, 0,
            memberStats.MaxHitpoints, memberStats.MaxManapoints, memberStats, [],
            ConsumableSlots: [new ActionConsumableSlot(talismanId, AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 0)],
            ConsumableTriggers: new Dictionary<string, JsonElement[]>(StringComparer.Ordinal) { [talismanId] = [] });
        var snap1 = new ActionParticipantSnapshot(
            member1.PlayerId.Value.ToString("D"), member1.DisplayName, 35, 0, 0,
            memberStats.MaxHitpoints, memberStats.MaxManapoints, memberStats, []);
        var spec = new ActionParticipationSpec(
            "session.r36-talisman-interrupt",
            "encounter.test-r36-multi",
            "node.yunxi-village",
            99L,
            0,
            Baseline.ToUnixTimeMilliseconds() / 1000d,
            [snap0, snap1])
        {
            ActionId = new ActionId("combat.test-r36-multi")
        };
        var session = ActionParticipationSessionEngine.Create(
            spec, catalog, [new AssetBalance(member0.PlayerId, talismanKey, 1, 0)]);
        var searchSec = session.Export().Expedition!.PhaseDurationSeconds;
        session.AdvanceTo(Baseline.AddSeconds(searchSec + 0.1));

        var exportedParty = session.Export().Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, exportedParty.Phase);
        var deadPartyEnemy = Assert.Single(exportedParty.Enemies!, e => e.State.Hitpoints <= 0);
        Assert.Equal(-1, deadPartyEnemy.State.PendingSkillIndex);
    }

    /// <summary>
    /// GA-FIX-20261211-24（ECS 侧）&amp; <c>2556e297</c>：
    /// 1) 赶路途中常规追加行动默认锚定最后一条 <c>world.travel</c> 的目的地，优先插队驻留节点时锚定当前节点；
    /// 2) <c>PrepareTravelActionCore</c> 在角色实际坐标偏移或突破提升移速倍率后自动重规划路线并清零旧段进度。
    /// </summary>
    [Fact]
    public void TravelRules_DefaultAnchorFollowsQueuedTravelAndReplansOnRelocationOrSpeedChange()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var map = catalog.WorldGraph;
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "行脚修士", Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        var startNode = player.World.NodeId;

        // 挑选一个与起点不同的目标节点，以及另一个异地节点验证坐标偏移自愈
        var edgeA = map.Edges.First(e => e.FromNodeId == startNode || e.ToNodeId == startNode);
        var midNode = edgeA.FromNodeId == startNode ? edgeA.ToNodeId : edgeA.FromNodeId;
        var destNode = map.Nodes.Select(n => n.Id).First(id => id != startNode && id != midNode);

        // 1) 赶路在队时，常规追加行动锚定赶路目的地 destNode
        player.Enqueue(new ActionIntent(new ActionId("world.travel"), 1, TargetNodeId: destNode), Baseline, catalog.Actions);
        player.Enqueue(new ActionIntent(new ActionId("cultivation.draw-qi"), 2), Baseline, catalog.Actions);
        Assert.Equal(destNode, player.Actions[1].Intent.AnchorNodeId);

        var travelAction = player.Actions[0];
        var travelDef = catalog.Actions.Get(travelAction.Intent.ActionId);
        SimulationEngine.SimulationEventTail? events = null;
        var initialTravel = ActionExecutionRules.PrepareTravelActionCore(player, travelAction, travelDef, catalog, Baseline, ref events)!;
        Assert.Equal(startNode, initialTravel.Segments[0].FromNodeId);
        var durationAtRealm1 = initialTravel.TotalDurationSeconds;

        // 2) 模拟该移动被优先行动打断期间，玩家位置已改到 midNode：恢复执行时必须以 midNode 为新起点重规划
        player.World.NodeId = midNode;
        player.World.EdgeId = null;
        player.World.EdgeProgress = 0;
        travelAction.ProgressSeconds = 3.0;
        travelAction.Travel = initialTravel with { ProgressSeconds = 3.0, SegmentElapsedSeconds = 3.0 };

        var replannedFromMid = ActionExecutionRules.PrepareTravelActionCore(player, travelAction, travelDef, catalog, Baseline, ref events)!;
        Assert.Equal(0d, travelAction.ProgressSeconds, 9);
        Assert.Equal(0d, replannedFromMid.ProgressSeconds, 9);
        Assert.Equal(midNode, replannedFromMid.Segments[0].FromNodeId);

        // 3) 玩家突破至高境界使移速倍率提升：PrepareTravelActionCore 自动按新移速重算缩放路段耗时
        var baseDurationFromMid = replannedFromMid.TotalDurationSeconds;
        player.Progression.RealmLevel = 50;
        Assert.True(WorldTravelRules.SpeedMultiplier(50) > WorldTravelRules.SpeedMultiplier(1));
        var replannedFast = ActionExecutionRules.PrepareTravelActionCore(player, travelAction, travelDef, catalog, Baseline, ref events)!;
        Assert.True(replannedFast.TotalDurationSeconds < baseDurationFromMid);
        Assert.Equal(baseDurationFromMid / WorldTravelRules.SpeedMultiplier(50), replannedFast.TotalDurationSeconds, 6);
        // 配装更新必须触发相同的重规划；只对奇物增幅做强化，再与境界点数相加。
        player.Loadout.Equipment.Add(new("equipment.qiwu-chengfengzhuye", 3));
        var flying = ActionExecutionRules.PrepareTravelActionCore(player, travelAction, travelDef, catalog, Baseline, ref events)!;
        Assert.Equal(baseDurationFromMid / (WorldTravelRules.SpeedMultiplier(50) + Math.Pow(1.05, 3)), flying.TotalDurationSeconds, 6);
        _ = durationAtRealm1;
    }

    private static GameDataCatalog BuildCatalogWithMultiMonsterChannelingWave()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Game.slnx")))
            dir = dir.Parent;
        var configRoot = Path.Combine(dir!.FullName, "config", "game-data");
        var docs = Directory.GetFiles(configRoot, "*.json", SearchOption.AllDirectories)
            .OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => (ReadOnlyMemory<byte>)File.ReadAllBytes(p))
            .ToList();

        const string extraJson = """
            [
              {
                "id": "enemy.test-r36-fragile-caster",
                "name": "脆皮吟唱妖",
                "visual": { "renderer": "text", "source": "妖" },
                "style": "blade",
                "level": 20,
                "tier": 2,
                "rank": "elite",
                "budgetCost": 10,
                "weights": {
                  "hp": 0.1,
                  "mp": 2.5,
                  "ad": 0.5,
                  "armor": 0.2,
                  "mres": 0.2,
                  "hit": 1.0,
                  "eva": 0.01,
                  "break": 1.0,
                  "parry": 0.2
                },
                "dropTable": [],
                "skills": [
                  { "abilityId": "ability.tiangang-duanyue", "level": 1, "triggerHpRatio": 1.0 }
                ]
              },
              {
                "id": "enemy.test-r36-iron-golem",
                "name": "玄铁巨傀",
                "visual": { "renderer": "text", "source": "傀" },
                "style": "blade",
                "level": 45,
                "tier": 3,
                "rank": "boss",
                "budgetCost": 90,
                "weights": {
                  "hp": 3.0,
                  "mp": 1.0,
                  "ad": 0.5,
                  "armor": 2.0,
                  "mres": 2.0,
                  "hit": 1.0,
                  "eva": 1.0,
                  "break": 1.0,
                  "parry": 1.0
                },
                "dropTable": [],
                "skills": []
              },
              {
                "id": "encounter.test-r36-multi",
                "name": "双怪读条试炼",
                "minBudget": 30,
                "maxBudget": 30,
                "randomSpawns": [
                  { "enemyId": "enemy.test-r36-fragile-caster", "weight": 1, "strength": 10 }
                ]
              },
              {
                "id": "combat.test-r36-multi",
                "name": "讨伐双怪试炼",
                "description": "验证多怪波次即时符箓击杀读条怪后的状态清理。",
                "type": "combat",
                "level": 1,
                "durationSeconds": 0,
                "executionKind": "combatEncounter",
                "combatEncounterId": "encounter.test-r36-multi",
                "availableNodeIds": ["node.yunxi-village"]
              }
            ]
            """;
        docs.Add(Encoding.UTF8.GetBytes(extraJson));
        return GameDataCatalog.Parse(docs);
    }
}
