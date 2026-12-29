using DaoHua.Ecs;
using Domain.Common;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class EcsShardOwnershipTests
{
    private static readonly DateTimeOffset SeedTime = new(2026, 12, 27, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void OnlineRuntimeCannotDisableExceptionPropagationForAConcurrentColdWorld()
    {
        const string key = "DAOHUA_ECS_CLOSE_SYS_TRY";
        var previous = Environment.GetEnvironmentVariable(key);
        var initial = YuoWorld.CloseSystemTry;
        try
        {
            YuoWorld.CloseSystemTry = false;
            using (var cold = new DeterministicCatchUpEngine(DuelTagFixture.Catalog))
            {
                Environment.SetEnvironmentVariable(key, "0");
                using (var live = new EcsGameRuntime(DuelTagFixture.Catalog, SeedTime, shardCount: 2))
                    Assert.True(YuoWorld.CloseSystemTry);
                Assert.True(YuoWorld.CloseSystemTry);
            }
            Assert.False(YuoWorld.CloseSystemTry);
        }
        finally
        {
            Environment.SetEnvironmentVariable(key, previous);
            YuoWorld.CloseSystemTry = initial;
        }
    }

    [Fact]
    public async Task RejectedCheckpointCannotLeaveAnUnfinishedActionOnThePlayer()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, SeedTime);
        var id = runtime.CreatePlayer(PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "装配回滚", SeedTime, catalog.Fingerprint));
        var original = runtime.CaptureDirtyCheckpoint(id);
        runtime.RestoreDirtyCheckpoint(id, new PlayerDirtyCheckpoint(
            [PlayerSectionKind.World, PlayerSectionKind.Progression],
            new Dictionary<PlayerSectionKind, long>
            {
                [PlayerSectionKind.World] = long.MaxValue,
                [PlayerSectionKind.Progression] = 1
            }));

        var target = SeedTime.AddSeconds(1);
        await Assert.ThrowsAsync<OverflowException>(() => runtime.RunPlayerOnceAsync(id, target).AsTask());
        Assert.Equal(SeedTime, runtime.ExportSnapshot(id).State.LastSimulatedAt);
        runtime.RestoreDirtyCheckpoint(id, original);
        await runtime.RunPlayerOnceAsync(id, target);
        Assert.Equal(target, runtime.ExportSnapshot(id).State.LastSimulatedAt);
    }

    [Fact]
    public async Task SnapshotWaitsForTheFrameAndCancelledWriterDoesNotConsumeItsTurn()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, SeedTime);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "分片排队", SeedTime, catalog.Fingerprint);
        var id = runtime.CreatePlayer(player);
        var peer = runtime.CreatePlayer(PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "同片玩家", SeedTime, catalog.Fingerprint));
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var requested = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fiber = runtime.GetFiber(id);
        await fiber.PostAsync(async (_, _) =>
        {
            entered.SetResult();
            await resume.Task;
        });
        var at = SeedTime.AddSeconds(1);
        var advance = runtime.RunPlayerOnceAsync(id, at).AsTask();
        Task<EcsPlayerSnapshot> snapshot;
        Task otherWriter;
        try
        {
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            // 帧内的邮箱回调尚未交还所有权。排队的写者取消后，同步读者也不能穿过帧边界。
            using var cancellation = new CancellationTokenSource();
            var cancelled = runtime.RunPlayerOnceAsync(id, at.AddMinutes(5), cancellation.Token).AsTask();
            otherWriter = runtime.RunPlayerOnceAsync(peer, at).AsTask();
            snapshot = Task.Run(() =>
            {
                requested.SetResult();
                return runtime.ExportSnapshot(id);
            });
            await requested.Task.WaitAsync(TimeSpan.FromSeconds(10));
            cancellation.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cancelled);
            Assert.False(snapshot.IsCompleted);
            Assert.False(otherWriter.IsCompleted);
        }
        finally { resume.TrySetResult(); }
        await Task.WhenAll(advance, otherWriter, snapshot).WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal(at, runtime.ExportSnapshot(peer).State.LastSimulatedAt);
        Assert.Equal(at, (await snapshot).State.LastSimulatedAt);
        Assert.Equal(0, fiber.PendingMessageCount);
        await runtime.RunPlayerOnceAsync(id, at.AddSeconds(1));
        Assert.Equal(at.AddSeconds(1), runtime.ExportSnapshot(id).State.LastSimulatedAt);
    }

    [Fact]
    public Task AFrameCannotWaitOnItsOwnFiber()
        => Task.Run(CheckFrameReentryAsync).WaitAsync(TimeSpan.FromSeconds(10));

    private static async Task CheckFrameReentryAsync()
    {
        using var shard = new EcsWorldShard(DuelTagFixture.Catalog, SeedTime, setWorldAsDefault: false);
        Task? nested = null;
        Exception? readFailure = null;
        await shard.Fiber.PostAsync(_ =>
        {
            readFailure = Record.Exception(() => shard.ExportSnapshots());
            nested = shard.RunOnceAsync(SeedTime.AddSeconds(2)).AsTask();
        });
        await shard.RunOnceAsync(SeedTime.AddSeconds(1));
        Assert.IsType<InvalidOperationException>(readFailure);
        Assert.NotNull(nested);
        var failure = await Assert.ThrowsAsync<InvalidOperationException>(() => nested);
        Assert.Contains("Fiber", failure.Message);
        Assert.Equal(0, shard.Fiber.PendingMessageCount);
    }

    [Fact]
    public Task SynchronousCommandCannotWaitForOrDisposeItsOwnShard()
        => Task.Run(async () =>
        {
            var catalog = DuelTagFixture.Catalog;
            using var runtime = new EcsGameRuntime(catalog, SeedTime, shardCount: 2);
            var id = runtime.CreatePlayer(PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "命令重入", SeedTime, catalog.Fingerprint));
            var at = SeedTime.AddSeconds(1);
            Task? nested = null;
            runtime.MutatePlayer(id, _ =>
            {
                Assert.Throws<InvalidOperationException>(() => runtime.ExportSnapshot(id));
                nested = runtime.RunPlayerOnceAsync(id, at.AddMinutes(5)).AsTask();
                Assert.True(nested.IsFaulted);
                Assert.Throws<InvalidOperationException>(runtime.Dispose);
            });

            Assert.NotNull(nested);
            await Assert.ThrowsAsync<InvalidOperationException>(() => nested);
            await runtime.RunOnceAsync(at);
            Assert.Equal(at, runtime.ExportSnapshot(id).State.LastSimulatedAt);
        }).WaitAsync(TimeSpan.FromSeconds(10));

    [Fact]
    public async Task CommitFailureRollsBackEveryPlayerAndPropagatesTheOriginalError()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, SeedTime);
        var first = runtime.CreatePlayer(PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "提交回滚", SeedTime, catalog.Fingerprint));
        var faulted = runtime.CreatePlayer(PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "提交异常", SeedTime, catalog.Fingerprint));
        runtime.EnqueueAction(first, new("cultivation.draw-qi"), -1);
        runtime.EnqueueAction(faulted, new("cultivation.draw-qi"), -1);
        var version = runtime.ExportSnapshot(faulted).State.StateVersion;
        runtime.MutatePlayer(faulted, player => player.StateVersion = long.MaxValue);
        var target = SeedTime.AddSeconds(10);
        await Assert.ThrowsAsync<OverflowException>(() => runtime.RunOnceAsync(target).AsTask());
        foreach (var id in new[] { first, faulted })
        {
            Assert.Equal(SeedTime, runtime.ExportSnapshot(id).State.LastSimulatedAt);
            Assert.Null(runtime.DrainSimulationResult(id));
            Assert.Empty(runtime.DrainSimulationEvents(id));
        }
        runtime.MutatePlayer(faulted, player => player.StateVersion = version);
        await runtime.RunOnceAsync(target);
        Assert.Equal(target, runtime.DrainSimulationResult(first)!.To);
        Assert.Equal(target, runtime.DrainSimulationResult(faulted)!.To);
        Assert.Equal(0, runtime.Fiber.PendingMessageCount);
    }

    [Fact]
    public async Task FullMailboxBatchCannotDelayCommitUntilAfterDetach()
    {
        var catalog = DuelTagFixture.Catalog;
        using var runtime = new EcsGameRuntime(catalog, SeedTime);
        var player = runtime.CreatePlayer(PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "批量结算", SeedTime, catalog.Fingerprint));
        var fiber = runtime.GetFiber(player);
        var count = 0;
        for (var i = 0; i < fiber.Options.MaxMailboxMessagesPerTick; i++)
            await fiber.PostAsync(_ => count++);
        // 零时长请求没有准备帧，第一条分片消息就是提交。
        await runtime.RunOnceAsync(SeedTime);
        Assert.Equal(fiber.Options.MaxMailboxMessagesPerTick, count);
        Assert.NotNull(runtime.DrainSimulationResult(player));
        Assert.Equal(0, fiber.PendingMessageCount);
    }

    [Fact]
    public async Task LocalMailboxPreservesOrderAcrossBatchesAndRethrowsTheOriginalFailure()
    {
        using var shard = new EcsWorldShard(DuelTagFixture.Catalog, SeedTime, setWorldAsDefault: false);
        var fiber = shard.Fiber;
        var count = 0;
        var limit = fiber.Options.MaxMailboxMessagesPerTick;
        for (var i = 0; i < limit; i++) await fiber.PostAsync(_ => count++);

        var expected = new InvalidOperationException("本条请求失败");
        var actual = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            shard.RunParticipationOwnedAsync<int>(world =>
            {
                Assert.Same(fiber, YuoFiber.Current);
                Assert.Same(shard.World, world);
                Assert.Equal(limit, count);
                throw expected;
            }, CancellationToken.None).AsTask());

        Assert.Same(expected, actual);
        Assert.Equal(0, fiber.PendingMessageCount);
        Assert.Equal(limit + 1, await shard.RunParticipationOwnedAsync(_ => ++count, CancellationToken.None));
        Assert.Null(YuoFiber.Current);
    }
}
