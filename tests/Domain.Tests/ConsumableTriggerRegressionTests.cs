using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 单人即时消耗品（雷击符/丹药）条件求值回归门禁：
/// 1. 怪物阶层条件（target-enemy is-boss/is-elite 与 enemies has-boss/has-elite）真实生效；
/// 2. 非零难度缩放下敌方生命/灵力百分比与伤害判定使用缩放后面板；
/// 3. 战内即时丹药同时落入 ActiveBuff 与战内 Buff 时 buff-stacks 严格计为 1 层且过期归零。
/// </summary>
public sealed class ConsumableTriggerRegressionTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement.Clone();

    private static PlayerAggregate CreatePlayer(string name) =>
        PlayerAggregate.Create(PlayerId.New(), AccountId.New(), name, Baseline, "catalog-a");

    private static AssetWallet CreateWallet(PlayerAggregate player, params (AssetKey Asset, double Quantity)[] balances)
    {
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Restore(balances.Select(balance => new AssetBalance(player.PlayerId, balance.Asset, balance.Quantity, 0)));
        return wallet;
    }

    private static (GameDataCatalog Catalog, ItemId StrikeId, ItemId PillId) BuildCatalog(
        CombatMonsterRank enemyRank,
        double enemyHitpoints = 100_000, JsonElement? castingAbility = null)
    {
        var strike = new ItemId("item.test-leiji");
        var pill = new ItemId("item.test-zhixue");
        var strikeJson = """
            {"id":"item.test-leiji","name":"测试雷击符","kind":"consumable","category":"talisman",
             "consumable":{"usableInActionTypes":["combat"],"cooldownSeconds":60,
             "strike":{"manaCostRatio":0.05,"manaDamageRatio":0.2,"spellAttackRatio":2.0,"element":"wood"}}}
            """;
        var pillJson = """
            {"id":"item.test-zhixue","name":"测试止血散","kind":"consumable","category":"consumable","subCategory":"pill",
             "consumable":{"usableInActionTypes":["combat"],"cooldownSeconds":60,
             "buffs":[{"buffId":"buff.zhixue","name":"止血散·回春","durationSeconds":30,"hpRegen":10,"damageAbsorptionPoints":5}]}}
            """;
        var actions = new ActionCatalog([
            new ActionDefinition(new ActionId("combat.test"), "讨伐测试", ActionKind.Combat, 0,
                new Dictionary<ItemId, double>(), [],
                ExecutionKind: ActionExecutionKind.CombatEncounter, CombatEncounterId: "encounter.test")
        ]);
        var items = new Dictionary<ItemId, ItemDefinition>
        {
            [strike] = new(strike, "测试雷击符", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    Strike: new ConsumableStrike(0.05, 0.2, 2.0, CombatElement.Wood),
                    CooldownSeconds: 60),
                "talisman"),
            [pill] = new(pill, "测试止血散", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    CooldownSeconds: 60),
                "consumable", SubCategory: "pill"),
        };
        var rawItems = new Dictionary<string, JsonElement>
        {
            [strike.Value] = Json(strikeJson),
            [pill.Value] = Json(pillJson),
        };
        var monsters = new Dictionary<string, CombatMonsterDefinition>
        {
            ["enemy.primary"] = new("enemy.primary", "主敌", 1, 1, enemyRank,
                CombatantStats.Create(enemyHitpoints, 0, 0, 2), [],
                castingAbility is { } spell ? [new(spell, Triggers: [])] : [])
        };
        var spawns = new List<CombatSpawnDefinition> { new("enemy.primary", 1, 1) };
        var encounter = new CombatEncounterDefinition("encounter.test", "测试遭遇", 1, 1, 1, 1, 1, 180,
            spawns, [], [], 0);
        var catalog = new GameDataCatalog("test-1", "test-fingerprint", actions,
            items: items, rawItems: rawItems, abilities: castingAbility is { } ability
                ? new Dictionary<string, JsonElement> { [ability.GetProperty("id").GetString()!] = ability } : null,
            combatMonsters: monsters,
            combatEncounters: new Dictionary<string, CombatEncounterDefinition> { [encounter.Id] = encounter });
        return (catalog, strike, pill);
    }

    [Fact]
    public void InstantPill_ReadsSelfAndTargetCastingAtActualEncounterEntry()
    {
        const string castId = "ability.test-channel";
        var spell = Json("""{"id":"ability.test-channel","category":"physical","targetType":"self","shieldMaxHpRatio":0.1,"castMilliseconds":8000}""");
        var (catalog, _, pill) = BuildCatalog(CombatMonsterRank.Boss, castingAbility: spell);
        var player = CreatePlayer("读条丹药");
        player.ReplaceCombatSlots([new(null, 1), new(castId, 1)], [],
            new Dictionary<string, JsonElement[]> { [castId] = [] });
        var wallet = CreateWallet(player, (new AssetKey(pill), 2));
        player.Loadout.ConsumableTriggers[pill.Value] = new[] { "self", "target-enemy" }
            .Select(dependency => JsonSerializer.SerializeToElement(new
            {
                dependency, condition = "casting-ability", comparator = "is-active", abilityId = castId
            })).ToArray();
        player.ConfigureAutoUse("combat", 0, pill.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(2), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.Contains(result.Events, e => e.Code == "auto-use.activated");
        Assert.Equal(1, wallet.Get(new AssetKey(pill)));
        Assert.Equal(0, player.Actions[0].Expedition!.PlayerState!.PendingSkillIndex);
        Assert.Equal(castId, player.Actions[0].Expedition!.Enemies![0].PendingAbilityId);

        // 波中换装后仅用文档快照求值，自己的槽下标仍按本波原来的定格装配解释。
        player.ReplaceCombatSlots([new(null, 1)], []);
        var caster = ActionExecutionRules.BuildConsumableEvalCaster(player, catalog);
        var enemies = ActionExecutionRules.BuildConsumableEvalEnemies(player, catalog, null, out var target);
        Assert.True(SkillTriggerEvaluator.MatchesAll(player.Loadout.ConsumableTriggers[pill.Value], caster, target, [caster], enemies));
    }

    [Fact]
    public void LiveEvaluationIgnoresStaleMirrorAndMatchesCommittedWaveAfterLoadoutChanges()
    {
        const string castId = "ability.test-channel";
        var spell = Json("""{"id":"ability.test-channel","category":"physical","targetType":"self","shieldMaxHpRatio":0.1,"castMilliseconds":8000}""");
        var (catalog, _, _) = BuildCatalog(CombatMonsterRank.Boss, castingAbility: spell);
        var player = CreatePlayer("实时求值");
        player.ReplaceCombatSlots([new(null, 1), new(castId, 1)], [],
            new Dictionary<string, JsonElement[]> { [castId] = [] });
        var action = player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, Difficulty: 2), Baseline, catalog.Actions);
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(2), catalog, CreateWallet(player));
        var old = action.Expedition!;
        var battle = CombatActionRules.RestoreCombatBattle(player, action,
            CombatActionRules.ResolveEncounter(catalog, old.EncounterId), catalog);
        player.ReplaceCombatSlots([new(null, 1)], []);
        battle.ElapsedSeconds += 0.25;
        battle.Player.Hitpoints -= 7;
        battle.Player.Shield = 11;
        battle.Player.SetBuff(new("buff.probe", 60, 5));
        var foe = Assert.Single(battle.Enemies);
        foe.Hitpoints -= 23;
        foe.Threat = 88;
        foe.ThreatBonusPoints = 12;
        foe.Shield = 27;
        foe.SetBuff(new("buff.enemy", 50, 4));

        var live = ActionExecutionRules.BuildConsumableEvalCaster(player, catalog, liveBattle: battle);
        var enemies = ActionExecutionRules.BuildConsumableEvalEnemies(player, catalog, battle, out var target);
        Assert.Same(old, action.Expedition);
        Assert.Same(Assert.Single(enemies), target);
        Assert.Equal(CombatMonsterRank.Boss, target!.Rank);
        Assert.Equal((foe.Hitpoints, 27d, foe.EffectiveThreat, 4d, castId),
            (target.Hitpoints, target.Shield, target.EffectiveThreat, target.BuffStacks("buff.enemy"), target.ProjectedCastingAbilityId));
        Assert.Equal((battle.Player.Hitpoints, 11d, 5d, castId),
            (live.Hitpoints, live.Shield, live.BuffStacks("buff.probe"), live.ProjectedCastingAbilityId));
        Assert.NotNull(live.ProjectedCastingRemainingSeconds);

        action.Expedition = CombatActionRules.CaptureCombatState(battle, old);
        var saved = ActionExecutionRules.BuildConsumableEvalCaster(player, catalog);
        ActionExecutionRules.BuildConsumableEvalEnemies(player, catalog, null, out var restoredTarget);
        Assert.Equal((live.Hitpoints, live.Shield, live.BuffStacks("buff.probe"), live.ProjectedCastingAbilityId, live.ProjectedCastingRemainingSeconds),
            (saved.Hitpoints, saved.Shield, saved.BuffStacks("buff.probe"), saved.ProjectedCastingAbilityId, saved.ProjectedCastingRemainingSeconds));
        Assert.Equal((target.Hitpoints, target.Stats.MaxHitpoints, target.Shield, target.EffectiveThreat, target.ProjectedCastingAbilityId),
            (restoredTarget!.Hitpoints, restoredTarget.Stats.MaxHitpoints, restoredTarget.Shield, restoredTarget.EffectiveThreat, restoredTarget.ProjectedCastingAbilityId));
    }

    [Theory]
    [InlineData("self", "current-hp", "greater-than", 0)]
    [InlineData("target-enemy", "is-boss", "is-active", 0)]
    public void MissedSelfConditionDefersEnemiesUntilLaterStrike(string dependency, string condition, string comparator, int value)
    {
        var (catalog, strike, pill) = BuildCatalog(CombatMonsterRank.Boss);
        var player = CreatePlayer("后续打击");
        var wallet = CreateWallet(player, (new AssetKey(strike), 1), (new AssetKey(pill), 1));
        var action = player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(1), catalog, wallet);
        var old = action.Expedition!;
        var battle = CombatActionRules.RestoreCombatBattle(player, action,
            CombatActionRules.ResolveEncounter(catalog, old.EncounterId), catalog);
        var at = Baseline.AddSeconds(2);
        player.ConfigureAutoUse("combat", 0, pill.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        player.Loadout.ConsumableTriggers[pill.Value] =
            [Json("""{"dependency":"self","condition":"current-hp","comparator":"less-than-equal","value":0}""")];
        Assert.Empty(ActionExecutionRules.ActivateInstantConsumables(player, catalog, wallet, at, new(),
            liveState: battle, wakeDelta: CombatFactDelta.Full));
        Assert.Same(old, action.Expedition);
        player.ConfigureAutoUse("combat", 0, strike.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        player.Loadout.ConsumableTriggers[strike.Value] = [JsonSerializer.SerializeToElement(new { dependency, condition, comparator, value })];
        var spent = ActionExecutionRules.ActivateInstantConsumables(player, catalog, wallet, at, new(),
            liveState: battle, wakeDelta: CombatFactDelta.Full);
        Assert.Equal(strike, Assert.Single(spent).Asset.ItemId);
    }

    [Theory]
    [InlineData(CombatMonsterRank.Boss, """{"dependency":"target-enemy","condition":"is-boss","comparator":"is-active"}""", true)]
    [InlineData(CombatMonsterRank.Minion, """{"dependency":"target-enemy","condition":"is-boss","comparator":"is-active"}""", false)]
    [InlineData(CombatMonsterRank.Elite, """{"dependency":"target-enemy","condition":"is-elite","comparator":"is-active"}""", true)]
    [InlineData(CombatMonsterRank.Minion, """{"dependency":"target-enemy","condition":"is-elite","comparator":"is-active"}""", false)]
    [InlineData(CombatMonsterRank.Boss, """{"dependency":"enemies","condition":"has-boss","comparator":"is-active"}""", true)]
    [InlineData(CombatMonsterRank.Minion, """{"dependency":"enemies","condition":"has-boss","comparator":"is-active"}""", false)]
    [InlineData(CombatMonsterRank.Elite, """{"dependency":"enemies","condition":"has-elite","comparator":"is-active"}""", true)]
    [InlineData(CombatMonsterRank.Minion, """{"dependency":"enemies","condition":"has-elite","comparator":"is-active"}""", false)]
    public void StrikeTalisman_EvaluatesMonsterRankConditionsAccurately(
        CombatMonsterRank enemyRank,
        string triggerJson,
        bool expectedActivated)
    {
        var (catalog, strike, _) = BuildCatalog(enemyRank);
        var player = CreatePlayer("符修");
        player.Loadout.ConsumableTriggers[strike.Value] = [Json(triggerJson)];
        var wallet = CreateWallet(player, (new AssetKey(strike), 1));
        player.ConfigureAutoUse("combat", 0, strike.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(6), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.Equal(expectedActivated, result.Events.Any(e => e.Code == "auto-use.activated"));
        Assert.Equal(expectedActivated ? 0 : 1, wallet.Get(new AssetKey(strike)));
    }

    [Fact]
    public void StrikeTalisman_UsesScaledMonsterStatsUnderDifficultyForPercentageTriggers()
    {
        var (catalog, strike, _) = BuildCatalog(CombatMonsterRank.Minion);
        // 难度 +2 会放大敌人实际生命值：若求值单位忘记做难度缩放，Hitpoints / unscaledMaxHitpoints > 100%，
        // 将错误导致「current-hp-percentage <= 100」与「missing-hp-percentage >= 0」在满血时均为 false。
        var hpTrigger = Json("""{"dependency":"target-enemy","condition":"current-hp-percentage","comparator":"less-than-equal","value":100}""");
        var missingTrigger = Json("""{"dependency":"target-enemy","condition":"missing-hp-percentage","comparator":"greater-than-equal","value":0}""");
        var totalTrigger = Json("""{"dependency":"enemies","condition":"total-hp-percentage","comparator":"less-than-equal","value":100}""");
        var player = CreatePlayer("难度测试");
        player.Loadout.ConsumableTriggers[strike.Value] = [hpTrigger, missingTrigger, totalTrigger];
        var wallet = CreateWallet(player, (new AssetKey(strike), 1));
        player.ConfigureAutoUse("combat", 0, strike.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, Difficulty: 2), Baseline, catalog.Actions);

        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(6), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.Contains(result.Events, e => e.Code == "auto-use.activated");
        Assert.Equal(0, wallet.Get(new AssetKey(strike)));
    }

    [Fact]
    public void InstantBuffPill_CountsSingleBuffStackInCombatAndExpiresCleanly()
    {
        var (catalog, strike, pill) = BuildCatalog(CombatMonsterRank.Boss, enemyHitpoints: 500_000);
        var player = CreatePlayer("丹符双修");
        // 槽 0：止血散（仅在无 buff.zhixue 时使用）；槽 1：雷击符（严格要求 buff.zhixue 层数 == 1）
        // 若存在双计 Bug，吃药后 buff-stacks 变成 2，雷击符永远无法触发。
        player.Loadout.ConsumableTriggers[pill.Value] = [
            Json("""{"dependency":"self","condition":"buff-stacks","buffId":"buff.zhixue","comparator":"equal","value":0}""")
        ];
        player.Loadout.ConsumableTriggers[strike.Value] = [
            Json("""{"dependency":"self","condition":"buff-stacks","buffId":"buff.zhixue","comparator":"equal","value":1}""")
        ];
        var wallet = CreateWallet(player, (new AssetKey(pill), 2), (new AssetKey(strike), 2));
        player.ConfigureAutoUse("combat", 0, pill.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        player.ConfigureAutoUse("combat", 0, strike.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        // 先推进 2 秒，进入战斗后止血散与雷击符应各触发 1 次（且仅 1 次）。
        var first = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(2), catalog, wallet);
        first.AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(1, wallet.Get(new AssetKey(pill)));
        Assert.Equal(1, wallet.Get(new AssetKey(strike)));
        Assert.Single(player.Buffs.Active, b => b.BuffId == "buff.zhixue");

        // 再推进到第 40 秒：buff 30 秒持续期结束且战外 ActiveBuff 已到期。
        var second = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(40), catalog, wallet);
        second.AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.DoesNotContain(player.Buffs.Active, b => b.BuffId == "buff.zhixue");
    }

    [Fact]
    public async Task InstantHealPill_DoesNotReviveDownedPlayerMidWindowOrCorruptRespawnSnapshot()
    {
        var healPill = new ItemId("item.test-dahuan");
        var buffPill = new ItemId("item.test-huangya");
        var healPillJson = """
            {"id":"item.test-dahuan","name":"测试大还丹","kind":"consumable","category":"consumable","subCategory":"pill",
             "consumable":{"usableInActionTypes":["combat"],"cooldownSeconds":60,"hitpointRestore":500,
             "triggers":[{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":70}]}}
            """;
        var buffPillJson = """
            {"id":"item.test-huangya","name":"测试黄芽丹","kind":"consumable","category":"consumable","subCategory":"pill",
             "consumable":{"usableInActionTypes":["combat"],"cooldownSeconds":60,
             "buffs":[{"buffId":"buff.huangya","name":"黄芽丹·润脉","durationSeconds":30,"hpRegen":150}],
             "triggers":[{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":70}]}}
            """;
        var actions = new ActionCatalog([
            new ActionDefinition(new ActionId("combat.lethal"), "致命讨伐", ActionKind.Combat, 0,
                new Dictionary<ItemId, double>(), [],
                ExecutionKind: ActionExecutionKind.CombatEncounter, CombatEncounterId: "encounter.lethal")
        ]);
        var items = new Dictionary<ItemId, ItemDefinition>
        {
            [healPill] = new(healPill, "测试大还丹", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    CooldownSeconds: 60,
                    Triggers: [Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":70}""")]),
                "consumable", SubCategory: "pill"),
            [buffPill] = new(buffPill, "测试黄芽丹", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    CooldownSeconds: 60,
                    Triggers: [Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":70}""")]),
                "consumable", SubCategory: "pill"),
        };
        var rawItems = new Dictionary<string, JsonElement>
        {
            [healPill.Value] = Json(healPillJson),
            [buffPill.Value] = Json(buffPillJson),
        };
        var monsters = new Dictionary<string, CombatMonsterDefinition>
        {
            // 高攻强敌：入战首击即把满血玩家打至 0 HP 倒地，进入 180 秒原地复活倒计时。
            ["enemy.lethal"] = new("enemy.lethal", "绝命妖王", 1, 1, CombatMonsterRank.Boss,
                CombatantStats.Create(1_000_000, 50_000, 0, 2), [], [])
        };
        var encounter = new CombatEncounterDefinition("encounter.lethal", "绝命遭遇", 1, 1, 1, 1, 1, 180,
            [new CombatSpawnDefinition("enemy.lethal", 1, 1)], [], [], 0);
        var catalog = new GameDataCatalog("test-lethal", "test-lethal-fp", actions,
            items: items, rawItems: rawItems,
            combatMonsters: monsters,
            combatEncounters: new Dictionary<string, CombatEncounterDefinition> { [encounter.Id] = encounter });

        // 离线推进路径（ReferenceCombatConsumableWindow）与常驻 ECS 宿主路径（CombatPveConsumableSystem）双轨验证。
        foreach (var useEcsRuntime in new[] { false, true })
        {
            var player = CreatePlayer(useEcsRuntime ? "ECS倒地防诈尸" : "离线倒地防诈尸");
            var buffKey = new AssetKey(buffPill);
            var healKey = new AssetKey(healPill);
            var wallet = CreateWallet(player, (buffKey, 2), (healKey, 2));
            player.ConfigureAutoUse("combat", 0, buffPill.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
            player.ConfigureAutoUse("combat", 1, healPill.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
            player.Enqueue(new ActionIntent(new ActionId("combat.lethal"), -1), Baseline, catalog.Actions);

            double buffQty, healQty;
            if (useEcsRuntime)
            {
                using var runtime = new EcsGameRuntime(catalog, Baseline);
                var id = runtime.CreatePlayer(player.ExportState(), [
                    new AssetBalance(player.PlayerId, buffKey, 2, 0),
                    new AssetBalance(player.PlayerId, healKey, 2, 0),
                ]);
                // 跨过 1 秒初搜与 2 秒敌方致命一击，且停在倒地复活读条窗口内（5 秒 < 180 秒）。
                await runtime.RunPlayerOnceAsync(id, Baseline.AddSeconds(5), CancellationToken.None);
                var snap = runtime.ExportSnapshot(id);
                var balances = runtime.GetAssetBalances(id);
                buffQty = balances.GetValueOrDefault(buffKey);
                healQty = balances.GetValueOrDefault(healKey);
                player = PlayerAggregate.Restore(snap.State);

                // 模拟重启/重登冷装载：新 EcsGameRuntime 装入持久化态并继续推进，必须无异常通过恢复校验。
                using var reloaded = new EcsGameRuntime(catalog, Baseline.AddSeconds(5));
                var reloadedId = reloaded.CreatePlayer(snap.State, [
                    new AssetBalance(player.PlayerId, buffKey, buffQty, 0),
                    new AssetBalance(player.PlayerId, healKey, healQty, 0),
                ]);
                await reloaded.RunPlayerOnceAsync(reloadedId, Baseline.AddSeconds(6), CancellationToken.None);
            }
            else
            {
                var r1 = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(1), catalog, wallet);
                r1.AssetDeltas.ToList().ForEach(wallet.Apply);
                var r2 = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(5), catalog, wallet);
                r2.AssetDeltas.ToList().ForEach(wallet.Apply);
                buffQty = wallet.Get(buffKey);
                healQty = wallet.Get(healKey);
            }

            var exp = Assert.IsType<CombatExpeditionState>(player.Actions[0].Expedition);
            Assert.Equal(CombatExpeditionPhase.Combat, exp.Phase);
            Assert.Equal(0, exp.PlayerHitpoints);
            Assert.Equal(0, player.Resources.Hitpoints);
            Assert.NotNull(exp.PlayerRespawnAtSeconds);
            Assert.Equal(2, buffQty);
            Assert.Equal(2, healQty);
            Assert.DoesNotContain(player.Buffs.Active, b => b.BuffId == "buff.huangya");

            // 显式冷恢复校验：必须能无异常恢复倒地战斗态（不再抛出「持久化复活截止点与生命状态不一致」）。
            var restored = CombatActionRules.RestoreCombatBattle(player, player.Actions[0], encounter, catalog);
            Assert.False(restored.Player.IsAlive);
            Assert.True(double.IsFinite(restored.PlayerRespawnAtSeconds));
        }
    }
}
