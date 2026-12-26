using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Xunit;

namespace Ecs.Tests;

/// <summary>用独立点数构造必免耗场景，验证扣件、资源、时钟与增效快照各自的边界。</summary>
[Collection("ECS telemetry")]
public sealed class QiwuCombatTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 23, 0, 0, 0, TimeSpan.Zero);
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private const string Leiji = "item.leiji-talisman";
    private const string Juling = "item.juling-formation-disk";

    [Fact]
    public void SoloFormationUsesEachBattleLoadoutWithoutRechargingOrScalingManaCost()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "镇岳", Start, Catalog.Fingerprint);
        var disk = new ItemId("item.zhenyue-formation-disk");
        player.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 0, disk.Value, 1, true));
        var stats = CombatantStats.Create(1000, 10, 0, 20) with
        {
            MaxManapoints = 100, ConsumableEffectPoints = 10, ConsumableSavePoints = 100
        };
        var battle = DeterministicCombatEngine.Start("battle", 75, stats, stats);
        var wallet = new AssetWallet(player.PlayerId);
        Dictionary<AssetKey, double>? deltas = null;
        SimulationEngine.SimulationEventTail? tail = null;
        bool Activate() => CombatSustainedItemSystem.Apply(null, player, Catalog, wallet, battle,
            Guid.Empty, new ActionId("combat.qi-beast"), Start, ref deltas, ref tail);
        Assert.False(Activate());
        wallet.Credit(new AssetKey(disk), 1, "simulation");
        Assert.True(Activate());
        Assert.Null(deltas);
        Assert.Equal(10, Assert.Single(player.Settings.AutoUseSlots).ConsumableEffectPoints);
        DeterministicCombatEngine.AdvanceTo(battle, 5);
        Assert.Equal(55, battle.Player.Shield, 8);
        Assert.Equal(98, battle.Player.Manapoints, 8);
        var next = DeterministicCombatEngine.Start("next", 76, stats with { ConsumableEffectPoints = 0 }, stats);
        CombatActionRules.ReconcileSustainedCombatBuffs(player, Catalog, next);
        DeterministicCombatEngine.AdvanceTo(next, 5);
        Assert.Equal(50, next.Player.Shield, 8);
        Assert.Equal(98, next.Player.Manapoints, 8);
    }

    [Fact]
    public void SearchAndActiveBuffsFollowFrozenEquipmentUntilNextBattle()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "守阵", Start, Catalog.Fingerprint);
        player.Progression.RealmLevel = 20;
        player.Loadout.Equipment.Add(new("equipment.qiwu-chengfengzhuye", 0));
        player.Loadout.Equipment.Add(new("equipment.qiwu-wenyuyaochu", 0));
        player.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 0, Juling, 1, true, 30, ConsumableEffectPoints: 12));
        player.Buffs.Active.Add(new("buff.zhixue", Start.ToUnixTimeSeconds() + 30, SourceItemId: "item.zhixue-powder"));
        player.Enqueue(new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1), Start, Catalog.Actions);
        var action = player.Actions[0];
        CombatLoadouts.Freeze(player, action, Catalog, _ => 1);
        player.Loadout.Equipment.Clear();
        double Regen() => Assert.Single(player.Buffs.Active).EffectValue(BuffEffectChannel.HpRegen);
        using (CombatLoadouts.Enter(player, action.FrozenLoadout, Catalog))
        {
            Assert.Equal(6, PlayerAttributeResolver.Resolve(player, Catalog).SearchSpeedPoints);
            Assert.Equal(5.3, CombatActionRules.ComputeActiveWallClockSustainedRegen(player, Catalog).MpRegenFlat, 8);
            Assert.Equal(38.16, Regen(), 8);
        }
        Assert.Empty(player.Loadout.Equipment);
        Assert.Equal(38.16, Regen(), 8);
        CombatLoadouts.Freeze(player, action, Catalog, _ => 1);
        using (CombatLoadouts.Enter(player, action.FrozenLoadout, Catalog))
        {
            Assert.Equal(5, CombatActionRules.ComputeActiveWallClockSustainedRegen(player, Catalog).MpRegenFlat, 8);
            Assert.Equal(36, Regen(), 8);
        }
    }

    [Fact]
    public async Task PartyUsesCasterPointsOnceForEveryoneAndRestoresChargedSlot()
    {
        var def = Catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var leader = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "布阵", Start, Catalog.Fingerprint);
        leader.World.NodeId = def.AllowedNodeIds?.FirstOrDefault() ?? Catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var encounter = SimulationEngine.ResolveCombatEncounterForAction(leader, def, 0, Catalog);
        var stats = CombatantStats.Create(5000, 1, 500, 2) with
        {
            MaxManapoints = 100, ConsumableEffectPoints = 10, ConsumableSavePoints = 100, ConsumableCooldownReductionPoints = 15
        };
        var caster = new ActionParticipantSnapshot(leader.PlayerId.Value.ToString("D"), leader.DisplayName, 20,
            0, 0, 5000, 100, stats, [], ConsumableSlots:
            [new(Juling, AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 0),
             new(Leiji, AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 1)]);
        var ally = caster with { PlayerId = Guid.NewGuid().ToString("D"), DisplayName = "受益",
            Stats = stats with { ConsumableEffectPoints = 50 }, ConsumableSlots = [] };
        var spec = new ActionParticipationSpec("session.qiwu", encounter.Id, leader.World.NodeId, 91, 0,
            Start.ToUnixTimeSeconds(), [caster, ally]) { ActionId = def.Id };
        using var runtime = new EcsGameRuntime(Catalog, Start);
        var (session, _) = await runtime.CreateParticipationAsync(spec,
            [new(leader.PlayerId, new AssetKey(new ItemId(Juling)), 1, 0), new(leader.PlayerId, new AssetKey(new ItemId(Leiji)), 1, 0)]);
        var entry = Start.AddSeconds(session.Export().Expedition!.PhaseDurationSeconds);
        var result = await runtime.AdvanceParticipationAsync(session, entry, ending: false);
        Assert.Empty(session.TakeAssetDeltas());
        var slots = result[0].ConsumableSlots!;
        Assert.Equal(10, Assert.Single(slots, s => s.ItemId == Juling).ConsumableEffectPoints);
        Assert.Equal(entry.ToUnixTimeMilliseconds() / 1000d + 60 / 1.15,
            Assert.Single(slots, s => s.ItemId == Leiji).CooldownUntilUnixSeconds, 5);
        var restored = ActionParticipationSessionEngine.Restore(session.Export(), Catalog);
        var wave = restored.Export().Expedition!;
        foreach (var unit in new[] { wave.PlayerState!, Assert.Single(wave.Allies!).State })
        {
            var buff = Assert.Single(unit.Buffs!, b => b.BuffId == "formation.juling");
            Assert.Equal(5.5, Assert.Single(buff.Effects!, e => e.Channel == BuffEffectChannel.MpRegen).Value, 8);
        }
    }

    [Fact]
    public void SessionSaveSequenceMatchesOfflineReserveAcrossSplitRestore()
    {
        var def = Catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var leader = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "节用", Start, Catalog.Fingerprint);
        leader.World.NodeId = def.AllowedNodeIds?.FirstOrDefault() ?? Catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var encounter = SimulationEngine.ResolveCombatEncounterForAction(leader, def, 0, Catalog);
        var stats = CombatantStats.Create(1_000_000, 1, 500, 20) with
        {
            MaxManapoints = 100, MpRegen = 100, ConsumableSavePoints = 50, Traits = [CombatTraitRules.FufajiTraitId]
        };
        var caster = new ActionParticipantSnapshot(leader.PlayerId.Value.ToString("D"), leader.DisplayName, 20,
            0, 0, stats.MaxHitpoints, 100, stats, [], ConsumableSlots: [new(Leiji, AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 0)]);
        var spec = new ActionParticipationSpec("session.qiwu-split", encounter.Id, leader.World.NodeId, 71, 0,
            Start.ToUnixTimeSeconds(), [caster]) { ActionId = def.Id };
        AssetBalance[] wallet = [new(leader.PlayerId, new AssetKey(new ItemId(Leiji)), 50, 0)];
        var online = ActionParticipationSessionEngine.Create(spec, Catalog, wallet);
        var end = Start.AddSeconds(180);
        online.AdvanceTo(end);
        var spent = -Assert.Single(online.TakeAssetDeltas()).QuantityDelta;
        Assert.InRange(spent, 1, online.ConsumableActivationCount - 1);

        // 同一实际槽前多出一个缺货槽；合并台账下标变化不应改变节用结果。
        var reordered = caster with { ConsumableSlots =
            [new(Juling, AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 1), .. caster.ConsumableSlots!] };
        var offline = ActionParticipationSessionEngine.Create(spec with { Members = [reordered] }, Catalog, wallet);
        offline.SwitchToOffline();
        var reserved = -Assert.Single(offline.TakeAssetDeltas()).QuantityDelta;
        offline.AdvanceTo(Start.AddSeconds(56.789));
        var restored = ActionParticipationSessionEngine.Restore(offline.Export(), Catalog);
        restored.AdvanceTo(end);
        restored.SwitchToOnline();
        var refunded = Assert.Single(restored.TakeAssetDeltas()).QuantityDelta;
        Assert.Equal(spent, reserved - refunded);
        Assert.Equal(online.ConsumableActivationCount, offline.ConsumableActivationCount + restored.ConsumableActivationCount);
    }

    [Fact]
    public void SoloFormationSaveDoesNotDependOnOtherBarSlots()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "聚灵", Start, Catalog.Fingerprint);
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Credit(new AssetKey(new ItemId(Juling)), 1, "simulation");
        var stats = CombatantStats.Create(1000, 10, 0, 20) with { ConsumableSavePoints = 50 };
        bool Saves(int seed, bool extraSlot)
        {
            player.Settings.AutoUseSlots.Clear();
            if (extraSlot) player.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 0, "item.zhixue-powder", 1, true,
                Group: AutoUseSlotState.SlotGroupPotion));
            player.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 2, Juling, 1, true));
            var battle = DeterministicCombatEngine.Start("battle", seed, stats, stats);
            Dictionary<AssetKey, double>? deltas = null;
            SimulationEngine.SimulationEventTail? events = null;
            Assert.True(CombatActionRules.RechargeCombatSustainedSlots(player, Catalog, wallet, Start, Guid.Empty,
                battle, ref deltas, ref events));
            return deltas is null;
        }
        for (var seed = 1; seed <= 16; seed++) Assert.Equal(Saves(seed, false), Saves(seed, true));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void PartyOnlyDrainsAndWakesCurrentLoadoutAcrossSearchAndRestoredCombat(bool bossRound)
    {
        var action = Catalog.Actions.All.First(a => a.CombatEncounterId is { } id && Catalog.CombatEncounters[id].BossEnemyIds.Count > 0);
        var encounter = Catalog.CombatEncounters[action.CombatEncounterId!];
        var nodeId = Catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Contains(encounter.Id)).Id;
        var stats = CombatantStats.Create(1_000_000, 1, 500, 20) with { MaxManapoints = 100 };
        var member = new ActionParticipantSnapshot(PlayerId.New().Value.ToString("D"), "换阵", 20, 0, 0,
            stats.MaxHitpoints, 50, stats, []);
        ActionParticipantSnapshot Loadout(string itemId, double seconds) => member with
        {
            ConsumableSlots = [new(itemId, AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 0, 0, seconds, 10)]
        };
        const string normal = "item.mizong-formation-disk";
        const string duel = "item.zhenyue-formation-disk";
        var boss = Loadout(Juling, 0.25) with { Stats = stats with { ConsumableEffectPoints = 20 } };
        var preset = Loadout(normal, 20) with { BossLoadout = boss, DuelLoadout = Loadout(duel, 0.01) };
        var spec = new ActionParticipationSpec("session.qiwu-loadout", encounter.Id, nodeId, 71, 0,
            Start.ToUnixTimeSeconds(), [preset]) { ActionId = action.Id };
        var initial = ActionParticipationSessionEngine.Create(spec, Catalog).Export();
        var wave = initial.Expedition! with { WaveNumber = bossRound ? encounter.BattlesPerBoss : 1 };
        var session = ActionParticipationSessionEngine.Restore(initial with { Expedition = wave }, Catalog);
        Assert.True(session.NextVisibleBoundaryUtc > Start.AddSeconds(0.25));
        var entry = Start.AddSeconds(wave.PhaseDurationSeconds);
        session.AdvanceTo(entry);
        var restored = ActionParticipationSessionEngine.Restore(session.Export(), Catalog);
        Assert.True(restored.NextVisibleBoundaryUtc > entry.AddSeconds(0.01));
        restored.AdvanceTo(entry.AddSeconds(0.1));
        if (bossRound)
        {
            var buff = Assert.Single(restored.Export().Expedition!.PlayerState!.Buffs!, b => b.BuffId == "formation.juling");
            Assert.Equal(6, Assert.Single(buff.Effects!, e => e.Channel == BuffEffectChannel.MpRegen).Value, 8);
        }
        var ledger = restored.Export().ConsumableLedger!;
        double Remaining(string id) => Assert.Single(ledger, row => row.ItemId == id).SustainedRemainingSeconds;
        Assert.Equal(bossRound ? 20 : 19.9, Remaining(normal), 7);
        Assert.Equal(bossRound ? 0.15 : 0.25, Remaining(Juling), 7);
        Assert.Equal(0.01, Remaining(duel), 7);
        restored.ShiftFrozenMemberConsumableCooldowns(0, 0.1);
        Assert.Equal(initial.ConsumableLedger, restored.Export().ConsumableLedger);
    }

    [Fact]
    public void DuelFreezesOneSaveAndIndependentCooldownForEachCastThroughPlayback()
    {
        var (a, b, seed) = DuelTagFixture.Build("consumable");
        var stats = a[0].Stats with { Traits = [CombatTraitRules.FufajiTraitId], MaxHitpoints = 1_000_000,
            ConsumableEffectPoints = 10, ConsumableCooldownReductionPoints = 20, ConsumableSavePoints = 100 };
        var caster = a[0] with { Stats = stats, Skills = [], ConsumableSlots = [new(0, AutoUseSlotState.SlotGroupGeneral, Leiji, 0, 0)] };
        var enemy = b[0] with { Stats = stats, ConsumableSlots = [] };
        var script = DuelScriptEngine.Resolve(caster, enemy, seed, DuelSettings.Default, Catalog);
        var casts = script.Events.Where(e => e.AbilityId == Leiji && e.AttackerIsInitiator).ToArray();
        Assert.True(casts.Length >= 2);
        Assert.Equal(10, casts[1].AtSeconds - casts[0].AtSeconds, 8);
        Assert.True(casts[0].ConsumableSaved);
        Assert.Equal(1600, casts[0].AttackerManapointsAfter, 8);
        var baseline = DuelScriptEngine.Resolve(caster with { Stats = stats with { ConsumableEffectPoints = 0 } }, enemy,
            seed, DuelSettings.Default, Catalog).Events.First(e => e.AbilityId == Leiji);
        Assert.True(baseline.Damage > 0);
        Assert.Equal(baseline.Damage * 1.1, casts[0].Damage, 7);
        var viewer = PlayerAggregate.Create(caster.PlayerId, AccountId.New(), "回放", Start, Catalog.Fingerprint);
        viewer.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 0, Leiji, 1, true));
        var item = Catalog.Items[new ItemId(Leiji)];
        var wallet = new AssetWallet(viewer.PlayerId);
        wallet.Credit(new AssetKey(item.Id), 1, "simulation");
        Dictionary<AssetKey, double>? deltas = null;
        Assert.True(CombatActionRules.TryApplyDuelPlaybackItem(viewer, Catalog, wallet,
            new(Guid.Empty, item, item.Consumable!, 123, 124, casts[0]), ref deltas));
        Assert.Null(deltas);
        Assert.Equal(133, viewer.Combat.TalismanCooldowns[Leiji], 8);
    }
}
