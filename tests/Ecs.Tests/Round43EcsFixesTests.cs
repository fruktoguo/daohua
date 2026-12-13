using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 第 43 轮 ECS 战斗与准入回归单测（<c>GA-FIX-20261213-34</c>、<c>GA-FIX-20261213-36</c>、<c>GA-FIX-20261213-37</c>）：
/// 1. 单人 PVE 波内停用或替换持续战斗阵盘立即摘除战态 Buff 止损，且单槽轮换不叠多阵盘；
/// 2. 单人追忆秘境体力充足时在 <c>InitialSearch</c> 准备阶段前立即切装，体力不足时不误切装；
/// 3. 组队盟友战内复活时即时重获在途 <c>300s</c> 团队阵盘光环，且其自身空置无条件阵盘同刻由 <see cref="UnitChannel.Alive"/> 唤醒充能。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round43EcsFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 13, 4, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261213-34</c>：单人 PVE 波次进行中将「血煞阵盘」替换为「聚灵阵盘」或停用后，
    /// 战态单位上的旧阵盘 Buff 必须立即摘除，既不允许单槽轮换白嫖双阵并存，也确保停用血煞阵后跨越 5s 周期不再继续自残扣血。
    /// </summary>
    [Fact]
    public async Task SoloPve_MidWaveReplaceOrDisableSustainedFormation_RemovesBuffAndStopsUpkeepBleed()
    {
        var embedded = GameDataCatalog.LoadEmbedded();
        var sandbagMonster = new CombatMonsterDefinition(
            "enemy.round43-sandbag",
            "试阵木桩",
            1,
            1,
            CombatMonsterRank.Minion,
            CombatantStats.Create(100_000_000, 0, 0, 2),
            [],
            []);
        var sandbagEncounter = new CombatEncounterDefinition(
            "encounter.round43-sandbag",
            "试阵遭遇",
            1,
            1,
            1,
            5,
            5,
            15,
            [new CombatSpawnDefinition(sandbagMonster.Id, 1, 1)],
            [],
            [],
            0);
        var sandbagAction = new ActionDefinition(
            new ActionId("combat.round43-sandbag"),
            "试阵讨伐",
            ActionKind.Combat,
            0,
            new Dictionary<ItemId, double>(),
            [],
            ExecutionKind: ActionExecutionKind.CombatEncounter,
            CombatEncounterId: sandbagEncounter.Id);
        var catalog = new GameDataCatalog(
            embedded.ContentVersion,
            embedded.Fingerprint,
            new ActionCatalog([sandbagAction]),
            items: embedded.Items,
            rawItems: embedded.RawItems,
            rawEquipments: embedded.RawEquipments,
            combatMonsters: new Dictionary<string, CombatMonsterDefinition> { [sandbagMonster.Id] = sandbagMonster },
            combatEncounters: new Dictionary<string, CombatEncounterDefinition> { [sandbagEncounter.Id] = sandbagEncounter },
            baseAttributes: embedded.BaseAttributes,
            realmProgression: embedded.RealmProgression);

        var xueshaId = new ItemId("item.xuesha-formation-disk");
        var julingId = new ItemId("item.juling-formation-disk");

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "波中止损修士", Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        PlayerAttributeResolver.Apply(player, catalog);
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, xueshaId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        player.Enqueue(new ActionIntent(sandbagAction.Id, RepeatCount: -1), Baseline, catalog.Actions);

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var balances = new[]
        {
            new AssetBalance(player.PlayerId, new AssetKey(xueshaId), 3d, 0),
            new AssetBalance(player.PlayerId, new AssetKey(julingId), 3d, 0),
        };
        var playerId = runtime.CreatePlayer(player.ExportState(), balances);

        // 1) 推进 6s 越过 5s InitialSearch 进入首波战斗：血煞阵激活并挂载 formation.xuesha
        var tWave = Baseline.AddSeconds(6);
        await runtime.RunPlayerOnceAsync(playerId, tWave);
        var snap1 = runtime.ExportSnapshot(playerId).State;
        Assert.Equal(CombatExpeditionPhase.Combat, snap1.Actions[0].Expedition!.Phase);
        Assert.Contains(snap1.Actions[0].Expedition!.PlayerState!.Buffs!, b => b.BuffId == "formation.xuesha");

        // 2) 波内同槽替换为聚灵阵盘并推进 1s：聚灵阵盘补能生效，旧血煞阵 Buff 必须已被摘除（不双阵叠加）
        runtime.MutatePlayer(playerId, agg =>
            agg.ConfigureAutoUse(AutoUseBar.Combat, 0, julingId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog));
        var tSwapped = tWave.AddSeconds(1);
        await runtime.RunPlayerOnceAsync(playerId, tSwapped);
        var snap2 = runtime.ExportSnapshot(playerId).State;
        var buffsAfterSwap = snap2.Actions[0].Expedition!.PlayerState!.Buffs!;
        Assert.Contains(buffsAfterSwap, b => b.BuffId == "formation.juling");
        Assert.DoesNotContain(buffsAfterSwap, b => b.BuffId == "formation.xuesha");

        // 3) 再次切回血煞阵激活后立即设为 enabled: false 停用，推进 1s 摘除后再跨 6s 周期：无阵盘 Buff 残留且零自残扣血
        runtime.MutatePlayer(playerId, agg =>
            agg.ConfigureAutoUse(AutoUseBar.Combat, 0, xueshaId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog));
        var tReEquip = tSwapped.AddSeconds(1);
        await runtime.RunPlayerOnceAsync(playerId, tReEquip);
        Assert.Contains(runtime.ExportSnapshot(playerId).State.Actions[0].Expedition!.PlayerState!.Buffs!,
            b => b.BuffId == "formation.xuesha");

        runtime.MutatePlayer(playerId, agg =>
            agg.ConfigureAutoUse(AutoUseBar.Combat, 0, xueshaId.Value, 1, false, AutoUseSlotState.SlotGroupGeneral, gameData: catalog));
        var tCleared = tReEquip.AddSeconds(1);
        await runtime.RunPlayerOnceAsync(playerId, tCleared);
        var hpAfterClear = runtime.ExportSnapshot(playerId).State.Actions[0].Expedition!.PlayerHitpoints;

        var tDisabled = tCleared.AddSeconds(6);
        await runtime.RunPlayerOnceAsync(playerId, tDisabled);
        var snap3 = runtime.ExportSnapshot(playerId).State;
        Assert.Equal(CombatExpeditionPhase.Combat, snap3.Actions[0].Expedition!.Phase);
        var buffsAfterDisable = snap3.Actions[0].Expedition!.PlayerState!.Buffs ?? [];
        Assert.DoesNotContain(buffsAfterDisable, b => b.BuffId == "formation.xuesha");
        Assert.DoesNotContain(buffsAfterDisable, b => b.BuffId == "formation.juling");
        Assert.True(snap3.Actions[0].Expedition!.PlayerHitpoints >= hpAfterClear - 1e-9);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-36</c>：单人追忆秘境绑定 <c>LoadoutPreset</c> 时，若当前体力足以支付本档门票，
    /// 必须在 <c>InitialSearch</c> 开启前即完成配装交接（不待 5s 搜寻结束）；若体力不足则保持原穿戴不误切装。
    /// </summary>
    [Fact]
    public async Task SoloDungeon_WithLoadoutPreset_SwitchesBeforeInitialSearchWhenTiliSufficient_AndSkipsWhenInsufficient()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var dungeonId = "dungeon.qingyun-secret-gorge";
        var dungeon = catalog.Dungeons[dungeonId];

        // 挑选一件一级即可穿戴的护甲或武器构造战斗配装预设
        var equipId = catalog.RawEquipments.Keys.First(id =>
            CraftingRecipeRules.MeetsEquipmentRequirement(id, 40, new Dictionary<string, double>(), catalog, out _));
        var slot = JsonRead.Text(catalog.RawEquipments[equipId], "slot")!;
        var presetConfig = new PlayerLoadoutPresetConfig(
            [new PlayerLoadoutPresetEquipment(slot, equipId, 0)],
            [],
            [],
            []);

        // 1) 体力充足（240 >= 30）：推进 1s（仍处 InitialSearch 且尚未扣体）即已完成切装
        var richPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "满体秘境修士", Baseline, catalog.Fingerprint);
        richPlayer.World.NodeId = dungeon.NodeId;
        richPlayer.SkipTutorial();
        richPlayer.Progression.RealmLevel = 40;
        richPlayer.Progression.TiliValue = 240;
        richPlayer.Progression.TiliUpdatedAtUnixSeconds = Baseline.ToUnixTimeSeconds();
        PlayerAttributeResolver.Apply(richPlayer, catalog);
        var richAction = richPlayer.Enqueue(
            new ActionIntent(new ActionId(dungeonId), RepeatCount: 1, Difficulty: 0, PvpEnabled: false, LoadoutPreset: presetConfig),
            Baseline,
            catalog.Actions);

        using (var rtRich = new EcsGameRuntime(catalog, Baseline))
        {
            var id = rtRich.CreatePlayer(richPlayer.ExportState(), [new AssetBalance(richPlayer.PlayerId, new AssetKey(new ItemId(equipId)), 1d, 0)]);
            await rtRich.RunPlayerOnceAsync(id, Baseline.AddSeconds(1));
            var duringSearch = rtRich.ExportSnapshot(id).State;
            Assert.Equal(CombatExpeditionPhase.InitialSearch, duringSearch.Actions[0].Expedition!.Phase);
            Assert.False(duringSearch.Actions[0].Expedition!.DungeonEnergyCharged);
            Assert.Equal(240, duringSearch.Progression.TiliValue);
            Assert.Contains(duringSearch.Loadout.Equipment, e => e.ItemId == equipId);
            Assert.Equal(richAction.Id, duringSearch.Settings.AppliedPresetActionId);

            // 推进越过 5s 搜寻进入首波：体力仅在入波时实扣一次（240 -> 210）
            await rtRich.RunPlayerOnceAsync(id, Baseline.AddSeconds(6));
            var inWave = rtRich.ExportSnapshot(id).State;
            Assert.True(inWave.Actions[0].Expedition!.DungeonEnergyCharged);
            Assert.Equal(210, inWave.Progression.TiliValue);
        }

        // 2) 体力不足（5 < 30）：全程不得切换配装，体力不足退出后仍维持原裸装
        var emptyTiliPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "空体秘境修士", Baseline, catalog.Fingerprint);
        emptyTiliPlayer.World.NodeId = dungeon.NodeId;
        emptyTiliPlayer.SkipTutorial();
        emptyTiliPlayer.Progression.RealmLevel = 40;
        emptyTiliPlayer.Progression.TiliValue = 5;
        emptyTiliPlayer.Progression.TiliUpdatedAtUnixSeconds = Baseline.ToUnixTimeSeconds();
        PlayerAttributeResolver.Apply(emptyTiliPlayer, catalog);
        emptyTiliPlayer.Enqueue(
            new ActionIntent(new ActionId(dungeonId), RepeatCount: 1, Difficulty: 0, PvpEnabled: false, LoadoutPreset: presetConfig),
            Baseline,
            catalog.Actions);

        using (var rtPoor = new EcsGameRuntime(catalog, Baseline))
        {
            var id = rtPoor.CreatePlayer(emptyTiliPlayer.ExportState(), [new AssetBalance(emptyTiliPlayer.PlayerId, new AssetKey(new ItemId(equipId)), 1d, 0)]);
            await rtPoor.RunPlayerOnceAsync(id, Baseline.AddSeconds(1));
            Assert.Empty(rtPoor.ExportSnapshot(id).State.Loadout.Equipment);
            await rtPoor.RunPlayerOnceAsync(id, Baseline.AddSeconds(6));
            var endedState = rtPoor.ExportSnapshot(id).State;
            Assert.Empty(endedState.Actions);
            Assert.Empty(endedState.Loadout.Equipment);
            Assert.Null(endedState.Settings.AppliedPresetActionId);
        }
    }

    /// <summary>
    /// <c>GA-FIX-20261213-37</c>：组队野外讨伐中队友在战内阵亡后复活时，
    /// 既要即时重获队长在途未过期的 <c>300s</c> 全队阵盘 Buff，也要由 <see cref="UnitChannel.Alive"/> 同刻唤醒其自身尚未激活的无条件阵盘。
    /// </summary>
    [Fact]
    public async Task PartyCombat_AllyInBattleRespawn_ReappliesActiveTeamFormationAndWakesOwnUnconditionalFormation()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatAction = catalog.Actions.All.First(a =>
            a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatAction.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var encounterId = catalog.WorldGraph.Nodes.First(n => n.Id == nodeId).EncounterIds
            .First(eid => catalog.CombatEncounters[eid].PlayerRespawnSeconds > 0);
        var encounterDef = catalog.CombatEncounters[encounterId];

        var teamFormationId = new ItemId("item.mizong-formation-disk");     // formation.mizong (teamWide: true, 300s)
        var personalFormationId = new ItemId("item.tianlei-formation-disk"); // formation.tianlei (teamWide: false, 300s)

        var leader = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "护阵队长", Baseline, catalog.Fingerprint);
        leader.World.NodeId = nodeId;
        leader.SkipTutorial();
        leader.Progression.RealmLevel = 40;
        PlayerAttributeResolver.Apply(leader, catalog);
        leader.Resources.Hitpoints = 200_000d;
        leader.Resources.Manapoints = 20_000d;
        leader.ConfigureAutoUse(AutoUseBar.Combat, 0, teamFormationId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);

        var ally = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "复活阵修", Baseline, catalog.Fingerprint);
        ally.World.NodeId = nodeId;
        ally.SkipTutorial();
        ally.Progression.RealmLevel = 40;
        PlayerAttributeResolver.Apply(ally, catalog);
        ally.Resources.Hitpoints = 200_000d;
        ally.Resources.Manapoints = 20_000d;
        ally.ConfigureAutoUse(AutoUseBar.Combat, 0, personalFormationId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);

        var rawLeader = leader.CaptureActionParticipantSnapshot(catalog);
        var leaderSnap = rawLeader with
        {
            InitialHitpoints = 200_000d,
            Stats = rawLeader.Stats with { MaxHitpoints = 200_000d, AttackPower = 0.1d, SpellAttack = 0.1d },
        };
        // 构造队友以 0 HP 倒地态随队入波（排定战内复活计时器），入波瞬间因死亡不挂阵盘也不消耗个人天雷阵盘
        var rawAlly = ally.CaptureActionParticipantSnapshot(catalog);
        var allySnap = rawAlly with
        {
            InitialHitpoints = 0d,
            Stats = rawAlly.Stats with { MaxHitpoints = 200_000d, AttackPower = 0.1d, SpellAttack = 0.1d },
        };

        var spec = new ActionParticipationSpec(
            "sess-r43-ally-respawn-formation",
            encounterId,
            nodeId,
            Seed: 20261213L,
            SearchSpeedPoints: 0d,
            StartedAtUnixSeconds: Baseline.ToUnixTimeMilliseconds() / 1000d,
            Members: [leaderSnap, allySnap])
        {
            ActionId = combatAction.Id,
        };

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var balances = new[]
        {
            new AssetBalance(leader.PlayerId, new AssetKey(teamFormationId), 2d, 0),
            new AssetBalance(ally.PlayerId, new AssetKey(personalFormationId), 2d, 0),
        };
        var (session, _) = await runtime.CreateParticipationAsync(spec, balances);

        // 1) 推进至波次刚入场：队长已开启迷踪阵盘，倒地队友未挂迷踪阵且未消耗天雷阵盘
        var searchSeconds = session.Export().Expedition!.PhaseDurationSeconds;
        var entryAt = Baseline.AddSeconds(searchSeconds);
        await runtime.AdvanceParticipationAsync(session, entryAt, ending: false);
        var entryDeltas = session.TakeAssetDeltas();
        Assert.Contains(entryDeltas, d => d.PlayerId == leader.PlayerId && d.Asset.ItemId == teamFormationId && d.QuantityDelta == -1d);
        Assert.DoesNotContain(entryDeltas, d => d.PlayerId == ally.PlayerId && d.Asset.ItemId == personalFormationId);

        var deadAllyState = session.Export().Expedition!.Allies!.Single(a => a.MemberIndex == 1).State;
        Assert.Equal(0d, deadAllyState.Hitpoints, 9);
        Assert.DoesNotContain(deadAllyState.Buffs ?? [], b => b.BuffId == "formation.mizong");

        // 2) 推进越过战内复活时长（PlayerRespawnSeconds + 0.5s）：队友复活瞬间重获在途迷踪阵，且同刻唤醒自身天雷阵盘
        var afterRespawnAt = entryAt.AddSeconds(encounterDef.PlayerRespawnSeconds + 0.5d);
        await runtime.AdvanceParticipationAsync(session, afterRespawnAt, ending: false);
        var respawnDeltas = session.TakeAssetDeltas();
        Assert.Contains(respawnDeltas, d => d.PlayerId == ally.PlayerId && d.Asset.ItemId == personalFormationId && d.QuantityDelta == -1d);

        var revivedAllyState = session.Export().Expedition!.Allies!.Single(a => a.MemberIndex == 1).State;
        Assert.True(revivedAllyState.Hitpoints > 0d);
        var revivedBuffs = revivedAllyState.Buffs ?? [];
        Assert.Contains(revivedBuffs, b => b.BuffId == "formation.mizong");
        Assert.Contains(revivedBuffs, b => b.BuffId == "formation.tianlei");
    }
}
