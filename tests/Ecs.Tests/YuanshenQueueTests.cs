using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Persistence;
using Xunit;

namespace Ecs.Tests;

public sealed class YuanshenQueueTests
{
    private static readonly DateTimeOffset Start = DateTimeOffset.UnixEpoch.AddYears(56);
    private readonly GameDataCatalog _data = GameDataCatalog.LoadEmbedded();

    private PlayerAggregate Seed(int level)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "双行测试", Start, _data.Fingerprint);
        player.Progression.RealmLevel = level;
        player.SetPresence(PresenceState.Offline, Start);
        return player;
    }

    [Fact]
    public async Task DoubleCultivation_SplitAndRestored_PreservesSharedGrowthAndSingleAge()
    {
        var player = Seed(55);
        var action = new ActionIntent(new ActionId("cultivation.draw-qi"), -1);
        player.Enqueue(action, Start, _data.Actions);
        using var runtime = new EcsGameRuntime(_data, Start);
        var id = runtime.CreatePlayer(player.ExportState());
        runtime.MutateYuanshen(id, unit => unit.Enqueue(action, Start, _data.Actions));
        var seed = runtime.ExportSnapshot(id).State;
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(4.25));
        var first = runtime.ExportSnapshot(id).State;
        Assert.Equal(4.25, Assert.Single(first.World.Yuanshen!.Actions).ProgressSeconds, 6);
        using var restored = new EcsGameRuntime(_data, first.LastSimulatedAt);
        restored.CreatePlayer(RoundTrip(first));
        await restored.RunPlayerOnceAsync(id, Start.AddSeconds(20));
        var result = restored.ExportSnapshot(id).State;
        Assert.Equal(20, result.Progression.AgeSeconds, 6);
        Assert.Equal(40, result.Progression.CultivationSeconds, 6);
        Assert.Equal(4, result.Progression.CompletedActions);
        Assert.Equal(-1, Assert.Single(result.World.Yuanshen!.Actions).RemainingRepeats);
        Assert.Equal(2, Assert.Single(result.Actions).CompletedRepeats);

        // 计算节点从同一起点一次补算，必须同时写出共享成长和第二队列进度。
        var sections = SectionCodec.EncodeAggregateFull(seed, Start).ToDictionary(w => w.SectionKind, Stored);
        var bundle = new PlayerStateBundle(new PlayerIdentity(id, seed.AccountId.Value, seed.DisplayName, Start),
            new PlayerStateHead(id, seed.StateVersion, SectionCodec.CurrentSchemaVersion, Start, seed.GameDataFingerprint,
                SectionCodec.ComputeHeadChecksum(sections.Values), Start), sections, []);
        using var engine = new DeterministicCatchUpEngine(_data);
        var cold = await engine.AdvanceAsync(bundle, [], result.LastSimulatedAt, result.LastSimulatedAt);
        Assert.Equal(4, cold.CompletedActions);
        var world = SectionCodec.Decode<PlayerWorldStateDocument>(Stored(cold.Sections.Single(w => w.SectionKind == "world")));
        Assert.Equal(2, Assert.Single(world.Yuanshen!.Actions).CompletedRepeats);
        var replay = await engine.AdvanceAsync(bundle, [], result.LastSimulatedAt, result.LastSimulatedAt);
        Assert.Equal(cold.Sections.Select(w => w.Checksum), replay.Sections.Select(w => w.Checksum));
    }

    [Fact]
    public async Task ConcurrentCrafting_LastBatchIsConsumedOnlyOnce()
    {
        var player = Seed(67);
        var action = new ActionIntent(new ActionId("craft.refine-iron"), 1);
        player.Enqueue(action, Start, _data.Actions);
        using var runtime = new EcsGameRuntime(_data, Start);
        var iron = new AssetKey(new ItemId("item.dark-iron"));
        var output = new AssetKey(new ItemId("item.refined-iron"));
        var id = runtime.CreatePlayer(player.ExportState(), [new AssetBalance(player.PlayerId, iron, 3, 0)]);
        runtime.MutateYuanshen(id, unit => unit.Enqueue(action, Start, _data.Actions));
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(11));
        var result = runtime.ExportSnapshot(id);
        Assert.Equal(0, result.Assets.GetValueOrDefault(iron));
        Assert.Equal(1, result.Assets.GetValueOrDefault(output));
        Assert.Equal(1, result.State.Progression.CompletedActions);
        Assert.Equal(1, result.State.Actions.Count + result.State.World.Yuanshen!.Actions.Count);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task YuanshenForging_RespectsOwnerEnhancementLockAtAdmissionAndSettlement(bool forgeTogether)
    {
        var player = Seed(67);
        var sword = new AssetKey(new ItemId("equipment.qingfeng-sword"));
        var output = new AssetKey(new ItemId("equipment.pogang-sword"));
        var forge = new ActionIntent(new ActionId("forge.pogang-sword"));
        // 单队列开工就缺一把；双队列各自能开工，但首份结算后剩下的两把中仍有一把锁定。
        if (forgeTogether) player.Enqueue(forge, Start, _data.Actions);
        else player.SetQueuePaused(true);
        var enhance = new ActionIntent(new ActionId(EnhancementRules.ActionId), TargetItemId: sword.ItemId.Value);
        var enhancement = forgeTogether
            ? player.Enqueue(enhance, Start, _data.Actions)
            : player.EnqueuePriority(enhance, Start, _data.Actions);
        using var runtime = new EcsGameRuntime(_data, Start);
        var id = runtime.CreatePlayer(player.ExportState(),
        [
            new AssetBalance(player.PlayerId, sword, forgeTogether ? 4 : 2, 0),
            new AssetBalance(player.PlayerId, new AssetKey(new ItemId("item.refined-copper")), 14, 0),
            new AssetBalance(player.PlayerId, new AssetKey(new ItemId("item.beast-fang")), 2, 0)
        ]);
        runtime.MutateYuanshen(id, unit => unit.EnqueuePriority(forge, Start, _data.Actions));
        // 两条优先队首均已 Running，只有本体的强化锁使元神需要立即复核缺料。
        if (!forgeTogether) Assert.Equal(Start, runtime.NextAdvanceBoundary(id));
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(1));
        var first = Assert.Single(runtime.ExportSnapshot(id).State.World.Yuanshen!.Actions);
        Assert.Equal(forgeTogether ? ActionQueueStatus.Running : ActionQueueStatus.Blocked, first.Status);
        Assert.Equal(forgeTogether ? 1d : 0d, first.ProgressSeconds);
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(20));
        var result = runtime.ExportSnapshot(id);
        Assert.Equal(2, result.Assets.GetValueOrDefault(sword));
        Assert.Equal(forgeTogether ? 1 : 0, result.Assets.GetValueOrDefault(output));
        Assert.Equal(ActionQueueStatus.Blocked, Assert.Single(result.State.World.Yuanshen!.Actions).Status);

        runtime.MutatePlayer(id, owner => owner.RemoveAction(enhancement.Id));
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(40));
        var unlocked = runtime.ExportSnapshot(id);
        Assert.Empty(unlocked.State.World.Yuanshen!.Actions);
        Assert.Equal(forgeTogether ? 2 : 1, unlocked.Assets.GetValueOrDefault(output));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SharedYield_WakesBlockedCraftingAtProductionTimeRegardlessOfRequestSplit(bool yuanshenMines)
    {
        var player = Seed(67);
        player.TravelTo("node.rock-beach", 35, 92);
        var mine = new ActionIntent(new ActionId("explore.mine-dark-iron"));
        var forge = new ActionIntent(new ActionId("craft.refine-iron"));
        var ore = new AssetKey(new ItemId("item.dark-iron"));
        var output = new AssetKey(new ItemId("item.refined-iron"));
        player.Enqueue(yuanshenMines ? forge : mine, Start, _data.Actions);
        using var seed = new EcsGameRuntime(_data, Start);
        var id = seed.CreatePlayer(player.ExportState());
        seed.MutateYuanshen(id, unit => unit.Enqueue(yuanshenMines ? mine : forge, Start, _data.Actions));
        var state = seed.ExportSnapshot(id).State;

        async Task<EcsPlayerSnapshot> Run(int end, bool split)
        {
            using var runtime = new EcsGameRuntime(_data, Start);
            runtime.CreatePlayer(state, [new AssetBalance(player.PlayerId, ore, 2, 0)]);
            if (split)
            {
                await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(6));
                var ready = runtime.ExportSnapshot(id);
                // 请求恰在补料时收尾也应恢复准入，但不能预支进度和材料。
                var head = Assert.Single(yuanshenMines ? ready.State.Actions : ready.State.World.Yuanshen!.Actions);
                Assert.Equal(ActionQueueStatus.Running, head.Status);
                Assert.Equal(0, head.ProgressSeconds);
                Assert.Equal(3, ready.Assets.GetValueOrDefault(ore));
            }
            await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(end));
            return runtime.ExportSnapshot(id);
        }

        // 第 6 秒才凑齐第三块矿，不能把第 5 秒回复边界到产出之间的等待计入制造。
        var partial = await Run(15, false);
        var queue = yuanshenMines ? partial.State.Actions : partial.State.World.Yuanshen!.Actions;
        Assert.Equal(9, Assert.Single(queue).ProgressSeconds, 6);
        var split = await Run(17, true);
        var whole = await Run(17, false);
        Assert.Equal(1, split.Assets.GetValueOrDefault(output));
        Assert.Equal(split.Assets.GetValueOrDefault(output), whole.Assets.GetValueOrDefault(output));
        Assert.Equal(0, whole.Assets.GetValueOrDefault(ore));
        Assert.Equal(split.State.Progression.CompletedActions, whole.State.Progression.CompletedActions);
        Assert.Empty(whole.State.Actions);
        Assert.Empty(whole.State.World.Yuanshen!.Actions);
    }

    [Fact]
    public async Task SharedYield_WakesMatchingRecipeBehindBlockedLoopHead()
    {
        var player = Seed(67);
        player.TravelTo("node.rock-beach", 35, 92);
        player.Enqueue(new ActionIntent(new ActionId("explore.mine-dark-iron")), Start, _data.Actions);
        using var runtime = new EcsGameRuntime(_data, Start);
        var ore = new AssetKey(new ItemId("item.dark-iron"));
        var id = runtime.CreatePlayer(player.ExportState(), [new AssetBalance(player.PlayerId, ore, 2, 0)]);
        runtime.MutateYuanshen(id, unit =>
        {
            unit.SetLoopEnabled(true);
            unit.Enqueue(new ActionIntent(new ActionId("forge.pogang-sword")), Start, _data.Actions);
            unit.Enqueue(new ActionIntent(new ActionId("craft.refine-iron")), Start, _data.Actions);
        });
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(15));
        var queue = runtime.ExportSnapshot(id).State.World.Yuanshen!.Actions;
        Assert.Equal(2, queue.Count);
        Assert.Equal("craft.refine-iron", queue[0].Intent.ActionId.Value);
        Assert.Equal(9, queue[0].ProgressSeconds, 6);
    }

    private static StoredSection Stored(SectionWrite write) => new(write.PlayerId, write.SectionKind,
        write.StateVersion, write.SchemaVersion, write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt);

    private static PlayerAggregateState RoundTrip(PlayerAggregateState state)
    {
        var write = SectionCodec.EncodeAggregateFull(state, state.LastSimulatedAt).Single(s => s.SectionKind == "world");
        var world = SectionCodec.Decode<PlayerWorldStateDocument>(Stored(write));
        return state with { World = world };
    }

    [Fact]
    public async Task ParallelEncounters_AreAttachedToDifferentEntitiesAndResume()
    {
        var player = Seed(67);
        player.TravelTo("node.yunxi-village");
        var hunt = new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1);
        player.Enqueue(hunt, Start, _data.Actions);
        using var runtime = new EcsGameRuntime(_data, Start);
        var id = runtime.CreatePlayer(player.ExportState());
        runtime.MutateYuanshen(id, unit => unit.Enqueue(hunt, Start, _data.Actions));
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(20.5));
        var first = RoundTrip(runtime.ExportSnapshot(id).State);
        Assert.NotNull(Assert.Single(first.World.Yuanshen!.Actions).Expedition);
        Assert.NotNull(Assert.Single(first.Actions).Expedition);
        using var restored = new EcsGameRuntime(_data, first.LastSimulatedAt);
        restored.CreatePlayer(first);
        await restored.RunPlayerOnceAsync(id, Start.AddSeconds(65));
        var state = restored.ExportSnapshot(id).State;
        Assert.True(Assert.Single(state.Actions).CompletedRepeats > 0);
        Assert.True(Assert.Single(state.World.Yuanshen!.Actions).CompletedRepeats > 0);
    }

    [Fact]
    public void Projection_HalvesOnlySixStatsAndDisallowsOrdinaryConsumables()
    {
        var state = Seed(67).ExportState();
        var unit = YuanshenRules.Project(state);
        var before = PlayerAttributeResolver.Resolve(state, _data);
        var after = PlayerAttributeResolver.Resolve(unit, _data);
        Assert.Equal(before.MaxHitpoints / 2, after.MaxHitpoints);
        Assert.Equal(before.MaxManapoints / 2, after.MaxManapoints);
        Assert.Equal(before.PhysicalAttack / 2, after.PhysicalAttack);
        Assert.Equal(before.SpellAttack / 2, after.SpellAttack);
        Assert.Equal(before.Armor / 2, after.Armor);
        Assert.Equal(before.MagicResistance / 2, after.MagicResistance);
        Assert.Equal(before.Accuracy, after.Accuracy);
        Assert.Equal(before.MpRegen, after.MpRegen);
        Assert.Empty(unit.Settings.AutoUseSlots!);
        Assert.Equal(600, FabaoRules.MaxJindanMana(state.Progression with { JindanActivePathId = "test", JindanPathGrades = new Dictionary<string,int> { ["test"] = 9 } }, 100));
    }
}
