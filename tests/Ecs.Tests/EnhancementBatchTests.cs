using DaoHua.Ecs;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

public sealed class EnhancementBatchTests
{
    private static readonly DateTimeOffset Start = DateTimeOffset.UnixEpoch.AddYears(56);
    private static readonly ItemId Sword = new("equipment.qingfeng-sword");
    private static readonly AssetKey Stones = new(new ItemId(EnhancementRules.SpiritStoneItemId));
    // 固定行动实例：前四次均成功；不依赖随机生成的玩家或队列 ID。
    private static readonly Guid Action = new("0000032e-0000-0000-0000-000000000000");
    private readonly GameDataCatalog _data = GameDataCatalog.LoadEmbedded();

    private static ActionIntent Batch(double count, int target, int initial = 0, double attempts = -1, bool protect = false)
        => new(new ActionId(EnhancementRules.ActionId), attempts, TargetItemId: Sword.Value,
            AuxItemId: protect ? Sword.Value : null,
            Parameters: new Dictionary<string, double>
            {
                ["initialLevel"] = initial, ["targetLevel"] = target, ["batchCount"] = count, ["protectLevel"] = 2
            });

    private Guid Create(EcsGameRuntime runtime, params (int Level, int Count)[] swords)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "批量强化", Start, _data.Fingerprint);
        player.SetPresence(PresenceState.Offline, Start);
        player.SetLoopEnabled(true);
        return runtime.CreatePlayer(player, [
            new AssetBalance(player.PlayerId, Stones, 1_000_000, 0),
            ..swords.Select(s => new AssetBalance(player.PlayerId, EnhancementRules.KeyFor(Sword, s.Level), s.Count, 0))
        ]);
    }

    [Fact]
    public async Task TenSwords_ResumeFromSavedBatch_WithoutRestartingAttemptsOrCountingExistingItems()
    {
        using var runtime = new EcsGameRuntime(_data, Start);
        var id = Create(runtime, (0, 11), (7, 1));
        runtime.MutatePlayer(id, p => p.Loadout.TechniqueExperiences[TechniqueCatalog.Enhancement] = 1e12);
        runtime.EnqueueActionIntent(id, Batch(10, 7), new Guid("00000a73-0000-0000-0000-000000000000"));
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(60));
        var saved = runtime.ExportSnapshot(id);
        var row = Assert.Single(saved.State.Actions);
        Assert.InRange(row.EnhancementCompletedItems, 1, 9);
        Assert.Equal(-1, row.RemainingRepeats);
        Assert.Equal(row.EnhancementCompletedItems + 1, saved.Assets[new AssetKey(Sword, "+7")]);
        Assert.False(Assert.Single(saved.State.Progression.StagedEnhancements!).IsCompleted);

        var end = Start.AddHours(8);
        await runtime.RunPlayerOnceAsync(id, end);
        var final = runtime.ExportSnapshot(id);
        Assert.Empty(final.State.Actions);
        Assert.Equal(11, final.Assets[new AssetKey(Sword, "+7")]);
        Assert.Equal(1, final.Assets[new AssetKey(Sword)]);
        Assert.True(Assert.Single(final.State.Progression.StagedEnhancements!).IsCompleted);

        // 从第一件完成后的八分段存档交给冷补算，与不中断执行核对成品和实际消耗。
        var state = saved.State;
        var at = state.LastSimulatedAt;
        var sections = SectionCodec.EncodeAggregateFull(state, at).ToDictionary(w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt));
        var bundle = new PlayerStateBundle(new PlayerIdentity(id, state.AccountId.Value, state.DisplayName, Start),
            new PlayerStateHead(id, state.StateVersion, SectionCodec.CurrentSchemaVersion, at, state.GameDataFingerprint,
                SectionCodec.ComputeHeadChecksum(sections.Values), at), sections, []);
        using var engine = new DeterministicCatchUpEngine(_data);
        var balances = saved.Assets.Select(p => new AssetBalance(state.PlayerId, p.Key, p.Value, 0)).ToArray();
        var cold = await engine.AdvanceAsync(bundle, balances, end, end);
        foreach (var key in new[] { Stones, new AssetKey(Sword), new AssetKey(Sword, "+7") })
            Assert.Equal(final.Assets[key], saved.Assets.GetValueOrDefault(key)
                + cold.AssetDeltas.Where(d => d.Asset == key).Sum(d => d.QuantityDelta));
    }

    [Theory]
    [InlineData(2, 0, "目标装备")]
    [InlineData(3, 1, "保护材料")]
    public async Task BaseSwordsSpentOnProtection_StopTheBatchWithoutBorrowingAnotherLevel(
        int baseCount, int remainingPlusTwo, string reason)
    {
        using var runtime = new EcsGameRuntime(_data, Start);
        var id = Create(runtime, (0, baseCount), (1, 1));
        runtime.EnqueueActionIntent(id, Batch(2, 3, protect: true), Action);
        await runtime.RunPlayerOnceAsync(id, Start.AddMinutes(5));
        var result = runtime.ExportSnapshot(id);
        Assert.Empty(result.State.Actions);
        Assert.Equal(1, result.Assets[new AssetKey(Sword, "+3")]);
        Assert.Equal(0, result.Assets.GetValueOrDefault(new AssetKey(Sword)));
        Assert.Equal(1, result.Assets[new AssetKey(Sword, "+1")]);
        Assert.Equal(remainingPlusTwo, result.Assets.GetValueOrDefault(new AssetKey(Sword, "+2")));
        var stopped = Assert.Single(runtime.DrainSimulationEvents(id), e => e.Code == "action.blocked");
        Assert.Contains(reason, stopped.Message);
        Assert.Contains("1/2", stopped.Message);
    }

    [Fact]
    public async Task SpiritStonesSpentDuringNextItem_StopOnlyTheBatchAndReleaseTheQueue()
    {
        using var runtime = new EcsGameRuntime(_data, Start);
        var id = Create(runtime, (0, 3));
        runtime.EnqueueActionIntent(id, Batch(3, 1), Action);
        var next = new ActionId("cultivation.draw-qi");
        runtime.EnqueueAction(id, next, -1);
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(7));
        var started = runtime.ExportSnapshot(id);
        Assert.Equal(1, started.State.Actions[0].EnhancementCompletedItems);
        Assert.True(started.State.Actions[0].ProgressSeconds > 0);

        // 第二件已开轮，模拟其他消费扣完灵石。不得继续强化或在循环队列中等待补货。
        runtime.SyncAssetBalances(id, started.Assets.Where(p => p.Key != Stones)
            .Select(p => new AssetBalance(started.State.PlayerId, p.Key, p.Value, 0)).ToArray());
        await runtime.RunPlayerOnceAsync(id, Start.AddMinutes(1));
        var result = runtime.ExportSnapshot(id);
        var queued = Assert.Single(result.State.Actions);
        Assert.Equal(next, queued.Intent.ActionId);
        Assert.True(queued.CompletedRepeats > 0);
        Assert.Equal(1, result.Assets[new AssetKey(Sword, "+1")]);
        Assert.Equal(2, result.Assets[new AssetKey(Sword)]);
        var stopped = Assert.Single(runtime.DrainSimulationEvents(id), e => e.Code == "action.blocked");
        Assert.Contains("灵石不足", stopped.Message);
        Assert.Contains("1/3", stopped.Message);
    }

    [Fact]
    public async Task FiniteAttempts_AreSharedAcrossItems_EvenWithQueueLoop()
    {
        using var runtime = new EcsGameRuntime(_data, Start);
        var id = Create(runtime, (0, 1), (3, 3));
        runtime.EnqueueActionIntent(id, Batch(3, 4, initial: 3, attempts: 2), Action);
        await runtime.RunPlayerOnceAsync(id, Start.AddMinutes(1));
        var result = runtime.ExportSnapshot(id);
        Assert.Empty(result.State.Actions);
        Assert.Equal(2, result.Assets[new AssetKey(Sword, "+4")]);
        Assert.Equal(1, result.Assets[new AssetKey(Sword, "+3")]);
        Assert.Equal(1_000_000 - 80, result.Assets[Stones]);
    }
}
