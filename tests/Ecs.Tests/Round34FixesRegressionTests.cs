using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Server.Clean;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 第 34 轮战斗与行动管线确定性修复回归单测：
/// 1. 对称同刻波次 <c>SimultaneousCombatWave</c> 目标抽取与击杀连锁感知虚拟存活 <c>IsTargetAlive</c>；
/// 2. 孤儿 <c>ActiveDuelId</c> 前置到 <c>PrepareResourceBoundaryCore</c> 自愈，对齐在线逐拍与离线整窗并保证空暂存首拍标记变更；
/// 3. 耐用品（<c>Durable == true</c>）在配装预设入秘境首波与 5 秒窗内队首切换/排空时即时对账常驻 Buff。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round34FixesRegressionTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 10, 12, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// 2v2 对称同刻波次中，施法者以 <c>chainOnKillCount = 2</c> 的「贯星」虚拟击杀高仇恨残血目标 B0 后，
    /// 连锁重选目标必须经 <c>IsTargetAlive</c> 跳过本波已被虚拟击杀的 B0，顺延命中存活队友 B1。
    /// </summary>
    [Fact]
    public async Task SimultaneousWave_ChainOnKill_SkipsVirtuallyKilledTargetAndChainsToLivingTeammate()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var starPiercer = new SkillSlot(catalog.Abilities["ability.star-piercer"], 1, []);

        // A0 读条 2.0s 贯星（chainOnKillCount=2），A1/B0/B1 普攻间隔均设为 2.0s，确保 t=2.0s 四人同入 SimultaneousCombatWave。
        var statsA0 = CombatantStats.Create(3_000, 320, 20, 2.0, accuracy: 1_000_000) with
        {
            SpellAttack = 320,
            MaxManapoints = 600,
            ThreatBonusPoints = 0
        };
        var statsA1 = CombatantStats.Create(3_000, 5, 20, 2.0, accuracy: 1_000_000);
        // B0 仅 10 HP 但额外仇恨极高（确保未感知虚拟死亡时轮盘 99.9999% 重复抽中 B0），B1 拥有 800 HP 承接连锁第二剑。
        var statsB0 = CombatantStats.Create(10, 5, 0, 2.0, accuracy: 1_000_000) with { ThreatBonusPoints = 1_000_000 };
        var statsB1 = CombatantStats.Create(800, 5, 0, 2.0, accuracy: 1_000_000);

        var sideA = new[]
        {
            new DuelCombatant(new PlayerId(Guid.Parse("11111111-0000-4000-8000-000000000001")), "贯星剑修", 30, statsA0, [starPiercer], [], []),
            new DuelCombatant(new PlayerId(Guid.Parse("11111111-0000-4000-8000-000000000002")), "护法同门", 30, statsA1, [], [], [])
        };
        var sideB = new[]
        {
            new DuelCombatant(new PlayerId(Guid.Parse("22222222-0000-4000-8000-000000000001")), "残血前锋", 30, statsB0, [], [], []),
            new DuelCombatant(new PlayerId(Guid.Parse("22222222-0000-4000-8000-000000000002")), "后阵修士", 30, statsB1, [], [], [])
        };

        var owner = sideA[0].PlayerId.Value;
        using var runtime = new EcsGameRuntime(catalog, Baseline);
        runtime.CreatePlayer(PlayerAggregate.Create(sideA[0].PlayerId, AccountId.New(), "贯星剑修", Baseline, catalog.Fingerprint), []);
        var script = await runtime.ResolveSelectedDuelAsync(owner, sideA, sideB, seed: 20261210L);

        var starPiercerHitsAtTwo = script.Events
            .Where(e => Math.Abs(e.AtSeconds - 2.0) < 1e-6
                && e.AttackerIsInitiator && e.AttackerUnitIndex == 0
                && e.AbilityId == "ability.star-piercer"
                && !e.TargetIsInitiator)
            .ToArray();

        // 首剑击杀 B0 后，连锁第二剑必须转向 B1（不再鞭尸 B0），且 B1 在 t=2.0s 波末血量实质受损或阵亡。
        Assert.Equal(2, starPiercerHitsAtTwo.Length);
        Assert.Equal(0, starPiercerHitsAtTwo[0].TargetUnitIndex);
        Assert.Equal(1, starPiercerHitsAtTwo[1].TargetUnitIndex);
        Assert.True(starPiercerHitsAtTwo[1].Damage > 50);
    }

    /// <summary>
    /// 孤儿 <c>ActiveDuelId</c> 在 <c>PrepareResourceBoundaryCore</c> 切窗前自愈：
    /// 1. 携带 <c>StagedItems</c> 时精确切在暂存到期时刻结算，在线逐拍与离线 10s 一次补算完全等价；
    /// 2. <c>StagedItems</c> 为空时首拍同样立即清理孤儿标记并令 <c>SimulationResult.Changed == true</c>。
    /// </summary>
    [Fact]
    public async Task OrphanActiveDuelId_PrunedBeforeWindowCut_AlignsOnlineStepAndOfflineAdvance_AndMarksEmptyStagedChanged()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var stoneId = new ItemId("currency.spirit-stone");
        var stoneKey = new AssetKey(stoneId);
        var acquiredAtUnix = Baseline.ToUnixTimeSeconds() - catalog.Duel.StagedSettleSeconds + 2;

        PlayerAggregate BuildOrphanWithStaged(PlayerId id)
        {
            var p = PlayerAggregate.Create(id, AccountId.New(), "孤儿自愈修士", Baseline, catalog.Fingerprint);
            p.Duel.ActiveDuelId = "orphan-duel-staged";
            p.Duel.StagedItems.Add(new DuelStagedItem(stoneId.Value, 25, acquiredAtUnix));
            return p;
        }

        var sharedId = PlayerId.New();
        var onlineInitial = BuildOrphanWithStaged(sharedId).ExportState();
        var offlineInitial = onlineInitial;
        var target = Baseline.AddSeconds(10);

        var onlineEvents = new List<SimulationEvent>();
        double onlineBalance;
        PlayerAggregateState onlineFinal;
        using (var online = new EcsGameRuntime(catalog, Baseline))
        {
            var id = online.CreatePlayer(onlineInitial, []);
            var cursor = Baseline;
            while (cursor < target)
            {
                var snap = PlayerAggregate.Restore(online.ExportSnapshot(id).State);
                var next = SimulationSchedule.NextVisibleBoundaryUtc(snap, catalog, null, online.GetAssetBalances(id));
                var stepTo = next is { } wake && wake > cursor && wake < target ? wake : target;
                await online.RunPlayerOnceAsync(id, stepTo);
                if (online.DrainSimulationResult(id) is { } res)
                    onlineEvents.AddRange(res.Events);
                cursor = stepTo;
            }
            onlineBalance = online.GetAssetBalances(id).GetValueOrDefault(stoneKey);
            onlineFinal = online.ExportSnapshot(id).State;
        }

        SimulationResult offlineRes;
        double offlineBalance;
        PlayerAggregateState offlineFinal;
        using (var offline = new EcsGameRuntime(catalog, Baseline))
        {
            var id = offline.CreatePlayer(offlineInitial, []);
            await offline.RunPlayerOnceAsync(id, target);
            offlineRes = Assert.IsType<SimulationResult>(offline.DrainSimulationResult(id));
            offlineBalance = offline.GetAssetBalances(id).GetValueOrDefault(stoneKey);
            offlineFinal = offline.ExportSnapshot(id).State;
        }

        var onlineSettled = Assert.Single(onlineEvents, e => e.Code == "duel.staged.settled");
        var offlineSettled = Assert.Single(offlineRes.Events, e => e.Code == "duel.staged.settled");
        Assert.Equal(Baseline.AddSeconds(2), onlineSettled.At);
        Assert.Equal(onlineSettled.At, offlineSettled.At);
        Assert.Equal(25d, onlineBalance);
        Assert.Equal(onlineBalance, offlineBalance);
        Assert.Null(onlineFinal.Duel.ActiveDuelId);
        Assert.Null(offlineFinal.Duel.ActiveDuelId);
        Assert.Empty(offlineFinal.Duel.StagedItems);

        // 空 StagedItems + 空队列场景：首拍立即清理孤儿 ActiveDuelId 且 Changed == true。
        var emptyOrphan = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "空暂存孤儿修士", Baseline, catalog.Fingerprint);
        emptyOrphan.Duel.ActiveDuelId = "orphan-duel-empty";
        using (var emptyRuntime = new EcsGameRuntime(catalog, Baseline))
        {
            var id = emptyRuntime.CreatePlayer(emptyOrphan, []);
            await emptyRuntime.RunPlayerOnceAsync(id, Baseline.AddSeconds(1));
            var res = Assert.IsType<SimulationResult>(emptyRuntime.DrainSimulationResult(id));
            Assert.True(res.Changed);
            Assert.Contains(res.Events, e => e.Code == "duel.orphan.cleared");
            Assert.Null(emptyRuntime.ExportSnapshot(id).State.Duel.ActiveDuelId);
        }
    }

    /// <summary>
    /// <c>Durable == true</c> 耐用品常驻 Buff 即时对账：
    /// 1. 携带 <c>LoadoutPreset</c> 踏入秘境首波的同一拍，立即注入耐用品 <c>ActiveBuff</c> 并计入首波角色有效灵力回复/属性；
    /// 2. <c>[3s 短行动, 5s 打坐]</c> 在 5 秒资源窗中途切换与排空时，在线逐边界推进与离线一次 <c>Advance(10s)</c> 完全一致。
    /// </summary>
    [Fact]
    public async Task DurableConsumable_ImmediateReconcileOnDungeonPresetEntry_AndMidWindowQueueTransitionParity()
    {
        var catalog = BuildCatalogWithDurableAndShortActions();
        var durableDiskId = new ItemId("item.test-durable-juling");
        var durableDiskKey = new AssetKey(durableDiskId);

        // 1. 配装预设装载耐用品入秘境首波：首波入场同拍 ActiveBuff 与角色面板立即生效。
        var dungeonPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "秘境耐用品试炼者", Baseline, catalog.Fingerprint);
        dungeonPlayer.World.NodeId = "node.cloud-peak";
        dungeonPlayer.Progression.RealmLevel = 60;
        dungeonPlayer.Progression.TiliValue = 240;
        dungeonPlayer.Progression.TiliUpdatedAtUnixSeconds = Baseline.ToUnixTimeSeconds();
        PlayerAttributeResolver.Apply(dungeonPlayer, catalog);
        dungeonPlayer.Resources.Hitpoints = dungeonPlayer.Resources.MaxHitpoints;
        dungeonPlayer.Resources.Manapoints = dungeonPlayer.Resources.MaxManapoints;
        var baselineMpRegen = PlayerAttributeResolver.Resolve(dungeonPlayer, catalog).MpRegen;

        var presetWallet = new AssetWallet(dungeonPlayer.PlayerId);
        presetWallet.Credit(durableDiskKey, 1, "test");
        var presetId = Guid.Parse("44444444-4444-4444-8444-444444444441");
        var presetConfig = new PlayerLoadoutPresetConfig(
            [],
            new string?[dungeonPlayer.Loadout.AbilitySlots.Count],
            [.. dungeonPlayer.Progression.TraitIds],
            [new PlayerLoadoutPresetAutoUse(AutoUseBar.Combat, 0, AutoUseSlotState.SlotGroupGeneral, durableDiskId.Value, 1, true)]);
        LoadoutPresetCommand.Save(
            JsonSerializer.SerializeToElement(new { createId = presetId, name = "秘境耐用品预设", config = presetConfig }, Protocol.ProtocolJson.Options),
            dungeonPlayer, presetWallet, catalog);
        Assert.Empty(dungeonPlayer.Buffs.Active);

        using (var dungeonRuntime = new EcsGameRuntime(catalog, Baseline))
        {
            var id = dungeonRuntime.CreatePlayer(dungeonPlayer, [new AssetBalance(dungeonPlayer.PlayerId, durableDiskKey, 1, 0)]);
            dungeonRuntime.EnqueueActionIntent(id, new ActionIntent(new ActionId("dungeon.qingyun-secret-gorge"), 1,
                Difficulty: 0, PvpEnabled: false, LoadoutPreset: presetConfig), Guid.Parse("44444444-4444-4444-8444-444444444442"));
            await dungeonRuntime.RunPlayerOnceAsync(id, Baseline.AddSeconds(DungeonDefinition.InitialSearchSeconds));
            var snap = PlayerAggregate.Restore(dungeonRuntime.ExportSnapshot(id).State);
            Assert.Contains(snap.Buffs.Active, b => b.BuffId == "formation.juling" && b.SourceItemId == durableDiskId.Value);
            Assert.True(PlayerAttributeResolver.Resolve(snap, catalog).MpRegen > baselineMpRegen);
            Assert.Equal(CombatExpeditionPhase.Combat, Assert.Single(snap.Actions).Expedition!.Phase);
        }

        // 2. [3s 短采集, 5s 打坐] 跨栏切换 + 8s 队列排空：在线逐边界 vs 离线一次 10s 完全一致。
        var sharedPlayerId = PlayerId.New();
        var queuePlayer = PlayerAggregate.Create(sharedPlayerId, AccountId.New(), "窗内切栏修士", Baseline, catalog.Fingerprint);
        queuePlayer.ConfigureAutoUse(AutoUseBar.Exploration, 0, durableDiskId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        PlayerAttributeResolver.Apply(queuePlayer, catalog);
        queuePlayer.Resources.Hitpoints = queuePlayer.Resources.MaxHitpoints;
        queuePlayer.Resources.Manapoints = 0;
        queuePlayer.Enqueue(new ActionIntent(new ActionId("alchemy.test-short-3s"), 1), Baseline, catalog.Actions);
        queuePlayer.Enqueue(new ActionIntent(new ActionId("cultivation.test-meditate-5s"), 1), Baseline, catalog.Actions);

        var initialState = queuePlayer.ExportState();
        var target10 = Baseline.AddSeconds(10);

        PlayerAggregateState onlineStateAt5;
        PlayerAggregateState onlineStateAt10;
        using (var online = new EcsGameRuntime(catalog, Baseline))
        {
            var id = online.CreatePlayer(initialState, [new AssetBalance(sharedPlayerId, durableDiskKey, 1, 0)]);
            PlayerAggregateState? capturedAt5 = null;
            for (var sec = 1; sec <= 10; sec++)
            {
                await online.RunPlayerOnceAsync(id, Baseline.AddSeconds(sec));
                _ = online.DrainSimulationResult(id);
                if (sec == 5)
                    capturedAt5 = online.ExportSnapshot(id).State;
            }
            onlineStateAt5 = Assert.IsType<PlayerAggregateState>(capturedAt5);
            onlineStateAt10 = online.ExportSnapshot(id).State;
        }

        PlayerAggregateState scheduleStateAt10;
        using (var scheduled = new EcsGameRuntime(catalog, Baseline))
        {
            var id = scheduled.CreatePlayer(initialState, [new AssetBalance(sharedPlayerId, durableDiskKey, 1, 0)]);
            var cursor = Baseline;
            while (cursor < target10)
            {
                var current = PlayerAggregate.Restore(scheduled.ExportSnapshot(id).State);
                var next = SimulationSchedule.NextVisibleBoundaryUtc(current, catalog, null, scheduled.GetAssetBalances(id));
                var stepTo = next is { } wake && wake > cursor && wake < target10 ? wake : target10;
                await scheduled.RunPlayerOnceAsync(id, stepTo);
                _ = scheduled.DrainSimulationResult(id);
                cursor = stepTo;
            }
            scheduleStateAt10 = scheduled.ExportSnapshot(id).State;
        }

        PlayerAggregateState offlineStateAt10;
        using (var offline = new EcsGameRuntime(catalog, Baseline))
        {
            var id = offline.CreatePlayer(initialState, [new AssetBalance(sharedPlayerId, durableDiskKey, 1, 0)]);
            await offline.RunPlayerOnceAsync(id, target10);
            _ = offline.DrainSimulationResult(id);
            offlineStateAt10 = offline.ExportSnapshot(id).State;
        }

        // t=5s 时处于打坐中，修炼耐用品阵盘 Buff 必须已生效并参与 5s 回蓝；t=10s 队列在 t=8s 排空后耐用品 Buff 已清除，三路状态分毫不差。
        Assert.Contains(onlineStateAt5.Buffs, b => b.BuffId == "formation.juling");
        Assert.True(onlineStateAt5.Combat.Manapoints > 0);
        Assert.Empty(onlineStateAt10.Buffs);
        Assert.Empty(scheduleStateAt10.Buffs);
        Assert.Empty(offlineStateAt10.Buffs);
        Assert.Equal(onlineStateAt10.Combat.Manapoints, scheduleStateAt10.Combat.Manapoints, 9);
        Assert.Equal(onlineStateAt10.Combat.Manapoints, offlineStateAt10.Combat.Manapoints, 9);
        Assert.Equal(onlineStateAt10.Progression.Experience, offlineStateAt10.Progression.Experience, 9);
    }

    private static GameDataCatalog BuildCatalogWithDurableAndShortActions()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Game.slnx")))
            dir = dir.Parent;
        var configRoot = Path.Combine(dir!.FullName, "config", "game-data");
        var docs = Directory.GetFiles(configRoot, "*.json", SearchOption.AllDirectories)
            .OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => (ReadOnlyMemory<byte>)File.ReadAllBytes(p))
            .ToList();

        var embedded = GameDataCatalog.LoadEmbedded();
        var diskNode = JsonNode.Parse(embedded.RawItems["item.juling-formation-disk"].GetRawText())!.AsObject();
        diskNode["id"] = "item.test-durable-juling";
        diskNode["name"] = "永固聚灵阵盘";
        var consumableNode = diskNode["consumable"]!.AsObject();
        consumableNode["durable"] = true;
        consumableNode["isContinuous"] = true;
        consumableNode["usableInActionTypes"] = new JsonArray(AutoUseBar.Combat, AutoUseBar.Exploration);

        const string extraActionsJson = """
            [
              {
                "id": "alchemy.test-short-3s",
                "name": "短促温炉",
                "kind": "alchemy",
                "technique": "alchemy",
                "durationSeconds": 3,
                "inputs": {},
                "yields": [
                  { "kind": "experience", "per": "repeat", "amount": 3, "ratio": 1.0 }
                ]
              },
              {
                "id": "cultivation.test-meditate-5s",
                "name": "凝神吐纳",
                "kind": "cultivation",
                "durationSeconds": 5,
                "inputs": {},
                "yields": [
                  { "kind": "experience", "per": "repeat", "amount": 5, "ratio": 1.0 }
                ]
              }
            ]
            """;

        docs.Add(Encoding.UTF8.GetBytes($"[{diskNode.ToJsonString()}]"));
        docs.Add(Encoding.UTF8.GetBytes(extraActionsJson));
        return GameDataCatalog.Parse(docs);
    }
}
