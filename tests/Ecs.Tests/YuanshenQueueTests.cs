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
