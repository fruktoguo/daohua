using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Simulation;
using Xunit;
using YuoCore.Ecs;

namespace Ecs.Tests;

/// <summary>从真实个人秘境验证入场和原窗口末持续用品的消费与原子回退。</summary>
[Collection("ECS telemetry")]
public sealed class CombatSustainedItemRuntimeTests
{
    private static readonly DateTimeOffset From = new(2026, 11, 29, 0, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset EnteredAt = From.AddSeconds(DungeonDefinition.InitialSearchSeconds);
    private static readonly ItemId Disk = new("item.juling-formation-disk");
    private static readonly AssetKey DiskKey = new(Disk);
    private const string BuffId = "formation.juling";

    [Fact]
    public async Task EntryRequiresActualConsumerBeforeCombatStarted()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player, [new AssetBalance(player.PlayerId, DiskKey, 2, 0)]);
        QueueDungeon(runtime, id);
        await AssertDisabledConsumerRollsBack(runtime, id, EnteredAt, 2);
        var phases = await ObservePhases(runtime, id);

        await runtime.RunPlayerOnceAsync(id, EnteredAt);
        var phase = Assert.Single(phases);
        Assert.Null(phase.Consumed);
        Assert.Equal(-1L, phase.UnitEntity);
        var result = Assert.IsType<SimulationResult>(runtime.DrainSimulationResult(id));
        Assert.Equal(["dungeon.started", "auto-use.activated", "combat.started"], result.Events
            .Where(e => e.Code is "dungeon.started" or "auto-use.activated" or "combat.started").Select(e => e.Code));
        Assert.Equal(EnteredAt, Assert.Single(result.Events, e => e.Code == "auto-use.activated").At);
        AssertSingleDebit(result, player.PlayerId);
        Assert.Equal(1d, runtime.GetAssetBalances(id).GetValueOrDefault(DiskKey));

        var state = runtime.ExportSnapshot(id).State;
        var duration = catalog.Items[Disk].Consumable!.DurationSeconds;
        Assert.Equal(duration, Assert.Single(state.Settings.AutoUseSlots!).RemainingDurationSeconds);
        var expedition = Assert.IsType<CombatExpeditionState>(Assert.Single(state.Actions).Expedition);
        Assert.Equal(0d, expedition.BattleElapsedSeconds);
        AssertBuffEndsAt(expedition, duration);
    }

    [Fact]
    public async Task WindowEndConsumesOnlyAtOriginalWindowAndReinjectsAfterDepletion()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        PlayerAggregateState entered;
        using (var entering = new EcsGameRuntime(catalog, From))
        {
            var id = entering.CreatePlayer(player, [new AssetBalance(player.PlayerId, DiskKey, 1, 0)]);
            QueueDungeon(entering, id);
            await entering.RunPlayerOnceAsync(id, EnteredAt);
            entered = entering.ExportSnapshot(id).State;
        }

        // 缩短已激活的续航与对应战内 Buff；其自然到期早于本请求资源窗末。
        const double expires = 0.25;
        var action = Assert.Single(entered.Actions);
        var battle = action.Expedition!;
        var self = battle.PlayerState!;
        entered = entered with
        {
            Settings = entered.Settings with
            {
                AutoUseSlots = [Assert.Single(entered.Settings.AutoUseSlots!) with { RemainingDurationSeconds = expires }]
            },
            Actions = [action with {
                FrozenLoadout = action.FrozenLoadout! with
                {
                    CombatClocks = [Assert.Single(action.FrozenLoadout.CombatClocks!) with { RemainingDurationSeconds = expires }]
                },
                Expedition = battle with
            {
                PlayerState = self with
                {
                    Buffs = self.Buffs!.Select(b => b.BuffId == BuffId ? b with { ExpiresAtSeconds = expires } : b).ToArray()
                }
            } }]
        };
        using var runtime = new EcsGameRuntime(catalog, EnteredAt);
        var restoredId = runtime.CreatePlayer(entered, [new AssetBalance(player.PlayerId, DiskKey, 1, 0)]);
        var target = EnteredAt.AddMilliseconds(750);
        await AssertDisabledConsumerRollsBack(runtime, restoredId, target, 1);
        var phases = await ObservePhases(runtime, restoredId);

        await runtime.RunPlayerOnceAsync(restoredId, target);
        var depletedAt = EnteredAt.AddSeconds(expires);
        Assert.Equal(2, phases.Count);
        Assert.Equal(expires, phases[0].Consumed);
        Assert.Equal(0.75 - expires, phases[1].Consumed);
        Assert.All(phases, phase => Assert.Equal(phase.OwnerEntity, phase.UnitEntity));
        var result = Assert.IsType<SimulationResult>(runtime.DrainSimulationResult(restoredId));
        var uses = result.Events.Where(e => e.Code is "auto-use.depleted" or "auto-use.activated").ToArray();
        Assert.Equal(["auto-use.depleted", "auto-use.activated"], uses.Select(e => e.Code));
        Assert.All(uses, e => Assert.Equal(depletedAt, e.At));
        Assert.DoesNotContain(result.Events, e => e.Code == "combat.started");
        AssertSingleDebit(result, player.PlayerId);
        Assert.Equal(0d, runtime.GetAssetBalances(restoredId).GetValueOrDefault(DiskKey));

        var state = runtime.ExportSnapshot(restoredId).State;
        var duration = catalog.Items[Disk].Consumable!.DurationSeconds;
        Assert.Equal(duration - (0.75 - expires), Assert.Single(state.Settings.AutoUseSlots!).RemainingDurationSeconds);
        var advanced = Assert.IsType<CombatExpeditionState>(Assert.Single(state.Actions).Expedition);
        Assert.Equal(0.75, advanced.BattleElapsedSeconds);
        AssertBuffEndsAt(advanced, expires + duration);
    }

    [Fact]
    public async Task EntryInjectsCarriedDurationWithoutChargingInventory()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        // 聚灵阵盘携带 mpRegen（回复类 WallClock）：寻怪期亦持续生效并扣减剩余时长，入场按扣减后余量注入且不扣库存。
        var julingPlayer = CreatePlayer(catalog);
        julingPlayer.Settings.AutoUseSlots[0] = julingPlayer.Settings.AutoUseSlots[0] with { RemainingDurationSeconds = 12 };
        using (var runtime = new EcsGameRuntime(catalog, From))
        {
            var id = runtime.CreatePlayer(julingPlayer);
            QueueDungeon(runtime, id);

            await runtime.RunPlayerOnceAsync(id, EnteredAt);
            var result = Assert.IsType<SimulationResult>(runtime.DrainSimulationResult(id));
            Assert.Empty(result.AssetDeltas);
            Assert.DoesNotContain(result.Events, e => e.Code == "auto-use.activated");
            var state = runtime.ExportSnapshot(id).State;
            var expectedRemaining = 12d - DungeonDefinition.InitialSearchSeconds;
            Assert.Equal(expectedRemaining, Assert.Single(state.Settings.AutoUseSlots!).RemainingDurationSeconds, 6);
            AssertBuffEndsAt(Assert.IsType<CombatExpeditionState>(Assert.Single(state.Actions).Expedition), expectedRemaining);
        }

        // 纯战斗阵盘（迷踪阵盘，CombatClock）：寻怪期时钟冻结，入场原样保留全部 12 秒且不扣库存。
        var mizongDisk = new ItemId("item.mizong-formation-disk");
        var mizongPlayer = CreatePlayer(catalog);
        mizongPlayer.Settings.AutoUseSlots[0] = mizongPlayer.Settings.AutoUseSlots[0] with
        {
            ItemId = mizongDisk.Value,
            RemainingDurationSeconds = 12
        };
        using (var runtime = new EcsGameRuntime(catalog, From))
        {
            var id = runtime.CreatePlayer(mizongPlayer);
            QueueDungeon(runtime, id);

            await runtime.RunPlayerOnceAsync(id, EnteredAt);
            var result = Assert.IsType<SimulationResult>(runtime.DrainSimulationResult(id));
            Assert.Empty(result.AssetDeltas);
            Assert.DoesNotContain(result.Events, e => e.Code == "auto-use.activated");
            var state = runtime.ExportSnapshot(id).State;
            Assert.Equal(12d, Assert.Single(state.Settings.AutoUseSlots!).RemainingDurationSeconds, 6);
            var buff = Assert.Single(Assert.IsType<CombatExpeditionState>(Assert.Single(state.Actions).Expedition).PlayerState!.Buffs!,
                b => b.BuffId == "formation.mizong");
            Assert.Equal(12d, buff.ExpiresAtSeconds, 6);
        }
    }

    private static async Task<List<(double? Consumed, long UnitEntity, long OwnerEntity)>> ObservePhases(EcsGameRuntime runtime, Guid id)
    {
        var fiber = runtime.GetFiber(id);
        var phases = new List<(double?, long, long)>();
        await fiber.PostAsync(_ => Assert.Single(fiber.World.GetAllSystem.OfType<SustainedItemPhaseObserver>()).Phases = phases);
        return phases;
    }

    [SystemOrder(200)]
    public sealed class SustainedItemPhaseObserver : YuoSystem<EcsActionExecutionComponent>, IApplyCombatSustainedItems
    {
        internal List<(double? Consumed, long UnitEntity, long OwnerEntity)>? Phases;

        public override void Run(EcsActionExecutionComponent execution)
        {
            if (Phases is not { } phases) return;
            var input = execution.Entity.GetComponent<ActionSettlementInboxComponent>()!.Sustained.Input.Work;
            phases.Add((input.WindowCombatSeconds, input.Battle.Player.EntityId, execution.Entity.ID));
        }
    }

    private static async Task AssertDisabledConsumerRollsBack(EcsGameRuntime runtime, Guid id, DateTimeOffset target, double stock)
    {
        var before = runtime.ExportSnapshot(id).State;
        var fiber = runtime.GetFiber(id);
        var system = Assert.Single(fiber.World.GetAllSystem.OfType<CombatSustainedItemSystem>());
        await fiber.PostAsync(_ => { system.Enabled = false; });
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunPlayerOnceAsync(id, target).AsTask());
        Assert.Equal($"行动 Tag {nameof(IApplyCombatSustainedItems)} 未被消费。", error.Message);
        var rolledBack = runtime.ExportSnapshot(id).State;
        Assert.Equal(before.LastSimulatedAt, rolledBack.LastSimulatedAt);
        Assert.Equal(SectionCodec.EncodeAggregateFull(before, before.LastSimulatedAt).Select(s => s.Checksum),
            SectionCodec.EncodeAggregateFull(rolledBack, before.LastSimulatedAt).Select(s => s.Checksum));
        Assert.Equal(stock, runtime.GetAssetBalances(id).GetValueOrDefault(DiskKey));
        Assert.Empty(runtime.DrainSimulationEvents(id));
        await fiber.PostAsync(_ => { system.Enabled = true; });
    }

    private static void AssertSingleDebit(SimulationResult result, PlayerId owner)
    {
        var debit = Assert.Single(result.AssetDeltas, d => d.Asset == DiskKey);
        Assert.Equal(owner, debit.PlayerId);
        Assert.Equal(-1d, debit.QuantityDelta);
    }

    private static void AssertBuffEndsAt(CombatExpeditionState battle, double expires)
    {
        var buff = Assert.Single(battle.PlayerState!.Buffs!, b => b.BuffId == BuffId);
        Assert.True(buff.ResetOnWave);
        Assert.Equal(expires, buff.ExpiresAtSeconds);
    }

    private static PlayerAggregate CreatePlayer(GameDataCatalog catalog)
    {
        var player = PlayerAggregate.Create(new PlayerId(Guid.Parse("00000004-0000-0000-0000-000000000000")),
            new AccountId(Guid.Parse("0000000f-0000-0000-0000-000000000000")), "聚灵试炼者", From, catalog.Fingerprint);
        player.World.NodeId = "node.cloud-peak";
        player.Progression.RealmLevel = 60;
        player.Progression.TiliValue = 240;
        player.Progression.TiliUpdatedAtUnixSeconds = From.ToUnixTimeSeconds();
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, Disk.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        return player;
    }

    private static void QueueDungeon(EcsGameRuntime runtime, Guid id)
        => runtime.EnqueueActionIntent(id, new ActionIntent(new ActionId("dungeon.qingyun-secret-gorge"), 1,
            Difficulty: 0, PvpEnabled: false), Guid.Parse("99999999-9999-4999-8999-999999999999"));
}
