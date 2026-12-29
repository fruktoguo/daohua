using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;

namespace Ecs.Tests;

/// <summary>通过正式玩家推进和冷算入口检验 PvE Tag 消费、入场顺序和恢复。</summary>
[Collection("ECS telemetry")]
public sealed class PvePhaseRuntimeTests
{
    private static readonly DateTimeOffset From = new(2026, 11, 29, 0, 0, 0, TimeSpan.Zero);
    private const string DungeonId = "dungeon.qingyun-secret-gorge";
    private const string PillId = "item.zhixue-powder";
    private const string HeavySlash = "ability.heavy-slash";
    private const string DungeonCrystal = "item.qingyun-secret-crystal";

    [Theory]
    [InlineData(typeof(CombatPveBattleStartSystem), nameof(ICombatPveBattleStartPhase))]
    [InlineData(typeof(CombatPveInitialActionSystem), nameof(ICombatPveInitialActionPhase))]
    [InlineData(typeof(CombatPveNextActionSystem), nameof(ICombatPveNextActionPhase))]
    [InlineData(typeof(CombatPveConsumableSystem), nameof(ICombatPveConsumablePhase))]
    [InlineData(typeof(CombatEventSystem), nameof(CombatEventSystem))]
    [InlineData(typeof(CombatPveSettlementSystem), nameof(ICombatPveSettlementPhase))]
    [InlineData(typeof(CombatBuffTickSystem), nameof(ICombatBuffTickPhase))]
    [InlineData(typeof(CombatOutcomeSystem), nameof(ICombatOutcomePhase))]
    [InlineData(typeof(CombatAllyActSystem), nameof(ICombatAllyActPhase))]
    [InlineData(typeof(CombatEnemyActSystem), nameof(ICombatEnemyActPhase))]
    public async Task DisabledRealConsumerFailsAndRollsBackDungeonAdvance(Type consumerType, string tag)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreateDungeonPlayer(catalog);
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player, [PillBalance(player.PlayerId)]);
        QueueDungeon(runtime, id);
        var initial = SectionCodec.EncodeAggregateFull(runtime.ExportSnapshot(id).State, From);
        var system = Assert.Single(runtime.GetWorld(id).GetAllSystem, system => system.GetType() == consumerType);
        await runtime.GetFiber(id).PostAsync(_ => { system.Enabled = false; });

        // 完整十波的目标窗口会跨过真实的 5 秒战内周期；入场后的首个出手并不保证已到周期。
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunOnceAsync(From.AddMinutes(4)).AsTask());
        Assert.Equal($"战斗相位 {tag} 未被消费。", error.Message);
        var rolledBack = runtime.ExportSnapshot(id).State;
        Assert.Equal(From, rolledBack.LastSimulatedAt);
        Assert.Equal(initial.Select(section => section.Checksum),
            SectionCodec.EncodeAggregateFull(rolledBack, From).Select(section => section.Checksum));
        Assert.Equal(1, runtime.GetAssetBalances(id)[new AssetKey(new ItemId(PillId))]);
        Assert.Empty(runtime.DrainSimulationEvents(id));
    }

    [Fact]
    public async Task NextFrameCannotClearPublishedCombatEvents()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, From);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "战报窗口", From, catalog.Fingerprint);
        var id = runtime.CreatePlayer(player);
        runtime.EnqueueAction(id, new ActionId("combat.hunt-qi-beast"), -1);
        var battleId = runtime.CreateEncounter(id, "encounter.qi-beast", seed: 17);
        var host = runtime.World.GetEntity(battleId)!;
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(2));
        var before = runtime.ExportSnapshot(id).State.Actions[0].Expedition!.RecentEvents!;
        Assert.NotEmpty(before);
        Assert.Same(before, host.GetComponent<CombatLogComponent>()!.Events);
        var expected = before.ToArray();
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(2.01));
        Assert.Equal(expected, before);
        Assert.Null(runtime.ExportSnapshot(id).State.Actions[0].Expedition!.RecentEvents);
        Assert.Empty(host.GetComponent<CombatLogComponent>()!.Events);
    }

    [Fact]
    public async Task SearchKeepsTheKillingHitOnlyInItsOwnRequest()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, From);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "击杀反馈", From, catalog.Fingerprint);
        player.SkipTutorial();
        player.Progression.RealmLevel = 60;
        PlayerAttributeResolver.Apply(player, catalog);
        var id = runtime.CreatePlayer(player);
        runtime.EnqueueAction(id, new ActionId("combat.hunt-qi-beast"), -1);
        runtime.CreateEncounter(id, "encounter.qi-beast", seed: 17);
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(2));
        var search = runtime.ExportSnapshot(id).State.Actions[0].Expedition!;
        Assert.Equal(CombatExpeditionPhase.Search, search.Phase);
        Assert.NotEmpty(search.RecentEvents!);
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(2.01));
        Assert.Null(runtime.ExportSnapshot(id).State.Actions[0].Expedition!.RecentEvents);
        Assert.NotEmpty(search.RecentEvents!);
    }

    [Fact]
    public async Task FirstTalismanKillAtWindowStartRequiresOutcomeTagBeforePublishing()
    {
        const string talisman = "item.leiji-talisman";
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(new PlayerId(Guid.Parse("00000004-0000-0000-0000-000000000000")),
            new AccountId(Guid.Parse("0000000f-0000-0000-0000-000000000000")), "首符试炼者", From, catalog.Fingerprint);
        player.World.NodeId = "node.yunxi-village";
        player.Progression.RealmLevel = 60;
        player.Progression.AwakenTrait(CombatTraitRules.XueqihuadunTraitId);
        player.Progression.SetTraits([CombatTraitRules.XueqihuadunTraitId]);
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, talisman, 1, true, AutoUseSlotState.SlotGroupGeneral);
        var talismanKey = new AssetKey(new ItemId(talisman));
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player, [new AssetBalance(player.PlayerId, talismanKey, 1, 0)]);
        runtime.EnqueueActionIntent(id, new ActionIntent(new ActionId("combat.hunt-qi-beast"), 1, PvpEnabled: false),
            Guid.Parse("99999999-9999-4999-8999-999999999999"));
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(1));
        var preparing = runtime.ExportSnapshot(id).State;
        var search = Assert.IsType<CombatExpeditionState>(Assert.Single(preparing.Actions).Expedition);
        Assert.Equal(CombatExpeditionPhase.InitialSearch, search.Phase);
        var enteredAt = preparing.LastSimulatedAt.AddSeconds(search.PhaseDurationSeconds - search.PhaseElapsedSeconds);
        await runtime.RunPlayerOnceAsync(id, enteredAt);
        runtime.DrainSimulationResult(id);
        Assert.Contains(runtime.DrainSimulationEvents(id), entry => entry.Code == "combat.started");
        var before = runtime.ExportSnapshot(id).State;
        var battle = Assert.IsType<CombatExpeditionState>(Assert.Single(before.Actions).Expedition);
        Assert.Equal(CombatOutcome.Running, battle.Outcome);
        Assert.Equal(0d, battle.BattleElapsedSeconds);
        Assert.True(Assert.Single(battle.Enemies!).State.Hitpoints > 0);
        Assert.True(battle.PlayerState!.Shield > 0);
        Assert.Equal(1, runtime.GetAssetBalances(id)[talismanKey]);
        var checksums = SectionCodec.EncodeAggregateFull(before, enteredAt).Select(part => part.Checksum).ToArray();

        var fiber = runtime.GetFiber(id);
        var outcome = Assert.Single(fiber.World.GetAllSystem.OfType<CombatOutcomeSystem>());
        await fiber.PostAsync(_ => { outcome.Enabled = false; });
        var target = enteredAt.AddMilliseconds(50);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunPlayerOnceAsync(id, target).AsTask());
        Assert.Equal($"战斗相位 {nameof(ICombatOutcomePhase)} 未被消费。", error.Message);
        var rollback = runtime.ExportSnapshot(id).State;
        Assert.Equal(enteredAt, rollback.LastSimulatedAt);
        Assert.Equal(checksums, SectionCodec.EncodeAggregateFull(rollback, enteredAt).Select(part => part.Checksum));
        Assert.Equal(1, runtime.GetAssetBalances(id)[talismanKey]);
        Assert.Empty(runtime.DrainSimulationEvents(id));

        await fiber.PostAsync(_ => { outcome.Enabled = true; });
        await runtime.RunPlayerOnceAsync(id, target);
        var result = Assert.IsType<Domain.Simulation.SimulationResult>(runtime.DrainSimulationResult(id));
        Assert.Equal(1, result.CompletedRepeats);
        var usage = Assert.Single(result.Events, e => e.Code == "auto-use.activated");
        Assert.Equal(enteredAt, usage.At);
        Assert.Contains("造成", usage.Message);
        Assert.Equal(["auto-use.activated", "combat.won"], result.Events
            .Where(e => e.Code is "auto-use.activated" or "combat.won").Select(e => e.Code));
        Assert.Equal(enteredAt, Assert.Single(result.Events, e => e.Code == "combat.won").At);
        Assert.Equal(-1d, Assert.Single(result.AssetDeltas, d => d.Asset == talismanKey).QuantityDelta);
        var after = runtime.ExportSnapshot(id).State;
        Assert.Empty(after.Actions);
        Assert.Equal(battle.PlayerState.Hitpoints + battle.PlayerState.Shield, after.Combat.Hitpoints, 8);
    }

    [Fact]
    public async Task LethalDungeonBoundaryBlocksDownedTalismanAndMatchesInlineAdvance()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var (snapshot, balance, target) = await PrepareTalismanDoubleDown(catalog);
        using var runtime = new EcsGameRuntime(catalog, snapshot.LastSimulatedAt);
        var id = runtime.CreatePlayer(snapshot, [balance]);
        var observer = Assert.Single(runtime.GetWorld(id).GetAllSystem.OfType<PveTerminalObserver>());
        observer.Frames = [];
        await runtime.RunPlayerOnceAsync(id, target);
        var result = Assert.IsType<Domain.Simulation.SimulationResult>(runtime.DrainSimulationResult(id));
        var atOne = observer.Frames.Where(frame => frame.At == 1).ToArray();
        // 玩家在 t=1 被击倒进入团灭终局后，不得再经滞后资源池激活即时消耗品翻盘或诈尸。
        Assert.Equal([CombatOutcome.EnemyWon], atOne.Select(frame => frame.Outcome));
        Assert.Equal(0, atOne[0].PlayerHp);
        Assert.True(atOne[0].EnemyHp > 0);
        Assert.DoesNotContain(result.Events, e => e.Code == "auto-use.activated");
        Assert.Contains(result.Events, e => e.Code == "combat.lost");
        Assert.DoesNotContain(result.AssetDeltas, d => d.Asset == balance.Asset);
        Assert.Equal(1, runtime.GetAssetBalances(id)[balance.Asset]);

        var aggregate = PlayerAggregate.Restore(snapshot);
        var wallet = new AssetWallet(aggregate.PlayerId);
        wallet.Apply(new AssetDelta(balance.PlayerId, balance.Asset, balance.Quantity, "test"));
        var inline = SimulationEngine.AdvanceTo(aggregate, target, catalog, wallet);
        Assert.Equal(result.Events.Select(e => (e.At, e.Code, e.Message)), inline.Events.Select(e => (e.At, e.Code, e.Message)));
        Assert.Equal(OrderedAssets(result.AssetDeltas), OrderedAssets(inline.AssetDeltas));

        static IEnumerable<AssetDelta> OrderedAssets(IEnumerable<AssetDelta> deltas)
            => deltas.OrderBy(d => d.Asset.ItemId.Value, StringComparer.Ordinal)
                .ThenBy(d => d.Asset.Variant, StringComparer.Ordinal);
    }

    // 从正式入场检查点冻结一个已击倒首敌、余敌将先于玩家出手的波内输入，不伪造任何结算或终局。
    private static async Task<(PlayerAggregateState Snapshot, AssetBalance Balance, DateTimeOffset Target)>
        PrepareTalismanDoubleDown(GameDataCatalog catalog)
    {
        const string talisman = "item.leiji-talisman";
        const string dungeon = "dungeon.qingyun-secret-gorge";
        var from = new DateTimeOffset(2026, 11, 29, 0, 0, 0, TimeSpan.Zero);
        var player = PlayerAggregate.Create(new PlayerId(Guid.Parse("00000004-0000-0000-0000-000000000000")),
            new AccountId(Guid.Parse("0000000f-0000-0000-0000-000000000000")), "同刻试炼者", from, catalog.Fingerprint);
        player.World.NodeId = "node.cloud-peak";
        player.Progression.RealmLevel = 60;
        player.Progression.TiliValue = 240;
        player.Progression.TiliUpdatedAtUnixSeconds = from.ToUnixTimeSeconds();
        using var trigger = JsonDocument.Parse(
            """{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":0}""");
        player.ReplaceCombatSlots([], [], consumableTriggers: new Dictionary<string, JsonElement[]> { [talisman] = [trigger.RootElement.Clone()] });
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, talisman, 1, true, AutoUseSlotState.SlotGroupGeneral);
        var balance = new AssetBalance(player.PlayerId, new AssetKey(new ItemId(talisman)), 1, 0);
        using var entering = new EcsGameRuntime(catalog, from);
        var id = entering.CreatePlayer(player, [balance]);
        entering.EnqueueActionIntent(id, new(new ActionId(dungeon), 1, Difficulty: 0, PvpEnabled: false),
            Guid.Parse("99999999-9999-4999-8999-999999999999"));
        var at = from.AddSeconds(DungeonDefinition.InitialSearchSeconds);
        await entering.RunPlayerOnceAsync(id, at);
        var entered = entering.ExportSnapshot(id).State;
        var action = entered.Actions.Single();
        var battle = action.Expedition!;
        // 将高防玩家残血压至 1e-4， 确保 T1 秘境首波小怪在 t=1 击倒玩家触发同刻雷击符反杀。
        var self = battle.PlayerState! with { Hitpoints = 0.0001, Shield = 0, NextAttackAtSeconds = 2 };
        var foes = battle.Enemies!.Select((foe, i) => foe with
        {
            PendingAbilityId = null,
            State = foe.State with { Hitpoints = i == 1 ? 1 : 0, Shield = 0, PendingSkillIndex = -1, NextAttackAtSeconds = 1 }
        }).ToArray();
        var snapshot = entered with
        {
            Combat = entered.Combat with { Hitpoints = self.Hitpoints },
            Actions = [action with { Expedition = battle with
            {
                Seed = 97, PlayerHitpoints = self.Hitpoints, PlayerNextAttackAtSeconds = self.NextAttackAtSeconds,
                PlayerState = self, Enemies = foes
            } }]
        };
        return (snapshot, balance, at.AddSeconds(1));
    }

    [SystemOrder(1000)]
    public sealed class PveTerminalObserver : YuoSystem<CombatEncounterComponent>, ICombatOutcomePhase
    {
        internal List<(double At, CombatOutcome Outcome, double PlayerHp, double EnemyHp, double Sequence)>? Frames { get; set; }

        public override void Run(CombatEncounterComponent host)
        {
            if (Frames is not { } frames) return;
            var state = host.State;
            frames.Add((state.ElapsedSeconds, state.Outcome, state.Player.Hitpoints, state.Enemies.Sum(foe => foe.Hitpoints), state.Sequence));
        }
    }

    [Fact]
    public async Task DungeonEntryTraitEnablesFirstCastAndOnlineAndColdResumeWithoutReentry()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreateDungeonPlayer(catalog);
        // 本夹具仍使用追忆剑；后加的天枢杖占同一武器槽，不应因 AllMask 扩张而假称已装备。
        const EquipmentPassives equipped = EquipmentPassives.Elei | EquipmentPassives.Jianjue
            | EquipmentPassives.Xingyun | EquipmentPassives.QingmingJianyi;
        Assert.Equal(equipped, PlayerAttributeResolver.Resolve(player, catalog).EquipmentPassives);
        var balance = PillBalance(player.PlayerId);
        var enteredAt = From.AddSeconds(DungeonDefinition.InitialSearchSeconds);
        PlayerAggregateState snapshot;
        using (var entering = new EcsGameRuntime(catalog, From))
        {
            var id = entering.CreatePlayer(player, [balance]);
            QueueDungeon(entering, id);
            await entering.RunOnceAsync(enteredAt);
            snapshot = entering.ExportSnapshot(id).State;
            var entryWorld = entering.GetWorld(id);
            var host = Assert.IsType<CombatEncounterComponent>(Assert.Single(entryWorld.GetAllComponents<CombatEncounterComponent>()));
            Assert.Equal(equipped, host.State.Player.Stats.EquipmentPassives);
            Assert.True(entryWorld.GetEntity(host.State.Player.EntityId).HasStructComponent<EquipmentReactionComponent>());
            Assert.True(Assert.Single(entryWorld.GetAllSystem.OfType<EquipmentReactionSystem>()).Enabled);
        }
        Assert.Equal(210, snapshot.Progression.TiliValue);
        var initial = Assert.IsType<CombatExpeditionState>(Assert.Single(snapshot.Actions).Expedition);
        Assert.Equal(CombatExpeditionPhase.Combat, initial.Phase);
        Assert.Equal(0, initial.BattleElapsedSeconds);
        var first = Assert.IsType<CombatantSnapshot>(initial.PlayerState);
        Assert.Equal(player.Resources.MaxHitpoints * 0.2, first.Hitpoints, 8);
        Assert.Equal(player.Resources.MaxHitpoints * 0.8, first.Shield, 8);
        // 追忆剑已挂到真实战斗；青冥在零秒开战相位授予，尚无普攻，剑意未消耗。
        Assert.Equal(0, first.AttackCount);
        Assert.Equal(2, Assert.Single(first.Buffs!, buff => buff.BuffId == CombatTraitRules.JianyiBuffId).Stacks);
        // 重斩限制气血 ≤30%，在血气化盾落账前求值时第一拍不能进入吟唱。
        Assert.Equal(0, first.PendingSkillIndex);

        var bundle = EncodeBundle(snapshot);
        var resumedAt = enteredAt.AddSeconds(1.5);
        using var online = new EcsGameRuntime(catalog, enteredAt);
        var resumedId = online.CreatePlayer(snapshot, [balance]);
        var world = online.GetWorld(resumedId);
        await online.GetFiber(resumedId).PostAsync(_ =>
        {
            Assert.Single(world.GetAllSystem.OfType<CombatPveBattleStartSystem>()).Enabled = false;
            Assert.Single(world.GetAllSystem.OfType<CombatPveInitialActionSystem>()).Enabled = false;
        });
        // 缺了边界用品唤醒不能静默提交个人扣件，也不能偷偷走旧回调。
        var wake = Assert.Single(world.GetAllSystem.OfType<CombatBoundaryWakeSystem>());
        await online.GetFiber(resumedId).PostAsync(_ => wake.Enabled = false);
        var missingWake = await Assert.ThrowsAsync<InvalidOperationException>(() => online.RunOnceAsync(resumedAt).AsTask());
        Assert.Equal($"战斗相位 {nameof(ICombatBoundaryWakePhase)} 未被消费。", missingWake.Message);
        Assert.Equal(enteredAt, online.ExportSnapshot(resumedId).State.LastSimulatedAt);
        Assert.Equal(1, online.GetAssetBalances(resumedId)[balance.Asset]);
        await online.GetFiber(resumedId).PostAsync(_ => wake.Enabled = true);
        // 同样的已入场检查点即使处于 0 秒，恢复也不得派发开打/首决策。
        await online.RunOnceAsync(resumedAt);
        var onlineResult = Assert.IsType<Domain.Simulation.SimulationResult>(online.DrainSimulationResult(resumedId));
        var usage = Assert.Single(onlineResult.Events, e => e.Code == "auto-use.activated");
        Assert.Equal(enteredAt, usage.At);
        Assert.Equal(-1d, Assert.Single(onlineResult.AssetDeltas, d => d.Asset.ItemId.Value == PillId).QuantityDelta);
        var state = online.ExportSnapshot(resumedId).State;
        Assert.Equal(210, state.Progression.TiliValue);

        using var cold = new DeterministicCatchUpEngine(catalog);
        var coldResult = await cold.AdvanceAsync(bundle, [balance], resumedAt, resumedAt);
        Assert.Equal(resumedAt, coldResult.LastSimulatedAt);
        Assert.Equal(onlineResult.AssetDeltas, coldResult.AssetDeltas);
        var onlineWrites = SectionCodec.EncodeAggregateFull(state, resumedAt).ToDictionary(write => write.SectionKind);
        Assert.Contains(coldResult.Sections, write => write.SectionKind == PlayerSectionKinds.ActionQueue);
        Assert.Contains(coldResult.Sections, write => write.SectionKind == PlayerSectionKinds.Combat);
        foreach (var write in coldResult.Sections)
            Assert.Equal(onlineWrites[write.SectionKind].Payload.ToArray(), write.Payload.ToArray());
    }

    [Fact]
    public async Task RealWorldDungeonYieldsExclusiveLootOnlyAfterTheFinalWave()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreateDungeonPlayer(catalog);
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player, [PillBalance(player.PlayerId)]);
        QueueDungeon(runtime, id);
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(10));
        var wave = Assert.IsType<CombatExpeditionState>(Assert.Single(runtime.ExportSnapshot(id).State.Actions).Expedition);
        Assert.Equal(2, wave.WaveNumber);
        var early = Assert.IsType<Domain.Simulation.SimulationResult>(runtime.DrainSimulationResult(id));
        Assert.Contains(early.AssetDeltas, delta => delta.Asset.ItemId.Value == "item.beast-bone" && delta.QuantityDelta > 0);
        Assert.DoesNotContain(early.AssetDeltas, delta => delta.Asset.ItemId.Value == DungeonCrystal);
        var crystal = new AssetKey(new ItemId(DungeonCrystal));
        var dungeon = catalog.Dungeons[DungeonId];
        var beforeFinal = From.AddSeconds(10);
        // 相邻检查点短于波间休整，不能跳过末波尚未开打的检查点。
        while (wave.WaveNumber < dungeon.TotalWaves)
        {
            beforeFinal = beforeFinal.AddSeconds(dungeon.WaveRestSeconds / 2);
            Assert.True(beforeFinal < From.AddMinutes(4));
            await runtime.RunPlayerOnceAsync(id, beforeFinal);
            wave = Assert.IsType<CombatExpeditionState>(Assert.Single(runtime.ExportSnapshot(id).State.Actions).Expedition);
        }
        Assert.Equal(CombatExpeditionPhase.Search, wave.Phase);
        Assert.Equal(0, runtime.GetAssetBalances(id).GetValueOrDefault(crystal));
        runtime.DrainSimulationResult(id);

        await runtime.RunPlayerOnceAsync(id, From.AddMinutes(4));
        var state = runtime.ExportSnapshot(id).State;
        var settlement = Assert.IsType<Domain.Simulation.SimulationResult>(runtime.DrainSimulationResult(id));
        Assert.Empty(state.Actions);
        Assert.Equal(1, settlement.CompletedRepeats);
        Assert.True(state.Progression.BossKills >= 1);
        Assert.True(state.Progression.EliteKills >= 3);
        Assert.Single(settlement.Events, entry => entry.Code == "dungeon.cleared");
        Assert.InRange(Assert.Single(settlement.AssetDeltas,
            d => d.Asset.ItemId.Value == DungeonCrystal).QuantityDelta, 2, 3);
        Assert.Equal(210, state.Progression.TiliValue);
    }

    private static PlayerAggregate CreateDungeonPlayer(GameDataCatalog catalog)
    {
        var player = PlayerAggregate.Create(new PlayerId(Guid.Parse("00000004-0000-0000-0000-000000000000")),
            new AccountId(Guid.Parse("0000000f-0000-0000-0000-000000000000")), "血盾试炼者", From, catalog.Fingerprint);
        player.World.NodeId = "node.cloud-peak";
        player.Progression.RealmLevel = 60;
        player.Progression.TiliValue = 240;
        player.Progression.TiliUpdatedAtUnixSeconds = From.ToUnixTimeSeconds();
        player.Progression.AwakenTrait(CombatTraitRules.XueqihuadunTraitId);
        player.Progression.SetTraits([CombatTraitRules.XueqihuadunTraitId]);
        var equipment = new[] { CombatEquipmentRules.WuyinSpiritSwordId, CombatEquipmentRules.GoldenApeCloakId,
            CombatEquipmentRules.StarfallCrownId, CombatEquipmentRules.ChanghuPendantId };
        player.LearnAbility(new AbilityId(HeavySlash));
        using var trigger = JsonDocument.Parse(
            """{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":30}""");
        player.ReplaceCombatSlots([new PlayerAbilitySlot(HeavySlash, 1)],
            equipment.Select(id => new PlayerEquipmentSlot(id, 20)).ToArray(),
            new Dictionary<string, JsonElement[]> { [HeavySlash] = [trigger.RootElement.Clone()] });
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, PillId, 1, true, AutoUseSlotState.SlotGroupPotion);
        return player;
    }

    // 同一玩家与行动实例冻结战斗随机流，使首波和终局断言不依赖碰巧抽到的输入。
    private static void QueueDungeon(EcsGameRuntime runtime, Guid id)
        => runtime.EnqueueActionIntent(id, new ActionIntent(new ActionId(DungeonId), 1, Difficulty: 0, PvpEnabled: false),
            Guid.Parse("99999999-9999-4999-8999-999999999999"));

    private static AssetBalance PillBalance(PlayerId player) => new(player, new AssetKey(new ItemId(PillId)), 1, 0);

    private static PlayerStateBundle EncodeBundle(PlayerAggregateState state)
    {
        var stamp = state.LastSimulatedAt;
        var sections = SectionCodec.EncodeAggregateFull(state, stamp).ToDictionary(write => write.SectionKind,
            write => new StoredSection(write.PlayerId, write.SectionKind, write.StateVersion,
                write.SchemaVersion, write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt),
            StringComparer.Ordinal);
        return new PlayerStateBundle(
            new PlayerIdentity(state.PlayerId.Value, state.AccountId.Value, state.DisplayName, state.CreatedAt),
            new PlayerStateHead(state.PlayerId.Value, state.StateVersion, SectionCodec.CurrentSchemaVersion,
                state.LastSimulatedAt, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), stamp),
            sections, []);
    }
}
