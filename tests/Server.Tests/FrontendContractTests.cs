using System.Diagnostics;
using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Protocol;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 前后端协议契约门禁：服务端真实产出的快照 DTO 落盘后由
/// scripts/check-frontend-contracts.mjs 以 Node 侧逻辑解码验证，防止单边协议漂移导致断连。
/// </summary>
public sealed class FrontendContractTests
{
    /// <summary>真实配表产出的快照 JSON 必须能被前端契约脚本成功解码；习得技能经快照往返不丢失。</summary>
    [Fact]
    public async Task RealMapperSnapshotDecodesInFrontendAndLoadoutRestores()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "scripts/check-frontend-contracts.mjs"))) directory = directory.Parent;
        var root = directory?.FullName ?? throw new DirectoryNotFoundException("找不到仓库根目录。");
        var catalog = GameDataCatalog.Parse(Directory.EnumerateFiles(Path.Combine(root, "config/game-data"), "*.json", SearchOption.AllDirectories)
            .Order(StringComparer.Ordinal).Select(path => (ReadOnlyMemory<byte>)File.ReadAllBytes(path)));
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "协议契约", DateTimeOffset.UtcNow, catalog.Fingerprint);
        player.LearnAbility(new AbilityId("ability.heavy-slash"));
        player.ReplaceCombatSlots([new("ability.heavy-slash", 1)], []);
        player.Progression.RealmLevel = FabaoRules.UnlockLevel;
        player.ConfigureFabao("item.fabao-fantianyin", 50, 60, true, 7, catalog);
        var restored = PlayerAggregate.Restore(player.ExportState());
        Assert.Equal("ability.heavy-slash", restored.Loadout.AbilitySlots[0].AbilityId);
        Assert.Equal(0, restored.Loadout.CoreAttributes.Levels(catalog.RealmProgression).Stamina);
        // 开天门灵根状态必须随 progression 分段下发：缺这段投影会让客户端永远看不到抽取结果，
        // 表现为「点抽取灵根没反应」（数据已落库但界面收不到）。
        player.Progression.HeavenGate.Apply(
            new LinggenValues(53, 57, 95, 36, 0), new LinggenValues(53, 57, 95, 36, 0),
            entered: false, rerollCount: 2);
        var state = player.ExportState();
        Assert.Equal(new LinggenValues(53, 57, 95, 36, 0), state.Progression.HeavenGateRolled);
        Assert.Equal(2, state.Progression.HeavenGateRerollCount);
        Assert.False(state.Progression.HeavenGateEntered);
        var snapshot = new PlayerRuntimeSnapshot(player.PlayerId.Value, player.AccountId.Value.ToString(), player.DisplayName,
            player.StateVersion, player.LastSimulatedAt, state, 0, []);
        var dto = ProtocolSnapshotMapper.ToSnapshot(snapshot, catalog.Fingerprint, catalog);
        // 协议投影必须显式携带灵根四字段：只落库不下发会让前端永远停在「未抽取」。
        var progressionJson = JsonSerializer.Serialize(
            dto.Sections.Single(section => section.Section == "progression").Data, ProtocolJson.Options);
        using (var projected = JsonDocument.Parse(progressionJson))
        {
            var projectedRoot = projected.RootElement;
            Assert.True(projectedRoot.TryGetProperty("heavenGateRolled", out var rolledJson), "progression 投影缺少 heavenGateRolled。");
            Assert.Equal(53, rolledJson.GetProperty("metal").GetInt32());
            Assert.Equal(95, rolledJson.GetProperty("water").GetInt32());
            Assert.True(projectedRoot.TryGetProperty("heavenGateEntered", out var enteredJson));
            Assert.False(enteredJson.GetBoolean());
            Assert.Equal(2, projectedRoot.GetProperty("heavenGateRerollCount").GetInt32());
        }
        var fixture = Path.Combine(Path.GetTempPath(), $"daohua-frontend-contract-{Guid.NewGuid():N}.json");
        var presenceFrame = Path.ChangeExtension(fixture, ".bin");
        var logFrame = Path.ChangeExtension(fixture, ".log.bin");
        try
        {
            await File.WriteAllTextAsync(fixture, JsonSerializer.Serialize(dto, ProtocolJson.Options));
            var presence = new SocialPresenceDeltaDto(7, [new(2, 1, [new("nearby", "道友")])], null, null);
            await File.WriteAllBytesAsync(presenceFrame,
                WireEnvelopeCodec.EncodeJson(WireMessageType.SocialPresenceDelta, Guid.NewGuid(), 9, presence));
            var logs = new LogBatchDto([
                new(2, 4000, "系统事件", 2, LogChannels.System, "fixture-stream"),
                new(3, 4100, "战斗事件", 1, LogChannels.Combat, "fixture-stream")
            ]);
            await File.WriteAllBytesAsync(logFrame,
                WireEnvelopeCodec.EncodeJson(WireMessageType.LogBatch, Guid.NewGuid(), 4, logs));
            using var process = new Process { StartInfo = new("node") { WorkingDirectory = root, RedirectStandardError = true, RedirectStandardOutput = true } };
            process.StartInfo.ArgumentList.Add("scripts/check-frontend-contracts.mjs");
            process.StartInfo.ArgumentList.Add(fixture);
            process.StartInfo.ArgumentList.Add(presenceFrame);
            process.StartInfo.ArgumentList.Add(logFrame);
            process.Start();
            var stdout = process.StandardOutput.ReadToEndAsync();
            var stderr = process.StandardError.ReadToEndAsync();
            await process.WaitForExitAsync();
            Assert.True(process.ExitCode == 0, await stdout + await stderr);
        }
        finally
        {
            File.Delete(fixture);
            File.Delete(presenceFrame);
            File.Delete(logFrame);
        }
    }

    /// <summary>遭遇静态目录投影中的 playerRespawnMilliseconds 必须与领域默认值（180000ms）严格一致，防前端复活读条错位。</summary>
    [Fact]
    public void EncountersMapperHasAccuratePlayerRespawnMilliseconds()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var encounters = StaticGameCatalogMapper.Encounters(catalog);
        Assert.NotEmpty(encounters);
        foreach (var encounter in encounters)
        {
            var json = JsonSerializer.Serialize(encounter, ProtocolJson.Options);
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            Assert.True(root.TryGetProperty("playerRespawnMilliseconds", out var msProp));
            Assert.Equal(180_000, msProp.GetInt32());
        }
    }

    /// <summary>物品静态目录投影中必须包含技艺加速与强化成功率加成，防止前端无法展示增益效果。</summary>
    [Fact]
    public void ItemsMapperIncludesTechniqueSpeedAndEnhancementBonus()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var items = StaticGameCatalogMapper.Items(catalog);
        Assert.NotEmpty(items);

        var json = JsonSerializer.Serialize(items, ProtocolJson.Options);
        using var doc = JsonDocument.Parse(json);
        var array = doc.RootElement.EnumerateArray().ToArray();

        // 定神香验证：techniqueSpeedRatio 必须为 0.3，uniqueEffectType 为 0
        var dingshen = array.Single(e => e.GetProperty("itemId").GetString() == "item.dingshen-incense");
        Assert.True(dingshen.TryGetProperty("techniqueSpeedRatio", out var dingshenSpeed));
        Assert.Equal(0.3, dingshenSpeed.GetDouble(), precision: 2);
        Assert.Equal(0, dingshen.GetProperty("uniqueEffectType").GetInt32());

        // 淬灵粉与固灵砂验证：enhancementSuccessBonus 与 uniqueEffectType = 1
        var cuiling = array.Single(e => e.GetProperty("itemId").GetString() == "item.cuiling-powder");
        Assert.True(cuiling.TryGetProperty("enhancementSuccessBonus", out var cuilingBonus));
        Assert.Equal(0.03, cuilingBonus.GetDouble(), precision: 3);
        Assert.Equal(1, cuiling.GetProperty("uniqueEffectType").GetInt32());

        var guling = array.Single(e => e.GetProperty("itemId").GetString() == "item.guling-sand");
        Assert.Equal(0.05, guling.GetProperty("enhancementSuccessBonus").GetDouble(), precision: 3);
        Assert.Equal(1, guling.GetProperty("uniqueEffectType").GetInt32());
    }

    /// <summary>阵盘物品静态目录投影中必须包含 teamWide、evasion、evasionPostRatio 等效果字段，防止前端悬浮无法展示详细信息。</summary>
    [Fact]
    public void ItemsMapperIncludesFormationDiskBuffEffects()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var items = StaticGameCatalogMapper.Items(catalog);
        var json = JsonSerializer.Serialize(items, ProtocolJson.Options);
        using var doc = JsonDocument.Parse(json);
        var array = doc.RootElement.EnumerateArray().ToArray();

        // 迷踪阵盘验证：buffEffects 必须包含 teamWide = true，evasion = 10，evasionPostRatio = 0.3
        var mizong = array.Single(e => e.GetProperty("itemId").GetString() == "item.mizong-formation-disk");
        var mizongBuffs = mizong.GetProperty("buffEffects").EnumerateArray().ToArray();
        var mizongBuff = Assert.Single(mizongBuffs);
        Assert.True(mizongBuff.GetProperty("teamWide").GetBoolean());
        Assert.Equal(10, mizongBuff.GetProperty("evasion").GetDouble(), precision: 2);
        Assert.Equal(0.3, mizongBuff.GetProperty("evasionPostRatio").GetDouble(), precision: 2);

        // 天雷阵盘与血煞阵盘验证：teamWide 为 false（个人独立生效）
        var tianlei = array.Single(e => e.GetProperty("itemId").GetString() == "item.tianlei-formation-disk");
        var tianleiBuff = Assert.Single(tianlei.GetProperty("buffEffects").EnumerateArray());
        Assert.False(tianleiBuff.GetProperty("teamWide").GetBoolean());

        var xuesha = array.Single(e => e.GetProperty("itemId").GetString() == "item.xuesha-formation-disk");
        var xueshaBuff = Assert.Single(xuesha.GetProperty("buffEffects").EnumerateArray());
        Assert.False(xueshaBuff.GetProperty("teamWide").GetBoolean());
    }

    /// <summary>
    /// 验证遭遇战敌怪与地图节点怪物静态投影中的 drops 均包含程序级通用稀有掉落「破损的储物袋」，
    /// 且掉率与品阶严格与 StorageBagDropRules 领域计算保持一致。
    /// </summary>
    [Fact]
    public void EncountersAndMapsMonstersIncludeUniversalStorageBagDrop()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var encounters = StaticGameCatalogMapper.Encounters(catalog);
        Assert.NotEmpty(encounters);

        foreach (var enc in encounters)
        {
            var json = JsonSerializer.Serialize(enc, ProtocolJson.Options);
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;

            // 主怪检验
            if (root.TryGetProperty("enemy", out var enemy) && enemy.ValueKind == JsonValueKind.Object)
            {
                AssertStorageBagDropInMonster(enemy);
            }

            // 刷怪池检验
            if (root.TryGetProperty("randomSpawns", out var spawns) && spawns.ValueKind == JsonValueKind.Array)
            {
                foreach (var spawn in spawns.EnumerateArray())
                {
                    if (spawn.TryGetProperty("enemy", out var spawnEnemy) && spawnEnemy.ValueKind == JsonValueKind.Object)
                    {
                        AssertStorageBagDropInMonster(spawnEnemy);
                    }
                }
            }

            // 精英与领主检验
            if (root.TryGetProperty("eliteEnemies", out var elites) && elites.ValueKind == JsonValueKind.Array)
            {
                foreach (var elite in elites.EnumerateArray())
                {
                    AssertStorageBagDropInMonster(elite);
                }
            }
            if (root.TryGetProperty("bossEnemies", out var bosses) && bosses.ValueKind == JsonValueKind.Array)
            {
                foreach (var boss in bosses.EnumerateArray())
                {
                    AssertStorageBagDropInMonster(boss);
                }
            }
        }
    }

    private static void AssertStorageBagDropInMonster(JsonElement enemy)
    {
        if (!enemy.TryGetProperty("enemyId", out var idProp) || string.IsNullOrEmpty(idProp.GetString())) return;
        var level = enemy.TryGetProperty("level", out var lvlProp) ? lvlProp.GetDouble() : 1.0;
        var rank = enemy.TryGetProperty("rank", out var rankProp) ? rankProp.GetString() ?? "normal" : "normal";
        var expectedChance = Domain.Combat.StorageBagDropRules.CalculateDropChance(level, rank);
        var expectedItemId = Domain.Combat.StorageBagDropRules.ResolveStorageBagItemId(level).Value;

        Assert.True(enemy.TryGetProperty("drops", out var dropsProp) && dropsProp.ValueKind == JsonValueKind.Array, "drops must be an array");
        var drops = dropsProp.EnumerateArray().ToArray();
        var bagDrop = drops.FirstOrDefault(d => d.TryGetProperty("itemId", out var item) && item.GetString() == expectedItemId);
        Assert.True(bagDrop.ValueKind == JsonValueKind.Object, $"Monster {idProp.GetString()} must contain {expectedItemId} in drops");

        var chance = bagDrop.GetProperty("dropChance").GetDouble();
        Assert.Equal(expectedChance, chance, precision: 6);
        Assert.Equal(1.0, bagDrop.GetProperty("minQuantity").GetDouble());
        Assert.Equal(1.0, bagDrop.GetProperty("maxQuantity").GetDouble());
    }

    /// <summary>
    /// 历练行动投影测试：高难度（如 T5）下的敌人 maxHitpoints 与 attributes 必须按难度缩放，
    /// 防止前端血条分母依然为普通难度导致「打掉近 80% 血才开始扣血」且详情面板显示普通属性。
    /// </summary>
    [Fact]
    public void ExpeditionMonsterStatsScaledByDifficultyInQueueProjection()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "scripts/check-frontend-contracts.mjs"))) directory = directory.Parent;
        var root = directory?.FullName ?? throw new DirectoryNotFoundException("找不到仓库根目录。");
        var catalog = GameDataCatalog.Parse(Directory.EnumerateFiles(Path.Combine(root, "config/game-data"), "*.json", SearchOption.AllDirectories)
            .Order(StringComparer.Ordinal).Select(path => (ReadOnlyMemory<byte>)File.ReadAllBytes(path)));

        var enemyId = "enemy.wood-spirit";
        var baseStats = catalog.CombatMonsters[enemyId].Stats;
        var t5Stats = Domain.Combat.CombatDifficultyRules.ScaleMonsterStats(baseStats, 5);
        Assert.True(t5Stats.MaxHitpoints > baseStats.MaxHitpoints * 3.0);

        var expedition = new CombatExpeditionState(
            "encounter.qi-beast", CombatExpeditionPhase.Combat, 0, 0, 123456L,
            100, 100, 10, 1, 10, 100, CombatOutcome.Running, 1,
            [new ExpeditionEnemyState(enemyId, new CombatantSnapshot(t5Stats.MaxHitpoints, 10, 2, 0, 10, 1))]);

        var action = new QueuedActionState(
            Guid.NewGuid(),
            new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1, Difficulty: 5),
            DateTimeOffset.UtcNow,
            ActionQueueStatus.Running,
            0, -1, 0,
            expedition);

        var projected = ProtocolSnapshotMapper.ToActionQueueSection([action], catalog, new Protocol.UnitInspectDto("enemy", 0));
        var json = JsonSerializer.Serialize(projected, ProtocolJson.Options);
        using var doc = JsonDocument.Parse(json);
        var actionElem = doc.RootElement[0];
        var expElem = actionElem.GetProperty("expedition");
        Assert.Equal(5, expElem.GetProperty("difficulty").GetInt32());

        var enemiesElem = expElem.GetProperty("enemies");
        var enemyElem = enemiesElem[0];
        var maxHp = enemyElem.GetProperty("maxHitpoints").GetDouble();
        Assert.Equal(t5Stats.MaxHitpoints, maxHp);

        var attributesElem = enemyElem.GetProperty("attributes");
        var attrMaxHp = attributesElem.GetProperty("maxHitpoints").GetDouble();
        Assert.Equal(t5Stats.MaxHitpoints, attrMaxHp);
    }

    /// <summary>藏锋待机复查边界必须以 idle 投影，普攻与技能吟唱类别不得被混淆。</summary>
    [Fact]
    public void ExpeditionProjection_MarksCangfengIdleInsteadOfBasicAttack()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var cangfeng = new CombatTraitState([CombatTraitRules.CangfengTraitId]);
        var enemyId = "enemy.wood-spirit";
        var expedition = new CombatExpeditionState(
            "encounter.qi-beast", CombatExpeditionPhase.Combat, 0, 0, 123456L,
            100, 100, 2, 0, 10, 100, CombatOutcome.Running, 1,
            [
                new ExpeditionEnemyState(enemyId,
                    new CombatantSnapshot(100, 10, 2, 0, 10, PendingSkillIndex: -1) { Traits = cangfeng }),
                new ExpeditionEnemyState(enemyId,
                    new CombatantSnapshot(100, 10, 2, 0, 10, PendingSkillIndex: -1)),
                new ExpeditionEnemyState(enemyId,
                    new CombatantSnapshot(100, 10, 2, 0, 10, PendingSkillIndex: 0) { Traits = cangfeng })
            ])
        {
            PlayerState = new CombatantSnapshot(100, 100, 2, 0, 100, PendingSkillIndex: -1) { Traits = cangfeng }
        };
        var action = new QueuedActionState(
            Guid.NewGuid(),
            new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1),
            DateTimeOffset.UtcNow,
            ActionQueueStatus.Running,
            0, -1, 0,
            expedition);

        var projected = ProtocolSnapshotMapper.ToActionQueueSection([action], catalog);
        var json = JsonSerializer.Serialize(projected, ProtocolJson.Options);
        using var doc = JsonDocument.Parse(json);
        var expElem = doc.RootElement[0].GetProperty("expedition");
        Assert.Equal("idle", expElem.GetProperty("playerPendingActionKind").GetString());
        var enemies = expElem.GetProperty("enemies");
        Assert.Equal("idle", enemies[0].GetProperty("pendingActionKind").GetString());
        Assert.Equal("attack", enemies[1].GetProperty("pendingActionKind").GetString());
        Assert.Equal("cast", enemies[2].GetProperty("pendingActionKind").GetString());
    }

    /// <summary>行动队列中的斗法回放必须投影 viewerIsInitiator 与 forfeited 标记，避免客户端误判胜负与认输状态。</summary>
    [Fact]
    public void ToActionQueueSection_ProjectsDuelViewerIsInitiatorAndForfeited()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var opponentStats = CombatantStats.Create(100, 10, 0, 2);
        var duel = new DuelPlaybackState(
            "duel-1",
            Guid.NewGuid().ToString("N"),
            "青云客",
            ViewerIsInitiator: false,
            CombatOutcome.EnemyWon,
            12.5,
            [],
            [],
            [],
            opponentStats,
            42,
            5,
            Resolved: true,
            Forfeited: true);
        var expedition = new CombatExpeditionState(
            "encounter.qi-beast", CombatExpeditionPhase.Duel, 0, 12.5, 999L,
            0, 100, 10, 1, 0, 0, CombatOutcome.Running, 1, [])
        {
            Duel = duel
        };
        var action = new QueuedActionState(
            Guid.NewGuid(),
            new ActionIntent(new ActionId("combat.hunt-qi-beast"), 1, PvpEnabled: true),
            DateTimeOffset.UtcNow,
            ActionQueueStatus.Running,
            0, 1, 0,
            expedition);

        var projected = ProtocolSnapshotMapper.ToActionQueueSection([action], catalog);
        var json = JsonSerializer.Serialize(projected, ProtocolJson.Options);
        using var doc = JsonDocument.Parse(json);
        var duelElem = doc.RootElement[0].GetProperty("expedition").GetProperty("duel");
        Assert.False(duelElem.GetProperty("viewerIsInitiator").GetBoolean());
        Assert.True(duelElem.GetProperty("forfeited").GetBoolean());
    }

    [Fact]
    public void EquipmentsMapperKeepsRankedAndUniversalBonusesSeparate()
    {
        var items = StaticGameCatalogMapper.Equipments(GameDataCatalog.LoadEmbedded());
        var json = JsonSerializer.SerializeToElement(items, ProtocolJson.Options);
        var armor = json.EnumerateArray().Single(e => e.GetProperty("equipmentId").GetString() == "equipment.jindan-11");
        Assert.Equal(4, armor.GetProperty("rankedFlatStats").GetArrayLength());
        Assert.Equal(4, armor.GetProperty("rankedBaseStatRatios").GetArrayLength());
        Assert.Equal(1, armor.GetProperty("universalFlatStat").GetDouble());
        Assert.Equal(0.01, armor.GetProperty("universalBaseStatRatio").GetDouble());
    }

    /// <summary>装备静态目录投影必须透传三档强化技艺工具的 speedRatio 与固定 enhancementSuccessBonus，防止前端无法预览加成。</summary>
    [Fact]
    public void EquipmentsMapperIncludesTechniqueToolSuccessBonuses()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var equipments = StaticGameCatalogMapper.Equipments(catalog);
        var json = JsonSerializer.Serialize(equipments, ProtocolJson.Options);
        using var doc = JsonDocument.Parse(json);
        var byId = doc.RootElement.EnumerateArray().ToDictionary(e => e.GetProperty("equipmentId").GetString()!);

        void AssertHammer(string id, int expectedLevel, int expectedTier, double expectedSpeed, double expectedSuccess)
        {
            Assert.True(byId.TryGetValue(id, out var eq), $"装备目录缺少 {id}");
            Assert.Equal(expectedLevel, eq.GetProperty("level").GetInt32());
            Assert.Equal(expectedTier, eq.GetProperty("tier").GetInt32());
            var tb = eq.GetProperty("techniqueBonus");
            Assert.Equal("enhancement", tb.GetProperty("technique").GetString());
            Assert.Equal(expectedSpeed, tb.GetProperty("speedRatio").GetDouble(), precision: 4);
            Assert.Equal(expectedSuccess, tb.GetProperty("enhancementSuccessBonus").GetDouble(), precision: 4);
        }

        AssertHammer("equipment.tool-quench-anvil", 1, 1, 0.1, 0.03);
        AssertHammer("equipment.tool-copper-hammer", 18, 2, 0.2, 0.05);
        AssertHammer("equipment.tool-zhenling-hammer", 30, 3, 0.3, 0.07);
        // 非强化工具 enhancementSuccessBonus 为 0
        var hoeBonus = byId["equipment.tool-jade-spade"].GetProperty("techniqueBonus");
        Assert.Equal("gathering", hoeBonus.GetProperty("technique").GetString());
        Assert.Equal(0.3, hoeBonus.GetProperty("speedRatio").GetDouble(), precision: 4);
        Assert.Equal(0, hoeBonus.GetProperty("enhancementSuccessBonus").GetDouble(), precision: 4);
    }

    /// <summary>
    /// 大地图静态目录节点必须按 encounterIds 聚合 minBudget/maxBudget/eliteInterval/bossInterval，
    /// 保证异地生态面板读取目标节点自身危险预算与周期，不回退串台为玩家当前所在地数据；同时校验望云茶肆讨伐配表对齐。
    /// </summary>
    [Fact]
    public void MapsMapperAggregatesEncounterBudgetsAndIntervalsForRemotePreview()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var mapsJson = JsonSerializer.Serialize(StaticGameCatalogMapper.Maps(catalog), ProtocolJson.Options);
        using var mapsDoc = JsonDocument.Parse(mapsJson);
        var nodesById = mapsDoc.RootElement.EnumerateArray()
            .SelectMany(map => map.GetProperty("nodes").EnumerateArray())
            .ToDictionary(node => node.GetProperty("nodeId").GetString()!);

        Assert.True(nodesById.TryGetValue("node.tea-house", out var teaHouse), "地图目录缺少望云茶肆");
        Assert.Equal(30, teaHouse.GetProperty("minBudget").GetDouble(), precision: 4);
        Assert.Equal(60, teaHouse.GetProperty("maxBudget").GetDouble(), precision: 4);
        Assert.Equal(5, teaHouse.GetProperty("eliteInterval").GetDouble(), precision: 4);
        Assert.Equal(20, teaHouse.GetProperty("bossInterval").GetDouble(), precision: 4);
        var teaActions = teaHouse.GetProperty("availableActionIds").EnumerateArray().Select(e => e.GetString()).ToArray();
        Assert.Contains("combat.hunt-qi-beast", teaActions);

        // 异地高阶节点（坠星天坑）预算应显著高于青云仙山，证明确实按各自遭遇独立聚合
        Assert.True(nodesById.TryGetValue("node.meteor-crater", out var meteorCrater), "地图目录缺少坠星天坑");
        Assert.True(meteorCrater.GetProperty("maxBudget").GetDouble() > teaHouse.GetProperty("maxBudget").GetDouble());
        Assert.True(meteorCrater.GetProperty("minBudget").GetDouble() > 0);
        Assert.True(meteorCrater.GetProperty("eliteInterval").GetDouble() > 0);
        Assert.True(meteorCrater.GetProperty("bossInterval").GetDouble() > 0);

        // 行动目录中 combat.hunt-qi-beast 白名单亦包含望云茶肆
        var huntDef = catalog.Actions.Get(new Domain.Common.ActionId("combat.hunt-qi-beast"));
        Assert.NotNull(huntDef.AllowedNodeIds);
        Assert.Contains("node.tea-house", huntDef.AllowedNodeIds!);
    }
}
