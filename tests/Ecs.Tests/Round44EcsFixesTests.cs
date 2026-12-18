using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 第 44 轮 ECS 战斗与跨波作用域回归单测（<c>GA-FIX-20261213-48</c>、<c>GA-FIX-20261213-50</c>）：
/// 1. 单人讨伐仅携带 <c>trait.shengjizhanfang</c>（无 <c>双极</c>）时，第 1 波波末累积的 <c>buff.shengjizhanfang</c> 仅存入行动私有 <c>SoloConversionCarry</c>（不污染角色全局 <c>Combat.Buffs</c>），并在同行动第 2 波 <c>t = 1.0s</c> 正常继承引爆；
/// 2. 波间编辑不影响当前行动；妖王装配或快照中确实不含生机绽放时，清除残留层数且不引爆。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round44EcsFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 13, 11, 0, 0, TimeSpan.Zero);
    private const double BossSandbagMaxHp = 10_000_000d;

    /// <summary>
    /// <c>GA-FIX-20261213-48</c>：单人仅装备「血气化盾 + 生机绽放」（无双极功法）时，第 1 波波末余盾转疗叠出的 <c>buff.shengjizhanfang</c>
    /// 不写入全局 <c>Combat.Buffs</c>，而经 <c>SoloConversionCarry</c> 跨入第 2 波并在 <c>t = 1.0s</c> 对敌方触发「生机绽放」术法爆发伤害。
    /// </summary>
    [Fact]
    public async Task SoloPve_ShengjiZhanfangWithoutShuangji_CarriesViaSoloActionScopeAndDetonatesInWave2()
    {
        var (catalog, combatAction) = BuildSandbagCatalog();
        var player = CreateWave1FinishingShengjiPlayer(catalog, combatAction, "跨波绽放修士");

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var playerId = runtime.CreatePlayer(player.ExportState(), []);

        // 第 1 波从 4.5s 推进 1.0s 至 5.5s：t=5.0s 血气化盾建盾，t=5.5s 普攻收尾斩杀 1 HP 残血怪，触发波末余盾转疗叠层并进入 Search 相位
        var wave1ClearAt = Baseline.AddSeconds(1.0);
        await runtime.RunPlayerOnceAsync(playerId, wave1ClearAt);
        _ = runtime.DrainSimulationEvents(playerId);

        var afterWave1 = runtime.ExportSnapshot(playerId).State;
        var searchExp = afterWave1.Actions[0].Expedition!;
        Assert.Equal(CombatExpeditionPhase.Search, searchExp.Phase);
        Assert.DoesNotContain(afterWave1.Combat.Buffs.Buffs, b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
        Assert.NotNull(searchExp.SoloConversionCarry);
        var carriedShengji = Assert.Single(
            searchExp.SoloConversionCarry!.Buffs,
            b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
        Assert.True(carriedShengji.Stacks > 0);

        // 验证波中快照切入斗法提取与角色级剥离一致性
        var midWaveExtracted = AttackConversionRules.ExtractFromCombatSnapshot(
        [
            new CombatBuffState(CombatTraitRules.ShengjiZhanfangBuffId, CombatTraitRules.BattleLifetimeSeconds, carriedShengji.Stacks, "生机绽放")
        ], 3.0);
        Assert.NotNull(midWaveExtracted);
        Assert.Contains(midWaveExtracted!.Buffs, b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId && b.Stacks == carriedShengji.Stacks);
        Assert.Empty(AttackConversionRules.WithoutConversion(midWaveExtracted!).Buffs);

        // 推进完剩余 Search 读条 + 第 2 波前 1.2s（跨越第 2 波 t = 1.0s 整秒引爆点；10,000,000 HP 木桩存活）
        var searchRemaining = searchExp.PhaseDurationSeconds - searchExp.PhaseElapsedSeconds;
        var wave2After1s = wave1ClearAt.AddSeconds(searchRemaining + 1.2);
        await runtime.RunPlayerOnceAsync(playerId, wave2After1s);

        var wave2Events = runtime.DrainSimulationEvents(playerId);
        Assert.Contains(wave2Events, e => e.Code == "combat.skill" && e.Message.Contains("生机绽放", StringComparison.Ordinal));

        var inWave2 = runtime.ExportSnapshot(playerId).State;
        var wave2Exp = inWave2.Actions[0].Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, wave2Exp.Phase);
        Assert.True(wave2Exp.Enemies![0].State.Hitpoints < BossSandbagMaxHp);
        Assert.DoesNotContain(wave2Exp.PlayerState!.Buffs ?? [], b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-50</c>：仅妖王实际切换至火神装配时清除残留层数，不能同时获得火神和生机绽放伤害。
    /// </summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SoloPve_OnlyBossPresetChangesShengjiZhanfangBetweenWaves(bool switchAtBoss)
    {
        var (catalog, combatAction) = BuildSandbagCatalog();
        var player = CreateWave1FinishingShengjiPlayer(catalog, combatAction, "禁白嫖修士", switchAtBoss);

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var playerId = runtime.CreatePlayer(player.ExportState(), []);

        // 第 1 波收尾进入 Search，确认 SoloConversionCarry 已攒有生机绽放层数
        var wave1ClearAt = Baseline.AddSeconds(1.0);
        await runtime.RunPlayerOnceAsync(playerId, wave1ClearAt);
        _ = runtime.DrainSimulationEvents(playerId);

        var afterWave1 = runtime.ExportSnapshot(playerId).State;
        var searchExp = afterWave1.Actions[0].Expedition!;
        Assert.Contains(
            searchExp.SoloConversionCarry!.Buffs,
            b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId && b.Stacks > 0);

        // 波间搜寻期内卸下 trait.shengjizhanfang，改挂 trait.huoshen
        runtime.MutatePlayer(playerId, agg =>
        {
            agg.Progression.SetTraits([CombatTraitRules.XueqihuadunTraitId, CombatTraitRules.HuoshenTraitId]);
            PlayerAttributeResolver.Apply(agg, catalog);
        });

        // 推进至第二波引爆点，编辑态均为火神，战斗内只有预选妖王装配时才会换掉生机绽放。
        var searchRemaining = searchExp.PhaseDurationSeconds - searchExp.PhaseElapsedSeconds;
        var wave2After1s = wave1ClearAt.AddSeconds(searchRemaining + 1.2);
        await runtime.RunPlayerOnceAsync(playerId, wave2After1s);

        var wave2Events = runtime.DrainSimulationEvents(playerId);
        Assert.Equal(!switchAtBoss, wave2Events.Any(e => e.Message.Contains("生机绽放", StringComparison.Ordinal)));

        var inWave2 = runtime.ExportSnapshot(playerId).State;
        var wave2Exp = inWave2.Actions[0].Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, wave2Exp.Phase);
        Assert.Contains(CombatTraitRules.HuoshenTraitId, inWave2.Progression.TraitIds!);
        Assert.Equal(switchAtBoss, wave2Exp.PlayerState!.Traits.Ids.Contains(CombatTraitRules.HuoshenTraitId));
        Assert.Equal(!switchAtBoss, wave2Exp.PlayerState.Traits.Ids.Contains(CombatTraitRules.ShengjiZhanfangTraitId));
        Assert.DoesNotContain(wave2Exp.PlayerState!.Buffs ?? [], b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
    }

    [Fact]
    public async Task SoloPve_SnapshotWithoutShengjiZhanfangClearsStacksWithoutBurstDamage()
    {
        var (catalog, combatAction) = BuildSandbagCatalog();
        // 再验证快照恢复防线：即便战中快照人为带有残留 buff.shengjizhanfang 而面板无该特质（下次普攻排在 10.0s），跨过 1.0s 整秒亦只清层零伤害
        var restoredPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "快照防线修士", Baseline, catalog.Fingerprint);
        restoredPlayer.SkipTutorial();
        restoredPlayer.Progression.RealmLevel = 60;
        restoredPlayer.Progression.UnlockedTraits[CombatTraitRules.HuoshenTraitId] =
            new TraitProgressState(CombatTraitRules.HuoshenTraitId, 1, 0);
        restoredPlayer.Progression.SetTraits([CombatTraitRules.HuoshenTraitId]);
        PlayerAttributeResolver.Apply(restoredPlayer, catalog);
        var head = restoredPlayer.Enqueue(new ActionIntent(combatAction.Id, RepeatCount: -1), Baseline, catalog.Actions);
        head.Expedition = new CombatExpeditionState(
            EncounterId: combatAction.CombatEncounterId!,
            Phase: CombatExpeditionPhase.Combat,
            PhaseElapsedSeconds: 0,
            PhaseDurationSeconds: 0,
            Seed: 999L,
            BattleElapsedSeconds: 0.5,
            PlayerHitpoints: restoredPlayer.Resources.MaxHitpoints,
            PlayerManapoints: restoredPlayer.Resources.MaxManapoints,
            PlayerNextAttackAtSeconds: 10.0,
            PlayerAttackCount: 0,
            PlayerThreat: 0,
            Outcome: CombatOutcome.Running,
            WaveNumber: 1,
            Enemies:
            [
                new ExpeditionEnemyState(
                    "enemy.round44-target",
                    new CombatantSnapshot(BossSandbagMaxHp, 0, 10.0, 0, 0),
                    null,
                    0)
            ])
        {
            OriginNodeId = restoredPlayer.World.NodeId,
            PlayerState = new CombatantSnapshot(
                restoredPlayer.Resources.MaxHitpoints,
                restoredPlayer.Resources.MaxManapoints,
                10.0,
                0,
                0)
            {
                Traits = new CombatTraitState([CombatTraitRules.HuoshenTraitId], null),
                Buffs =
                [
                    new CombatBuffState(
                        CombatTraitRules.ShengjiZhanfangBuffId,
                        CombatTraitRules.BattleLifetimeSeconds,
                        5000,
                        "生机绽放")
                ],
            },
        };

        using var snapshotRuntime = new EcsGameRuntime(catalog, Baseline);
        var restoredId = snapshotRuntime.CreatePlayer(restoredPlayer.ExportState(), []);
        await snapshotRuntime.RunPlayerOnceAsync(restoredId, Baseline.AddSeconds(1.0));

        var afterTick = snapshotRuntime.ExportSnapshot(restoredId).State;
        var afterTickExp = afterTick.Actions[0].Expedition!;
        Assert.Equal(BossSandbagMaxHp, afterTickExp.Enemies![0].State.Hitpoints, 6);
        Assert.DoesNotContain(afterTickExp.PlayerState!.Buffs ?? [], b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
    }

    private static PlayerAggregate CreateWave1FinishingShengjiPlayer(
        GameDataCatalog catalog,
        ActionDefinition combatAction,
        string name, bool switchAtBoss = false)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), name, Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        player.Progression.RealmLevel = 60;
        player.Progression.CombatExperience = 100_000;
        player.Progression.UnlockedTraits[CombatTraitRules.XueqihuadunTraitId] =
            new TraitProgressState(CombatTraitRules.XueqihuadunTraitId, 1, 0);
        player.Progression.UnlockedTraits[CombatTraitRules.ShengjiZhanfangTraitId] =
            new TraitProgressState(CombatTraitRules.ShengjiZhanfangTraitId, 1, 0);
        player.Progression.UnlockedTraits[CombatTraitRules.HuoshenTraitId] =
            new TraitProgressState(CombatTraitRules.HuoshenTraitId, 1, 0);
        player.Progression.SetTraits([CombatTraitRules.XueqihuadunTraitId, CombatTraitRules.ShengjiZhanfangTraitId]);
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;

        var current = PlayerLoadoutPresets.Capture(player, catalog);
        var boss = current with { TraitIds = [CombatTraitRules.XueqihuadunTraitId, CombatTraitRules.HuoshenTraitId] };
        var head = player.Enqueue(new ActionIntent(combatAction.Id, RepeatCount: -1,
            LoadoutPreset: switchAtBoss ? current with { UseCurrent = true, BossPreset = boss } : null), Baseline, catalog.Actions);
        head.Expedition = new CombatExpeditionState(
            EncounterId: combatAction.CombatEncounterId!,
            Phase: CombatExpeditionPhase.Combat,
            PhaseElapsedSeconds: 0,
            PhaseDurationSeconds: 0,
            Seed: 4401L,
            BattleElapsedSeconds: 4.5,
            PlayerHitpoints: player.Resources.MaxHitpoints,
            PlayerManapoints: player.Resources.MaxManapoints,
            PlayerNextAttackAtSeconds: 5.5,
            PlayerAttackCount: 1,
            PlayerThreat: 0,
            Outcome: CombatOutcome.Running,
            WaveNumber: 1,
            Enemies:
            [
                new ExpeditionEnemyState(
                    "enemy.round44-target",
                    new CombatantSnapshot(1d, 0d, 100d, 0, 0),
                    null,
                    0)
            ])
        {
            OriginNodeId = player.World.NodeId,
            PlayerState = new CombatantSnapshot(
                player.Resources.MaxHitpoints,
                player.Resources.MaxManapoints,
                5.5,
                1,
                0)
            {
                Traits = new CombatTraitState(
                    [CombatTraitRules.XueqihuadunTraitId, CombatTraitRules.ShengjiZhanfangTraitId],
                    null),
            },
        };
        return player;
    }

    private static (GameDataCatalog Catalog, ActionDefinition Action) BuildSandbagCatalog()
    {
        var embedded = GameDataCatalog.LoadEmbedded();
        var targetMonster = new CombatMonsterDefinition(
            "enemy.round44-target",
            "试剑巨桩",
            1,
            1,
            CombatMonsterRank.Minion,
            CombatantStats.Create(BossSandbagMaxHp, 0, 0, 10, accuracy: 1, evasion: 0),
            [],
            []);
        var encounter = new CombatEncounterDefinition(
            "encounter.round44-shengji",
            "生机试炼",
            1,
            1,
            1,
            SearchSeconds: 2,
            RespawnSeconds: 2,
            PlayerRespawnSeconds: 10,
            [new CombatSpawnDefinition(targetMonster.Id, 1, 1)],
            [],
            [targetMonster.Id],
            2);
        var action = new ActionDefinition(
            new ActionId("combat.round44-shengji"),
            "生机讨伐",
            ActionKind.Combat,
            0,
            new Dictionary<ItemId, double>(),
            [],
            ExecutionKind: ActionExecutionKind.CombatEncounter,
            CombatEncounterId: encounter.Id);
        var catalog = new GameDataCatalog(
            embedded.ContentVersion,
            embedded.Fingerprint,
            new ActionCatalog([action]),
            abilities: embedded.Abilities,
            items: embedded.Items,
            rawItems: embedded.RawItems,
            rawEquipments: embedded.RawEquipments,
            combatMonsters: new Dictionary<string, CombatMonsterDefinition> { [targetMonster.Id] = targetMonster },
            combatEncounters: new Dictionary<string, CombatEncounterDefinition> { [encounter.Id] = encounter },
            baseAttributes: embedded.BaseAttributes,
            expectedAttributes: embedded.ExpectedAttributes,
            realmProgression: embedded.RealmProgression);
        return (catalog, action);
    }
}
