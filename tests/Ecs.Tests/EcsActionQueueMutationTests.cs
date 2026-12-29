using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Ecs.Helpers;
using YuoCore.Runtime;

namespace Ecs.Tests;

/// <summary>队列事件跨入口门禁：保护参数所有权、账本收尾、版本差集和普通/批量轮转一致性。</summary>
public sealed class EcsActionQueueMutationTests
{
    private static readonly DateTimeOffset From = new(2026, 10, 1, 0, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData(typeof(PlayerActionQueuePrepareSystem))]
    [InlineData(typeof(PlayerActionQueueRecoverySystem))]
    [InlineData(typeof(PlayerActionQueueReportArchiveSystem))]
    [InlineData(typeof(PlayerActionQueueApplySystem))]
    [InlineData(typeof(PlayerActionQueueCombatReleaseSystem))]
    public void MissingQueueStepFailsBeforeAnyWriteAndReleasesWork(Type step)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(CreatePlayer(catalog).ExportState());
        var system = Assert.Single(runtime.GetWorld(id).GetAllSystem, s => s.GetType() == step);
        var before = JsonSerializer.Serialize(runtime.ExportSnapshot(id).State);
        system.Enabled = false;
        var error = Assert.Throws<InvalidOperationException>(() => runtime.EnqueueAction(id, new("cultivation.draw-qi"), -1));
        Assert.Contains(step.Name, error.Message);
        Assert.Equal(before, JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        AssertWorkReleased(runtime, id);
        system.Enabled = true;
        runtime.EnqueueAction(id, new("cultivation.draw-qi"), -1);
        Assert.Equal(-1, Assert.Single(runtime.ExportSnapshot(id).State.Actions).RemainingRepeats);
    }

    [Fact]
    public void ReusedQueueContextFollowsCombatComponentReplacementAndRestore()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(CreatePlayer(catalog));
        var original = runtime.ExportSnapshot(id);
        var entity = runtime.GetWorld(id).GetEntity(original.EntityId)!;
        var queue = entity.GetComponent<PlayerActionQueueComponent>()!;
        var context = queue.BindContext();
        var previous = context.Combat;
        var before = runtime.NextAdvanceBoundary(id);
        entity.RemoveComponent<PlayerCombatComponent>();
        var next = entity.AddComponent<PlayerCombatComponent>();
        next.Combat = new PlayerCombatState();
        next.Combat.TalismanCooldowns["item.leiji-talisman"] = From.ToUnixTimeSeconds() + 1;

        Assert.Equal(From.AddSeconds(1), runtime.NextAdvanceBoundaryUtc);
        Assert.Same(next.Combat, context.Combat);
        Assert.NotSame(previous, context.Combat);
        var replacement = next.Combat;
        runtime.RestorePlayer(id, original.State, []);
        Assert.Equal(before, runtime.NextAdvanceBoundary(id));
        Assert.Same(context, queue.BindContext());
        Assert.NotSame(replacement, context.Combat);
        Assert.Empty(context.Combat.TalismanCooldowns);
    }

    [Fact]
    public void RemovingARequiredComponentCannotLeaveAnEnqueueHalfCommitted()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(CreatePlayer(catalog).ExportState());
        var entity = runtime.GetWorld(id).GetEntity(runtime.ExportSnapshot(id).EntityId)!;
        var queue = entity.GetComponent<PlayerActionQueueComponent>()!;
        var combat = entity.GetComponent<PlayerCombatComponent>()!.Combat;
        var request = Guid.NewGuid();
        void Enqueue() => runtime.EnqueueAction(id, new("cultivation.draw-qi"), -1, request);

        // 末步负责释放旧战斗。撤下其组件后，前面的写队列步骤也不能先执行。
        entity.RemoveComponent<PlayerCombatComponent>();
        var error = Assert.Throws<InvalidOperationException>(Enqueue);
        Assert.Empty(queue.Actions);
        Assert.Contains(nameof(PlayerActionQueueCombatReleaseSystem), error.Message);
        entity.AddComponent<PlayerCombatComponent>().Combat = combat;
        AssertWorkReleased(runtime, id);
        Enqueue();
        Assert.Equal(request, Assert.Single(queue.Actions).Id);
    }

    [Theory]
    [InlineData(typeof(ActionStatsSystem))]
    [InlineData(typeof(OfflineStatsSystem))]
    [InlineData(typeof(DailyStatsSystem))]
    public void MissingLedgerCannotSilentlySkipOrPartiallyCreditTheOtherLedgers(Type step)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(CreatePlayer(catalog).ExportState());
        var world = runtime.GetWorld(id);
        var entity = world.GetEntity(runtime.ExportSnapshot(id).EntityId)!;
        var context = new EcsPlayerActionContext(entity);
        var sink = new EcsPlayerStatsSink(entity);
        var inbox = entity.GetComponent<PlayerStatsInboxComponent>()!;
        var system = Assert.Single(world.GetAllSystem, s => s.GetType() == step);
        var before = JsonSerializer.Serialize(runtime.ExportSnapshot(id).State);
        void Credit() => sink.Record(context, null, From.ToUnixTimeSeconds(), new PlayerStatsDelta { Experience = 7 });
        system.Enabled = false;
        Assert.Contains(step.Name, Assert.Throws<InvalidOperationException>(Credit).Message);
        Assert.Null(inbox.Player);
        Assert.Equal(0, inbox.Delta.Experience);
        Assert.Equal(before, JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        system.Enabled = true;
        Credit();
        Assert.Equal(7, entity.GetComponent<PlayerDuelComponent>()!.Duel.DailyReport.Experience);
        Assert.Null(inbox.Player);
    }

    [Fact]
    public async Task AutoTravel_CatchUpFromSameFrozenInputEncodesIdenticalInFlightSections()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        player.TravelTo("node.yunxi-village");
        player.SetAutoTravelEnabled(true);
        player.Enqueue(new(new ActionId("explore.gather-ningxue-grass"), -1), From, catalog.Actions);
        player.TravelTo("node.shuyu-brook");
        var seed = player.ExportState();
        var until = From.AddSeconds(1);

        async Task<PlayerAggregateState> Advance()
        {
            using var runtime = new EcsGameRuntime(catalog, From);
            var id = runtime.CreatePlayer(PlayerAggregate.Restore(seed).ExportState());
            await runtime.RunPlayerOnceAsync(id, until);
            Assert.Single(runtime.DrainSimulationEvents(id), e => e.Code == "action.auto-travel");
            return runtime.ExportSnapshot(id).State;
        }

        var first = await Advance();
        var replay = await Advance();
        Assert.NotNull(first.World.EdgeId);
        Assert.Equal("world.travel", first.Actions[0].Intent.ActionId.Value);
        Assert.Equal("node.yunxi-village", first.Actions[0].Travel!.TargetNodeId);
        Assert.Equal(seed.Actions[0].Id, first.Actions[1].Id);
        var actual = Domain.Persistence.SectionCodec.EncodeAggregateFull(first, until);
        var expected = Domain.Persistence.SectionCodec.EncodeAggregateFull(replay, until);
        Assert.Equal(expected.Select(s => (s.SectionKind, s.Checksum)), actual.Select(s => (s.SectionKind, s.Checksum)));
        for (var i = 0; i < actual.Count; i++)
            Assert.Equal(expected[i].Payload.ToArray(), actual[i].Payload.ToArray());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PriorityReplacementCopiesParametersAndArchivesAtTheSameTime(bool commandView)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        var original = player.Enqueue(new(new ActionId("cultivation.draw-qi"), -1), From, catalog.Actions);
        var oldTravel = player.EnqueuePriority(new(new ActionId("world.travel"), 1, "node.cloud-gate"),
            From, catalog.Actions, new("node.cloud-gate", 100, [], []));
        ActionReportBook.EnsureActionReport(player, oldTravel.Id, oldTravel.Intent.ActionId, "旧移动", From);
        ActionReportBook.RecordActionStats(player, oldTravel.Id, From.ToUnixTimeSeconds(), new PlayerStatsDelta { Cycles = 2 });
        var seed = player.ExportState();
        seed = seed with
        {
            Actions = seed.Actions.Select(action => action.Id == original.Id
                ? action with { ProgressSeconds = 3 } : action).ToArray()
        };
        var expected = PlayerAggregate.Restore(seed);
        var parameters = new Dictionary<string, double> { ["test"] = 2 };
        var intent = new ActionIntent(new("world.travel"), 7, "node.cloud-gate", parameters);
        var at = From.AddSeconds(5);
        expected.EnqueuePriority(intent, at, catalog.Actions, new("node.cloud-gate", 100, [], []));

        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(seed);
        if (commandView)
        {
            var touched = runtime.MutatePlayer(id, aggregate => aggregate.EnqueuePriority(intent, at,
                catalog.Actions, new("node.cloud-gate", 100, [], [])));
            Assert.Equal(new[] { PlayerSectionKind.ActionQueue, PlayerSectionKind.Duel }, touched.OrderBy(section => section));
        }
        else
        {
            var entity = runtime.World.GetEntity(runtime.ExportSnapshot(id).EntityId)!;
            await runtime.Fiber.PostAsync((_, _) =>
            {
                new EcsPlayerActionContext(entity).EnqueuePriority(intent, at,
                    catalog.Actions, new("node.cloud-gate", 100, [], []));
                return ValueTask.CompletedTask;
            });
            // PostAsync 只确认消息入邮箱，真实操作由下一次 Tick 在 Fiber 所有权内消费。
            await runtime.Fiber.TickAsync();
        }
        parameters["test"] = 99;
        var actual = runtime.ExportSnapshot(id).State;
        Assert.Equal(1, actual.Actions[0].Intent.RepeatCount);
        Assert.Equal(2, actual.Actions[0].Intent.Parameters!["test"]);
        Assert.Equal(ActionQueueStatus.Running, actual.Actions[0].Status);
        Assert.Equal(original.Id, actual.Actions[1].Id);
        Assert.Equal(3, actual.Actions[1].ProgressSeconds);
        Assert.Equal(ActionQueueStatus.Pending, actual.Actions[1].Status);
        Assert.Equal(at.ToUnixTimeSeconds(), Assert.Single(actual.Duel.Reports).EndedAtUnixSeconds);
        Assert.Equal(oldTravel.Id.ToString("N"), actual.Duel.Reports[0].ReportId);
        // 新实例 ID 由各入口生成；其余完整状态应逐位一致。
        actual = actual with { Actions = actual.Actions.Select((action, index) => index == 0
            ? action with { Id = expected.Actions[0].Id } : action).ToArray() };
        Assert.Equal(JsonSerializer.Serialize(expected.ExportState()), JsonSerializer.Serialize(actual));
        AssertWorkReleased(runtime, id);
    }

    [Fact]
    public void CommandQueueMutationPreservesEarlierScalarChangesAndDirtyMarks()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var seed = CreatePlayer(catalog).ExportState();
        var expected = PlayerAggregate.Restore(seed);
        expected.SetLoopEnabled(true);
        expected.Enqueue(new(new ActionId("cultivation.draw-qi"), -1), From, catalog.Actions);
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(seed);
        var touched = runtime.MutatePlayer(id, aggregate =>
        {
            aggregate.SetLoopEnabled(true);
            aggregate.Enqueue(new(new ActionId("cultivation.draw-qi"), -1), From, catalog.Actions);
        });
        Assert.Contains(PlayerSectionKind.Settings, touched);
        Assert.Contains(PlayerSectionKind.ActionQueue, touched);
        var actual = runtime.ExportSnapshot(id).State;
        Assert.Equal(seed.StateVersion + 2, actual.StateVersion);
        Assert.Equal(ActionQueueStatus.Pending, Assert.Single(actual.Actions).Status);
        actual = actual with { Actions = [actual.Actions[0] with { Id = expected.Actions[0].Id }] };
        Assert.Equal(JsonSerializer.Serialize(expected.ExportState()), JsonSerializer.Serialize(actual));

        var before = runtime.GetDirtyMarks(id);
        runtime.MutatePlayer(id, aggregate => aggregate.Enqueue(new(new ActionId("cultivation.draw-qi")), From, catalog.Actions));
        Assert.Equal(before[PlayerSectionKind.ActionQueue] + 1, runtime.GetDirtyMarks(id)[PlayerSectionKind.ActionQueue]);
        AssertWorkReleased(runtime, id);
    }

    [Fact]
    public void DirectEnqueueUsesTheCommandCapacityAndRepeatRules()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        for (var i = 0; i < PlayerAggregate.MaxActionQueueLength; i++)
            player.Enqueue(new(new ActionId("cultivation.draw-qi")), From, catalog.Actions);
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player.ExportState());
        var before = JsonSerializer.Serialize(runtime.ExportSnapshot(id).State);
        Assert.Throws<DomainException>(() => runtime.EnqueueAction(id, new("cultivation.draw-qi"), 1.5));
        Assert.Throws<DomainException>(() => runtime.EnqueueAction(id, new("cultivation.draw-qi"), 1_000_001));
        Assert.Throws<DomainException>(() => runtime.EnqueueAction(id, new("cultivation.draw-qi")));
        Assert.Equal(before, JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        AssertWorkReleased(runtime, id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FullPersonalQueueAllowsParticipationAndRestoresEveryPersonalAction(bool commandView)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        for (var i = 0; i < PlayerAggregate.MaxActionQueueLength; i++)
            player.Enqueue(new(new ActionId("cultivation.draw-qi"), -1), From, catalog.Actions);
        var originalActions = player.ExportState().Actions;
        var spec = CreateParticipationSpec(player, catalog);
        var expected = PlayerAggregate.Restore(player.ExportState());
        Assert.NotNull(expected.StartActionParticipation(spec, From, catalog.Actions));

        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player.ExportState());
        if (commandView)
            runtime.MutatePlayer(id, aggregate => Assert.NotNull(aggregate.StartActionParticipation(spec, From, catalog.Actions)));
        else
        {
            var entity = runtime.World.GetEntity(runtime.ExportSnapshot(id).EntityId)!;
            await runtime.Fiber.PostAsync((_, _) =>
            {
                new EcsPlayerActionContext(entity).EnqueuePriority(new(spec.ActionId, -1, spec.NodeId), From,
                    catalog.Actions, participation: new ActionParticipationBinding(spec, double.PositiveInfinity));
                return ValueTask.CompletedTask;
            });
            await runtime.Fiber.TickAsync();
        }
        var participating = runtime.ExportSnapshot(id).State;
        Assert.Equal(PlayerAggregate.MaxActionQueueLength + 1, participating.Actions.Count);
        Assert.Equal(ActionQueueStatus.Running, participating.Actions[0].Status);
        Assert.Single(participating.Actions, action => action.Participation is not null);
        Assert.Equal(JsonSerializer.Serialize(originalActions), JsonSerializer.Serialize(participating.Actions.Skip(1)));
        Assert.Equal(expected.Actions.Select(action => action.Intent), participating.Actions.Select(action => action.Intent));
        var before = JsonSerializer.Serialize(participating);
        Assert.Equal(DomainErrorCode.Conflict,
            Assert.Throws<DomainException>(() => runtime.EnqueueAction(id, new("cultivation.draw-qi"))).Code);
        Assert.Equal(DomainErrorCode.Conflict, Assert.Throws<DomainException>(() => runtime.MutatePlayer(id,
            aggregate => aggregate.Enqueue(new(new ActionId("cultivation.draw-qi")), From, catalog.Actions))).Code);
        Assert.Equal(before, JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        AssertWorkReleased(runtime, id);

        // 持久化只留引用，257 项文档恢复后仍完整保留所有个人行动。
        var json = JsonSerializer.Serialize(participating, Domain.Persistence.PersistenceJson.Options);
        var document = JsonSerializer.Deserialize<PlayerAggregateState>(json, Domain.Persistence.PersistenceJson.Options)!;
        var restored = PlayerAggregate.Restore(document);
        Assert.Equal(json, JsonSerializer.Serialize(restored.ExportState(), Domain.Persistence.PersistenceJson.Options));
        Assert.Null(restored.Actions[0].Participation!.Spec);
        runtime.RestorePlayer(id, restored.ExportState(), []);
        runtime.MutatePlayer(id, aggregate => Assert.True(aggregate.EndActionParticipation(spec.SessionId, From.ToUnixTimeSeconds())));
        await runtime.RunOnceAsync(From.AddSeconds(1));

        var ended = runtime.ExportSnapshot(id).State;
        Assert.Equal(originalActions.Select(action => action.Id), ended.Actions.Select(action => action.Id));
        Assert.All(ended.Actions, action => Assert.Null(action.Participation));
        Assert.Equal(ActionQueueStatus.Running, ended.Actions[0].Status);
        Assert.All(ended.Actions.Skip(1), action => Assert.Equal(ActionQueueStatus.Pending, action.Status));
        var afterEnding = JsonSerializer.Serialize(ended);
        Assert.Equal(DomainErrorCode.Conflict, Assert.Throws<DomainException>(() => runtime.MutatePlayer(id,
            aggregate => aggregate.EnqueuePriority(new(new ActionId("world.travel"), 1, "node.cloud-gate"),
                From.AddSeconds(1), catalog.Actions, new("node.cloud-gate", 100, [], [])))).Code);
        Assert.Equal(afterEnding, JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        Assert.True(runtime.RemoveAction(id, originalActions[0].Id));
        runtime.EnqueueAction(id, new("cultivation.draw-qi"));
        Assert.Equal(PlayerAggregate.MaxActionQueueLength, runtime.ExportSnapshot(id).State.Actions.Count);
        runtime.MutatePlayer(id, aggregate => Assert.True(aggregate.ClearActions()));
        Assert.Empty(runtime.ExportSnapshot(id).State.Actions);
        AssertWorkReleased(runtime, id);
    }

    [Fact]
    public void ParticipationLeavesAllPersonalCapacityAvailable()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        for (var i = 0; i < PlayerAggregate.MaxActionQueueLength - 1; i++)
            player.Enqueue(new(new ActionId("cultivation.draw-qi")), From, catalog.Actions);
        var spec = CreateParticipationSpec(player, catalog);
        Assert.NotNull(player.StartActionParticipation(spec, From, catalog.Actions));
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player.ExportState());
        runtime.EnqueueAction(id, new("cultivation.draw-qi"));
        Assert.Equal(PlayerAggregate.MaxActionQueueLength + 1, runtime.ExportSnapshot(id).State.Actions.Count);
        var before = JsonSerializer.Serialize(runtime.ExportSnapshot(id).State);
        Assert.Equal(DomainErrorCode.Conflict,
            Assert.Throws<DomainException>(() => runtime.EnqueueAction(id, new("cultivation.draw-qi"))).Code);
        Assert.Equal(before, JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        AssertWorkReleased(runtime, id);
    }

    [Fact]
    public void PriorityTravelAtPersonalCapacityDoesNotRemoveUnrelatedActions()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        for (var i = 0; i < PlayerAggregate.MaxActionQueueLength; i++)
            player.Enqueue(new(new ActionId("cultivation.draw-qi")), From, catalog.Actions);
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player.ExportState());
        var before = JsonSerializer.Serialize(runtime.ExportSnapshot(id).State);
        Assert.Equal(DomainErrorCode.Conflict, Assert.Throws<DomainException>(() => runtime.MutatePlayer(id,
            aggregate => aggregate.EnqueuePriority(new(new ActionId("world.travel"), 1, "node.cloud-gate"),
                From, catalog.Actions, new("node.cloud-gate", 100, [], [])))).Code);
        Assert.Equal(before, JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        AssertWorkReleased(runtime, id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RoundCompletionKeepsNormalAndBulkQueuesReportsAndEventsEqual(bool loopEnabled)
    {
        var actions = new ActionCatalog([
            new(new("test.gather"), "采集", ActionKind.Exploration, 1, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 3)]),
            new(new("test.craft"), "制造", ActionKind.Alchemy, 1, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 2)])
        ]);
        var catalog = new GameDataCatalog("test", "test", actions);
        var player = CreatePlayer(catalog);
        player.SetLoopEnabled(loopEnabled);
        player.Enqueue(new(new("test.gather")), From, actions);
        player.Enqueue(new(new("test.craft")), From, actions);
        var seed = player.ExportState();
        var expected = PlayerAggregate.Restore(seed);
        var target = From.AddSeconds(7);
        var result = SimulationEngine.AdvanceTo(expected, target, catalog);

        PlayerAggregateState? normal = null;
        IReadOnlyDictionary<PlayerSectionKind, long>? normalMarks = null;
        foreach (var bulk in new[] { false, true })
        {
            using var runtime = new EcsGameRuntime(catalog, From);
            var id = runtime.CreatePlayer(seed);
            if (bulk) await runtime.RunPlayerOnceAsync(id, target);
            else await runtime.RunOnceAsync(target);
            var actual = runtime.ExportSnapshot(id).State;
            Assert.Equal(JsonSerializer.Serialize(expected.ExportState()), JsonSerializer.Serialize(actual));
            Assert.Equal(EventJson(result.Events), EventJson(runtime.DrainSimulationEvents(id)));
            if (normal is null)
            {
                normal = actual;
                normalMarks = runtime.GetDirtyMarks(id);
            }
            else
            {
                Assert.Equal(JsonSerializer.Serialize(normal), JsonSerializer.Serialize(actual));
                Assert.Equal(normalMarks!.OrderBy(pair => pair.Key), runtime.GetDirtyMarks(id).OrderBy(pair => pair.Key));
            }
            if (loopEnabled)
            {
                Assert.Equal(seed.Actions.Select(action => action.Id).Order(), actual.Actions.Select(action => action.Id).Order());
                Assert.Empty(actual.Duel.Reports);
            }
            else
            {
                Assert.Empty(actual.Actions);
                Assert.Equal(new[] { From.AddSeconds(2).ToUnixTimeSeconds(), From.AddSeconds(1).ToUnixTimeSeconds() },
                    actual.Duel.Reports.Select(report => (long)report.EndedAtUnixSeconds));
            }
            AssertWorkReleased(runtime, id);
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task AdmissionSubscriberIsRequiredForStartAndBlockedRecovery(bool bulk, bool blocked)
    {
        var definition = new ActionDefinition(new("test.admission"), "采集", ActionKind.Exploration, 4,
            new Dictionary<ItemId, double>(), [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 3)]);
        var catalog = new GameDataCatalog("test", "test", new ActionCatalog([definition]));
        var player = CreatePlayer(catalog);
        var action = player.Enqueue(new(definition.Id, -1), From, catalog.Actions);
        action.Status = blocked ? ActionQueueStatus.Blocked : ActionQueueStatus.Pending;
        var seed = player.ExportState();
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(seed);
        var before = JsonSerializer.Serialize(runtime.ExportSnapshot(id).State);
        var system = Assert.Single(runtime.GetWorld(id).GetAllSystem.OfType<ActionAdmissionSystem>());
        var target = From.AddSeconds(1);
        Task Advance() => (bulk ? runtime.RunPlayerOnceAsync(id, target) : runtime.RunOnceAsync(target)).AsTask();

        // 关掉真实世界中的订阅者：两条生产推进入口必须失败并恢复原状，不能偷偷调用无世界门面。
        system.Enabled = false;
        var error = await Assert.ThrowsAsync<InvalidOperationException>(Advance);
        Assert.Equal("队首准入 Tag 未被消费。", error.Message);
        Assert.Equal(before, JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        Assert.Empty(runtime.DrainSimulationEvents(id));
        AssertWorkReleased(runtime, id);

        system.Enabled = true;
        await Advance();
        var state = runtime.ExportSnapshot(id).State;
        var running = Assert.Single(state.Actions);
        Assert.Equal(action.Id, running.Id);
        Assert.Equal(ActionQueueStatus.Running, running.Status);
        Assert.Equal(-1, running.RemainingRepeats);
        Assert.Equal(1, running.ProgressSeconds);
        Assert.Equal(action.Id.ToString("N"), state.Duel.CurrentReport?.ReportId);
        AssertWorkReleased(runtime, id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task StillBlockedHeadRequiresItsOwnAdmissionDispatch(bool bulk)
    {
        var definition = new ActionDefinition(new("test.missing-material"), "制造", ActionKind.Alchemy, 4,
            new Dictionary<ItemId, double> { [new("item.missing")] = 1 }, []);
        var catalog = new GameDataCatalog("test", "test", new ActionCatalog([definition]));
        var player = CreatePlayer(catalog);
        player.Enqueue(new(definition.Id, -1), From, catalog.Actions).Status = ActionQueueStatus.Blocked;
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player.ExportState());
        var system = Assert.Single(runtime.GetWorld(id).GetAllSystem.OfType<ActionAdmissionSystem>());
        var target = From.AddSeconds(1);
        Task Advance() => (bulk ? runtime.RunPlayerOnceAsync(id, target) : runtime.RunOnceAsync(target)).AsTask();

        // 材料始终不足：如果只有受阻复核绕过 Tag，队首会直接停泊，不会再碰到后续的 Running 准入。
        system.Enabled = false;
        Assert.Equal("队首准入 Tag 未被消费。", (await Assert.ThrowsAsync<InvalidOperationException>(Advance)).Message);
        system.Enabled = true;
        await Advance();
        var state = runtime.ExportSnapshot(id).State;
        Assert.Equal(target, state.LastSimulatedAt);
        Assert.Equal(ActionQueueStatus.Blocked, Assert.Single(state.Actions).Status);
        Assert.Null(state.Duel.CurrentReport);
        Assert.Empty(runtime.DrainSimulationEvents(id));
    }

    [Fact]
    public async Task BulkAdmissionConsumesEarlierMessageInOwningFiberWithoutExtraWorldFrame()
    {
        var definition = new ActionDefinition(new("test.admission"), "采集", ActionKind.Exploration, 4,
            new Dictionary<ItemId, double>(), [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 3)]);
        var catalog = new GameDataCatalog("test", "test", new ActionCatalog([definition]));
        var player = CreatePlayer(catalog);
        player.Enqueue(new(definition.Id, -1), From, catalog.Actions);
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player.ExportState());
        var world = runtime.GetWorld(id);
        var timer = new FrameCounter();
        world.Time = timer;
        var system = Assert.Single(world.GetAllSystem.OfType<ActionAdmissionSystem>());
        var owningFiber = runtime.GetFiber(id);
        var owned = false;
        await owningFiber.PostAsync(fiber =>
        {
            owned = ReferenceEquals(YuoFiber.Current, fiber) && ReferenceEquals(world, fiber.World);
            system.Enabled = false;
        });
        var target = From.AddSeconds(1);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunPlayerOnceAsync(id, target).AsTask());
        Assert.Equal("队首准入 Tag 未被消费。", error.Message);
        Assert.True(owned);
        Assert.Null(YuoFiber.Current);
        Assert.Equal(0, timer.Count);

        system.Enabled = true;
        var entityId = runtime.ExportSnapshot(id).EntityId;
        AdmissionProbeComponent? probe = null;
        await owningFiber.PostAsync(fiber => { probe = fiber.World.GetEntity(entityId)!.AddComponent<AdmissionProbeComponent>(); });
        await runtime.RunPlayerOnceAsync(id, target);
        var captured = Assert.IsType<AdmissionProbeComponent>(probe);
        // 在真正的 Tag 消费链采集，而不是仅凭前置邮箱消息推断准入也在 Fiber 内。
        Assert.Same(owningFiber, Assert.Single(captured.AdmissionFibers));
        Assert.Equal(1, timer.Count); // 仅原有提交帧；若悄悄改走普通推进，会额外运行准备和推进帧。
        Assert.Equal(1, Assert.Single(runtime.ExportSnapshot(id).State.Actions).ProgressSeconds);
    }

    // 仅测试程序集且仅显式挂载探针的玩家可见；生产的玩法系统不接观测回调。
    public sealed class AdmissionProbeComponent : YuoComponent
    {
        public List<YuoFiber?> AdmissionFibers { get; } = [];
    }

    public sealed class AdmissionProbeSystem : YuoSystem<EcsActionExecutionComponent, AdmissionProbeComponent>, IAdmitQueuedAction
    {
        public override void Run(EcsActionExecutionComponent execution, AdmissionProbeComponent probe)
            => probe.AdmissionFibers.Add(YuoFiber.Current);
    }

    private sealed class FrameCounter : TimeInfo
    {
        public int Count { get; private set; }
        public override void Update() => Count++;
    }

    [Fact]
    public async Task BulkAdmissionRespectsEarlierFiberMessageAndCancellationLeavesNoWork()
    {
        var definition = new ActionDefinition(new("test.admission"), "制造", ActionKind.Alchemy, 4,
            new Dictionary<ItemId, double>(), [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 3)]);
        var catalog = new GameDataCatalog("test", "test", new ActionCatalog([definition]));
        var player = CreatePlayer(catalog);
        player.Enqueue(new(definition.Id, -1), From, catalog.Actions);
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player.ExportState());
        var before = JsonSerializer.Serialize(runtime.ExportSnapshot(id).State);
        using var canceled = new CancellationTokenSource();
        // 取消排在批量工作之前；若批量绕过 Fiber，先完成的结算会把取消留到提交帧才发现。
        var system = Assert.Single(runtime.GetWorld(id).GetAllSystem.OfType<ActionAdmissionSystem>());
        await runtime.GetFiber(id).PostAsync(_ => { system.Enabled = false; canceled.Cancel(); });
        var target = From.AddSeconds(1);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => runtime.RunPlayerOnceAsync(id, target, canceled.Token).AsTask());
        Assert.Equal(0, runtime.GetFiber(id).PendingMessageCount);
        Assert.Equal(before, JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        Assert.Empty(runtime.DrainSimulationEvents(id));
        AssertWorkReleased(runtime, id);

        system.Enabled = true;
        await runtime.RunPlayerOnceAsync(id, target);
        Assert.Equal(1, Assert.Single(runtime.ExportSnapshot(id).State.Actions).ProgressSeconds);
    }

    [Fact]
    public void InfiniteRoundCompletionDoesNotArchiveOrAdvanceVersion()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        player.SetLoopEnabled(false);
        var action = player.Enqueue(new(new ActionId("cultivation.draw-qi"), -1), From, catalog.Actions);
        ActionReportBook.EnsureActionReport(player, action.Id, action.Intent.ActionId, "引气", From);
        ActionReportBook.RecordActionStats(player, action.Id, From.ToUnixTimeSeconds(), new PlayerStatsDelta { Cycles = 1 });
        var seed = player.ExportState();
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(seed);
        var beforeMarks = runtime.GetDirtyMarks(id);
        var touched = runtime.MutatePlayer(id, aggregate => Assert.Equal(PlayerActionRoundDisposition.Continue,
            aggregate.FinishActionRound(action.Id, true, From.AddSeconds(10).ToUnixTimeSeconds())));
        Assert.Empty(touched);
        Assert.Equal(beforeMarks.OrderBy(pair => pair.Key), runtime.GetDirtyMarks(id).OrderBy(pair => pair.Key));
        Assert.Equal(JsonSerializer.Serialize(seed), JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        AssertWorkReleased(runtime, id);
    }

    /// <summary>
    /// 行动参与绑定经 ECS 快照导出必须原样保留：ExportSnapshotCore 重建 QueuedActionState
    /// 曾漏传 Participation，导致协议层拿不到参与规格（盟友阵列恒空、装载对账误判绑定缺失）。
    /// 以 OOP ExportState 序列化逐位一致收口——同字段两处导出永远对齐。
    /// </summary>
    [Fact]
    public void ActionParticipationBindingSurvivesEcsSnapshotExport()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var memberA = CreatePlayer(catalog);
        var memberB = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "队友乙", From, catalog.Fingerprint);
        PlayerAttributeResolver.Apply(memberA, catalog);
        PlayerAttributeResolver.Apply(memberB, catalog);
        var stats = CombatantStats.Create(50_000, 2_000, 500, 1.0);
        ActionParticipantSnapshot MakeSnapshot(PlayerAggregate member) => new(
            member.PlayerId.Value.ToString("D"), member.DisplayName, member.Progression.RealmLevel,
            0, 0, stats.MaxHitpoints, stats.MaxManapoints, stats, [], null, PlayerCombatSkillState.Empty);
        var spec = new ActionParticipationSpec("session.export", "encounter.qi-beast", "node.test", 97,
            0, From.ToUnixTimeMilliseconds() / 1000d, [MakeSnapshot(memberA), MakeSnapshot(memberB)])
        {
            ActionId = new ActionId("combat.hunt-qi-beast")
        };

        var expected = PlayerAggregate.Restore(memberA.ExportState());
        Assert.NotNull(expected.StartActionParticipation(spec, From, catalog.Actions));

        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(memberA.ExportState());
        runtime.MutatePlayer(id, aggregate => aggregate.StartActionParticipation(spec, From, catalog.Actions));
        var actual = runtime.ExportSnapshot(id).State;

        var binding = actual.Actions[0].Participation;
        Assert.NotNull(binding);
        Assert.Equal("session.export", binding.SessionId);
        Assert.True(double.IsPositiveInfinity(binding.EndsAtUnixSeconds));
        Assert.Equal(2, binding.Spec!.Members.Count);
        Assert.Equal(expected.Actions[0].Participation!.Spec!.Members.Select(member => member.PlayerId),
            binding.Spec.Members.Select(member => member.PlayerId));
        var json = JsonSerializer.Serialize(binding, Domain.Persistence.PersistenceJson.Options);
        Assert.DoesNotContain("members", json, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("stats", json, StringComparison.OrdinalIgnoreCase);
        var restoredBinding = JsonSerializer.Deserialize<ActionParticipationBinding>(json,
            Domain.Persistence.PersistenceJson.Options)!;
        Assert.Equal(binding.SessionId, restoredBinding.SessionId);
        Assert.Null(restoredBinding.Spec);
        Assert.True(restoredBinding.IsValid);
        var expandedEnvelope = JsonSerializer.Serialize(new
        {
            spec,
            endsAtUnixSeconds = From.AddMinutes(1).ToUnixTimeSeconds(),
            appliedSequence = 7
        }, Domain.Persistence.PersistenceJson.Options);
        var referenceOnly = JsonSerializer.Deserialize<ActionParticipationBinding>(expandedEnvelope,
            Domain.Persistence.PersistenceJson.Options)!;
        Assert.Equal(spec.SessionId, referenceOnly.SessionId);
        Assert.Equal(7, referenceOnly.AppliedSequence);
        Assert.Null(referenceOnly.Spec);
        AssertWorkReleased(runtime, id);
    }

    [Fact]
    public void MovingOrPriorityDisplacingDeadHeadExpedition_RecoversOneHitpoint()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var playerA = CreatePlayer(catalog);
        var deadCombat = playerA.Enqueue(new(new ActionId("combat.hunt-qi-beast"), -1), From, catalog.Actions);
        var gather = playerA.Enqueue(new(new ActionId("cultivation.draw-qi"), -1), From, catalog.Actions);
        playerA.Resources.Hitpoints = 0;
        deadCombat.Expedition = new CombatExpeditionState(
            "encounter.qi-beast", CombatExpeditionPhase.Respawning, 0, 10, 1L, 0, 0, 100, 0, 0, 0, CombatOutcome.Running);
        deadCombat.Status = ActionQueueStatus.Running;

        // 场景 A：Move 上移槽位 1 挤掉零血队首远征 -> 脱战复苏 1 HP
        Assert.True(playerA.MoveAction(gather.Id, -1));
        Assert.Equal(1, playerA.Resources.Hitpoints);

        // 场景 B：EnqueuePriority 非赶路行动挤掉零血队首远征 -> 脱战复苏 1 HP
        var playerB = CreatePlayer(catalog);
        var deadCombatB = playerB.Enqueue(new(new ActionId("combat.hunt-qi-beast"), -1), From, catalog.Actions);
        playerB.Resources.Hitpoints = 0;
        deadCombatB.Expedition = new CombatExpeditionState(
            "encounter.qi-beast", CombatExpeditionPhase.Respawning, 0, 10, 1L, 0, 0, 100, 0, 0, 0, CombatOutcome.Running);
        deadCombatB.Status = ActionQueueStatus.Running;
        playerB.EnqueuePriority(new(new ActionId("cultivation.draw-qi"), 1), From.AddSeconds(1), catalog.Actions);
        Assert.Equal(1, playerB.Resources.Hitpoints);
    }

    [Fact]
    public void EcsActionRemovalMarksEnhancementCompletedAndReconcilesLegacyOrphans()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        var activeAction = player.Enqueue(new(new ActionId("cultivation.draw-qi"), -1), From, catalog.Actions);
        var removedAction = player.Enqueue(new(new ActionId("cultivation.draw-qi"), -1), From, catalog.Actions);

        // 1. 构造 260 条已完成/孤儿记录 + 1 条仍在队列中的活跃记录 + 1 条由 ECS 出队触发完成的记录
        for (var i = 0; i < 260; i++)
        {
            var orphanId = Guid.NewGuid();
            player.Progression.RecordEnhancementAttempt(orphanId, "equipment.qingfeng-sword", 1, true, From.ToUnixTimeSeconds() + i);
        }
        player.Progression.RecordEnhancementAttempt(activeAction.Id, "equipment.qingfeng-sword", 2, false, From.ToUnixTimeSeconds() + 300);
        player.Progression.RecordEnhancementAttempt(removedAction.Id, "equipment.qingfeng-sword", 3, true, From.ToUnixTimeSeconds() + 301);

        var seed = player.ExportState();
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(seed);

        // 装载对账应补标孤儿记录并按 256 上限裁剪最老记录，但保留活跃记录与待出队记录为未完成
        var afterLoad = runtime.ExportSnapshot(id).State;
        Assert.Equal(seed.StateVersion + 1, afterLoad.StateVersion);
        Assert.Equal(PlayerProgression.MaxStagedEnhancementRecords, afterLoad.Progression.StagedEnhancements!.Count);
        Assert.True(runtime.GetDirtySections(id).Contains(PlayerSectionKind.Progression));
        Assert.False(afterLoad.Progression.StagedEnhancements!.Single(r => r.ActionId == activeAction.Id).IsCompleted);
        Assert.False(afterLoad.Progression.StagedEnhancements!.Single(r => r.ActionId == removedAction.Id).IsCompleted);

        // ECS 出队应自动标记 removedAction 为 IsCompleted = true
        Assert.True(runtime.RemoveAction(id, removedAction.Id));
        var afterRemove = runtime.ExportSnapshot(id).State;
        Assert.True(afterRemove.Progression.StagedEnhancements!.Single(r => r.ActionId == removedAction.Id).IsCompleted);
        Assert.False(afterRemove.Progression.StagedEnhancements!.Single(r => r.ActionId == activeAction.Id).IsCompleted);

        // 健康存档再次装载不得递增版本或标脏 Progression
        using var healthyRuntime = new EcsGameRuntime(catalog, From);
        healthyRuntime.CreatePlayer(afterRemove);
        Assert.Equal(afterRemove.StateVersion, healthyRuntime.ExportSnapshot(id).State.StateVersion);
        Assert.Empty(healthyRuntime.GetDirtySections(id));
    }

    private static ActionParticipationSpec CreateParticipationSpec(PlayerAggregate player, GameDataCatalog catalog)
        => new("session.capacity", "encounter.qi-beast", "node.test", 97, 0, From.ToUnixTimeSeconds(),
            [player.CaptureActionParticipantSnapshot(catalog)])
        {
            ActionId = new ActionId("combat.hunt-qi-beast")
        };

    private static PlayerAggregate CreatePlayer(GameDataCatalog catalog)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "队列回归", From, catalog.Fingerprint);
        // 种子按「已断线存档」播种：装载规范化对持久化 Online 一律转离线，
        // 离线种子让 expected=Restore(种子) 镜像与实体逐位一致。
        player.SetPresence(PresenceState.Offline, From);
        return player;
    }

    private static void AssertWorkReleased(EcsGameRuntime runtime, Guid id)
    {
        var work = runtime.World.GetEntity(runtime.ExportSnapshot(id).EntityId)!
            .GetComponent<PlayerActionQueueMutationComponent>()!.Work;
        Assert.Null(work.Player);
        Assert.Null(work.Action);
        Assert.Empty(work.ArchiveIds);
    }

    private static string EventJson(IEnumerable<SimulationEvent> events)
        => JsonSerializer.Serialize(events.Select(entry => new
        {
            entry.At, entry.Code, entry.Message, entry.ActionId,
            Items = entry.ItemDeltas?.Select(pair => new { Item = pair.Key.Value, Quantity = pair.Value }).ToArray()
        }));
}
