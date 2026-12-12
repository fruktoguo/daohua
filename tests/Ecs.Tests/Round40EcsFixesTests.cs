using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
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
using YuoCore.Ecs;

namespace Ecs.Tests;

/// <summary>
/// 第 40 轮 ECS 内核、符箓冷却守恒、斗法集火扣件对齐与资源调度回归单测：
/// 1. <c>GA-FIX-20261212-44</c>：<see cref="EcsCombatTriggerSink"/> 统一 <c>IsDisposed</c>/<c>RequireHost</c> 校验，且 <c>Drain</c> 异常时必在 <c>finally</c> 清空触发队列；
/// 2. <c>GA-FIX-20261212-45</c>：单人/组队 PVE <c>general</c> 槽即时符箓与卸槽保最大冷却写入 <c>Combat.TalismanCooldowns</c>，杜绝换入主动术法槽 0-CD 漏洞；
/// 3. <c>GA-FIX-20261212-46</c>：PVP 斗法剧本同波集火溢出补发落空帧保证回放扣件 1:1 对齐，且回放仅对单次 <c>allEnemies</c> 不重复目标合并子帧；
/// 4. <c>GA-FIX-20261212-47</c>：常规 ECS 资源窗口与 <see cref="SimulationEngine"/> 及时清理过期 <c>TalismanCooldowns</c>，<see cref="SimulationSchedule"/> 到期排入 <c>0s</c> 立即唤醒。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round40EcsFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261212-44</c>：验证目标单位实体已 <c>Dispose</c> 时，<see cref="EcsCombatTriggerSink.ChannelingAttacked"/> 与
    /// <see cref="EcsCombatTriggerSink.JianjueDamageTaken"/> 统一由 <c>RequireReactionTarget</c> 拦截抛错（无空引用风险）；
    /// 且 <see cref="EcsCombatTriggerSink.Drain"/> 在派发途中命中已销毁单位或宿主失效抛错后，<c>PendingTriggers</c> 均被清空不留残帧。
    /// </summary>
    [Fact]
    public async Task CombatTriggerSink_ValidatesDisposedTargetEntities_AndDrainClearsPendingTriggersOnException()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var fixturePlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "触发校验修士", Baseline, catalog.Fingerprint);
        fixturePlayer.World.NodeId = nodeId;
        fixturePlayer.SkipTutorial();
        PlayerAttributeResolver.Apply(fixturePlayer, catalog);
        fixturePlayer.Resources.Hitpoints = fixturePlayer.Resources.MaxHitpoints;
        fixturePlayer.Resources.Manapoints = fixturePlayer.Resources.MaxManapoints;
        var fixtureQueued = fixturePlayer.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, catalog.Actions);
        var fixtureEncDef = SimulationEngine.ResolveCombatEncounterForAction(fixturePlayer, combatDef, 0, catalog);
        var fixtureSearch = SimulationEngine.CreateCombatSearchState(fixturePlayer, fixtureQueued, fixtureEncDef, CombatExpeditionPhase.InitialSearch, catalog, seed: 101L);
        fixtureSearch = fixtureSearch with { PhaseElapsedSeconds = fixtureSearch.PhaseDurationSeconds };
        var encounter = SimulationEngine.PrepareCombatEntry(
            fixturePlayer, fixtureQueued, combatDef, fixtureEncDef, fixtureSearch, catalog, new AssetWallet(fixturePlayer.PlayerId), Baseline).Battle!;

        using var shard = new EcsWorldShard(catalog, setWorldAsDefault: false);

        var runTask = shard.Fiber.CallAsync((fiber, _) =>
        {
            var world = fiber.World;
            var playerUnit = encounter.Player;
            var enemyUnit = encounter.Enemies[0];

            var hostEntity = new YuoEntity(world);
            var host = hostEntity.AddComponent<CombatEncounterComponent>();
            host.State = encounter;

            var playerEntity = new YuoEntity(world);
            playerEntity.AddComponent<CombatantComponent>().State = playerUnit;
            CombatTriggerSurface.Attach(playerEntity, playerUnit);

            var enemyEntity = new YuoEntity(world);
            enemyEntity.AddComponent<CombatantComponent>().State = enemyUnit;
            CombatTriggerSurface.Attach(enemyEntity, enemyUnit);

            var sink = new EcsCombatTriggerSink(host);
            encounter.TriggerSink = sink;

            // 销毁敌方单位实体后，ChannelingAttacked 与 JianjueDamageTaken 均须由 RequireReactionTarget 拦截
            enemyEntity.Dispose();
            using var buffDoc = JsonDocument.Parse("""{"buffId":"buff.test-channel","name":"护体","durationSeconds":5}""");
            var channelingReaction = new CombatChannelingAttacked(
                encounter, playerUnit, enemyUnit, buffDoc.RootElement, 1.0, 0.0, "ability.test");
            Assert.Throws<InvalidOperationException>(() => sink.ChannelingAttacked(in channelingReaction));
            Assert.Throws<InvalidOperationException>(() => sink.JianjueDamageTaken(encounter, enemyUnit, 1));

            // Drain 派发途中遇到已销毁单位实体抛出 DomainException，finally 必须清空整个 PendingTriggers 队列
            var hitEvents = new List<CombatEvent>
            {
                new(1.0, playerUnit.Id, enemyUnit.Id, 20d, true, CombatDamageKind.Physical, 480d)
            };
            var hitCtx = new CombatHitContext
            {
                Encounter = encounter,
                Attacker = playerUnit,
                Target = enemyUnit,
                AttackStats = playerUnit.Stats,
                Side = 0UL,
                Count = 1d,
                AtSeconds = 1.0,
                Hit = true,
                Damage = 20d,
                ActualDamage = 20d,
                RawDamage = 20d
            };
            encounter.PendingTriggers.Add(new PendingCombatTrigger(
                CombatTriggerKind.OnHit, enemyUnit.EntityId, enemyUnit, hitCtx, hitEvents, 0));
            encounter.PendingTriggers.Add(new PendingCombatTrigger(
                CombatTriggerKind.OnHit, playerUnit.EntityId, playerUnit, hitCtx, hitEvents, 0));

            var ex = Assert.Throws<DomainException>(() => sink.Drain(encounter));
            Assert.Equal(DomainErrorCode.InvariantViolation, ex.Code);
            Assert.Empty(encounter.PendingTriggers);

            // 宿主实体自身销毁时，Dispatch 首句 RequireHost 同样拦截并清空队列
            hostEntity.Dispose();
            encounter.PendingTriggers.Add(new PendingCombatTrigger(
                CombatTriggerKind.OnHit, playerUnit.EntityId, playerUnit, hitCtx, hitEvents, 0));
            Assert.Throws<InvalidOperationException>(() => sink.Drain(encounter));
            Assert.Empty(encounter.PendingTriggers);

            return ValueTask.FromResult(true);
        });
        await shard.Fiber.DrainMailboxAsync();
        await runTask;
    }

    /// <summary>
    /// <c>GA-FIX-20261212-45</c>：验证单人 PVE <c>general</c> 槽激活即时符箓、<see cref="PlayerAggregate.ConfigureAutoUse"/> 卸下/替换冷却中符箓槽、
    /// 以及组队 <see cref="PlayerAggregate.ApplyActionParticipationSettlement"/> 结算回写，均以保最大值方式写入 <c>Combat.TalismanCooldowns</c>，
    /// 使玩家将符箓从通用消耗品槽迁入主动术法槽时无法刷出 0-CD。
    /// </summary>
    [Fact]
    public void PveGeneralTalisman_ConfigureAutoUseUnequip_AndPartySettlement_PreserveMaxCooldownInTalismanCooldowns()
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

        // 1. 单人 PVE general 槽激活即时符箓：同时写入 AutoUseSlots 冷却与 Combat.TalismanCooldowns
        var soloPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "单人符修", Baseline, catalog.Fingerprint);
        soloPlayer.World.NodeId = nodeId;
        soloPlayer.SkipTutorial();
        soloPlayer.Progression.RealmLevel = 80;
        soloPlayer.Progression.AwakenTrait(abilityTalismanTraitId);
        soloPlayer.Progression.SetTraits([abilityTalismanTraitId]);
        PlayerAttributeResolver.Apply(soloPlayer, catalog);
        soloPlayer.Resources.Hitpoints = soloPlayer.Resources.MaxHitpoints;
        soloPlayer.Resources.Manapoints = soloPlayer.Resources.MaxManapoints;
        soloPlayer.ConfigureAutoUse(AutoUseBar.Combat, 0, talismanItem.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        soloPlayer.Loadout.ConsumableTriggers[talismanItem.Id.Value] = [];

        var queued = soloPlayer.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, catalog.Actions);
        var encDef = SimulationEngine.ResolveCombatEncounterForAction(soloPlayer, combatDef, 0, catalog);
        var search = SimulationEngine.CreateCombatSearchState(soloPlayer, queued, encDef, CombatExpeditionPhase.InitialSearch, catalog, seed: 77L);
        search = search with { PhaseElapsedSeconds = search.PhaseDurationSeconds };
        var wallet = new AssetWallet(soloPlayer.PlayerId);
        wallet.Apply(new AssetDelta(soloPlayer.PlayerId, new AssetKey(talismanItem.Id), 5d, "seed"));
        var entry = SimulationEngine.PrepareCombatEntry(soloPlayer, queued, combatDef, encDef, search, catalog, wallet, Baseline);

        var tActivate = Baseline.AddSeconds(2);
        var events = new SimulationEngine.SimulationEventTail();
        var deltas = ActionExecutionRules.ActivateInstantConsumables(
            soloPlayer, catalog, wallet, tActivate, events, live: null, liveState: entry.Battle);
        Assert.Single(deltas);
        var slotCd = soloPlayer.Settings.AutoUseSlots.Single(s => s.ItemId == talismanItem.Id.Value).CooldownUntilUnixSeconds;
        Assert.True(slotCd > tActivate.ToUnixTimeMilliseconds() / 1000d);
        Assert.Equal(slotCd, soloPlayer.Combat.TalismanCooldowns[talismanItem.Id.Value], 9);

        // 2. ConfigureAutoUse 卸下仅存在于槽位上的旧符箓冷却时，自动归档至 Combat.TalismanCooldowns 并标脏 Combat
        var swapPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "切槽防刷修士", Baseline, catalog.Fingerprint);
        swapPlayer.SkipTutorial();
        swapPlayer.Progression.RealmLevel = 80;
        swapPlayer.Progression.AwakenTrait(abilityTalismanTraitId);
        swapPlayer.Progression.SetTraits([abilityTalismanTraitId]);
        swapPlayer.ConfigureAutoUse(AutoUseBar.Combat, 0, talismanItem.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        var manualCdUntil = Baseline.ToUnixTimeMilliseconds() / 1000d + 55d;
        swapPlayer.Settings.AutoUseSlots[0] = swapPlayer.Settings.AutoUseSlots[0] with { CooldownUntilUnixSeconds = manualCdUntil };
        swapPlayer.Combat.TalismanCooldowns.Clear();
        swapPlayer.ConsumeDirtySections();

        // 先从 general 槽卸空，再装入主动术法槽 1：Combat.TalismanCooldowns 必须完整保留 55s 冷却
        swapPlayer.ConfigureAutoUse(AutoUseBar.Combat, 0, null, 1, false, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        Assert.Contains(PlayerSectionKind.Combat, swapPlayer.DirtySections);
        Assert.Equal(manualCdUntil, swapPlayer.Combat.TalismanCooldowns[talismanItem.Id.Value], 9);

        var nextAbilities = new[]
        {
            new PlayerAbilitySlot(null, 1),
            new PlayerAbilitySlot(talismanItem.Id.Value, 1)
        };
        swapPlayer.ReplaceCombatSlots(nextAbilities, swapPlayer.Loadout.Equipment);
        Assert.Equal(manualCdUntil, swapPlayer.Combat.TalismanCooldowns[talismanItem.Id.Value], 9);

        // 3. 组队结算回写：即便成员在会话中途已卸空 general 槽，结算中的符箓冷却仍保最大值写入 Combat.TalismanCooldowns
        var partyMember = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "队战符修", Baseline, catalog.Fingerprint);
        partyMember.World.NodeId = nodeId;
        partyMember.SkipTutorial();
        PlayerAttributeResolver.Apply(partyMember, catalog);
        partyMember.Resources.Hitpoints = partyMember.Resources.MaxHitpoints;
        partyMember.Resources.Manapoints = partyMember.Resources.MaxManapoints;
        partyMember.ConfigureAutoUse(AutoUseBar.Combat, 0, talismanItem.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        var snap = partyMember.CaptureActionParticipantSnapshot(catalog);
        var spec = new ActionParticipationSpec("sess-r40-talisman", encDef.Id, nodeId, 12L, 0d, Baseline.ToUnixTimeMilliseconds() / 1000d, [snap])
        {
            ActionId = combatDef.Id
        };
        Assert.NotNull(partyMember.StartActionParticipation(spec, Baseline, catalog.Actions));

        // 会话中途卸空 general 槽并清空本地 TalismanCooldowns 模拟旧态
        partyMember.ConfigureAutoUse(AutoUseBar.Combat, 0, null, 1, false, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        partyMember.Combat.TalismanCooldowns.Clear();

        var settleTo = Baseline.AddSeconds(5);
        var partyCdUntil = settleTo.ToUnixTimeMilliseconds() / 1000d + 45d;
        var settlement = new ActionParticipationMemberSettlement(
            "sess-r40-talisman",
            1L,
            partyMember.PlayerId,
            Baseline,
            settleTo,
            partyMember.Resources.Hitpoints,
            partyMember.Resources.Manapoints,
            0d,
            PlayerCombatSkillState.Empty,
            PlayerCombatBuffState.Empty,
            new CombatExpeditionState(encDef.Id, CombatExpeditionPhase.Search, 1d, 5d, 12L, 0d,
                partyMember.Resources.Hitpoints, partyMember.Resources.Manapoints, 0d, 0d, 0d, CombatOutcome.Running),
            1d,
            0d,
            [],
            [],
            [],
            [],
            ConsumableSlots:
            [
                new SessionConsumableSlot(0, talismanItem.Id.Value, AutoUseSlotState.SlotGroupGeneral, 0, partyCdUntil, 0d)
            ]);
        partyMember.ApplyActionParticipationSettlement(settlement, catalog);
        Assert.Equal(partyCdUntil, partyMember.Combat.TalismanCooldowns[talismanItem.Id.Value], 9);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-46</c>：
    /// 1) 2v2 斗法同波集火脆皮首目标时，后手队友虽遇目标已被击倒，仍补发 1 帧落空帧以保证回放端 1:1 扣减符箓并写入冷却，同时保持主客互换镜像对称；
    /// 2) 回放合并循环仅对 <c>allEnemies</c> 且目标下标不重复的子帧合并为 1 次扣件，同刻跨波次双槽位激活同一消耗品严格扣减 2 件。
    /// </summary>
    [Fact]
    public void DuelScriptAndPlayback_SameWaveFocusFireOverkillEmitsMissForParity_AndCrossWaveSameItemDoesNotCollapse()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatAction = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var duelNodeId = combatAction.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;

        var heavyCasterStats = CombatantStats.Create(8_000, 100, 20, 5.0) with
        {
            SpellAttack = 5_000,
            MaxManapoints = 2_000,
            Accuracy = 1_000_000
        };
        var fragileStats = CombatantStats.Create(300, 10, 0, 5.0) with
        {
            MaxManapoints = 500,
            Evasion = 0
        };
        var tankStats = CombatantStats.Create(20_000, 50, 20, 5.0) with
        {
            MaxManapoints = 500
        };

        DuelCombatant MakeCaster(PlayerId pid, string name) => new(
            pid, name, 100, heavyCasterStats, [], [], [],
            ConsumableSlots: [new DuelConsumableSlotSnapshot(0, AutoUseSlotState.SlotGroupGeneral, "item.leiji-talisman", 0, 0)],
            ItemBalances: new Dictionary<string, double> { ["item.leiji-talisman"] = 3 });

        var a0 = MakeCaster(PlayerId.New(), "甲首");
        var a1 = MakeCaster(PlayerId.New(), "甲副");
        var b0 = new DuelCombatant(PlayerId.New(), "乙脆", 100, fragileStats, [], [], []);
        var b1 = new DuelCombatant(PlayerId.New(), "乙坦", 100, tankStats, [], [], []);

        var teamA = new[] { a0, a1 };
        var teamB = new[] { b0 };

        var forward = DuelScriptEngine.Resolve(teamA, teamB, seed: 512L, new DuelSettings(MaxDuelSeconds: 3.0), catalog);
        var swapped = DuelScriptEngine.Resolve(teamB, teamA, seed: 512L, new DuelSettings(MaxDuelSeconds: 3.0), catalog);

        // 主客互换对称性严格成立
        Assert.Equal(forward.DurationSeconds, swapped.DurationSeconds, 9);
        Assert.Equal(forward.Events.Count, swapped.Events.Count);

        // t=0 波次中甲首击杀乙脆，甲副补发 1 帧落空事件，回放推进甲副视角时精确扣减 1 张雷击符并写入 TalismanCooldowns
        var a1OpeningEvent = Assert.Single(forward.Events, e =>
            e.AtSeconds == 0d && e.AttackerIsInitiator && e.AttackerUnitIndex == 1 && e.AbilityId == "item.leiji-talisman");
        Assert.False(a1OpeningEvent.Hit);
        Assert.Equal(0d, a1OpeningEvent.Damage);

        var duelId = Guid.NewGuid();
        var playbackA1 = DuelPlaybackState.ForTeamViewer(
            forward, duelId.ToString("N"), teamA, teamB, viewerIsInitiator: true, selfUnitIndex: 1);
        var playerA1 = PlayerAggregate.Create(a1.PlayerId, AccountId.New(), a1.DisplayName, Baseline, catalog.Fingerprint);
        playerA1.World.NodeId = duelNodeId;
        playerA1.SkipTutorial();
        playerA1.SetPresence(PresenceState.Online, Baseline);
        PlayerAttributeResolver.Apply(playerA1, catalog);
        playerA1.Resources.Hitpoints = playerA1.Resources.MaxHitpoints;
        playerA1.Resources.Manapoints = playerA1.Resources.MaxManapoints;
        playerA1.Duel.EncounterCharges = 1;
        playerA1.ConfigureAutoUse(AutoUseBar.Combat, 0, "item.leiji-talisman", 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        playerA1.Enqueue(new ActionIntent(combatAction.Id, -1, PvpEnabled: true), Baseline, catalog.Actions);
        SimulationEngine.AdvanceTo(playerA1, Baseline.AddSeconds(60), catalog, duel: new DuelAdvanceOptions(true));
        var matchAt = playerA1.LastSimulatedAt;
        playerA1.Actions[0].Expedition = playerA1.Actions[0].Expedition! with { Phase = CombatExpeditionPhase.DuelPending };
        Assert.True(playerA1.TryReserveDuel(duelId, matchAt.ToUnixTimeMilliseconds() / 1000d));
        playerA1.AttachDuel(playbackA1);

        var walletA1 = new AssetWallet(playerA1.PlayerId);
        walletA1.Apply(new AssetDelta(playerA1.PlayerId, new AssetKey(new ItemId("item.leiji-talisman")), 3d, "seed"));
        var resultA1 = SimulationEngine.AdvanceTo(playerA1, matchAt.AddSeconds(forward.DurationSeconds + 2d), catalog, walletA1, new DuelAdvanceOptions(true));
        foreach (var delta in resultA1.AssetDeltas) walletA1.Apply(delta);

        Assert.Equal(2d, walletA1.Get(new AssetKey(new ItemId("item.leiji-talisman"))), 9);
        Assert.True(playerA1.Combat.TalismanCooldowns.GetValueOrDefault("item.leiji-talisman") > matchAt.ToUnixTimeMilliseconds() / 1000d);

        // 2) 同刻双槽位（stackableSlotCount >= 2 的丹药）在 Wave 0 与 Wave 1 各激活 1 次 + AoE 符箓单波多目标 vs 重复目标：
        // 单波 AoE 命中目标 0、1 合并扣 1 件；若紧跟同刻第 2 次施放再次出现目标 0，不可跨施放吞并！
        var stackablePill = catalog.Items.Values.First(it =>
            it.Category == ItemDefinition.CategoryConsumable
            && it.Consumable is { IsContinuous: false, Durable: false, Strike: null } c
            && c.UsableInBars.Contains(AutoUseBar.Combat));
        var aoeTalisman = catalog.Items.Values.First(it =>
            it.Category == ItemDefinition.CategoryConsumable
            && it.Consumable is { IsContinuous: false, Durable: false, Strike.TargetType: "allEnemies" } c
            && c.UsableInBars.Contains(AutoUseBar.Combat));

        var multiSlotPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "双槽回放修士", Baseline, catalog.Fingerprint);
        multiSlotPlayer.World.NodeId = duelNodeId;
        multiSlotPlayer.SkipTutorial();
        multiSlotPlayer.SetPresence(PresenceState.Online, Baseline);
        PlayerAttributeResolver.Apply(multiSlotPlayer, catalog);
        multiSlotPlayer.Resources.Hitpoints = multiSlotPlayer.Resources.MaxHitpoints;
        multiSlotPlayer.Resources.Manapoints = multiSlotPlayer.Resources.MaxManapoints;
        multiSlotPlayer.Duel.EncounterCharges = 1;
        multiSlotPlayer.ConfigureAutoUse(AutoUseBar.Combat, 0, stackablePill.Id.Value, 1, true, AutoUseSlotState.SlotGroupPotion, gameData: catalog);
        multiSlotPlayer.ConfigureAutoUse(AutoUseBar.Combat, 0, aoeTalisman.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        multiSlotPlayer.Enqueue(new ActionIntent(combatAction.Id, -1, PvpEnabled: true), Baseline, catalog.Actions);
        SimulationEngine.AdvanceTo(multiSlotPlayer, Baseline.AddSeconds(60), catalog, duel: new DuelAdvanceOptions(true));
        var multiMatchAt = multiSlotPlayer.LastSimulatedAt;
        multiSlotPlayer.Actions[0].Expedition = multiSlotPlayer.Actions[0].Expedition! with { Phase = CombatExpeditionPhase.DuelPending };
        var multiDuelId = Guid.NewGuid();
        Assert.True(multiSlotPlayer.TryReserveDuel(multiDuelId, multiMatchAt.ToUnixTimeMilliseconds() / 1000d));

        var syntheticEvents = new[]
        {
            // 同刻 Wave 0 与 Wave 1 连续触发两枚同款可叠槽丹药 -> 必须扣 2 枚（不可合并）
            new DuelScriptEvent(0d, true, true, 0d, true, false, 500d, stackablePill.Id.Value, 50d, 100d, 100d, AttackerUnitIndex: 0, TargetUnitIndex: 0),
            new DuelScriptEvent(0d, true, true, 0d, true, false, 550d, stackablePill.Id.Value, 50d, 100d, 100d, AttackerUnitIndex: 0, TargetUnitIndex: 0),
            // 单次 allEnemies AoE 命中敌方 0 与敌方 1 -> 合并扣 1 张；紧接同刻再次命中敌方 0 -> 拆分为第 2 次扣件（共扣 2 张）
            new DuelScriptEvent(0.5d, true, false, 120d, true, false, 380d, aoeTalisman.Id.Value, 0d, 80d, 100d, AttackerUnitIndex: 0, TargetUnitIndex: 0),
            new DuelScriptEvent(0.5d, true, false, 120d, true, false, 380d, aoeTalisman.Id.Value, 0d, 80d, 100d, AttackerUnitIndex: 0, TargetUnitIndex: 1),
            new DuelScriptEvent(0.5d, true, false, 120d, true, false, 260d, aoeTalisman.Id.Value, 0d, 60d, 100d, AttackerUnitIndex: 0, TargetUnitIndex: 0),
        };
        var baseScript = DuelScriptEngine.Resolve([a0], [b0, b1], seed: 513L, new DuelSettings(MaxDuelSeconds: 1.0), catalog);
        var basePlayback = DuelPlaybackState.ForTeamViewer(
            baseScript, multiDuelId.ToString("N"), [a0], [b0, b1], viewerIsInitiator: true, selfUnitIndex: 0);
        var syntheticPlayback = basePlayback with
        {
            DurationSeconds = 1.0d,
            EventCursor = 0,
            Events = syntheticEvents
        };
        multiSlotPlayer.AttachDuel(syntheticPlayback);

        var multiWallet = new AssetWallet(multiSlotPlayer.PlayerId);
        multiWallet.Apply(new AssetDelta(multiSlotPlayer.PlayerId, new AssetKey(stackablePill.Id), 5d, "seed"));
        multiWallet.Apply(new AssetDelta(multiSlotPlayer.PlayerId, new AssetKey(aoeTalisman.Id), 5d, "seed"));
        var multiResult = SimulationEngine.AdvanceTo(multiSlotPlayer, multiMatchAt.AddSeconds(2d), catalog, multiWallet, new DuelAdvanceOptions(true));
        foreach (var delta in multiResult.AssetDeltas) multiWallet.Apply(delta);

        Assert.Equal(3d, multiWallet.Get(new AssetKey(stackablePill.Id)), 9);
        Assert.Equal(3d, multiWallet.Get(new AssetKey(aoeTalisman.Id)), 9);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-47</c>：验证 <see cref="SimulationSchedule.NextVisibleBoundaryUtc"/> 对已到期 <c>TalismanCooldowns</c> 返回 <c>from</c>（0 秒唤醒），
    /// 且在线 ECS 常规资源窗口与离线/同步 <see cref="SimulationEngine.AdvanceTo"/> 均在到期边界立即清理过期键并标脏 <c>Combat</c>，后续空推进零空转。
    /// </summary>
    [Fact]
    public async Task TalismanCooldowns_PruneOnNormalResourceWindowsAndSimulationEngine_AndWakeScheduleAtZeroWhenExpired()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var t0Unix = Baseline.ToUnixTimeMilliseconds() / 1000d;

        // 1. SimulationSchedule 唤醒检查：已过期符箓冷却立即返回 Baseline (0s)，未过期返回精确到期时刻
        var schedPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "符箓调度修士", Baseline, catalog.Fingerprint);
        schedPlayer.SkipTutorial();
        schedPlayer.Resources.RegenCarrySeconds = 0d;
        schedPlayer.Combat.TalismanCooldowns["item.leiji-talisman"] = t0Unix - 3d;
        Assert.Equal(Baseline, SimulationSchedule.NextVisibleBoundaryUtc(schedPlayer, catalog));

        schedPlayer.Combat.TalismanCooldowns["item.leiji-talisman"] = t0Unix + 2.5d;
        Assert.Equal(Baseline.AddSeconds(2.5), SimulationSchedule.NextVisibleBoundaryUtc(schedPlayer, catalog));

        // 2. 在线 EcsGameRuntime 常规资源窗口：推进越过到期点后当场移除过期键并标脏 Combat 分段，再推进空窗不再重复标脏
        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var onlinePlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "在线符冷清理", Baseline, catalog.Fingerprint);
        onlinePlayer.SkipTutorial();
        PlayerAttributeResolver.Apply(onlinePlayer, catalog);
        onlinePlayer.Resources.Hitpoints = onlinePlayer.Resources.MaxHitpoints;
        onlinePlayer.Resources.Manapoints = onlinePlayer.Resources.MaxManapoints;
        onlinePlayer.Combat.TalismanCooldowns["item.leiji-talisman"] = t0Unix + 2d;
        var onlineId = runtime.CreatePlayer(onlinePlayer, []);
        runtime.AcknowledgeDirtySections(onlineId, Enum.GetValues<PlayerSectionKind>());

        await runtime.RunPlayerOnceAsync(onlineId, Baseline.AddSeconds(2));
        Assert.Contains(PlayerSectionKind.Combat, runtime.GetDirtySections(onlineId));
        Assert.Null(runtime.ExportSnapshot(onlineId).State.Combat.TalismanCooldowns);

        runtime.AcknowledgeDirtySections(onlineId, Enum.GetValues<PlayerSectionKind>());
        await runtime.RunPlayerOnceAsync(onlineId, Baseline.AddSeconds(3));
        Assert.DoesNotContain(PlayerSectionKind.Combat, runtime.GetDirtySections(onlineId));

        // 3. SimulationEngine.AdvanceTo 常规窗口（< 48h）：到期清理过期符箓冷却并推进 StateVersion
        var enginePlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "补算符冷清理", Baseline, catalog.Fingerprint);
        enginePlayer.SetPresence(PresenceState.Offline, Baseline);
        enginePlayer.SkipTutorial();
        PlayerAttributeResolver.Apply(enginePlayer, catalog);
        enginePlayer.Resources.Hitpoints = enginePlayer.Resources.MaxHitpoints;
        enginePlayer.Resources.Manapoints = enginePlayer.Resources.MaxManapoints;
        enginePlayer.Combat.TalismanCooldowns["item.leiji-talisman"] = t0Unix + 3d;
        enginePlayer.ConsumeDirtySections();
        var verBefore = enginePlayer.StateVersion;

        var res = SimulationEngine.AdvanceTo(enginePlayer, Baseline.AddSeconds(5), catalog, new AssetWallet(enginePlayer.PlayerId));
        Assert.True(res.Changed);
        Assert.True(enginePlayer.StateVersion > verBefore);
        Assert.Empty(enginePlayer.Combat.TalismanCooldowns);
        Assert.Contains(PlayerSectionKind.Combat, enginePlayer.DirtySections);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-58</c>：验证 <see cref="ActionParticipationSessionEngine.CeilingToAdvanceMillisecond"/> 与
    /// <see cref="ActionParticipationSessionEngine.NextVisibleBoundaryUtc"/> 始终对齐到整毫秒网格（非正增量返回原值，任意亚毫秒/亚 tick 正增量至少进位 +1ms），
    /// 按返回的 <c>NextVisibleBoundaryUtc</c> 逐步驱动组队会话时单次推进即可跨越亚毫秒战斗边界，零 <c>0ms</c> 空转。
    /// </summary>
    [Fact]
    public void ActionParticipationSessionEngine_NextVisibleBoundaryUtc_CeilsToWholeMillisecondGridWithoutZeroStepSpin()
    {
        Assert.Equal(Baseline, ActionParticipationSessionEngine.CeilingToAdvanceMillisecond(Baseline, 0d));
        Assert.Equal(Baseline, ActionParticipationSessionEngine.CeilingToAdvanceMillisecond(Baseline, -0.5d));
        Assert.Equal(Baseline.AddMilliseconds(1), ActionParticipationSessionEngine.CeilingToAdvanceMillisecond(Baseline, 1e-12));
        Assert.Equal(Baseline.AddMilliseconds(1), ActionParticipationSessionEngine.CeilingToAdvanceMillisecond(Baseline, 0.0004d));
        Assert.Equal(Baseline.AddMilliseconds(1250), ActionParticipationSessionEngine.CeilingToAdvanceMillisecond(Baseline, 1.250d));
        Assert.Equal(Baseline.AddMilliseconds(1251), ActionParticipationSessionEngine.CeilingToAdvanceMillisecond(Baseline, 1.2504d));

        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var encId = catalog.WorldGraph.Nodes.First(n => n.Id == nodeId).EncounterIds[0];

        var leader = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "整毫秒队长", Baseline, catalog.Fingerprint);
        leader.World.NodeId = nodeId;
        leader.SkipTutorial();
        leader.Progression.RealmLevel = 25;
        PlayerAttributeResolver.Apply(leader, catalog);
        leader.Resources.Hitpoints = leader.Resources.MaxHitpoints;
        leader.Resources.Manapoints = leader.Resources.MaxManapoints;
        // 设定产生非整毫秒攻击间隔与亚毫秒回复余数
        leader.Resources.RegenCarrySeconds = 4.9996d;
        var frozen = leader.CaptureActionParticipantSnapshot(catalog) with
        {
            Stats = leader.CaptureActionParticipantSnapshot(catalog).Stats with { AttackIntervalSeconds = 1.0004d }
        };
        var spec = new ActionParticipationSpec("sess-r40-ceil-ms", encId, nodeId, 707L, 0d,
            Baseline.ToUnixTimeMilliseconds() / 1000d, [frozen])
        {
            ActionId = combatDef.Id
        };
        var engine = ActionParticipationSessionEngine.Create(spec, catalog);

        var current = Baseline;
        for (var step = 0; step < 16 && !engine.IsEnded; step++)
        {
            var next = engine.NextVisibleBoundaryUtc;
            Assert.NotNull(next);
            Assert.Equal(0L, next!.Value.UtcTicks % TimeSpan.TicksPerMillisecond);
            Assert.True(next.Value > current, $"第 {step} 步 NextVisibleBoundaryUtc 未严格前进：{next.Value:O} <= {current:O}");
            var settlements = engine.AdvanceTo(next.Value);
            Assert.True(settlements[0].To > settlements[0].From);
            current = settlements[0].To;
        }
    }

    /// <summary>
    /// <c>GA-FIX-20261212-59</c>：单人 PVE 战斗中携带条件触发的持续消耗品（开战满血不满足、窗内首次受击跨过阈值）时，
    /// 在战斗自然边界当拍完成补能与战内 Buff 注入，且窗末仅扣减未扣尾段；在线高频小步、在线单步整窗与离线 <see cref="SimulationEngine.AdvanceTo"/> 逐位一致。
    /// </summary>
    [Fact]
    public async Task SoloPveConditionalSustainedConsumable_RechargesAtMidWindowCombatBoundary_MatchingOnlineAndOffline()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var sustainedItems = catalog.Items.Values
            .Where(it => it.Category == ItemDefinition.CategoryConsumable
                && it.Consumable is { IsContinuous: true, Durable: false, DurationSeconds: >= 20 } c
                && c.UsableInBars.Contains(AutoUseBar.Combat)
                && c.UniqueEffect == ConsumableUniqueEffect.None)
            .Take(2)
            .ToArray();
        if (sustainedItems.Length < 2)
        {
            sustainedItems = catalog.Items.Values
                .Where(it => it.Category == ItemDefinition.CategoryConsumable
                    && it.Consumable is { IsContinuous: true, Durable: false, DurationSeconds: >= 20 } c
                    && c.UsableInBars.Contains(AutoUseBar.Combat))
                .GroupBy(it => it.Consumable!.UniqueEffect)
                .Select(g => g.First())
                .Take(2)
                .ToArray();
        }
        var activeItem = sustainedItems[0];
        var conditionalItem = sustainedItems[1];

        PlayerAggregate BuildFighter()
        {
            var p = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "阵盘补能修士", Baseline, catalog.Fingerprint);
            p.World.NodeId = nodeId;
            p.SkipTutorial();
            p.Progression.RealmLevel = 15;
            PlayerAttributeResolver.Apply(p, catalog);
            p.Resources.Hitpoints = p.Resources.MaxHitpoints;
            p.Resources.Manapoints = p.Resources.MaxManapoints;
            p.ConfigureAutoUse(AutoUseBar.Combat, 0, activeItem.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
            p.ConfigureAutoUse(AutoUseBar.Combat, 1, conditionalItem.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
            // 槽 0 预充 25s 存续期（不切碎 5s 窗口）；槽 1 初始 0s，仅在气血 < 99.9% 时战内受击触发补能
            for (var i = 0; i < p.Settings.AutoUseSlots.Count; i++)
            {
                if (p.Settings.AutoUseSlots[i].ItemId == activeItem.Id.Value)
                    p.Settings.AutoUseSlots[i] = p.Settings.AutoUseSlots[i] with { RemainingDurationSeconds = 25d };
            }
            using var trigDoc = JsonDocument.Parse("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than","value":99.9}""");
            p.Loadout.ConsumableTriggers[conditionalItem.Id.Value] = [trigDoc.RootElement.Clone()];

            var q = p.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, catalog.Actions);
            var encDef = SimulationEngine.ResolveCombatEncounterForAction(p, combatDef, 0, catalog);
            var search = SimulationEngine.CreateCombatSearchState(p, q, encDef, CombatExpeditionPhase.InitialSearch, catalog, seed: 19L);
            search = search with { PhaseElapsedSeconds = search.PhaseDurationSeconds };
            var seedWallet = new AssetWallet(p.PlayerId);
            seedWallet.Apply(new AssetDelta(p.PlayerId, new AssetKey(activeItem.Id), 3d, "seed"));
            seedWallet.Apply(new AssetDelta(p.PlayerId, new AssetKey(conditionalItem.Id), 3d, "seed"));
            var entry = SimulationEngine.PrepareCombatEntry(p, q, combatDef, encDef, search, catalog, seedWallet, Baseline);
            // 确保玩家零闪避、敌人高命中且攻击力适中（首击掉血但不致死）
            entry.Battle!.Player.RefreshStats(entry.Battle.Player.Stats with { Evasion = 0 });
            entry.Battle.Enemies[0].RefreshStats(entry.Battle.Enemies[0].Stats with { Accuracy = 1_000_000, AttackPower = Math.Max(20d, entry.Battle.Enemies[0].Stats.AttackPower) });
            q.Expedition = CombatActionRules.CaptureCombatState(entry.Battle, q.Expedition!);
            return p;
        }

        // 入战满血：槽 1 未触发，RemainingDurationSeconds 仍为 0
        var basePlayer = BuildFighter();
        Assert.Equal(0d, basePlayer.Settings.AutoUseSlots.Single(s => s.ItemId == conditionalItem.Id.Value).RemainingDurationSeconds, 9);
        var exportedInitial = basePlayer.ExportState();
        AssetBalance[] InitialBalances(PlayerId pid) =>
        [
            new(pid, new AssetKey(activeItem.Id), 3d, 0),
            new(pid, new AssetKey(conditionalItem.Id), 3d, 0)
        ];

        // 路径 A：在线 EcsGameRuntime 逐 0.5s 推进至 5.0s
        PlayerAggregateState onlineStepped;
        double onlineConditionalQty;
        using (var rtStep = new EcsGameRuntime(catalog, Baseline))
        {
            var id = rtStep.CreatePlayer(exportedInitial, InitialBalances(exportedInitial.PlayerId));
            for (var step = 1; step <= 10; step++)
                await rtStep.RunPlayerOnceAsync(id, Baseline.AddSeconds(step * 0.5));
            var snap = rtStep.ExportSnapshot(id);
            onlineStepped = snap.State;
            onlineConditionalQty = snap.Assets[new AssetKey(conditionalItem.Id)];
        }

        // 路径 B：在线 EcsGameRuntime 一次 5.0s 整窗推进
        PlayerAggregateState onlineWhole;
        double wholeConditionalQty;
        using (var rtWhole = new EcsGameRuntime(catalog, Baseline))
        {
            var id = rtWhole.CreatePlayer(exportedInitial, InitialBalances(exportedInitial.PlayerId));
            await rtWhole.RunPlayerOnceAsync(id, Baseline.AddSeconds(5));
            var snap = rtWhole.ExportSnapshot(id);
            onlineWhole = snap.State;
            wholeConditionalQty = snap.Assets[new AssetKey(conditionalItem.Id)];
        }

        // 路径 C：离线 SimulationEngine.AdvanceTo 一次 5.0s 整窗推进
        var offlinePlayer = PlayerAggregate.Restore(exportedInitial);
        offlinePlayer.SetPresence(PresenceState.Offline, Baseline);
        var offlineWallet = new AssetWallet(offlinePlayer.PlayerId);
        offlineWallet.Restore(InitialBalances(offlinePlayer.PlayerId));
        var offlineRes = SimulationEngine.AdvanceTo(offlinePlayer, Baseline.AddSeconds(5), catalog, offlineWallet);
        foreach (var delta in offlineRes.AssetDeltas) offlineWallet.Apply(delta);

        // 窗内敌方首击命中时刻（严格早于 5.0s 窗末）即刻补能扣 1 件，且窗末仅扣尾段、槽 0 精确扣满 5.0s（25 -> 20s）
        var activatedEvt = Assert.Single(offlineRes.Events, e => e.Code == "auto-use.activated" && e.Message.Contains(conditionalItem.Name));
        Assert.True(activatedEvt.At < Baseline.AddSeconds(5), $"期望窗内自然边界补能，实际发生在 {activatedEvt.At:O}");
        Assert.Equal(2d, onlineConditionalQty, 9);
        Assert.Equal(2d, wholeConditionalQty, 9);
        Assert.Equal(2d, offlineWallet.Get(new AssetKey(conditionalItem.Id)), 9);

        var steppedActiveRem = onlineStepped.Settings.AutoUseSlots!.Single(s => s.ItemId == activeItem.Id.Value).RemainingDurationSeconds;
        var wholeActiveRem = onlineWhole.Settings.AutoUseSlots!.Single(s => s.ItemId == activeItem.Id.Value).RemainingDurationSeconds;
        var offlineActiveRem = offlinePlayer.Settings.AutoUseSlots.Single(s => s.ItemId == activeItem.Id.Value).RemainingDurationSeconds;
        Assert.Equal(20d, offlineActiveRem, 6);
        Assert.Equal(offlineActiveRem, steppedActiveRem, 6);
        Assert.Equal(offlineActiveRem, wholeActiveRem, 6);

        var steppedCondRem = onlineStepped.Settings.AutoUseSlots!.Single(s => s.ItemId == conditionalItem.Id.Value).RemainingDurationSeconds;
        var wholeCondRem = onlineWhole.Settings.AutoUseSlots!.Single(s => s.ItemId == conditionalItem.Id.Value).RemainingDurationSeconds;
        var offlineCondRem = offlinePlayer.Settings.AutoUseSlots.Single(s => s.ItemId == conditionalItem.Id.Value).RemainingDurationSeconds;
        Assert.True(offlineCondRem > 0d && offlineCondRem < conditionalItem.Consumable!.DurationSeconds);
        Assert.Equal(offlineCondRem, steppedCondRem, 6);
        Assert.Equal(offlineCondRem, wholeCondRem, 6);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-60</c>：旅行行动 <c>AdvanceTravelProgress</c> 首次推进触发配装交接（<c>CommitLoadoutHandoff</c>）时，
    /// 必须完整透传工作钱包与执行上下文，确保玩家已持有的 <c>exploration</c> 常驻耐用品（如永固聚灵阵盘）在赶路首窗即保留/注入常驻 Buff，不被误判零库存摘除。
    /// </summary>
    [Fact]
    public async Task TravelLoadoutHandoff_PreservesAndInjectsOwnedExplorationDurableBuff_InFirstTravelWindow()
    {
        var catalog = BuildCatalogWithDurableExplorationDisk();
        var durableId = new ItemId("item.test-durable-travel-juling");
        var durableKey = new AssetKey(durableId);
        var travelDef = catalog.Actions.All.First(a => a.ExecutionKind == ActionExecutionKind.Travel);
        var edge = catalog.WorldGraph.Edges.First(e => e.TravelSeconds >= 10d);
        var startNodeId = edge.FromNodeId;
        var destNodeId = edge.ToNodeId;

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "赶路阵盘修士", Baseline, catalog.Fingerprint);
        player.World.NodeId = startNodeId;
        player.SkipTutorial();
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;

        // 预设配置装载 exploration 耐用品阵盘；入队赶路时玩家当前尚未激活该阵盘 Buff
        var presetConfig = new PlayerLoadoutPresetConfig(
            [],
            [],
            [],
            [new PlayerLoadoutPresetAutoUse(AutoUseBar.Exploration, 0, AutoUseSlotState.SlotGroupGeneral, durableId.Value, 1, true)]);
        var presetId = Guid.NewGuid();
        player.Loadout.Presets.Add(new PlayerLoadoutPreset(presetId, "赶路聚灵预设", presetConfig));
        Assert.Empty(player.Buffs.Active);

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var id = runtime.CreatePlayer(player, [new AssetBalance(player.PlayerId, durableKey, 1d, 0)]);
        runtime.EnqueueActionIntent(
            id,
            new ActionIntent(travelDef.Id, 1, TargetNodeId: destNodeId, LoadoutPreset: presetConfig),
            Guid.NewGuid());

        // 仅推进 2 秒（仍在边上赶路未抵达终点）：首窗配装交接后常驻耐用品 Buff 必须立即存在，绝不被 null 钱包摘除
        await runtime.RunPlayerOnceAsync(id, Baseline.AddSeconds(2));
        var midTravelState = runtime.ExportSnapshot(id).State;
        Assert.NotNull(midTravelState.World.EdgeId);
        Assert.Contains(midTravelState.Buffs!, b => b.BuffId == "formation.juling" && b.SourceItemId == durableId.Value);

        // 同步验证无世界 SimulationEngine.AdvanceTo 路径同样在首窗保留该常驻耐用品 Buff
        var offlineTraveler = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "离线赶路修士", Baseline, catalog.Fingerprint);
        offlineTraveler.World.NodeId = startNodeId;
        offlineTraveler.SkipTutorial();
        offlineTraveler.Loadout.Presets.Add(new PlayerLoadoutPreset(presetId, "赶路聚灵预设", presetConfig));
        offlineTraveler.Enqueue(new ActionIntent(travelDef.Id, 1, TargetNodeId: destNodeId, LoadoutPreset: presetConfig), Baseline, catalog.Actions);
        var offlineWallet = new AssetWallet(offlineTraveler.PlayerId);
        offlineWallet.Credit(durableKey, 1d, "seed");
        SimulationEngine.AdvanceTo(offlineTraveler, Baseline.AddSeconds(2), catalog, offlineWallet);
        Assert.NotNull(offlineTraveler.World.EdgeId);
        Assert.Contains(offlineTraveler.Buffs.Active, b => b.BuffId == "formation.juling" && b.SourceItemId == durableId.Value);
    }

    private static GameDataCatalog BuildCatalogWithDurableExplorationDisk()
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
        diskNode["id"] = "item.test-durable-travel-juling";
        diskNode["name"] = "行旅永固聚灵阵盘";
        var consumableNode = diskNode["consumable"]!.AsObject();
        consumableNode["durable"] = true;
        consumableNode["isContinuous"] = true;
        consumableNode["usableInActionTypes"] = new JsonArray(AutoUseBar.Combat, AutoUseBar.Exploration);

        docs.Add(Encoding.UTF8.GetBytes($"[{diskNode.ToJsonString()}]"));
        return GameDataCatalog.Parse(docs);
    }
}
