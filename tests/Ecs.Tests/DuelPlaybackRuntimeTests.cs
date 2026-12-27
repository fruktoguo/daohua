using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace Ecs.Tests;

/// <summary>直接挂载定格剧本，但经真实玩家分片推进；独立验证扣件与终局都不能旁路。</summary>
[Collection("ECS telemetry")]
public sealed class DuelPlaybackRuntimeTests
{
    private static readonly DateTimeOffset From = new(2026, 11, 29, 0, 0, 0, TimeSpan.Zero);
    private static readonly ItemId Instant = new("item.shunqi-pill");
    private static readonly ItemId Sustained = new("item.tianlei-formation-disk");
    private static readonly ItemId OwnStaged = new("item.ningxue-grass");
    private static readonly ItemId Spoils = new("item.peach-wood");

    [Theory]
    [InlineData(typeof(DuelPlaybackItemConsumptionSystem), nameof(IConsumeDuelPlaybackItem), CombatOutcome.PlayerWon)]
    [InlineData(typeof(DuelPlaybackEndSystem), nameof(IFinishDuelPlayback), CombatOutcome.EnemyWon)]
    public async Task DisabledConsumerRollsBackThenRetrySettlesInTheOwningWorld(Type consumer, string tag, CombatOutcome outcome)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayerWithPlayback(catalog, outcome);
        var balances = new AssetBalance[]
        {
            new(player.PlayerId, new AssetKey(Instant), 2, 0),
            new(player.PlayerId, new AssetKey(Sustained), 2, 0)
        };
        using var runtime = new EcsGameRuntime(catalog, From, shardCount: 2);
        var id = runtime.CreatePlayer(player, balances);
        var fiber = runtime.GetFiber(id);
        Assert.NotSame(runtime.World, fiber.World);
        var actualConsumer = Assert.Single(fiber.World.GetAllSystem, system => system.GetType() == consumer);
        var probe = Assert.Single(fiber.World.GetAllSystem.OfType<DuelPlaybackProbe>());
        var trace = new List<(YuoFiber? Fiber, string Phase, double Change, int UsageLogs, string? ActiveDuelId)>();
        var before = runtime.ExportSnapshot(id).State;
        var target = From.AddMilliseconds(500);

        await fiber.PostAsync(_ => { actualConsumer.Enabled = false; });
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunPlayerOnceAsync(id, target).AsTask());
        Assert.Equal($"行动 Tag {tag} 未被消费。", error.Message);
        var rolledBack = runtime.ExportSnapshot(id).State;
        Assert.Equal(From, rolledBack.LastSimulatedAt);
        Assert.Equal(SectionCodec.EncodeAggregateFull(before, From).Select(part => part.Checksum),
            SectionCodec.EncodeAggregateFull(rolledBack, From).Select(part => part.Checksum));
        Assert.All(balances, balance => Assert.Equal(balance.Quantity, runtime.GetAssetBalances(id)[balance.Asset]));
        Assert.Empty(runtime.DrainSimulationEvents(id));
        Assert.Null(runtime.DrainSimulationResult(id));

        await fiber.PostAsync(_ => { actualConsumer.Enabled = true; probe.Trace = trace; });
        await runtime.RunPlayerOnceAsync(id, target);
        var result = Assert.IsType<Domain.Simulation.SimulationResult>(runtime.DrainSimulationResult(id));
        var win = outcome == CombatOutcome.PlayerWon;
        Assert.Equal(["auto-use.activated", "auto-use.activated", win ? "duel.won" : "duel.lost"],
            result.Events.Where(e => e.Code is "auto-use.activated" or "duel.won" or "duel.lost").Select(e => e.Code));
        Assert.Equal(target, Assert.Single(result.Events, e => e.Code.StartsWith("duel.", StringComparison.Ordinal)).At);
        Assert.Equal([Instant.Value, Sustained.Value, "结束"], trace.Select(entry => entry.Phase));
        Assert.Equal([0, 1, 2], trace.Select(entry => entry.UsageLogs));
        Assert.Equal([-1d, -1d, win ? 2d : 0d], trace.Select(entry => entry.Change));
        Assert.All(trace, entry => Assert.Same(fiber, entry.Fiber));
        Assert.NotNull(trace[1].ActiveDuelId);
        Assert.Null(trace[2].ActiveDuelId);
        Assert.All(balances, balance => Assert.Equal(-1,
            Assert.Single(result.AssetDeltas, delta => delta.Asset == balance.Asset).QuantityDelta));

        var after = runtime.ExportSnapshot(id).State;
        Assert.Null(after.Duel.ActiveDuelId);
        Assert.Equal(win ? 1 : 0, after.Progression.DuelWins);
        Assert.Equal(win ? 0 : 1, after.Progression.DuelLosses);
        Assert.Equal(win ? CombatExpeditionPhase.Search : CombatExpeditionPhase.Respawning,
            Assert.Single(after.Actions).Expedition!.Phase);
        if (win)
        {
            Assert.Single(after.Duel.StagedItems);
            Assert.Equal(2, Assert.Single(result.AssetDeltas, delta => delta.Asset.ItemId == Spoils).QuantityDelta);
        }
        else
        {
            Assert.Empty(after.Duel.StagedItems);
            Assert.Equal(0, after.Combat.Hitpoints);
            Assert.Equal(target.ToUnixTimeMilliseconds() / 1000d + catalog.Duel.DefeatCooldownSeconds,
                after.Duel.CooldownUntilUnixSeconds);
        }
    }

    private static PlayerAggregate CreatePlayerWithPlayback(GameDataCatalog catalog, CombatOutcome outcome)
    {
        var player = PlayerAggregate.Create(new PlayerId(Guid.Parse("54000000-0000-4000-8000-000000000000")),
            AccountId.New(), "回放试炼者", From, catalog.Fingerprint);
        player.World.NodeId = "node.yunxi-village";
        player.SkipTutorial();
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, Instant.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, Sustained.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        var atUnix = From.ToUnixTimeSeconds();
        player.Duel.EncounterCharges = 1;
        player.StageItem(OwnStaged, 1, atUnix);
        var actionId = new ActionId("combat.hunt-qi-beast");
        player.Enqueue(new ActionIntent(actionId, -1, PvpEnabled: true), From, catalog.Actions);
        var action = Assert.Single(player.Actions);
        action.Status = ActionQueueStatus.Running;
        CombatActionRules.InitializeCombatAction(player, action, catalog.Actions.Get(actionId), catalog, From, new());
        action.Expedition = action.Expedition! with { Phase = CombatExpeditionPhase.DuelPending };
        var duelId = Guid.Parse("54000000-0000-4000-8000-000000001234");
        Assert.True(player.TryReserveDuel(duelId, atUnix));
        var instant = new DuelScriptEvent(0, true, true, 0, true, false, player.Resources.MaxHitpoints, Instant.Value);
        var win = outcome == CombatOutcome.PlayerWon;
        var replay = new DuelPlaybackState(duelId.ToString("N"), "54000000000040008000000000000001", "镜像", true,
            outcome, 0.5,
            [instant, instant with { AttackerIsInitiator = false, TargetIsInitiator = false, TargetHitpointsAfter = 10 },
             instant with { AbilityId = Sustained.Value, AbilityNameOverride = DuelScriptEvent.SustainedActivateMarker },
             new(0.5, win, !win, 10, true, false, 0)],
            [.. player.Duel.StagedItems], [new(Spoils.Value, 2, atUnix)], CombatantStats.Create(10, 0, 0, 1), 10, 0);
        player.AttachDuel(replay);
        return player;
    }

    [SystemOrder(200)]
    public sealed class DuelPlaybackProbe : YuoSystem<EcsActionExecutionComponent>, IConsumeDuelPlaybackItem, IFinishDuelPlayback
    {
        internal List<(YuoFiber? Fiber, string Phase, double Change, int UsageLogs, string? ActiveDuelId)>? Trace;

        public override void Run(EcsActionExecutionComponent execution)
        {
            if (Trace is null) return;
            var finish = RunType == typeof(IFinishDuelPlayback);
            var item = finish ? Spoils : execution.Entity.GetComponent<ActionSettlementInboxComponent>()!.PlaybackItem.Input.Work.Item.Id;
            Trace.Add((YuoFiber.Current, finish ? "结束" : item.Value,
                execution.Core.ItemDeltas.GetValueOrDefault(new AssetKey(item)),
                execution.Core.Events.Count(e => e.Code == "auto-use.activated"), execution.Player.Duel.ActiveDuelId));
        }
    }
}
