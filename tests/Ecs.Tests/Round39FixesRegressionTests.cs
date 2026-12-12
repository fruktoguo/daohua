using System.Text;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 第 39 轮 ECS 运行时与战斗系统回归单测：
/// 1. <c>GA-FIX-20261212-29</c>：暂停期单人交战自然回复同步写回 <c>Expedition.PlayerState</c> 并标脏 <c>ActionQueue</c>，恢复战斗不丢血，盟友脱战冷却/回复标脏 <c>ActionQueue</c>；
/// 2. <c>GA-FIX-20261212-30</c>：单人 PVE 波中卸下加血特质后即时恢复丹药按战内定格单位上限结算（绝不倒扣气血），且非打击分支重置 <c>liveSynced = false</c>；
/// 3. <c>GA-FIX-20261212-31</c>：<see cref="SimulationSchedule.NextVisibleBoundaryUtc"/> 对已到期暂存物品与过期战外 Buff 排入 <c>0s</c> 立即唤醒（活跃合法暂停斗法不空转）；
/// 4. <c>GA-FIX-20261212-32</c>：<c>(0, 1)</c> 小数残血血煞阵维持不反向回血、负回复致死清零残留护盾、普攻读条 <c>1e-9</c> 最小正步长托底。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round39FixesRegressionTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261212-29</c>：单人战斗进入 <c>Combat</c> 相位后暂停队列推进 5 秒自然回复：
    /// <c>Expedition.PlayerHitpoints</c> 与嵌套 <c>Expedition.PlayerState.Hitpoints</c>（含损血派生 Buff 层数）同步递增且 <c>ActionQueue</c> 标脏；
    /// 取消暂停继续推进战斗时，<see cref="CombatActionRules.RestoreCombatBattle"/> 保留暂停期回复的气血，不被旧快照抹零。
    /// 同时覆盖 <c>AdvanceIdleSkillResources</c> 与 <c>CompleteResourceRegeneration</c> 改写 <c>Expedition</c> 时标脏 <c>ActionQueue</c>。
    /// </summary>
    [Fact]
    public async Task PausedSoloCombatRegen_AndExpeditionUpdates_MarkActionQueueDirtyAndSyncNestedPlayerState()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "暂停回血修士", Baseline, catalog.Fingerprint);
        player.World.NodeId = nodeId;
        player.SkipTutorial();
        PlayerAttributeResolver.Apply(player, catalog);
        var maxHp = player.Resources.MaxHitpoints;
        player.Resources.Hitpoints = maxHp;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, catalog.Actions);

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var id = runtime.CreatePlayer(player, []);

        // 推进进入 Combat 相位，随后压低战内血量并挂上按损血派生层数的战内 Buff，再暂停队列。
        var cursor = Baseline;
        for (var step = 0; step < 60; step++)
        {
            cursor = cursor.AddSeconds(1);
            await runtime.RunPlayerOnceAsync(id, cursor);
            if (runtime.ExportSnapshot(id).State.Actions.FirstOrDefault()?.Expedition?.Phase == CombatExpeditionPhase.Combat)
                break;
        }
        Assert.Equal(CombatExpeditionPhase.Combat, runtime.ExportSnapshot(id).State.Actions[0].Expedition!.Phase);

        runtime.MutatePlayer(id, agg =>
        {
            var exp = agg.Actions[0].Expedition!;
            var lowHp = 20d;
            var derivedBuff = new CombatBuffState(
                "buff.derived-missing-hp",
                300d,
                Math.Floor((maxHp - lowHp) / 10d + 1e-9),
                "怒血",
                MissingHitpointsPerStack: 10d);
            agg.Resources.Hitpoints = lowHp;
            agg.Resources.RegenCarrySeconds = 0d;
            agg.Actions[0].Expedition = exp with
            {
                EntryPreCombatHitpoints = null,
                EntryPreCombatManapoints = null,
                PlayerHitpoints = lowHp,
                PlayerState = exp.PlayerState! with
                {
                    Hitpoints = lowHp,
                    Buffs = [derivedBuff]
                }
            };
            agg.SetQueuePaused(true);
        }, destroyEncounters: true);
        runtime.AcknowledgeDirtySections(id, Enum.GetValues<PlayerSectionKind>());

        var versionBeforePauseRegen = runtime.ExportSnapshot(id).State.StateVersion;
        cursor = cursor.AddSeconds(5);
        await runtime.RunPlayerOnceAsync(id, cursor);

        var dirtyAfterPauseRegen = runtime.GetDirtySections(id);
        Assert.Contains(PlayerSectionKind.Combat, dirtyAfterPauseRegen);
        Assert.Contains(PlayerSectionKind.ActionQueue, dirtyAfterPauseRegen);

        var afterPauseSnap = runtime.ExportSnapshot(id);
        Assert.True(afterPauseSnap.State.StateVersion > versionBeforePauseRegen);
        var pausedExp = afterPauseSnap.State.Actions[0].Expedition!;
        Assert.True(pausedExp.PlayerHitpoints > 20d);
        Assert.Equal(pausedExp.PlayerHitpoints, pausedExp.PlayerState!.Hitpoints, 9);
        var expectedStacks = Math.Floor((maxHp - pausedExp.PlayerHitpoints) / 10d + 1e-9);
        Assert.Equal(expectedStacks, pausedExp.PlayerState.Buffs!.Single().Stacks, 9);

        // 恢复队列并推进极短亚秒窗口（怪物尚未出手）：RestoreCombatBattle 必须沿用暂停期已回复的血量。
        var healedDuringPause = pausedExp.PlayerHitpoints;
        runtime.MutatePlayer(id, agg => agg.SetQueuePaused(false));
        await runtime.RunPlayerOnceAsync(id, cursor.AddMilliseconds(50));
        var resumedExp = runtime.ExportSnapshot(id).State.Actions[0].Expedition!;
        Assert.Equal(healedDuringPause, resumedExp.PlayerHitpoints, 9);

        // 验证盟友脱战冷却推进（AdvanceIdleSkillResources）与入战前血蓝锚点清除（CompleteResourceRegeneration）均标脏 ActionQueue。
        var allyPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "盟友镜像校验", Baseline, catalog.Fingerprint);
        allyPlayer.World.NodeId = nodeId;
        allyPlayer.SkipTutorial();
        var allyQueued = allyPlayer.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, catalog.Actions);
        allyQueued.Expedition = new CombatExpeditionState(
            "enc.ally",
            CombatExpeditionPhase.Search,
            0d,
            10d,
            1L,
            0d,
            100d,
            100d,
            0d,
            0d,
            0d,
            CombatOutcome.Running)
        {
            Allies =
            [
                new ExpeditionAllyState(
                    1,
                    new CombatantSnapshot(80d, 80d, 0d, 0d, 0d),
                    CombatSkills: new PlayerCombatSkillState([new CombatSkillCooldown("ability.ally-cd", 12d)], null, 0d, 0d))
            ]
        };
        allyPlayer.ConsumeDirtySections();
        Assert.True(ActionExecutionRules.AdvanceIdleSkillResources(allyPlayer, 3d));
        Assert.Contains(PlayerSectionKind.ActionQueue, allyPlayer.DirtySections);

        var entryPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "入战锚点校验", Baseline, catalog.Fingerprint);
        entryPlayer.World.NodeId = nodeId;
        entryPlayer.SkipTutorial();
        PlayerAttributeResolver.Apply(entryPlayer, catalog);
        var entryMaxHp = entryPlayer.Resources.MaxHitpoints;
        entryPlayer.Resources.Hitpoints = entryMaxHp;
        entryPlayer.Resources.Manapoints = entryPlayer.Resources.MaxManapoints;
        var entryQueued = entryPlayer.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, catalog.Actions);
        entryQueued.Expedition = new CombatExpeditionState(
            "enc.entry",
            CombatExpeditionPhase.Combat,
            0d,
            10d,
            1L,
            0d,
            entryMaxHp,
            entryPlayer.Resources.MaxManapoints,
            1d,
            0d,
            0d,
            CombatOutcome.Running)
        {
            EntryPreCombatHitpoints = entryMaxHp - 5d,
            EntryPreCombatManapoints = entryPlayer.Resources.MaxManapoints,
            PlayerState = new CombatantSnapshot(entryMaxHp, entryPlayer.Resources.MaxManapoints, 1d, 0d, 0d)
        };
        entryPlayer.ConsumeDirtySections();
        Assert.True(ActionExecutionRules.CompleteResourceRegeneration(entryPlayer, catalog, 5d));
        Assert.Contains(PlayerSectionKind.ActionQueue, entryPlayer.DirtySections);
        Assert.Null(entryPlayer.Actions[0].Expedition!.EntryPreCombatHitpoints);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-30</c>：单人 PVE 波中卸下加血特质后战外 <c>Resources.MaxHitpoints</c> 低于当前战内气血时，
    /// 触发即时回血丹必须按战内定格单位 <c>Stats.MaxHitpoints</c> 恢复气血（不倒扣）；
    /// 且同拍后续槽位因 <c>liveSynced = false</c> 能立刻感知前一枚丹药抬升后的新血线并满足触发条件。
    /// </summary>
    [Fact]
    public void SoloPveCombat_MidWaveTraitUnequip_InstantHealingMedicineUsesFrozenCombatCapWithoutLosingHp_AndResetsLiveSynced()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var hpTraitId = CombatTraitRules.AllTraits.Values
            .First(t => t.StatRatios is not null && t.StatRatios.TryGetValue("maxHitpoints", out var r) && r >= 0.40).Id;
        var healItemId = catalog.Items.Values.First(it =>
            it.Category == ItemDefinition.CategoryConsumable
            && it.Consumable is { IsContinuous: false, Durable: false, Strike: null } c
            && c.UsableInBars.Contains(AutoUseBar.Combat)
            && catalog.RawItems[it.Id.Value].GetProperty("consumable") is var rc
            && ((rc.TryGetProperty("hitpointRestore", out var hr) && hr.GetDouble() > 0)
                || (rc.TryGetProperty("hitpointRestoreRegenRatio", out var hrr) && hrr.GetDouble() > 0))).Id;
        var secondItemId = catalog.Items.Values.First(it =>
            it.Id != healItemId
            && it.Category == ItemDefinition.CategoryConsumable
            && it.Consumable is { IsContinuous: false, Durable: false, Strike: null, ManaCostRatio: <= 0 } c
            && c.UsableInBars.Contains(AutoUseBar.Combat)
            && catalog.RawItems[it.Id.Value].GetProperty("consumable") is var rc2
            && (!rc2.TryGetProperty("shieldMaxHpRatio", out var sr) || sr.GetDouble() == 0)
            && ((rc2.TryGetProperty("manapointRestore", out var mr) && mr.GetDouble() > 0)
                || (rc2.TryGetProperty("hitpointRestore", out var hr2) && hr2.GetDouble() > 0)
                || (rc2.TryGetProperty("hitpointRestoreRegenRatio", out var hrr2) && hrr2.GetDouble() > 0)
                || (rc2.TryGetProperty("buffs", out var bf) && bf.ValueKind == System.Text.Json.JsonValueKind.Array && bf.GetArrayLength() > 0))).Id;

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "战中丹药修士", Baseline, catalog.Fingerprint);
        player.World.NodeId = nodeId;
        player.SkipTutorial();
        player.Progression.RealmLevel = 60;
        PlayerAttributeResolver.Apply(player, catalog);
        var unboostedMaxHp = player.Resources.MaxHitpoints;

        // 携高生命特质入战定格（战内上限显著高于战外裸上限）。
        player.Progression.AwakenTrait(hpTraitId);
        player.Progression.SetTraits([hpTraitId]);
        PlayerAttributeResolver.Apply(player, catalog);
        var frozenCombatMaxHp = player.Resources.MaxHitpoints;
        Assert.True(frozenCombatMaxHp > unboostedMaxHp + 35d);

        var queued = player.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, catalog.Actions);
        var encounterDef = SimulationEngine.ResolveCombatEncounterForAction(player, combatDef, 0, catalog);
        var search = SimulationEngine.CreateCombatSearchState(player, queued, encounterDef, CombatExpeditionPhase.InitialSearch, catalog, seed: 42L);
        search = search with { PhaseElapsedSeconds = search.PhaseDurationSeconds };
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(healItemId), 5d, "seed"));
        wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(secondItemId), 5d, "seed"));
        var entry = SimulationEngine.PrepareCombatEntry(player, queued, combatDef, encounterDef, search, catalog, wallet, Baseline);
        var battle = entry.Battle!;

        // 当前战内血量高于战外裸上限但低于定格上限，随后波中卸下特质令战外上限跌回 unboostedMaxHp。
        var midWaveHp = unboostedMaxHp + 5d;
        battle.Player.Hitpoints = midWaveHp;
        queued.Expedition = CombatActionRules.CaptureCombatState(battle, queued.Expedition!);

        player.Progression.SetTraits([]);
        ActionExecutionRules.ApplyResourceAttributes(player, catalog);
        Assert.Equal(unboostedMaxHp, player.Resources.MaxHitpoints, 6);

        // 药剂组槽位 0 -> 槽位 1 按列表顺序求值：槽位 0 无条件回血，槽位 1 仅在回血后满足友方总血量比例阈值
        // （回血前不满足、回血后满足，严格检验非打击分支末尾 liveSynced=false 重同步 liveBattle！）。
        var thresholdPct = ((midWaveHp + 1d) / battle.Player.Stats.MaxHitpoints) * 100d;
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, healItemId.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        player.ConfigureAutoUse(AutoUseBar.Combat, 1, secondItemId.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        player.Loadout.ConsumableTriggers[healItemId.Value] = [];
        using var triggerDoc = System.Text.Json.JsonDocument.Parse(
            $$"""{"dependency":"allies","condition":"total-hp-percentage","comparator":"greater-than-equal","value":{{thresholdPct.ToString("R", System.Globalization.CultureInfo.InvariantCulture)}}}""");
        player.Loadout.ConsumableTriggers[secondItemId.Value] = [triggerDoc.RootElement.Clone()];

        var events = new SimulationEngine.SimulationEventTail();
        var deltas = ActionExecutionRules.ActivateInstantConsumables(
            player, catalog, wallet, Baseline.AddSeconds(1), events, live: null, liveState: battle);

        // 回血丹按战内定格上限正向恢复（绝不倒扣至 unboostedMaxHp），且第 2 槽位在同一拍成功感知新血线并激活！
        Assert.True(battle.Player.Hitpoints > midWaveHp);
        Assert.Equal(2, deltas.Count);
        Assert.Contains(deltas, d => d.Asset.ItemId == healItemId && d.QuantityDelta == -1d);
        Assert.Contains(deltas, d => d.Asset.ItemId == secondItemId && d.QuantityDelta == -1d);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-31</c>：验证 <see cref="SimulationSchedule.NextVisibleBoundaryUtc"/>：
    /// 1) 暂存物品已越过结算点且无活跃斗法（或为孤儿斗法预约）时返回 <c>from</c>（0s 立即唤醒）；
    /// 2) 合法活跃暂停斗法期间不排入 <c>0s</c> 防止宿主空转；
    /// 3) 有限时长战外 Buff 已到期时返回 <c>from</c>（0s 立即唤醒），无限期阵盘 Buff 保持休眠 <c>null</c>。
    /// </summary>
    [Fact]
    public void SimulationSchedule_NextVisibleBoundaryUtc_WakesImmediatelyAtZeroSecondsForOverdueStagedItemsAndExpiredBuffs()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var t0Unix = Baseline.ToUnixTimeMilliseconds() / 1000d;

        PlayerAggregate CreateNormalizedIdlePlayer()
        {
            var p = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "调度校验修士", Baseline, catalog.Fingerprint);
            p.SkipTutorial();
            PlayerAttributeResolver.Apply(p, catalog);
            p.Resources.Hitpoints = p.Resources.MaxHitpoints;
            p.Resources.Manapoints = p.Resources.MaxManapoints;
            return p;
        }

        // 1) 已越过结算点的暂存物品（无活跃斗法）-> 立即 0s 唤醒
        var stagedPlayer = CreateNormalizedIdlePlayer();
        stagedPlayer.Duel.StagedItems.Add(new DuelStagedItem("item.ningxue-grass", 3d, t0Unix - catalog.Duel.StagedSettleSeconds - 5d));
        Assert.Equal(Baseline, SimulationSchedule.NextVisibleBoundaryUtc(stagedPlayer, catalog));

        // 2) 孤儿斗法预约残留 + 已到期暂存物品 -> 立即 0s 唤醒触发自愈
        stagedPlayer.Duel.ActiveDuelId = "duel.orphan";
        Assert.Equal(Baseline, SimulationSchedule.NextVisibleBoundaryUtc(stagedPlayer, catalog));

        // 3) 队首承载合法活跃斗法且队列暂停 -> 不触发 0s 空转
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        stagedPlayer.World.NodeId = combatDef.AllowedNodeIds?.FirstOrDefault() ?? "node.yunxi-village";
        var duelAction = stagedPlayer.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, catalog.Actions);
        duelAction.Status = ActionQueueStatus.Running;
        var dummyStats = CombatantStats.Create(100, 10, 5, 1.0);
        duelAction.Expedition = new CombatExpeditionState(
            "enc.duel",
            CombatExpeditionPhase.Duel,
            0d,
            10d,
            1L,
            0d,
            100d,
            100d,
            0d,
            0d,
            0d,
            CombatOutcome.Running)
        {
            Duel = new DuelPlaybackState(
                "duel.legit",
                "opponent-id",
                "对手",
                false,
                CombatOutcome.PlayerWon,
                10d,
                [],
                [],
                [],
                dummyStats,
                100d,
                100d,
                0d,
                false,
                false)
        };
        stagedPlayer.Duel.ActiveDuelId = "duel.legit";
        stagedPlayer.SetQueuePaused(true);
        Assert.Null(SimulationSchedule.NextVisibleBoundaryUtc(stagedPlayer, catalog));

        // 4) 已到期有限战外 Buff -> 立即 0s 唤醒；仅常驻无限期阵盘 Buff -> null
        var buffPlayer = CreateNormalizedIdlePlayer();
        buffPlayer.Buffs.Active.Add(new ActiveBuff("formation.durable", double.PositiveInfinity, 1d, "常驻阵盘"));
        Assert.Null(SimulationSchedule.NextVisibleBoundaryUtc(buffPlayer, catalog));
        buffPlayer.Buffs.Active.Add(new ActiveBuff("buff.expired-potion", t0Unix - 1d, 1d, "过期灵液"));
        Assert.Equal(Baseline, SimulationSchedule.NextVisibleBoundaryUtc(buffPlayer, catalog));
    }

    /// <summary>
    /// <c>GA-FIX-20261212-32</c>：验证：
    /// 1) <c>(0, 1)</c> 小数残血单位在血煞阵五秒维持时绝不反向回血至 <c>1 HP</c>；
    /// 2) 负向周期回血致死时同步清零残留正护盾（<c>unit.Shield == 0</c>）；
    /// 3) 极端攻速/行动速度下普攻读条步长至少为 <c>1e-9</c> 秒。
    /// </summary>
    [Fact]
    public void CombatBuffTicks_AndBasicAttackPlan_PreventSubOneHpXueshaReverseHealClearShieldOnNegativeRegenDeathAndEnforceMinAttackStep()
    {
        var stats = CombatantStats.Create(200, 20, 10, 1.0, accuracy: 1000) with
        {
            AttackSpeedPoints = 1e30,
            ActionSpeedPoints = 1e30
        };
        var encounter = CombatEncounterState.CreateSymmetricRoster(
            "duel.r39-ticks",
            99L,
            [new CombatantTemplate(stats)],
            [new CombatantTemplate(stats)]);
        var unit = encounter.SideA[0];
        var foe = encounter.SideB[0];

        // 1) (0, 1) 小数残血血煞阵维持：0.35 HP 保持 0.35 HP，XueshaUpkeep == 0
        unit.Hitpoints = 0.35d;
        var xueshaCtx = new CombatPhaseContext { Encounter = encounter, EffectAt = 5.0, BuffTick = new CombatBuffTickWork(unit) };
        CombatXueshaUpkeepSystem.Apply(xueshaCtx);
        Assert.Equal(0.35d, unit.Hitpoints, 9);
        Assert.Equal(0d, xueshaCtx.BuffTick.XueshaUpkeep, 9);

        // 2) 负回复致死清零残留正护盾与擎天层数
        unit.Hitpoints = 8d;
        unit.Shield = 75d;
        unit.SetBuff(new CombatBuffState(CombatTraitRules.QingtianBuffId, 300d, 5d, "擎天"));
        var lethalRegenCtx = new CombatPhaseContext { Encounter = encounter, EffectAt = 6.0, BuffTick = new CombatBuffTickWork(unit) };
        CombatBuffTickResources.RestoreHitpoints(lethalRegenCtx, -25d);
        Assert.Equal(0d, unit.Hitpoints, 9);
        Assert.False(unit.IsAlive);
        Assert.Equal(0d, unit.Shield, 9);
        Assert.Equal(0d, unit.BuffStacks(CombatTraitRules.QingtianBuffId), 9);

        // 3) 极端攻速/行动速度普攻读条步长 >= 1e-9
        var fastUnit = encounter.SideB[0];
        encounter.ElapsedSeconds = 10.0;
        CombatActSystem.DecideNextAction(encounter, fastUnit, [fastUnit], [foe], foe);
        Assert.True(fastUnit.PendingActionDurationSeconds >= 1e-9);
        Assert.True(fastUnit.NextAttackAtSeconds > 10.0);
    }
}
