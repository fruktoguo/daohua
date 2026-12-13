using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Xunit;

namespace Ecs.Tests;

/// <summary>第 41 轮 ECS 运行时与战斗/管线回归单测（GA-FIX-20261213-01 ~ 05）。</summary>
[Collection("ECS telemetry")]
public sealed class Round41EcsFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 13, 0, 0, 0, TimeSpan.Zero);

    /// <summary>验证队首存活战斗执行 SetAnchor 时立即释放遭遇实体并清洗双极，且倒地远征挂起回切后恢复存活态。</summary>
    [Fact]
    public async Task SetAnchorReleasesLiveEncounter_AndDemotedDownedExpeditionRestoresAlive()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeA = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var nodeB = catalog.WorldGraph.Nodes.First(n => n.Id != nodeA && n.EncounterIds.Count > 0).Id;
        var nodes = new[] { catalog.WorldGraph.Nodes.First(n => n.Id == nodeA), catalog.WorldGraph.Nodes.First(n => n.Id == nodeB) };
        var p1 = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "锚点释放", Baseline, catalog.Fingerprint);
        p1.World.NodeId = nodes[0].Id;
        p1.SkipTutorial();
        PlayerAttributeResolver.Apply(p1, catalog);
        p1.Resources.Hitpoints = p1.Resources.MaxHitpoints;
        p1.Resources.Manapoints = p1.Resources.MaxManapoints;
        var head = p1.Enqueue(new ActionIntent(combatDef.Id, -1, AnchorNodeId: nodes[0].Id), Baseline, catalog.Actions);

        using var shard = new EcsWorldShard(catalog, setWorldAsDefault: false);
        var pid = shard.CreatePlayer(p1.ExportState(), []);
        var cursor = Baseline;
        for (var i = 0; i < 15; i++)
        {
            cursor = cursor.AddSeconds(2);
            await shard.RunPlayerOnceAsync(pid, cursor);
            if (shard.ExportSnapshot(pid).State.Actions[0].Expedition?.Phase == CombatExpeditionPhase.Combat) break;
        }
        shard.MutatePlayer(pid, agg =>
        {
            var exp = agg.Actions[0].Expedition!;
            agg.Actions[0].Expedition = exp with
            {
                PlayerState = exp.PlayerState! with
                {
                    Buffs =
                    [
                        new CombatBuffState("buff.shuangji-yin", exp.BattleElapsedSeconds + 50d, 80d, "双极·阴"),
                        new CombatBuffState("buff.shuangji-yin-suppression", exp.BattleElapsedSeconds + 50d, 1d, "双极·物攻压制")
                    ]
                }
            };
            agg.Combat.Buffs = new PlayerCombatBuffState(
            [
                new CombatBuffCarry("buff.shuangji-yin", 45d, 80d, "双极·阴"),
                new CombatBuffCarry("buff.shuangji-yin-suppression", 45d, 1d, "双极·物攻压制")
            ]);
        }, destroyEncounters: true);

        // 推进 50ms 使 RestoreCombatBattle + AttachCombat 挂载携带双极状态的内存存活战斗实体
        cursor = cursor.AddMilliseconds(50);
        await shard.RunPlayerOnceAsync(pid, cursor);
        Assert.Contains(
            shard.ExportSnapshot(pid).State.Actions[0].Expedition!.PlayerState!.Buffs!,
            b => AttackConversionRules.IsConversionBuff(b.BuffId));
        shard.MutatePlayer(pid, agg =>
        {
            agg.Combat.Buffs = new PlayerCombatBuffState(
            [
                new CombatBuffCarry("buff.shuangji-yin", 45d, 80d, "双极·阴"),
                new CombatBuffCarry("buff.shuangji-yin-suppression", 45d, 1d, "双极·物攻压制")
            ]);
        }, destroyEncounters: false);

        // 按线上 EcsPlayerRuntimeAdapter 同路径（destroyEncounters: false）修改队首锚点：
        // 必须由 PlayerActionQueueCombatReleaseSystem 立即释放存活战斗实体并标脏 Combat。
        var touched = shard.MutatePlayer(pid, agg => Assert.True(agg.SetActionAnchor(head.Id, nodes[1].Id)), destroyEncounters: false);
        Assert.Contains(PlayerSectionKind.Combat, touched);
        Assert.True(shard.ExportSnapshot(pid).State.Combat.Buffs.IsEmpty);

        // 下一拍继续推进：若未释放存活战斗实体，PrepareClock -> FlushCombatState 会把内存双极刷回远征快照
        cursor = cursor.AddMilliseconds(50);
        await shard.RunPlayerOnceAsync(pid, cursor);
        var afterAnchorState = shard.ExportSnapshot(pid).State;
        Assert.DoesNotContain(afterAnchorState.Combat.Buffs.Buffs, b => AttackConversionRules.IsConversionBuff(b.BuffId));
        if (afterAnchorState.Actions[0].Expedition?.PlayerState?.Buffs is { } afterBuffs)
            Assert.DoesNotContain(afterBuffs, b => AttackConversionRules.IsConversionBuff(b.BuffId));

        var cultDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Cultivation && (a.Level ?? 1) <= 1);
        var encDef = catalog.CombatEncounters[nodes[0].EncounterIds[0]];
        var sampleMonsterId = catalog.CombatMonsters.Keys.First();
        var p2 = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "回切复苏", Baseline, catalog.Fingerprint);
        p2.World.NodeId = nodes[0].Id;
        p2.SkipTutorial();
        PlayerAttributeResolver.Apply(p2, catalog);
        var hunt = p2.Enqueue(new ActionIntent(combatDef.Id, -1), Baseline, catalog.Actions);
        hunt.Expedition = new CombatExpeditionState(encDef.Id, CombatExpeditionPhase.Combat, 0d, 0d, 55L, 4d, 0d, 20d, 6d, 1d, 0d, CombatOutcome.Running, 1,
            [new ExpeditionEnemyState(sampleMonsterId, new CombatantSnapshot(100d, 0d, 5d, 1d, 0d))])
        {
            PlayerRespawnAtSeconds = 14d,
            PlayerState = new CombatantSnapshot(0d, 20d, 6d, 1d, 0d, RespawnAtSeconds: 14d)
        };
        p2.Resources.Hitpoints = 0d;
        var ins = p2.EnqueuePriority(new ActionIntent(cultDef.Id, 1), Baseline, catalog.Actions);
        p2.RemoveAction(ins.Id);
        var restored = SimulationEngine.RestoreCombatBattle(p2, p2.Actions[0], encDef, catalog);
        Assert.True(restored.Player.IsAlive && restored.Player.Hitpoints >= 1d);
    }

    /// <summary>验证斗法即时消耗品跨同物品多槽位共享冷却且回放同步写入全部同物品战斗槽冷却。</summary>
    [Fact]
    public void DuelConsumables_ShareCooldownAcrossDuplicateSlotsInScriptAndPlayback()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatAction = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatAction.AllowedNodeIds?.FirstOrDefault() ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var cStats = CombatantStats.Create(10_000, 50, 20, 5.0) with { SpellAttack = 300, MaxManapoints = 2_000, Accuracy = 1_000_000 };
        var tStats = CombatantStats.Create(50_000, 50, 20, 5.0) with { MaxManapoints = 500 };
        var a0 = new DuelCombatant(PlayerId.New(), "双槽雷修", 100, cStats, [], [], [],
            ConsumableSlots: [new(0, AutoUseSlotState.SlotGroupGeneral, "item.leiji-talisman", 0, 0), new(1, AutoUseSlotState.SlotGroupAbility, "item.leiji-talisman", 0, 0)],
            ItemBalances: new Dictionary<string, double> { ["item.leiji-talisman"] = 5 });
        var b0 = new DuelCombatant(PlayerId.New(), "木桩", 100, tStats, [], [], []);
        var script = DuelScriptEngine.Resolve([a0], [b0], seed: 601L, new DuelSettings(MaxDuelSeconds: 1.0), catalog);
        Assert.Single(script.Events, e => e.AtSeconds == 0d && e.AbilityId == "item.leiji-talisman");

        var player = PlayerAggregate.Create(a0.PlayerId, AccountId.New(), a0.DisplayName, Baseline, catalog.Fingerprint);
        player.World.NodeId = nodeId;
        player.SkipTutorial();
        player.SetPresence(PresenceState.Online, Baseline);
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.Duel.EncounterCharges = 1;
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, "item.leiji-talisman", 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        player.Settings.AutoUseSlots.Add(player.Settings.AutoUseSlots[0] with { CooldownUntilUnixSeconds = 0 });
        player.Enqueue(new ActionIntent(combatAction.Id, -1, PvpEnabled: true), Baseline, catalog.Actions);
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(60), catalog, duel: new DuelAdvanceOptions(true));
        var matchAt = player.LastSimulatedAt;
        var matchUnix = matchAt.ToUnixTimeMilliseconds() / 1000d;
        player.Actions[0].Expedition = player.Actions[0].Expedition! with { Phase = CombatExpeditionPhase.DuelPending };
        var duelId = Guid.NewGuid();
        Assert.True(player.TryReserveDuel(duelId, matchUnix));
        player.AttachDuel(DuelPlaybackState.ForTeamViewer(script, duelId.ToString("N"), [a0], [b0], true, 0));
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(new ItemId("item.leiji-talisman")), 5d, "seed"));
        SimulationEngine.AdvanceTo(player, matchAt.AddSeconds(script.DurationSeconds + 1d), catalog, wallet, new DuelAdvanceOptions(true));
        Assert.All(player.Settings.AutoUseSlots, slot => Assert.True(slot.CooldownUntilUnixSeconds > matchUnix));
    }

    /// <summary>验证零转移回血窗口标脏 Progression（保空闲零写）、计时推进双标脏及 CanBulkAdvance 过期参与队首安全回退。</summary>
    [Fact]
    public async Task ZeroTransitionAgeDirty_TimedProgressDirty_AndBulkAdvanceParticipationFallback()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var pRegen = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "回血道龄", Baseline, catalog.Fingerprint);
        pRegen.SkipTutorial();
        PlayerAttributeResolver.Apply(pRegen, catalog);
        pRegen.Resources.Hitpoints = 10d;
        pRegen.Resources.Manapoints = pRegen.Resources.MaxManapoints;
        var id1 = runtime.CreatePlayer(pRegen.ExportState(), []);
        runtime.AcknowledgeDirtySections(id1, Enum.GetValues<PlayerSectionKind>());
        await runtime.RunPlayerOnceAsync(id1, Baseline.AddSeconds(5));
        Assert.Contains(PlayerSectionKind.Progression, runtime.GetDirtySections(id1));
        await runtime.RunPlayerOnceAsync(id1, Baseline.AddHours(1));
        runtime.AcknowledgeDirtySections(id1, Enum.GetValues<PlayerSectionKind>());
        await runtime.RunPlayerOnceAsync(id1, Baseline.AddHours(1).AddSeconds(60));
        Assert.Empty(runtime.GetDirtySections(id1));

        var gatherDef = catalog.Actions.All.First(a => a.ExecutionKind == ActionExecutionKind.Timed && a.Kind == ActionKind.Exploration && a.Inputs.Count == 0 && a.DurationSeconds >= 2d);
        var pGather = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "半轮采集", Baseline, catalog.Fingerprint);
        pGather.SkipTutorial();
        pGather.World.NodeId = gatherDef.AllowedNodeIds?.FirstOrDefault() ?? pGather.World.NodeId;
        PlayerAttributeResolver.Apply(pGather, catalog);
        pGather.Resources.Hitpoints = pGather.Resources.MaxHitpoints;
        pGather.Resources.Manapoints = pGather.Resources.MaxManapoints;
        pGather.Enqueue(new ActionIntent(gatherDef.Id, 1), Baseline, catalog.Actions);
        var id2 = runtime.CreatePlayer(pGather.ExportState(), []);
        runtime.AcknowledgeDirtySections(id2, Enum.GetValues<PlayerSectionKind>());
        await runtime.RunPlayerOnceAsync(id2, Baseline.AddSeconds(0.5));
        Assert.Contains(PlayerSectionKind.ActionQueue, runtime.GetDirtySections(id2));
        Assert.Contains(PlayerSectionKind.Progression, runtime.GetDirtySections(id2));

        var combatNode = catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0);
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var pPart = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "散队回退", Baseline, catalog.Fingerprint);
        pPart.SkipTutorial();
        PlayerAttributeResolver.Apply(pPart, catalog);
        pPart.Resources.Hitpoints = pPart.Resources.MaxHitpoints;
        pPart.Resources.Manapoints = pPart.Resources.MaxManapoints;
        var spec = new ActionParticipationSpec("sess-r41", combatNode.EncounterIds[0], combatNode.Id, 77L, 0d, Baseline.ToUnixTimeMilliseconds() / 1000d, [pPart.CaptureActionParticipantSnapshot(catalog)]) { ActionId = combatDef.Id };
        var ph = pPart.StartActionParticipation(spec, Baseline, catalog.Actions)!;
        ph.Participation = ph.Participation! with { EndsAtUnixSeconds = Baseline.AddSeconds(2).ToUnixTimeMilliseconds() / 1000d, Spec = null };
        ph.Intent = ph.Intent with { ActionId = new ActionId("combat.deleted-legacy") };
        pPart.SetPresence(PresenceState.Offline, Baseline);
        var id3 = runtime.CreatePlayer(pPart.ExportState(), []);
        await runtime.RunPlayerOnceAsync(id3, Baseline.AddSeconds(10));
        Assert.Empty(runtime.ExportSnapshot(id3).State.Actions);
    }

    /// <summary>验证单人 PVE 持续消耗品在单窗口战斗中途耗尽时当拍扣时归零并自动续充。</summary>
    [Fact]
    public async Task SoloPveSustainedConsumable_DepletesAndRechargesMidCombatInSingleWindow()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var item = catalog.Items.Values.First(it => it.Consumable is { IsContinuous: true, DurationSeconds: > 5d, Durable: false } c && c.UsableInBars.Contains(AutoUseBar.Combat) && (c.Triggers is null || c.Triggers.Count == 0));
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault() ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var p = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "战中续香", Baseline, catalog.Fingerprint);
        p.World.NodeId = nodeId;
        p.SkipTutorial();
        PlayerAttributeResolver.Apply(p, catalog);
        p.Resources.Hitpoints = p.Resources.MaxHitpoints;
        p.Resources.Manapoints = p.Resources.MaxManapoints;
        p.ConfigureAutoUse(AutoUseBar.Combat, 0, item.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        var q = p.Enqueue(new ActionIntent(combatDef.Id, -1), Baseline, catalog.Actions);
        var enc = SimulationEngine.ResolveCombatEncounterForAction(p, combatDef, 0, catalog);
        var s = SimulationEngine.CreateCombatSearchState(p, q, enc, CombatExpeditionPhase.InitialSearch, catalog, seed: 303L);
        var entry = SimulationEngine.PrepareCombatEntry(p, q, combatDef, enc, s with { PhaseElapsedSeconds = s.PhaseDurationSeconds }, catalog, new AssetWallet(p.PlayerId), Baseline);
        var foe = entry.Expedition.Enemies![0];
        q.Expedition = entry.Expedition with { Enemies = [foe with { State = foe.State with { Hitpoints = 100_000d } }] };
        p.Settings.AutoUseSlots[0] = p.Settings.AutoUseSlots[0] with { RemainingDurationSeconds = 1.0d };
        var balances = new[] { new AssetBalance(p.PlayerId, new AssetKey(item.Id), 3d, 0) };

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var id = runtime.CreatePlayer(p.ExportState(), balances);
        await runtime.RunPlayerOnceAsync(id, Baseline.AddSeconds(5));
        var res = runtime.DrainSimulationResult(id)!;
        var evs = runtime.DrainSimulationEvents(id);
        Assert.Contains(evs, ev => ev.Code == "auto-use.depleted");
        Assert.Contains(evs, ev => ev.Code == "auto-use.activated");
        Assert.Contains(res.AssetDeltas, d => d.Asset.ItemId == item.Id && d.QuantityDelta == -1d);
    }
}
