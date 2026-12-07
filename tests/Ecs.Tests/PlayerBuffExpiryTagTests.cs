using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class PlayerBuffExpiryTagTests
{
    private static readonly DateTimeOffset From = new(2026, 11, 29, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task DisabledRealConsumerRollsBackWindowAndRetryExpiresBuff()
    {
        using var runtime = new EcsGameRuntime(GameDataCatalog.LoadEmbedded(), From);
        var expiring = new ActiveBuff("buff.expiry-test", From.AddSeconds(2).ToUnixTimeSeconds());
        var surviving = new ActiveBuff("buff.expiry-survivor-test", From.AddSeconds(10).ToUnixTimeSeconds());
        var id = CreatePlayerNearOfflineCap(runtime, expiring, surviving);
        var before = StateJson(runtime.ExportSnapshot(id).State);
        var marks = runtime.GetDirtyMarks(id).OrderBy(pair => pair.Key).ToArray();
        var target = From.AddSeconds(4);
        var consumer = Assert.Single(runtime.GetWorld(id).GetAllSystem.OfType<PlayerBuffExpirySystem>());
        var fiber = runtime.GetFiber(id);
        await fiber.PostAsync(_ => { consumer.Enabled = false; });

        // 窗口先推进到离线封顶点，再裁决尾段到期；缺少回执不得保留前段推进或提交尾段时钟。
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.RunPlayerOnceAsync(id, target).AsTask());
        Assert.Equal("玩家 Buff 到期 Tag 未被消费。", error.Message);
        var restored = runtime.ExportSnapshot(id).State;
        Assert.Equal(From, restored.LastSimulatedAt);
        Assert.Equal(before, StateJson(restored));
        Assert.Equal(marks, runtime.GetDirtyMarks(id).OrderBy(pair => pair.Key));
        Assert.Empty(runtime.GetDirtySections(id));
        Assert.Null(runtime.DrainSimulationResult(id));
        Assert.Empty(runtime.DrainSimulationEvents(id));

        await fiber.PostAsync(_ => { consumer.Enabled = true; });
        await runtime.RunPlayerOnceAsync(id, target);
        var advanced = runtime.ExportSnapshot(id).State;
        Assert.Equal(target, advanced.LastSimulatedAt);
        Assert.Equal(surviving, Assert.Single(advanced.Buffs));
        Assert.Contains(PlayerSectionKind.Buffs, runtime.GetDirtySections(id));
    }

    [Fact]
    public async Task CompletedWithoutExpiringBuffsDoesNotDirtyBuffSection()
    {
        using var runtime = new EcsGameRuntime(GameDataCatalog.LoadEmbedded(), From);
        var surviving = new ActiveBuff("buff.expiry-survivor-test", From.AddSeconds(10).ToUnixTimeSeconds());
        var id = CreatePlayerNearOfflineCap(runtime, surviving);
        var target = From.AddSeconds(4);

        // 离线封顶尾段仍派发到期裁决，即使本次没有 Buff 要删除。
        await runtime.RunPlayerOnceAsync(id, target);
        var advanced = runtime.ExportSnapshot(id).State;
        Assert.Equal(target, advanced.LastSimulatedAt);
        Assert.Equal(surviving, Assert.Single(advanced.Buffs));
        Assert.DoesNotContain(PlayerSectionKind.Buffs, runtime.GetDirtySections(id));
    }

    private static Guid CreatePlayerNearOfflineCap(EcsGameRuntime runtime, params ActiveBuff[] buffs)
    {
        var offlineSince = From.AddSeconds(1) - PlayerLifecycleRules.OfflineIdleLimit;
        var state = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "到期回执测试", offlineSince, runtime.GameData.Fingerprint)
            .ExportState() with
        {
            LastSimulatedAt = From,
            Presence = PresenceState.Offline,
            OfflineSinceAt = offlineSince,
            Buffs = buffs
        };
        var id = runtime.CreatePlayer(state);
        runtime.AcknowledgeDirtySections(id, runtime.GetDirtySections(id));
        return id;
    }

    private static string StateJson(PlayerAggregateState state) => JsonSerializer.Serialize(state, PersistenceJson.Options);
}
