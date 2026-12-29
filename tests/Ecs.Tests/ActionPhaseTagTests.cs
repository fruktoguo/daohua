using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Ecs.Helpers;
using YuoCore.Runtime;

namespace Ecs.Tests;

/// <summary>正式计时和旅行边界：证明订阅者必需、批量切路保序以及在途快照可续跑。</summary>
[Collection("ECS telemetry")]
public sealed class ActionPhaseTagTests
{
    private static readonly DateTimeOffset From = new(2026, 11, 20, 0, 0, 0, TimeSpan.Zero);
    private static readonly ActionId Craft = new("test.phase-craft");
    private static readonly ActionId Travel = new("world.travel");
    private static readonly ActionId Gather = new("test.phase-gather");
    private static readonly ItemId Material = new("item.phase-material");
    private static readonly ItemId Product = new("item.phase-product");
    private static readonly ItemId Fuel = new("item.phase-fuel");

    [Fact]
    public void ReusedWindowClearsOnlyItsOwnMutationsAndDroppedEventCount()
    {
        var player = PlayerId.New();
        var window = new ActionMutationBatch
        {
            ActionCount = 4, RepeatCount = 3, IdleSkillChanged = true,
            StagedItems = [new(Material.Value, 1, From.ToUnixTimeSeconds())]
        };
        var request = new ActionMutationBatch();
        var item = new AssetKey(Material);
        window.AddAsset(new(player, item, 2, "采集"));
        window.AddLingtianConsumption("node.test", Material.Value, 1);
        window.AddEvent(new(From, "action.completed", "采集成功"));
        window.EventTail!.Fold(7);
        request.MergeEvents(window);
        request.MergeLingtianConsumptions(window);
        var previous = window.ToAssetDeltas(player);

        window.ResetWindow();
        Assert.Empty(window.Events);
        Assert.Empty(window.ItemDeltas);
        Assert.Null(window.ToLingtianConsumptions());
        Assert.Empty(window.StagedItems);
        Assert.False(window.IdleSkillChanged);
        Assert.Equal((0d, 0d, 0L), (window.CompletedActions, window.CompletedRepeats, window.DroppedEventCount));
        window.AddEvent(new(From.AddSeconds(1), "action.completed", "下一轮"));
        window.AddAsset(new(player, item, -1, "消耗"));
        Assert.Equal(2, Assert.Single(previous).QuantityDelta);
        Assert.Equal("采集成功", Assert.Single(request.Events).Message);
        Assert.Equal(7, request.DroppedEventCount);
        Assert.Equal(1, Assert.Single(request.ToLingtianConsumptions()!).Quantity);
    }

    [Fact]
    public void WindowAndRequestDeltasRetainDistinctRoundingAndOrder()
    {
        var id = PlayerId.New();
        var batch = new ActionMutationBatch();
        var high = new AssetKey(Product, "z");
        var low = new AssetKey(Product, "a");
        var tiny = new AssetKey(Material, "tiny");
        var exact = new AssetKey(Material, "exact");
        var negative = new AssetKey(Material);
        var zero = new AssetKey(Fuel);
        Assert.True(Assert.IsAssignableFrom<IDictionary<AssetKey, double>>(batch.ItemDeltas).IsReadOnly);
        batch.AddAsset(new(id, high, 1, "结算"));
        batch.AddAsset(new(id, tiny, 1e-13, "结算"));
        batch.AddAsset(new(id, exact, -1e-12, "结算"));
        batch.AddAsset(new(id, negative, -3, "结算"));
        batch.AddAsset(new(id, low, 2, "结算"));
        batch.AddAsset(new(id, zero, 1, "结算"));
        batch.AddAsset(new(id, zero, -1, "结算"));
        var window = batch.ToAssetDeltas(id);
        Assert.Equal(new[] { negative, low, high }, window.Select(row => row.Asset));
        var request = batch.ToAssetDeltas(id, sortByItem: false);
        Assert.Equal(new[] { high, tiny, exact, negative, low }, request.Select(row => row.Asset));
        Assert.Equal(new[] { 1d, 1e-13, -1e-12, -3, 2 }, request.Select(row => row.QuantityDelta));
        Assert.All(request, row => Assert.Equal(id, row.PlayerId));
    }

    [Theory]
    [InlineData(false, typeof(TimedActionPreparationSystem), nameof(IPrepareTimedAction))]
    [InlineData(false, typeof(TimedActionProgressSystem), nameof(IAdvanceTimedAction))]
    [InlineData(false, typeof(TimedActionContinuousYieldSystem), nameof(IApplyTimedActionYield))]
    [InlineData(false, typeof(TimedActionRoundCompletionSystem), nameof(ICompleteTimedActionRound))]
    [InlineData(true, typeof(TimedActionPreparationSystem), nameof(IPrepareTimedAction))]
    [InlineData(true, typeof(TimedActionProgressSystem), nameof(IAdvanceTimedAction))]
    [InlineData(true, typeof(TimedActionContinuousYieldSystem), nameof(IApplyTimedActionYield))]
    [InlineData(true, typeof(TimedActionRoundCompletionSystem), nameof(ICompleteTimedActionRound))]
    public async Task TimedSubscriberIsRequiredAndFailureRollsBack(bool bulk, Type systemType, string tag)
    {
        var (catalog, seed, balances) = CreateFixture();
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(seed, balances);
        var (probe, frames) = await Observe(runtime, id);
        var target = From.AddSeconds(1.25);

        await AssertRejectedThenRetry(runtime, id, bulk, target, systemType, tag);

        Assert.Equal(new[] { typeof(IAdmitQueuedAction), typeof(IPrepareTimedAction), typeof(IAdvanceTimedAction),
            typeof(IApplyTimedActionYield), typeof(ICompleteTimedActionRound) }, probe.Trace.TakeLast(5).Select(entry => entry.Tag));
        if (bulk)
        {
            Assert.All(probe.Trace, entry => Assert.Equal(0, entry.Frame));
            Assert.Equal(1, frames.Count); // 失败前不推进 World，重试只保留原提交帧。
        }
        Assert.Equal(1, runtime.DrainSimulationResult(id)!.CompletedRepeats);
    }

    [Theory]
    [InlineData(typeof(TravelActionPreparationSystem), nameof(IPrepareTravelAction))]
    [InlineData(typeof(TravelActionProgressSystem), nameof(IAdvanceTravelAction))]
    [InlineData(typeof(TravelActionArrivalSystem), nameof(IArriveTravelAction))]
    public async Task TravelSubscriberIsRequiredAfterTimedBulkSwitchesBack(Type systemType, string tag)
    {
        var (catalog, seed, balances) = CreateFixture();
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(seed, balances);
        var (probe, _) = await Observe(runtime, id);
        var target = From.AddSeconds(7.5);

        await AssertRejectedThenRetry(runtime, id, bulk: true, target, systemType, tag);

        var firstTimedCompletion = probe.Trace.First(entry => entry.Tag == typeof(ICompleteTimedActionRound));
        Assert.Equal(0, firstTimedCompletion.Frame);
        var firstTravel = probe.Trace.First(entry => entry.Tag == typeof(IPrepareTravelAction));
        Assert.True(firstTravel.Frame > firstTimedCompletion.Frame);
        var arrived = Assert.Single(runtime.DrainSimulationEvents(id), entry => entry.Code == "world.arrived");
        Assert.Equal(target, arrived.At);
        Assert.Equal("phase-end", runtime.ExportSnapshot(id).State.World.NodeId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TravelArrivalUsesExactTimeAndTransitionsBetweenRealSubscribers(bool bulk)
    {
        var (catalog, seed, balances) = CreateFixture();
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(seed, balances);
        var (probe, _) = await Observe(runtime, id);
        var target = From.AddSeconds(10.5);
        if (bulk) await runtime.RunPlayerOnceAsync(id, target);
        else await runtime.RunOnceAsync(target);

        var at = From.AddSeconds(7.5);
        var before = Assert.Single(probe.ArrivalsBefore);
        var after = Assert.Single(probe.ArrivalsAfter);
        Assert.Equal(at, before.Cursor);
        Assert.Equal(at, before.At);
        Assert.Equal(at, after.Cursor);
        Assert.Equal(at, after.At);
        Assert.Equal(2.5, before.RemainingSeconds); // 当前自然窗口在 +10 秒结束，抵达没有吞掉其余时间。
        Assert.Equal(before.RemainingSeconds, after.RemainingSeconds);
        Assert.Same(runtime.GetFiber(id), before.Fiber);
        Assert.Same(before.Fiber, after.Fiber);
        Assert.Equal(("phase-start", "phase-e2", (Guid?)seed.Actions[1].Id), (before.NodeId, before.EdgeId, before.QueueHead));
        Assert.Equal(("phase-end", (string?)null, (Guid?)seed.Actions[2].Id), (after.NodeId, after.EdgeId, after.QueueHead));
        Assert.Equal(before.CompletedRepeats + 1, after.CompletedRepeats);
        Assert.Equal(at, Assert.Single(runtime.DrainSimulationEvents(id), entry => entry.Code == "world.arrived").At);
    }

    [Fact]
    public async Task TravelPreparationWithinBulkMustFailBeforeAnyFrameWhenSubscriberIsDisabled()
    {
        var (catalog, seed, balances) = CreateFixture();
        using var runtime = new EcsGameRuntime(catalog, From);
        // 批量入口看见的是待开轮制造；复核缺料移出后，同一次批量准备立即遇到旅行。
        var id = runtime.CreatePlayer(seed, balances.Where(balance => balance.Asset.ItemId != Material).ToArray());
        var (probe, frames) = await Observe(runtime, id);
        var fiber = runtime.GetFiber(id);
        var target = From.AddSeconds(1);
        await AssertRejectedThenRetry(runtime, id, bulk: true, target,
            typeof(TravelActionPreparationSystem), nameof(IPrepareTravelAction), afterRollback: () =>
            {
                Assert.Equal(0, frames.Count);
                var rejected = Assert.Single(probe.Trace, phase => phase.Tag == typeof(IPrepareTravelAction));
                Assert.Equal((Travel, From, 0), (rejected.Action, rejected.At, rejected.Frame));
                Assert.Same(fiber, rejected.Fiber);
                probe.Trace.Clear();
            });

        var prepared = Assert.Single(probe.Trace, phase => phase.Tag == typeof(IPrepareTravelAction));
        Assert.Equal((Travel, From, 0), (prepared.Action, prepared.At, prepared.Frame));
        Assert.Same(fiber, prepared.Fiber);
        Assert.True(frames.Count > 0); // 准备完成后才退回普通旅行推进。
        var state = runtime.ExportSnapshot(id).State;
        Assert.Equal(seed.Actions[1].Id, state.Actions[0].Id);
        Assert.Equal(1, state.Actions[0].Travel!.ProgressSeconds);
        var events = runtime.DrainSimulationEvents(id);
        Assert.Single(events, entry => entry.Code == "action.blocked" && entry.ActionId == Craft);
        Assert.DoesNotContain(events, entry => entry.Code == "world.arrived");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TwoTimedItemYieldsMatchFixedPreMigrationRounds(bool bulk)
    {
        var (catalog, seed, balances) = CreateFixture();
        var instance = Guid.Parse("d73006a1-0312-48c9-9085-7f0d45f35710");
        seed = seed with { Actions = [seed.Actions[0] with { Id = instance }, ..seed.Actions.Skip(1)] };
        // 2^56 的相邻可表示数间隔为 16。分两次加 8、4 会原地舍入，合并加 12 才能得到正确结果。
        const double initial = 72_057_594_037_927_936d;
        var untouched = new AssetKey(Product, "quality=rare");
        balances = [..balances, new(seed.PlayerId, new(Product), initial, 0), new(seed.PlayerId, untouched, 3.25, 0)];
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(seed, balances);
        var target = From.AddSeconds(2.5);
        if (bulk) await runtime.RunPlayerOnceAsync(id, target);
        else await runtime.RunOnceAsync(target);

        // 原样 bd59153 的实际两轮产出；首轮消耗品倍率为 2，不能用合计或另一条共用随机原语的路径代替。
        var rounds = runtime.DrainSimulationEvents(id).Where(entry => entry.Code == "action.completed" && entry.ActionId == Craft);
        Assert.Equal(new[] { (From.AddSeconds(1.25), 8d), (target, 4d) },
            rounds.Select(entry => (entry.At, entry.ItemDeltas![Product])));
        var committed = runtime.GetAssetBalances(id);
        Assert.Equal(initial + 12, committed[new(Product)]);
        Assert.Equal(3.25, committed[untouched]);
        Assert.Equal(0, committed[new(Material)]);
    }

    [Theory]
    [InlineData(0.75, 0)] // 计时半轮、仅进位，不发持续收益。
    [InlineData(2.5, 2)] // 两轮制造、同一工作钱包扣尽材料。
    [InlineData(3.5, 2)] // 批量切回普通；在第一段路上。
    [InlineData(6.5, 2)] // 跨到第二段但尚未抵达。
    [InlineData(10.5, 5)] // 到达、结算，且后续无限行动完成两轮仍留队。
    public async Task NormalAndBulkMatchAtEachActionState(double seconds, int rounds)
    {
        var (catalog, seed, balances) = CreateFixture();
        var target = From.AddSeconds(seconds);
        var baseline = PlayerAggregate.Restore(seed);
        baseline.SetPresence(PresenceState.Online, From);
        var wallet = new AssetWallet(baseline.PlayerId);
        wallet.Restore(balances);
        var reference = SimulationEngine.AdvanceTo(baseline, target, catalog, wallet);

        using var normal = new EcsGameRuntime(catalog, From);
        using var bulk = new EcsGameRuntime(catalog, From);
        var id = normal.CreatePlayer(seed, balances);
        bulk.CreatePlayer(seed, balances);
        normal.SetPresence(id, PresenceState.Online, From);
        bulk.SetPresence(id, PresenceState.Online, From);
        var (normalProbe, normalFrames) = await Observe(normal, id);
        var (bulkProbe, bulkFrames) = await Observe(bulk, id);

        await normal.RunOnceAsync(target);
        await bulk.RunPlayerOnceAsync(id, target);

        var normalSnapshot = normal.ExportSnapshot(id).State;
        var actual = bulk.ExportSnapshot(id).State;
        AssertSections(SectionCodec.EncodeAggregateFull(normalSnapshot, target), SectionCodec.EncodeAggregateFull(actual, target));
        Assert.Equal(normalSnapshot.StateVersion, actual.StateVersion);
        Assert.Equal(target, actual.LastSimulatedAt);
        Assert.Equal(JsonSerializer.Serialize(baseline.ExportState()), JsonSerializer.Serialize(actual));
        Assert.Equal(normal.GetDirtySections(id).Order(), bulk.GetDirtySections(id).Order());
        Assert.Equal(normal.GetDirtyMarks(id).OrderBy(pair => pair.Key), bulk.GetDirtyMarks(id).OrderBy(pair => pair.Key));
        Assert.Equal(normal.GetAssetBalances(id).OrderBy(pair => pair.Key.ToString()), bulk.GetAssetBalances(id).OrderBy(pair => pair.Key.ToString()));

        var normalResult = normal.DrainSimulationResult(id)!;
        var bulkResult = bulk.DrainSimulationResult(id)!;
        Assert.Equal(rounds, bulkResult.CompletedActions);
        Assert.Equal(rounds, bulkResult.CompletedRepeats);
        Assert.Equal(normalResult.AssetDeltas, bulkResult.AssetDeltas);
        Assert.Equal(reference.AssetDeltas.Select(delta => (delta.Asset, delta.QuantityDelta)),
            bulkResult.AssetDeltas.Select(delta => (delta.Asset, delta.QuantityDelta)));
        Assert.Equal(0, bulkResult.DroppedEventCount);
        var events = bulk.DrainSimulationEvents(id);
        Assert.Equal(Events(normal.DrainSimulationEvents(id)), Events(events));
        Assert.Equal(Events(reference.Events), Events(events));
        Assert.Equal(1, events.Count(entry => entry.Code == "auto-use.activated"));

        Assert.Equal(normalProbe.Trace.Select(PhaseKey), bulkProbe.Trace.Select(PhaseKey));
        Assert.All(normalProbe.Trace, entry => Assert.Same(normal.GetFiber(id), entry.Fiber));
        Assert.All(bulkProbe.Trace, entry => Assert.Same(bulk.GetFiber(id), entry.Fiber));
        Assert.All(bulkProbe.Trace.Where(entry => entry.Action == Craft), entry => Assert.Equal(0, entry.Frame));
        Assert.Equal(rounds, bulkProbe.Trace.Count(entry => entry.Tag == typeof(ICompleteTimedActionRound) || entry.Tag == typeof(IArriveTravelAction)));
        Assert.Equal(seconds >= 7.5 ? 1 : 0, bulkProbe.Trace.Count(entry => entry.Tag == typeof(IArriveTravelAction)));
        if (seconds < 1) Assert.DoesNotContain(bulkProbe.Trace, entry => entry.Tag == typeof(IApplyTimedActionYield));
        Assert.True(normalFrames.Count > bulkFrames.Count);
        if (seconds <= 2.5) Assert.Equal(1, bulkFrames.Count);
        if (seconds is 3.5 or 6.5)
        {
            var inFlight = actual.Actions[0];
            Assert.Equal(Travel, inFlight.Intent.ActionId);
            Assert.Equal(seconds == 3.5 ? "phase-e1" : "phase-e2", actual.World.EdgeId);
            Assert.Equal(seconds - 2.5, inFlight.Travel!.ProgressSeconds);
            Assert.DoesNotContain(events, entry => entry.Code == "world.arrived");
        }
        if (seconds == 10.5)
        {
            var infinite = Assert.Single(actual.Actions);
            Assert.Equal(seed.Actions[^1].Id, infinite.Id);
            Assert.Equal(-1, infinite.RemainingRepeats);
            Assert.Equal(2, infinite.CompletedRepeats);
            Assert.Equal(0, bulk.GetAssetBalances(id).GetValueOrDefault(new AssetKey(Material)));
            Assert.Equal(0, bulk.GetAssetBalances(id).GetValueOrDefault(new AssetKey(Fuel)));
            Assert.True(bulk.GetAssetBalances(id).GetValueOrDefault(new AssetKey(Product)) > 0);
            Assert.Equal(From.AddSeconds(7.5), Assert.Single(events, entry => entry.Code == "world.arrived").At);
        }
    }

    [Theory]
    [InlineData(0.75)]
    [InlineData(3.5)]
    public async Task RestoredInFlightPhaseUsesSameTagsAndColdSections(double seconds)
    {
        var (catalog, seed, initial) = CreateFixture();
        using var live = new EcsGameRuntime(catalog, From);
        var id = live.CreatePlayer(seed, initial);
        var resumeAt = From.AddSeconds(seconds);
        await live.RunOnceAsync(resumeAt);
        var checkpoint = live.ExportSnapshot(id).State;
        var balances = live.GetAssetBalances(id).Select(pair => new AssetBalance(seed.PlayerId, pair.Key, pair.Value, 0)).ToArray();
        var bundle = Bundle(checkpoint);
        var decoded = SectionCodec.DecodeAggregate(bundle);
        live.DrainSimulationResult(id);
        live.DrainSimulationEvents(id);

        using var restored = new EcsGameRuntime(catalog, From);
        restored.CreatePlayer(seed, initial);
        restored.RestorePlayer(id, decoded, balances);
        restored.AcknowledgeDirtySections(id, restored.GetDirtySections(id));
        var (probe, _) = await Observe(restored, id);
        var target = From.AddSeconds(10.5);
        await live.RunOnceAsync(target);
        await restored.RunPlayerOnceAsync(id, target);
        var actual = restored.ExportSnapshot(id).State;
        var expected = SectionCodec.EncodeAggregateFull(live.ExportSnapshot(id).State, target);
        AssertSections(expected, SectionCodec.EncodeAggregateFull(actual, target));
        var result = restored.DrainSimulationResult(id)!;
        Assert.Equal(live.DrainSimulationResult(id)!.AssetDeltas, result.AssetDeltas);
        var restoredEvents = restored.DrainSimulationEvents(id);
        Assert.Equal(Events(live.DrainSimulationEvents(id)), Events(restoredEvents));
        Assert.DoesNotContain(restoredEvents, entry => entry.Code == "auto-use.activated");
        var prepare = probe.Trace[1];
        Assert.Equal(seconds < 1 ? typeof(IPrepareTimedAction) : typeof(IPrepareTravelAction), prepare.Tag);
        Assert.Equal(checkpoint.Actions[0].Intent.ActionId, prepare.Action);
        Assert.Equal(resumeAt, prepare.At);
        Assert.Equal(checkpoint.Actions[0].ProgressSeconds, prepare.Progress);

        using var cold = new DeterministicCatchUpEngine(catalog);
        var coldResult = await cold.AdvanceAsync(bundle, balances, target, target);
        Assert.Equal(actual.StateVersion, coldResult.TargetStateVersion);
        Assert.Equal(target, coldResult.LastSimulatedAt);
        Assert.Equal(result.AssetDeltas, coldResult.AssetDeltas);
        Assert.Equal(result.CompletedActions, coldResult.CompletedActions);
        // 冷补算契约仅返回实际脏段；上面已独立对拍完整的在途恢复状态。
        var dirty = restored.GetDirtySections(id);
        Assert.NotEmpty(dirty);
        AssertSections(SectionCodec.EncodeAggregate(actual, dirty, target), coldResult.Sections);
    }

    [Fact]
    public async Task SameSlotNestedFailureRestoresOuterInputAndResultThenClears()
    {
        var (catalog, state, balances) = CreateFixture();
        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(state, balances);
        var (probe, _) = await Observe(runtime, id);
        probe.VerifyNestedWork = true;
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(0.75));
        Assert.True(probe.NestedWorkVerified);
        AssertCleared(runtime, id);
    }

    private static async Task AssertRejectedThenRetry(EcsGameRuntime runtime, Guid id, bool bulk,
        DateTimeOffset target, Type systemType, string tag, Action? afterRollback = null)
    {
        var before = JsonSerializer.Serialize(runtime.ExportSnapshot(id).State);
        var balances = runtime.GetAssetBalances(id);
        var marks = runtime.GetDirtyMarks(id);
        var system = Assert.Single(runtime.GetWorld(id).GetAllSystem, system => system.GetType() == systemType);
        Task Advance() => (bulk ? runtime.RunPlayerOnceAsync(id, target) : runtime.RunOnceAsync(target)).AsTask();

        system.Enabled = false;
        var error = await Assert.ThrowsAsync<InvalidOperationException>(Advance);
        Assert.Equal($"行动 Tag {tag} 未被消费。", error.Message);
        Assert.Equal(before, JsonSerializer.Serialize(runtime.ExportSnapshot(id).State));
        Assert.Equal(balances.OrderBy(pair => pair.Key.ToString()), runtime.GetAssetBalances(id).OrderBy(pair => pair.Key.ToString()));
        Assert.Equal(marks.OrderBy(pair => pair.Key), runtime.GetDirtyMarks(id).OrderBy(pair => pair.Key));
        Assert.Empty(runtime.DrainSimulationEvents(id));
        Assert.Null(runtime.DrainSimulationResult(id));
        AssertCleared(runtime, id);
        afterRollback?.Invoke();

        system.Enabled = true;
        await Advance();
        AssertCleared(runtime, id);
    }

    private static void AssertCleared(EcsGameRuntime runtime, Guid id)
    {
        var execution = runtime.GetWorld(id).GetEntity(runtime.ExportSnapshot(id).EntityId)!.GetComponent<EcsActionExecutionComponent>()!;
        Assert.Null(execution.PreparedAction);
        Assert.Null(execution.AdmissionRequest);
        Assert.Throws<InvalidOperationException>(() => { _ = execution.TimedPreparationWork.Input; });
        Assert.Throws<InvalidOperationException>(() => { _ = execution.TimedProgressWork.Input; });
        Assert.Throws<InvalidOperationException>(() => { _ = execution.TimedYieldWork.Input; });
        Assert.Throws<InvalidOperationException>(() => { _ = execution.TimedCompletionWork.Input; });
        Assert.Throws<InvalidOperationException>(() => { _ = execution.TravelPreparationWork.Input; });
        Assert.Throws<InvalidOperationException>(() => { _ = execution.TravelProgressWork.Input; });
        Assert.Throws<InvalidOperationException>(() => { _ = execution.TravelArrivalWork.Input; });
    }

    private static (GameDataCatalog, PlayerAggregateState, AssetBalance[]) CreateFixture()
    {
        var map = new WorldGraph();
        map.AddNode(WorldNode.Create("phase-start", "起点", 0, 0));
        map.AddNode(WorldNode.Create("phase-mid", "中途", 1, 2));
        map.AddNode(WorldNode.Create("phase-end", "终点", 3, 5));
        map.AddUndirectedEdge(WorldEdge.Create("phase-e1", "phase-start", "phase-mid", 2, 2));
        map.AddUndirectedEdge(WorldEdge.Create("phase-e2", "phase-mid", "phase-end", 3, 3));
        var actions = new ActionCatalog([
            new(Craft, "计时制造", ActionKind.Alchemy, 1.25, new Dictionary<ItemId, double> { [Material] = 1 },
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerSecond, 0.25),
                 new(ActionYieldKind.Item, ActionYieldPeriod.PerRepeat, 2, Item: Product, AmountMin: 2, AmountMax: 5)],
                Technique: TechniqueCatalog.Alchemy),
            new(Travel, "旅行", ActionKind.Exploration, 0, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.RootExp, ActionYieldPeriod.PerSecond, 2, Aspect: CoreAspectKind.Agility)],
                ExecutionKind: ActionExecutionKind.Travel),
            new(Gather, "无限采集", ActionKind.Exploration, 1.5, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 2)])
        ]);
        var items = new Dictionary<ItemId, ItemDefinition>
        {
            [Fuel] = new(Fuel, "炼丹用品", "pill", Consumable: new(new HashSet<string> { AutoUseBar.Alchemy },
                DurationSeconds: 1.25, IsContinuous: true, AlchemyMultiplier: 2), Category: ItemDefinition.CategoryConsumable)
        };
        var catalog = new GameDataCatalog("action-phase", "action-phase", actions, items: items, worldGraph: map);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "行动回归", From, catalog.Fingerprint);
        player.SetPresence(PresenceState.Offline, From);
        player.SetLoopEnabled(false);
        player.TravelTo("phase-start", 0, 0);
        player.Settings.AutoUseSlots.Add(new AutoUseSlotState(AutoUseBar.Alchemy, 0, Fuel.Value, 1, true));
        player.Enqueue(new(Craft, 2), From, catalog.Actions);
        player.Enqueue(new(Travel, 1, "phase-end"), From, catalog.Actions);
        player.Enqueue(new(Gather, -1), From, catalog.Actions);
        return (catalog, player.ExportState(),
            [new(player.PlayerId, new(Material), 2, 0), new(player.PlayerId, new(Fuel), 1, 0)]);
    }

    private static async Task<(PhaseProbe, FrameCounter)> Observe(EcsGameRuntime runtime, Guid id)
    {
        var entityId = runtime.ExportSnapshot(id).EntityId;
        var fiber = runtime.GetFiber(id);
        var frames = new FrameCounter();
        fiber.World.Time = frames;
        PhaseProbe? probe = null;
        await fiber.PostAsync(owner => { probe = owner.World.GetEntity(entityId)!.AddComponent<PhaseProbe>(); });
        await fiber.DrainMailboxAsync();
        return (probe!, frames);
    }

    private static (Type, ActionId, DateTimeOffset, double) PhaseKey(PhaseEntry phase)
        => (phase.Tag, phase.Action, phase.At, phase.Progress);

    private static string Events(IEnumerable<SimulationEvent> events) => JsonSerializer.Serialize(events.Select(entry => new
    {
        entry.At, entry.Code, entry.Message, entry.ActionId,
        Items = entry.ItemDeltas?.Select(pair => new { Item = pair.Key.Value, Quantity = pair.Value }).ToArray()
    }));

    private static void AssertSections(IReadOnlyList<SectionWrite> expected, IReadOnlyList<SectionWrite> actual)
    {
        Assert.Equal(expected.Select(section => (section.SectionKind, section.Checksum)), actual.Select(section => (section.SectionKind, section.Checksum)));
        for (var i = 0; i < expected.Count; i++) Assert.Equal(expected[i].Payload.ToArray(), actual[i].Payload.ToArray());
    }

    private static PlayerStateBundle Bundle(PlayerAggregateState state)
    {
        var at = state.LastSimulatedAt;
        var sections = SectionCodec.EncodeAggregateFull(state, at).ToDictionary(write => write.SectionKind, Store, StringComparer.Ordinal);
        return new(new(state.PlayerId.Value, state.AccountId.Value, state.DisplayName, state.CreatedAt),
            new(state.PlayerId.Value, state.StateVersion, SectionCodec.CurrentSchemaVersion, at, state.GameDataFingerprint,
                SectionCodec.ComputeHeadChecksum(sections.Values), at), sections, []);
    }

    private static StoredSection Store(SectionWrite write) => new(write.PlayerId, write.SectionKind, write.StateVersion,
        write.SchemaVersion, write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt);

    public sealed class FrameCounter : TimeInfo
    {
        public int Count { get; private set; }
        public override void Update() => Count++;
    }

    public sealed record PhaseEntry(Type Tag, ActionId Action, DateTimeOffset At, double Progress, int Frame, YuoFiber? Fiber);
    public sealed record ArrivalEntry(DateTimeOffset Cursor, DateTimeOffset At, double RemainingSeconds,
        string NodeId, string? EdgeId, Guid? QueueHead, double CompletedRepeats, YuoFiber? Fiber);

    private static ArrivalEntry CaptureArrival(EcsActionExecutionComponent execution)
    {
        var world = execution.Player.World;
        return new(execution.Cursor, execution.TravelArrivalWork.Input.At, execution.RemainingSeconds,
            world.NodeId, world.EdgeId, execution.Queue.Actions.FirstOrDefault()?.Id,
            execution.Core.CompletedRepeats, YuoFiber.Current);
    }

    public sealed class PhaseProbe : YuoComponent
    {
        public List<PhaseEntry> Trace { get; } = [];
        public List<ArrivalEntry> ArrivalsBefore { get; } = [];
        public List<ArrivalEntry> ArrivalsAfter { get; } = [];
        public bool VerifyNestedWork;
        public bool NestedWorkVerified;
        internal TagCommand<IProbeNestedPhase, NestedInput, bool> NestedWork;
    }

    // 仅显式装配探针的测试实体参加；真正消费和确认仍由生产系统承担。
    [SystemOrder(50)]
    public sealed class PhaseProbeSystem : YuoSystem<EcsActionExecutionComponent, PhaseProbe>, IAdmitQueuedAction,
        IPrepareTimedAction, IAdvanceTimedAction, IApplyTimedActionYield, ICompleteTimedActionRound,
        IPrepareTravelAction, IAdvanceTravelAction, IArriveTravelAction
    {
        public override void Run(EcsActionExecutionComponent execution, PhaseProbe probe)
        {
            var tag = RunType;
            var action = tag == typeof(IAdmitQueuedAction) ? execution.AdmissionRequest!.Value.Action
                : tag == typeof(IPrepareTimedAction) ? execution.TimedPreparationWork.Input.Action
                : tag == typeof(IAdvanceTimedAction) ? execution.TimedProgressWork.Input.Round.Action
                : tag == typeof(IApplyTimedActionYield) ? execution.TimedYieldWork.Input.Round.Action
                : tag == typeof(ICompleteTimedActionRound) ? execution.TimedCompletionWork.Input.Action
                : tag == typeof(IPrepareTravelAction) ? execution.TravelPreparationWork.Input.Action
                : tag == typeof(IAdvanceTravelAction) ? execution.TravelProgressWork.Input.Action
                : execution.TravelArrivalWork.Input.Round.Action;
            probe.Trace.Add(new(tag, action.Intent.ActionId, execution.Cursor, action.ProgressSeconds,
                ((FrameCounter)execution.Entity.World.Time).Count, YuoFiber.Current));
            if (tag == typeof(IArriveTravelAction)) probe.ArrivalsBefore.Add(CaptureArrival(execution));
            if (tag == typeof(IPrepareTimedAction) && probe.VerifyNestedWork && !probe.NestedWorkVerified)
            {
                Assert.True(probe.NestedWork.Dispatch(execution, new(0)));
                Assert.Throws<InvalidOperationException>(() => { _ = probe.NestedWork.Input; });
                probe.NestedWorkVerified = true;
            }
        }
    }

    // 与前探针夹住顺序 100 的真实抵达系统；两侧只取样，不消费请求或改变状态。
    [SystemOrder(150)]
    public sealed class ArrivalAfterProbeSystem : YuoSystem<EcsActionExecutionComponent, PhaseProbe>, IArriveTravelAction
    {
        public override void Run(EcsActionExecutionComponent execution, PhaseProbe probe)
            => probe.ArrivalsAfter.Add(CaptureArrival(execution));
    }

    public interface IProbeNestedPhase : ISystemTag;
    internal readonly record struct NestedInput(int Depth);

    public sealed class NestedProbeSystem : YuoSystem<EcsActionExecutionComponent, PhaseProbe>, IProbeNestedPhase
    {
        public override void Run(EcsActionExecutionComponent execution, PhaseProbe probe)
        {
            if (probe.NestedWork.Input.Depth == 1)
            {
                probe.NestedWork.Complete(false);
                throw new InvalidOperationException("嵌套消费失败");
            }
            probe.NestedWork.Complete(true);
            var error = Assert.Throws<InvalidOperationException>(() => probe.NestedWork.Dispatch(execution, new(1)));
            Assert.Equal("嵌套消费失败", error.Message);
            Assert.Equal(0, probe.NestedWork.Input.Depth);
        }
    }
}
