using System.Text.Json;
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

/// <summary>
/// 第 42 轮 ECS 消耗品跨槽共享冷却、组队波首级联/尸体阵盘过滤与同刻波次虚拟存活多目标选择回归单测
/// （<c>GA-FIX-20261213-20</c>、<c>GA-FIX-20261213-21</c>、<c>GA-FIX-20261213-23</c>）。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round42EcsFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 13, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261213-20</c>：
    /// 1) 单人波中冻结在 <c>PlayerWaveAbilities</c> 主动术法位的符箓先触发写入 <c>Combat.TalismanCooldowns</c> 后，
    ///    波中新装入 <c>general</c> 槽的同名符箓（槽位自身 <c>CooldownUntilUnixSeconds == 0</c>）必须受 <c>TalismanCooldowns</c> 反向约束不得 <c>0 CD</c> 二连发，且多槽同物品同步保高写冷却；
    /// 2) 组队会话同一成员携带多槽位同款即时消耗品时，触发一槽后同成员其余同物品会话槽同步进入共享冷却。
    /// </summary>
    [Fact]
    public async Task PveInstantConsumables_EnforceCrossSlotSharedCooldownInSoloWaveAndPartySession()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var talismanItem = catalog.Items.Values.First(it =>
            string.Equals(it.DisplaySubCategory, TechniqueCatalog.Talisman, StringComparison.Ordinal)
            && it.Consumable is { IsContinuous: false, Durable: false, Strike: not null } c
            && c.UsableInBars.Contains(AutoUseBar.Combat));
        var abilityTalismanTraitId = CombatTraitRules.AllTraits.Keys
            .First(tid => CombatTraitRules.CanEquipTalismanInAbilitySlot([tid]));

        // 1) 单人波内：仅在主动术法槽 1 装配符箓开波（冻结进 PlayerWaveAbilities），波中先由冻结术法位触发一次
        var solo = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "波中换符修士", Baseline, catalog.Fingerprint);
        solo.World.NodeId = nodeId;
        solo.SkipTutorial();
        solo.Progression.RealmLevel = 80;
        solo.Progression.AwakenTrait(abilityTalismanTraitId);
        solo.Progression.SetTraits([abilityTalismanTraitId]);
        PlayerAttributeResolver.Apply(solo, catalog);
        solo.Resources.Hitpoints = solo.Resources.MaxHitpoints;
        solo.Resources.Manapoints = solo.Resources.MaxManapoints;
        solo.ReplaceCombatSlots([new PlayerAbilitySlot(null, 1), new PlayerAbilitySlot(talismanItem.Id.Value, 1)], solo.Loadout.Equipment);
        solo.Loadout.ConsumableTriggers[talismanItem.Id.Value] = [];

        var queued = solo.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, catalog.Actions);
        var encDef = SimulationEngine.ResolveCombatEncounterForAction(solo, combatDef, 0, catalog);
        var search = SimulationEngine.CreateCombatSearchState(solo, queued, encDef, CombatExpeditionPhase.InitialSearch, catalog, seed: 88L);
        search = search with { PhaseElapsedSeconds = search.PhaseDurationSeconds };
        var wallet = new AssetWallet(solo.PlayerId);
        wallet.Apply(new AssetDelta(solo.PlayerId, new AssetKey(talismanItem.Id), 5d, "seed"));
        var entry = SimulationEngine.PrepareCombatEntry(solo, queued, combatDef, encDef, search, catalog, wallet, Baseline);
        var toughEnemy = entry.Expedition.Enemies![0];
        queued.Expedition = entry.Expedition with
        {
            Enemies = [toughEnemy with { State = toughEnemy.State with { Hitpoints = 100_000d } }]
        };
        entry.Battle!.Enemies[0].Hitpoints = 100_000d;

        var t1 = Baseline.AddSeconds(1);
        var tail = new SimulationEngine.SimulationEventTail();
        var firstSpend = ActionExecutionRules.ActivateInstantConsumables(solo, catalog, wallet, t1, tail, live: null, liveState: entry.Battle);
        Assert.Single(firstSpend);
        foreach (var d in firstSpend) wallet.Apply(d);
        var expectedCdUntil = solo.Combat.TalismanCooldowns[talismanItem.Id.Value];
        Assert.True(expectedCdUntil > t1.ToUnixTimeMilliseconds() / 1000d + 1d);

        // 波中玩家在 general 槽新挂入同一符箓（槽位初始 CooldownUntilUnixSeconds == 0）：t=2s 复查必须受 TalismanCooldowns 拦截，零二连发！
        solo.ConfigureAutoUse(AutoUseBar.Combat, 0, talismanItem.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        solo.Settings.AutoUseSlots[0] = solo.Settings.AutoUseSlots[0] with { CooldownUntilUnixSeconds = 0d };
        var t2 = Baseline.AddSeconds(2);
        var secondSpend = ActionExecutionRules.ActivateInstantConsumables(solo, catalog, wallet, t2, tail, live: null, liveState: entry.Battle);
        Assert.Empty(secondSpend);

        // 2) 组队会话：同一成员携带两个同款即时符箓会话槽（general + ability），入场波首仅触发 1 次且两槽位冷却同步保高
        var member = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "组队双槽符修", Baseline, catalog.Fingerprint);
        member.World.NodeId = nodeId;
        member.SkipTutorial();
        member.Progression.RealmLevel = 80;
        member.Progression.AwakenTrait(abilityTalismanTraitId);
        member.Progression.SetTraits([abilityTalismanTraitId]);
        PlayerAttributeResolver.Apply(member, catalog);
        member.Resources.Hitpoints = member.Resources.MaxHitpoints;
        member.Resources.Manapoints = member.Resources.MaxManapoints;
        member.Loadout.ConsumableTriggers[talismanItem.Id.Value] = [];

        var memberSnap = member.CaptureActionParticipantSnapshot(catalog) with
        {
            ConsumableSlots =
            [
                new ActionConsumableSlot(talismanItem.Id.Value, AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 0),
                new ActionConsumableSlot(talismanItem.Id.Value, AutoUseBar.Combat, AutoUseSlotState.SlotGroupAbility, 1)
            ]
        };
        Assert.Equal(2, memberSnap.ConsumableSlots!.Count(s => s.ItemId == talismanItem.Id.Value));
        var spec = new ActionParticipationSpec("sess-r42-shared-cd", encDef.Id, nodeId, 91L, 0d,
            Baseline.ToUnixTimeMilliseconds() / 1000d, [memberSnap])
        {
            ActionId = combatDef.Id
        };

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var partyBalances = new[] { new AssetBalance(member.PlayerId, new AssetKey(talismanItem.Id), 5d, 0) };
        var (session, _) = await runtime.CreateParticipationAsync(spec, partyBalances);
        var entryAt = Baseline.AddSeconds(session.Export().Expedition!.PhaseDurationSeconds);
        var settlements = await runtime.AdvanceParticipationAsync(session, entryAt, ending: false);

        var memberSettlement = Assert.Single(settlements);
        var matchingSlots = memberSettlement.ConsumableSlots!.Where(s => s.ItemId == talismanItem.Id.Value).ToArray();
        Assert.Equal(2, matchingSlots.Length);
        var entryUnix = entryAt.ToUnixTimeMilliseconds() / 1000d;
        Assert.All(matchingSlots, s => Assert.True(s.CooldownUntilUnixSeconds > entryUnix));
        var deltas = session.TakeAssetDeltas();
        var totalSpent = deltas.Where(d => d.Asset.ItemId == talismanItem.Id).Sum(d => d.QuantityDelta);
        Assert.Equal(-1d, totalSpent, 9);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-21</c>：
    /// 1) 组队 <c>StartWave</c> 执行 <c>256</c> 趟级联：槽 0 回血丹（气血 &lt; 99% 触发）在首趟满血跳过，槽 1 燃血打击符箓扣血后同刻级联唤醒槽 0 回血丹；
    /// 2) 组队 <c>OverlaySessionSustained</c> 对 <c>0 HP</c> 阵亡队友跳过全队光环阵盘 Buff 挂载，仅存活成员获得阵盘增益。
    /// </summary>
    [Fact]
    public async Task PartyStartWave_CascadesSelfCostTalismanIntoHealPill_AndSkipsDeadTeammateSustainedOverlay()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        const string dungeonId = "dungeon.qingyun-secret-gorge";
        var dungeonNodeId = catalog.Dungeons[dungeonId].NodeId;

        var bloodTalisman = catalog.Items.Values.First(it =>
            it.Consumable is { IsContinuous: false, Durable: false, Strike.HitpointCostRatio: > 0 } c
            && c.UsableInBars.Contains(AutoUseBar.Combat));
        var healPill = catalog.Items.Values.First(it =>
            it.Consumable is { IsContinuous: false, Durable: false, Strike: null, HitpointRestoreRegenRatio: > 0 } c
            && c.UsableInBars.Contains(AutoUseBar.Combat));
        string? auraBuffId = null;
        var teamFormation = catalog.Items.Values.First(it =>
        {
            if (!string.Equals(it.SubCategory, AutoUseBar.Formation, StringComparison.Ordinal)
                || it.Consumable is not { IsContinuous: true, DurationSeconds: > 0, Durable: false } c
                || !c.UsableInBars.Contains(AutoUseBar.Combat)
                || (c.Triggers is not null && c.Triggers.Count > 0))
                return false;
            var buffs = catalog.RawItems[it.Id.Value].GetProperty("consumable").GetProperty("buffs");
            foreach (var b in buffs.EnumerateArray())
            {
                if (!b.TryGetProperty("teamWide", out var tw) || tw.GetBoolean())
                {
                    auraBuffId = b.GetProperty("buffId").GetString();
                    return true;
                }
            }
            return false;
        });
        Assert.NotNull(auraBuffId);

        using var triggerDoc = JsonDocument.Parse("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than","value":99.9}""");
        var lowHpTrigger = new[] { triggerDoc.RootElement.Clone() };

        var leader = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "燃血队长", Baseline, catalog.Fingerprint);
        leader.World.NodeId = dungeonNodeId;
        leader.SkipTutorial();
        leader.Progression.RealmLevel = 60;
        PlayerAttributeResolver.Apply(leader, catalog);
        leader.Resources.Hitpoints = leader.Resources.MaxHitpoints;
        leader.Resources.Manapoints = leader.Resources.MaxManapoints;
        // 槽序（同在 general 组以严格锁定顺序 0 -> 1 -> 2）：先排回血丹（首趟 100% 满血不满足 <99.9%），再排无条件燃血符箓与全队阵盘
        leader.ConfigureAutoUse(AutoUseBar.Combat, 0, healPill.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        leader.ConfigureAutoUse(AutoUseBar.Combat, 1, bloodTalisman.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        leader.ConfigureAutoUse(AutoUseBar.Combat, 2, teamFormation.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        leader.Loadout.ConsumableTriggers[healPill.Id.Value] = lowHpTrigger;
        leader.Loadout.ConsumableTriggers[bloodTalisman.Id.Value] = [];

        var fallenAlly = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "躺尸队友", Baseline, catalog.Fingerprint);
        fallenAlly.World.NodeId = dungeonNodeId;
        fallenAlly.SkipTutorial();
        fallenAlly.Progression.RealmLevel = 60;
        PlayerAttributeResolver.Apply(fallenAlly, catalog);
        fallenAlly.Resources.Hitpoints = fallenAlly.Resources.MaxHitpoints;
        fallenAlly.Resources.Manapoints = fallenAlly.Resources.MaxManapoints;

        var rawLeaderSnap = leader.CaptureActionParticipantSnapshot(catalog);
        var leaderSnap = rawLeaderSnap with
        {
            Stats = rawLeaderSnap.Stats with { AttackPower = 1d, SpellAttack = 1d },
            InitialTiliValue = 100
        };
        // 显式构造 InitialHitpoints = 0 的已阵亡队友快照模拟倒地随队入波
        var fallenSnap = fallenAlly.CaptureActionParticipantSnapshot(catalog) with
        {
            InitialHitpoints = 0d,
            InitialTiliValue = 100
        };

        var spec = new ActionParticipationSpec("sess-r42-cascade-corpse", dungeonId, dungeonNodeId, 33L, 0d,
            Baseline.ToUnixTimeMilliseconds() / 1000d, [leaderSnap, fallenSnap])
        {
            ActionId = new ActionId(dungeonId),
            DungeonId = dungeonId
        };

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var balances = new[]
        {
            new AssetBalance(leader.PlayerId, new AssetKey(healPill.Id), 3d, 0),
            new AssetBalance(leader.PlayerId, new AssetKey(bloodTalisman.Id), 3d, 0),
            new AssetBalance(leader.PlayerId, new AssetKey(teamFormation.Id), 2d, 0)
        };
        var (session, _) = await runtime.CreateParticipationAsync(spec, balances);
        var entryAt = Baseline.AddSeconds(session.Export().Expedition!.PhaseDurationSeconds);
        await runtime.AdvanceParticipationAsync(session, entryAt, ending: false);

        var deltas = session.TakeAssetDeltas();
        // 燃血符箓在首趟扣血后，同刻第 2 趟级联成功唤醒槽 0 回血丹
        Assert.Contains(deltas, d => d.Asset.ItemId == bloodTalisman.Id && d.QuantityDelta == -1d);
        Assert.Contains(deltas, d => d.Asset.ItemId == healPill.Id && d.QuantityDelta == -1d);
        Assert.Contains(deltas, d => d.Asset.ItemId == teamFormation.Id && d.QuantityDelta == -1d);

        // 存活队长挂有全队光环阵盘 Buff，而 0 HP 阵亡队友身上不得挂载该阵盘 Buff
        var exportedExp = session.Export().Expedition!;
        Assert.Contains(exportedExp.PlayerState!.Buffs!, b => b.BuffId == auraBuffId);
        var corpseState = exportedExp.Allies!.Single(a => a.MemberIndex == 1).State;
        Assert.Equal(0d, corpseState.Hitpoints, 9);
        if (corpseState.Buffs is { } corpseBuffs)
            Assert.DoesNotContain(corpseBuffs, b => b.BuffId == auraBuffId);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-23</c>：在 <see cref="SimultaneousCombatWave"/> 同刻结算窗口内已承受致死虚拟伤害（尚未 <c>Commit</c> 扣减实体气血）的敌人，
    /// 调用 <see cref="DeterministicCombatEngine.SelectEnemyTargets"/> 多目标抽取时必须按虚拟存活上下文将其排除。
    /// </summary>
    [Fact]
    public void SelectEnemyTargets_ExcludesVirtuallyLethalTargetsWithinSimultaneousCombatWave()
    {
        var pStats = CombatantStats.Create(1_000, 100, 20, 2.0);
        var eStats = CombatantStats.Create(500, 50, 10, 2.0);
        var encounter = CombatEncounterState.Create(
            "enc-r42-wave-targets",
            seed: 19L,
            new CombatantTemplate(pStats),
            [new CombatantTemplate(eStats), new CombatantTemplate(eStats)]);

        // 无同刻波次时，两只存活敌方均被选中
        var both = DeterministicCombatEngine.SelectEnemyTargets(encounter, 0UL, maxTargets: 2, attackerCount: 0d, channel: 11UL);
        Assert.Equal(2, both.Count);

        // 开启同刻波次并对 enemy.0 记入致死虚拟伤害（此时 enemy.0.Hitpoints 仍为 500，但虚拟已阵亡）
        var wave = new SimultaneousCombatWave(0);
        encounter.ActiveWave = wave;
        try
        {
            wave.RecordDamage(encounter, encounter.Player, encounter.Enemies[0], 600d, accumulateXuyi: false);
            Assert.True(encounter.Enemies[0].IsAlive);
            var filtered = DeterministicCombatEngine.SelectEnemyTargets(encounter, 0UL, maxTargets: 2, attackerCount: 0d, channel: 11UL);
            var survivor = Assert.Single(filtered);
            Assert.Same(encounter.Enemies[1], survivor);
        }
        finally
        {
            encounter.ActiveWave = null;
        }
    }
}
