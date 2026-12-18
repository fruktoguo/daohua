using System.Text.Json;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 验证战斗消耗品与持续效果的统一时钟分流规则（总纲 §6.2.3）：
/// 1) 携带 5s 回复通道（WallClock，如止血散、顺气丸、聚灵阵盘）在单人/组队寻怪期照常生效并扣减；
/// 2) 纯战斗效果（CombatClock，如神行符、隐身符、迷踪阵盘、破军阵盘等）在单人/组队寻怪期完全冻结。
/// </summary>
public sealed class CombatConsumableClockScopeTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 16, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void CatalogClassifiesRecoveryConsumablesAsWallClockAndCombatOnlyAsCombatClock()
    {
        var catalog = GameDataCatalog.LoadEmbedded();

        // 8 种持续性回复丹药 + 聚灵阵盘均归 WallClock
        foreach (var id in new[]
        {
            "item.zhixue-powder", "item.shunqi-pill", "item.shengji-balm", "item.ningqi-powder",
            "item.huangya-pill", "item.heqi-pill", "item.xuanyuan-pill", "item.peiyuan-pill",
            "item.juling-formation-disk"
        })
        {
            var consumable = catalog.Items[new ItemId(id)].Consumable!;
            Assert.Equal(BuffClockScope.WallClock, consumable.ClockScope);
        }

        // 纯战斗符咒 Buff + 其余 9 座阵盘均归 CombatClock
        foreach (var id in new[]
        {
            "item.shenxing-talisman", "item.yinshen-talisman", "item.tiangang-huti-talisman",
            "item.mizong-formation-disk", "item.jingang-formation-disk", "item.pojun-formation-disk",
            "item.tianlei-formation-disk", "item.xuesha-formation-disk", "item.gengjin-formation-disk",
            "item.fentian-formation-disk", "item.zhenyue-formation-disk", "item.xueji-formation-disk"
        })
        {
            var consumable = catalog.Items[new ItemId(id)].Consumable!;
            Assert.Equal(BuffClockScope.CombatClock, consumable.ClockScope);
        }
    }

    [Fact]
    public void SoloTalismanBuffsFreezeDuringSearchWhileRecoveryPillBuffsContinueTickingAndHealing()
    {
        var catalog = BuildSoloWaveCatalog(searchSeconds: 10, enemyHp: 10);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "青云剑修", Baseline, catalog.Fingerprint);
        player.World.NodeId = "node.clock-test";
        player.Progression.RealmLevel = 20;
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints * 0.5;
        player.Resources.Manapoints = player.Resources.MaxManapoints;

        // 槽 0 挂神行符（CombatClock 60s），槽 1 挂止血散（WallClock 30s，hpRegen +36）
        player.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 0, "item.shenxing-talisman", 1, true, Group: AutoUseSlotState.SlotGroupGeneral));
        player.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 0, "item.zhixue-powder", 1, true, Group: AutoUseSlotState.SlotGroupPotion));
        player.Enqueue(new ActionIntent(new ActionId("combat.clock-test"), -1), Baseline, catalog.Actions);

        var wallet = new AssetWallet(player.PlayerId);
        wallet.Restore([
            new AssetBalance(player.PlayerId, new AssetKey(new ItemId("item.shenxing-talisman")), 5, 0),
            new AssetBalance(player.PlayerId, new AssetKey(new ItemId("item.zhixue-powder")), 5, 0)
        ]);

        // 推进 10s 完成初次寻怪并入战瞬间触发神行符 + 止血散；再推进 3s 打死脆皮怪进入 10s 波间寻怪。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(13), catalog, wallet);
        Assert.Equal(CombatExpeditionPhase.Search, player.Actions[0].Expedition!.Phase);

        // 神行符不进入战外 Active 池，而是冻结在战内跨波携带态 Combat.Buffs 中
        Assert.DoesNotContain(player.Buffs.Active, b => b.BuffId == "buff.shenxing");
        var carriedShenxingAtSearchStart = Assert.Single(player.Combat.Buffs.Buffs, b => b.BuffId == "buff.shenxing");
        Assert.True(carriedShenxingAtSearchStart.RemainingSeconds > 55 && carriedShenxingAtSearchStart.RemainingSeconds <= 60);

        // 止血散归 WallClock：写入战外 Active 池并在寻怪期持续回血与倒计时
        var activeZhixueBefore = Assert.Single(player.Buffs.Active, b => b.BuffId == "buff.zhixue");
        var hpBeforeSearch = player.Resources.Hitpoints;

        // 在波间寻怪期内推进 6s（跨过 1 次 5s 自然回复，但仍在寻怪中）
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(19), catalog, wallet);
        Assert.Equal(CombatExpeditionPhase.Search, player.Actions[0].Expedition!.Phase);

        // 神行符剩余战斗秒数在寻怪期一毫秒未减！
        var carriedShenxingMidSearch = Assert.Single(player.Combat.Buffs.Buffs, b => b.BuffId == "buff.shenxing");
        Assert.Equal(carriedShenxingAtSearchStart.RemainingSeconds, carriedShenxingMidSearch.RemainingSeconds, 9);

        // 止血散在寻怪期按墙钟正常流逝并生效回血
        var baseHpRegen = PlayerAttributeResolver.Resolve(player.ExportState() with { Buffs = [] }, catalog).HpRegen;
        Assert.True(player.Resources.Hitpoints - hpBeforeSearch >= baseHpRegen + 35,
            $"止血散应在寻怪期为 5s 自然回复贡献 +36 气血，实际回复={player.Resources.Hitpoints - hpBeforeSearch}");
        Assert.Equal(activeZhixueBefore.ExpiresAtUnixSeconds,
            Assert.Single(player.Buffs.Active, b => b.BuffId == "buff.zhixue").ExpiresAtUnixSeconds, 6);
    }

    [Fact]
    public void SoloJulingFormationRegensAndDrainsDuringSearchWhileMizongFreezes()
    {
        var catalog = BuildSoloWaveCatalog(searchSeconds: 10, enemyHp: 1_000_000);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "阵修", Baseline, catalog.Fingerprint);
        player.World.NodeId = "node.clock-test";
        player.Progression.RealmLevel = 10;
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Manapoints = 0;

        // 同时装备已开启的聚灵阵盘（WallClock，剩余 20s）与迷踪阵盘（CombatClock，剩余 20s）
        player.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 0, "item.juling-formation-disk", 1, true,
            RemainingDurationSeconds: 20, Group: AutoUseSlotState.SlotGroupGeneral));
        player.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 1, "item.mizong-formation-disk", 1, true,
            RemainingDurationSeconds: 20, Group: AutoUseSlotState.SlotGroupGeneral));
        player.Enqueue(new ActionIntent(new ActionId("combat.clock-test"), -1), Baseline, catalog.Actions);

        var baseMpRegen = PlayerAttributeResolver.Resolve(player, catalog).MpRegen;
        var expectedJulingMpRegen = (baseMpRegen + 5) * 1.3;

        // 推进 6s 仍在 10s 初次寻怪中（触发 t=5s 一次自然回复）
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(6), catalog);
        Assert.Equal(CombatExpeditionPhase.InitialSearch, player.Actions[0].Expedition!.Phase);

        var julingSlot = Assert.Single(player.Settings.AutoUseSlots, s => s.ItemId == "item.juling-formation-disk");
        var mizongSlot = Assert.Single(player.Settings.AutoUseSlots, s => s.ItemId == "item.mizong-formation-disk");
        Assert.Equal(14d, julingSlot.RemainingDurationSeconds, 6);
        Assert.Equal(20d, mizongSlot.RemainingDurationSeconds, 6);
        Assert.Equal(Math.Min(player.Resources.MaxManapoints, expectedJulingMpRegen), player.Resources.Manapoints, 6);
    }

    [Fact]
    public void SoloJulingExactBoundaryDepletionParityAcrossSplitWindows()
    {
        var catalog = BuildSoloWaveCatalog(searchSeconds: 10, enemyHp: 1_000_000);
        PlayerAggregate Make(double initialRemaining)
        {
            var p = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "聚灵边界", Baseline, catalog.Fingerprint);
            p.World.NodeId = "node.clock-test";
            p.Progression.RealmLevel = 10;
            PlayerAttributeResolver.Apply(p, catalog);
            p.Resources.Manapoints = 0;
            p.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 0, "item.juling-formation-disk", 1, true,
                RemainingDurationSeconds: initialRemaining, Group: AutoUseSlotState.SlotGroupGeneral));
            p.Enqueue(new ActionIntent(new ActionId("combat.clock-test"), -1), Baseline, catalog.Actions);
            return p;
        }

        // Case 1：剩余 3s < 5s -> 在 t=3s 耗尽，t=5s 自然回复只拿基础回蓝，且整窗与拆窗位级一致
        var p3Whole = Make(3);
        var p3Split = Make(3);
        SimulationEngine.AdvanceTo(p3Whole, Baseline.AddSeconds(6), catalog);
        SimulationEngine.AdvanceTo(p3Split, Baseline.AddSeconds(2), catalog);
        SimulationEngine.AdvanceTo(p3Split, Baseline.AddSeconds(4), catalog);
        SimulationEngine.AdvanceTo(p3Split, Baseline.AddSeconds(6), catalog);
        var baseMpRegen = PlayerAttributeResolver.Resolve(p3Whole, catalog).MpRegen;
        Assert.Equal(baseMpRegen, p3Whole.Resources.Manapoints, 6);
        Assert.Equal(p3Whole.Resources.Manapoints, p3Split.Resources.Manapoints, 9);
        Assert.Equal(0d, p3Whole.Settings.AutoUseSlots[0].RemainingDurationSeconds, 9);

        // Case 2：剩余 5s == 5s -> t=5s 这一跳仍吃到聚灵阵盘加成，随后归零，整窗与拆窗位级一致
        var p5Whole = Make(5);
        var p5Split = Make(5);
        SimulationEngine.AdvanceTo(p5Whole, Baseline.AddSeconds(6), catalog);
        SimulationEngine.AdvanceTo(p5Split, Baseline.AddSeconds(2.5), catalog);
        SimulationEngine.AdvanceTo(p5Split, Baseline.AddSeconds(6), catalog);
        var expectedBoosted = (baseMpRegen + 5) * 1.3;
        Assert.Equal(expectedBoosted, p5Whole.Resources.Manapoints, 6);
        Assert.Equal(p5Whole.Resources.Manapoints, p5Split.Resources.Manapoints, 9);
        Assert.Equal(0d, p5Whole.Settings.AutoUseSlots[0].RemainingDurationSeconds, 9);
    }

    [Fact]
    public void PartySessionFreezesCombatFormationsAndTalismansInSearchWhileRecoveryEffectsContinue()
    {
        var catalog = BuildSoloWaveCatalog(searchSeconds: 10, enemyHp: 10);
        var memberA = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "队长", Baseline, catalog.Fingerprint);
        var memberB = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "队友", Baseline, catalog.Fingerprint);
        memberA.Progression.RealmLevel = 20;
        memberB.Progression.RealmLevel = 20;
        PlayerAttributeResolver.Apply(memberA, catalog);
        PlayerAttributeResolver.Apply(memberB, catalog);

        var statsA = CombatantStats.Create(5_000, 1_000, 500, 1.0) with { MaxManapoints = 1_000, HpRegen = 20, MpRegen = 10 };
        var statsB = CombatantStats.Create(5_000, 1_000, 500, 1.0) with { MaxManapoints = 1_000, HpRegen = 20, MpRegen = 10 };
        var snapA = new ActionParticipantSnapshot(
            memberA.PlayerId.Value.ToString("D"), memberA.DisplayName, 20, 0, 0,
            2_500, 100, statsA, [],
            ConsumableSlots:
            [
                new("item.juling-formation-disk", AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 0, 0, 100),
                new("item.mizong-formation-disk", AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 1, 0, 100),
                new("item.shenxing-talisman", AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 2, 0, 0),
                new("item.zhixue-powder", AutoUseBar.Combat, AutoUseSlotState.SlotGroupPotion, 0, 0, 0)
            ]);
        var snapB = new ActionParticipantSnapshot(
            memberB.PlayerId.Value.ToString("D"), memberB.DisplayName, 20, 0, 0,
            2_500, 100, statsB, []);

        var spec = new ActionParticipationSpec("session.clock-scope", "encounter.clock-test", "node.test",
            42, 0, Baseline.ToUnixTimeMilliseconds() / 1000d, [snapA, snapB])
        {
            ActionId = new ActionId("combat.clock-test")
        };

        var wallet = new AssetBalance[]
        {
            new(memberA.PlayerId, new AssetKey(new ItemId("item.shenxing-talisman")), 5, 0),
            new(memberA.PlayerId, new AssetKey(new ItemId("item.zhixue-powder")), 5, 0)
        };
        var engine = ActionParticipationSessionEngine.Create(spec, catalog, wallet);

        // 1) 先推进 6s（处于 10s 初次寻怪中，跨过 t=5s 自然回复）：
        //    聚灵阵盘（WallClock）全队生效回蓝 (10+5)*1.3 = 19.5，并扣减 6s 至 94s；
        //    迷踪阵盘（CombatClock）在寻怪期完全冻结，保持 100s！
        var searchBatch = engine.AdvanceTo(Baseline.AddSeconds(6));
        Assert.Equal(CombatExpeditionPhase.InitialSearch, searchBatch[0].Expedition!.Phase);
        var julingAfterInitSearch = Assert.Single(searchBatch[0].ConsumableSlots!, s => s.ItemId == "item.juling-formation-disk");
        var mizongAfterInitSearch = Assert.Single(searchBatch[0].ConsumableSlots!, s => s.ItemId == "item.mizong-formation-disk");
        Assert.Equal(94d, julingAfterInitSearch.SustainedRemainingSeconds, 6);
        Assert.Equal(100d, mizongAfterInitSearch.SustainedRemainingSeconds, 6);
        Assert.Equal(100d + 19.5, searchBatch[0].Manapoints, 6);
        Assert.Equal(100d + 19.5, searchBatch[1].Manapoints, 6);

        // 2) 推进至 t=13s（入战触发神行符+止血散，瞬间清掉 10 血怪进入第 2 波 10s 寻怪）
        var wave1Done = engine.AdvanceTo(Baseline.AddSeconds(13));
        Assert.Equal(CombatExpeditionPhase.Search, wave1Done[0].Expedition!.Phase);
        var shenxingAtSearch = Assert.Single(wave1Done[0].Buffs.Buffs, b => b.BuffId == "buff.shenxing");
        var zhixueAtSearch = Assert.Single(wave1Done[0].Buffs.Buffs, b => b.BuffId == "buff.zhixue");
        var mizongAtSearch = Assert.Single(wave1Done[0].ConsumableSlots!, s => s.ItemId == "item.mizong-formation-disk");
        var julingAtSearch = Assert.Single(wave1Done[0].ConsumableSlots!, s => s.ItemId == "item.juling-formation-disk");
        var hpBeforeWave2Search = wave1Done[0].Hitpoints;

        // 3) 在第 2 波寻怪期内推进 6s（t=13 -> t=19，跨过 t=15s 自然回复）
        var midWave2Search = engine.AdvanceTo(Baseline.AddSeconds(19));
        Assert.Equal(CombatExpeditionPhase.Search, midWave2Search[0].Expedition!.Phase);

        // 纯战斗：神行符与迷踪阵盘一秒未扣
        Assert.Equal(shenxingAtSearch.RemainingSeconds,
            Assert.Single(midWave2Search[0].Buffs.Buffs, b => b.BuffId == "buff.shenxing").RemainingSeconds, 6);
        Assert.Equal(mizongAtSearch.SustainedRemainingSeconds,
            Assert.Single(midWave2Search[0].ConsumableSlots!, s => s.ItemId == "item.mizong-formation-disk").SustainedRemainingSeconds, 6);

        // 回复类：聚灵阵盘扣 6s、止血散扣 6s 并在 t=15s 给队长额外回 +36 血（20 + 36 = 56）
        Assert.Equal(julingAtSearch.SustainedRemainingSeconds - 6,
            Assert.Single(midWave2Search[0].ConsumableSlots!, s => s.ItemId == "item.juling-formation-disk").SustainedRemainingSeconds, 6);
        Assert.Equal(zhixueAtSearch.RemainingSeconds - 6,
            Assert.Single(midWave2Search[0].Buffs.Buffs, b => b.BuffId == "buff.zhixue").RemainingSeconds, 6);
        Assert.Equal(hpBeforeWave2Search + 20 + 36, midWave2Search[0].Hitpoints, 6);

        // 4) 拆窗与检查点恢复一致性验证
        var restored = ActionParticipationSessionEngine.Restore(engine.Export(), catalog);
        restored.SetWorkingWallet(wallet);
        var fromRestored = restored.AdvanceTo(Baseline.AddSeconds(26));
        var fromContinuous = engine.AdvanceTo(Baseline.AddSeconds(26));
        Assert.Equal(fromContinuous[0].Hitpoints, fromRestored[0].Hitpoints, 9);
        Assert.Equal(fromContinuous[0].Manapoints, fromRestored[0].Manapoints, 9);
        Assert.Equal(
            Assert.Single(fromContinuous[0].ConsumableSlots!, s => s.ItemId == "item.mizong-formation-disk").SustainedRemainingSeconds,
            Assert.Single(fromRestored[0].ConsumableSlots!, s => s.ItemId == "item.mizong-formation-disk").SustainedRemainingSeconds, 9);
    }

    [Fact]
    public async Task SoloSearchReloadKeepsFrozenConsumableWithoutOverwritingEditedSlot()
    {
        var catalog = BuildSoloWaveCatalog(10, 1_000_000);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "冻结重载", Baseline, catalog.Fingerprint);
        player.World.NodeId = "node.clock-test";
        player.Progression.RealmLevel = 10;
        PlayerAttributeResolver.Apply(player, catalog);
        const string disk = "item.juling-formation-disk";
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, disk, 1, true, AutoUseSlotState.SlotGroupGeneral);
        var key = new AssetKey(new ItemId(disk));
        AssetBalance[] wallet = [new(player.PlayerId, key, 1, 0)];
        PlayerAggregateState search;
        using (var first = new EcsGameRuntime(catalog, Baseline))
        {
            var id = first.CreatePlayer(player, wallet);
            first.EnqueueActionIntent(id, new ActionIntent(new ActionId("combat.clock-test"), -1,
                LoadoutPreset: new([], [], [], [], UseCurrent: true)), Guid.NewGuid());
            await first.RunPlayerOnceAsync(id, Baseline.AddSeconds(1));
            search = first.ExportSnapshot(id).State;
        }
        var frozen = Assert.Single(search.Actions).FrozenLoadout!;
        Assert.Equal(disk, Assert.Single(frozen.AutoUseSlots).ItemId);
        using var resumed = new EcsGameRuntime(catalog, search.LastSimulatedAt);
        var restored = resumed.CreatePlayer(search with { Settings = search.Settings with { AutoUseSlots = [] } }, wallet);
        await resumed.RunPlayerOnceAsync(restored, Baseline.AddSeconds(10));
        var entered = resumed.ExportSnapshot(restored).State;
        var duration = catalog.Items[key.ItemId].Consumable!.DurationSeconds;
        Assert.Equal(duration, Assert.Single(entered.Actions[0].FrozenLoadout!.CombatClocks!).RemainingDurationSeconds);
        Assert.Equal(0d, resumed.GetAssetBalances(restored).GetValueOrDefault(key));
        using var battle = new EcsGameRuntime(catalog, entered.LastSimulatedAt);
        var loaded = battle.CreatePlayer(entered, wallet);
        await battle.RunPlayerOnceAsync(loaded, Baseline.AddSeconds(11));
        var state = battle.ExportSnapshot(loaded).State;
        Assert.DoesNotContain(state.Settings.AutoUseSlots!, slot => slot.ItemId is not null || slot.Enabled);
        Assert.Equal(1d, battle.GetAssetBalances(loaded).GetValueOrDefault(key));
        Assert.Equal(duration - 1, Assert.Single(state.Actions[0].FrozenLoadout!.CombatClocks!).RemainingDurationSeconds, 6);
        Assert.Contains(Assert.Single(state.Actions).Expedition!.PlayerState!.Buffs!, b => b.BuffId == "formation.juling");
    }

    [Fact]
    public void NestedCombatLoadoutsKeepDistinctClocksAndEditedBinding()
    {
        var catalog = BuildSoloWaveCatalog(10, 10);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "嵌套切换", Baseline, catalog.Fingerprint);
        player.Progression.RealmLevel = 20;
        var normal = new AutoUseSlotState(AutoUseBar.Combat, 0, "item.juling-formation-disk", 1, true, 20);
        var boss = normal with { ItemId = "item.mizong-formation-disk", RemainingDurationSeconds = 12 };
        player.Settings.AutoUseSlots.Add(boss);
        var preset = PlayerLoadoutPresets.Capture(player, catalog);
        player.Settings.AutoUseSlots[0] = normal;
        player.Enqueue(new ActionIntent(new ActionId("combat.clock-test"), -1,
            LoadoutPreset: new([], [], [], [], BossPreset: preset, UseCurrent: true)), Baseline, catalog.Actions);
        var action = player.Actions[0];
        CombatLoadouts.Freeze(player, action, catalog, _ => 1);
        player.Settings.AutoUseSlots[0] = boss;
        using (CombatLoadouts.Enter(player, action.FrozenLoadout, catalog))
        {
            player.Settings.AutoUseSlots[0] = normal with { RemainingDurationSeconds = 17 };
            using (CombatLoadouts.Enter(player, action.FrozenLoadout!.BossPreset, catalog))
            {
                Assert.Equal(boss.ItemId, player.Settings.AutoUseSlots[0].ItemId);
                player.Settings.AutoUseSlots[0] = boss with { RemainingDurationSeconds = 9 };
            }
            Assert.Equal(17, player.Settings.AutoUseSlots[0].RemainingDurationSeconds);
        }
        Assert.Equal(boss with { RemainingDurationSeconds = 9 }, player.Settings.AutoUseSlots[0]);
        using (CombatLoadouts.Enter(player, action.FrozenLoadout, catalog))
            Assert.Equal(17, player.Settings.AutoUseSlots[0].RemainingDurationSeconds);
    }

    [Fact]
    public void PartyBossRoundAndReloadUseMemberVariantOnlyDuringBattle()
    {
        var catalog = BuildSoloWaveCatalog(10, 10, bossInterval: 2);
        var stats = CombatantStats.Create(5000, 1000, 500, 1) with { MaxManapoints = 1000 };
        var member = new ActionParticipantSnapshot(PlayerId.New().Value.ToString("D"), "队长", 20, 0, 0, 1000, 100, stats, []);
        var boss = member with { Stats = stats with { AttackIntervalSeconds = 3 } };
        var spec = new ActionParticipationSpec("session.round", "encounter.clock-test", "node.test", 42, 0,
            Baseline.ToUnixTimeSeconds(), [member with { BossLoadout = boss }]) { ActionId = new ActionId("combat.clock-test") };
        var engine = ActionParticipationSessionEngine.Create(spec, catalog, []);
        var first = engine.AdvanceTo(Baseline.AddSeconds(10))[0].Expedition!;
        Assert.Equal(1, first.PlayerNextAttackAtSeconds, 6);
        var search = engine.AdvanceTo(Baseline.AddSeconds(13))[0].Expedition!;
        var entry = Baseline.AddSeconds(13 + search.PhaseDurationSeconds - search.PhaseElapsedSeconds);
        var second = engine.AdvanceTo(entry)[0].Expedition!;
        Assert.Equal(2, second.WaveNumber);
        Assert.Equal(3, second.PlayerNextAttackAtSeconds, 6);
        var resumed = ActionParticipationSessionEngine.Restore(engine.Export(), catalog);
        var after = resumed.AdvanceTo(entry.AddSeconds(4))[0].Expedition!;
        Assert.Equal(CombatExpeditionPhase.Search, after.Phase);
        var next = entry.AddSeconds(4 + after.PhaseDurationSeconds - after.PhaseElapsedSeconds);
        Assert.Equal(1, resumed.AdvanceTo(next)[0].Expedition!.PlayerNextAttackAtSeconds, 6);
    }

    private static GameDataCatalog BuildSoloWaveCatalog(double searchSeconds, double enemyHp, int bossInterval = 0)
    {
        var baseCatalog = GameDataCatalog.LoadEmbedded();
        var actionId = new ActionId("combat.clock-test");
        var actions = new ActionCatalog(
        [
            .. baseCatalog.Actions.All,
            new ActionDefinition(actionId, "时钟测试讨伐", ActionKind.Combat, 0,
                new Dictionary<ItemId, double>(), [],
                ExecutionKind: ActionExecutionKind.CombatEncounter,
                CombatEncounterId: "encounter.clock-test")
        ]);
        var monsters = new Dictionary<string, CombatMonsterDefinition>(baseCatalog.CombatMonsters, StringComparer.Ordinal)
        {
            ["monster.clock-dummy"] = new("monster.clock-dummy", "木桩妖兽", 1, 1, CombatMonsterRank.Minion,
                CombatantStats.Create(enemyHp, 100, 1, 10.0), [], [])
        };
        var encounters = new Dictionary<string, CombatEncounterDefinition>(baseCatalog.CombatEncounters, StringComparer.Ordinal)
        {
            ["encounter.clock-test"] = new("encounter.clock-test", "时钟测试遭遇", 1, 1, 1,
                searchSeconds, searchSeconds, 10,
                [new CombatSpawnDefinition("monster.clock-dummy", 1, 1)], [], bossInterval > 0 ? ["monster.clock-dummy"] : [], bossInterval)
        };
        return new GameDataCatalog(
            contentVersion: baseCatalog.ContentVersion,
            fingerprint: baseCatalog.Fingerprint + ".clock-test",
            actions: actions,
            items: baseCatalog.Items,
            rawItems: baseCatalog.RawItems,
            rawEquipments: baseCatalog.RawEquipments,
            combatMonsters: monsters,
            combatEncounters: encounters,
            worldGraph: baseCatalog.WorldGraph,
            baseAttributes: baseCatalog.BaseAttributes,
            expectedAttributes: baseCatalog.ExpectedAttributes,
            abilities: baseCatalog.Abilities,
            duel: baseCatalog.Duel,
            realmProgression: baseCatalog.RealmProgression,
            buildings: baseCatalog.Buildings,
            shopOffers: baseCatalog.ShopOffers,
            dungeons: baseCatalog.Dungeons);
    }
}
