using Domain.Persistence;
using DaoHua.Ecs;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Microsoft.Extensions.Logging.Abstractions;
using Protocol;
using Server;
using Server.Clean;
using Server.Clean.AccountAbuse;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 同设备单活限制下的「强制彻底离线」回归测试：
/// 验证无论原状态是在线还是离线挂机（含月卡 72h 场景），被强制彻底离线后均立即停止后续离线挂机推进、
/// 保留原有行动队列配置，且协议层 HelloResponse 往返完整携带被下线账号列表。
/// </summary>
[Collection("ECS telemetry")]
public sealed class ForceCompletelyOfflineTests
{
    private static readonly DateTimeOffset BaseTime = new(2026, 12, 8, 8, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ForceCompletelyOffline_StopsOfflineIdleGains_AndPreservesQueue(bool withMonthlyCard)
    {
        var gameData = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(gameData, BaseTime);
        var playerId = Guid.NewGuid();
        var aggregate = PlayerAggregate.Create(
            new PlayerId(playerId),
            new AccountId(Guid.NewGuid()),
            "青云子",
            BaseTime,
            gameData.Fingerprint);
        if (withMonthlyCard)
            aggregate.SetMonthlyCardExpiresAt(BaseTime.AddDays(30));

        // 排入一条持续修炼行动，模拟正在挂机的角色。
        var cultivation = gameData.Actions.All.First(action => action.Kind == ActionKind.Cultivation);
        aggregate.Enqueue(new ActionIntent(cultivation.Id, -1), BaseTime, gameData.Actions);

        runtime.CreatePlayer(aggregate.ExportState(), []);
        // 先在线推进 30 秒，确认正常挂机有收益。
        await runtime.RunPlayerOnceAsync(playerId, BaseTime.AddSeconds(30));
        var beforeOffline = runtime.ExportSnapshot(playerId).State;
        var expBefore = beforeOffline.Progression.Experience;
        Assert.True(expBefore > 0);
        Assert.Single(beforeOffline.Actions);

        // 触发同设备切号强制彻底离线。
        var switchTime = BaseTime.AddSeconds(30);
        runtime.ForceCompletelyOffline(playerId, switchTime);
        var forcedState = runtime.ExportSnapshot(playerId).State;
        Assert.Equal(PresenceState.Offline, forcedState.Presence);
        Assert.Equal(PlayerLifecycleRules.ComputeForcedCompletelyOfflineAnchor(switchTime), forcedState.OfflineSinceAt);

        // 模拟 6 小时后玩家重新登录：必须产生 0 收益，不发假 48h 上限事件，队列保留，时钟推进到重登时刻。
        var reloginTime = switchTime.AddHours(6);
        await runtime.RunPlayerOnceAsync(playerId, reloginTime);
        var afterRelogin = runtime.ExportSnapshot(playerId).State;
        var events = runtime.DrainSimulationEvents(playerId);

        Assert.Equal(reloginTime, afterRelogin.LastSimulatedAt);
        Assert.Equal(expBefore, afterRelogin.Progression.Experience);
        Assert.Single(afterRelogin.Actions);
        Assert.DoesNotContain(events, e => e.Code == "offline.capped");
    }

    [Fact]
    public void PlayerAggregate_ForceCompletelyOffline_OverridesExistingOfflineIdleAnchor()
    {
        var gameData = GameDataCatalog.LoadEmbedded();
        var aggregate = PlayerAggregate.Create(
            new PlayerId(Guid.NewGuid()),
            new AccountId(Guid.NewGuid()),
            "玄微子",
            BaseTime,
            gameData.Fingerprint);

        // 先普通断线进入离线挂机态（锚点为 BaseTime + 10m）。
        aggregate.SetPresence(PresenceState.Offline, BaseTime.AddMinutes(10));
        Assert.Equal(BaseTime.AddMinutes(10), aggregate.OfflineSinceAt);

        // 1 小时后在同设备登录其他账号，强制将该离线挂机账号转为彻底离线。
        var forceAt = BaseTime.AddHours(1);
        aggregate.ForceCompletelyOffline(forceAt);

        Assert.Equal(PresenceState.Offline, aggregate.Presence);
        Assert.Equal(PlayerLifecycleRules.ComputeForcedCompletelyOfflineAnchor(forceAt), aggregate.OfflineSinceAt);
    }

    [Fact]
    public void HelloResponse_WithEvictedAccounts_RoundTripsAndMergesDistinct()
    {
        var p1 = Guid.NewGuid();
        var p2 = Guid.NewGuid();
        var a1 = new EvictedDeviceAccountDto(p1, "user_alpha", "清风");
        var a2 = new EvictedDeviceAccountDto(p2, "user_beta", "明月");

        var merged = DeviceSingleActiveCoordinator.MergeEvicted([a1], [a1, a2]);
        Assert.NotNull(merged);
        Assert.Equal(2, merged!.Count);

        var response = new HelloResponse(
            "1.0.0",
            ProtocolConstants.CurrentVersion,
            "fp-test",
            1,
            new AntiMultiOpenConfigDto(true),
            new PresenceStatsDto(1, 0),
            merged);
        var encoded = WireEnvelopeCodec.EncodeJson(WireMessageType.HelloAck, Guid.NewGuid(), 1, response);
        Assert.True(WireEnvelopeCodec.TryDecode(encoded, out var envelope));
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<HelloResponse>(envelope, out var decoded));
        Assert.NotNull(decoded?.EvictedAccounts);
        Assert.Equal(2, decoded!.EvictedAccounts!.Count);
        Assert.Contains(decoded.EvictedAccounts, item => item.PlayerId == p1 && item.Account == "user_alpha" && item.DisplayName == "清风");
        Assert.Contains(decoded.EvictedAccounts, item => item.PlayerId == p2 && item.Account == "user_beta" && item.DisplayName == "明月");
    }

    [Fact]
    public void ResolveEffectiveLimit_RespectsGlobalAndWhitelistOverrides()
    {
        var policy = AccountRiskPolicy.Default with
        {
            MaxActiveAccountsPerDevice = 1,
            DeviceQuotaOverrides =
            [
                new DeviceQuotaOverride("waxl1992", 10, "星金丹特例"),
                new DeviceQuotaOverride("device:a4bb518f9d71", 6, "设备前缀特例"),
            ]
        };
        policy.Validate();

        // 普通设备/账号回落全局上限 1
        Assert.Equal(1, DeviceSingleActiveCoordinator.ResolveEffectiveLimit(
            policy, "normal_user", ["1111222233334444"], ["normal_user"]));

        // 命中当前登录账号名白名单 → 10
        Assert.Equal(10, DeviceSingleActiveCoordinator.ResolveEffectiveLimit(
            policy, "waxl1992", ["9999888877776666"], ["waxl1992"]));

        // 同设备下登录其关联小号（associatedAccountNames 包含 waxl1992）→ 同样享受 10
        Assert.Equal(10, DeviceSingleActiveCoordinator.ResolveEffectiveLimit(
            policy, "zxlei1", ["9999888877776666"], ["waxl1992", "zxlei1"]));

        // 仅命中 device: 哈希前缀 → 6
        Assert.Equal(6, DeviceSingleActiveCoordinator.ResolveEffectiveLimit(
            policy, "other_user", ["a4bb518f9d7134710000"], ["other_user"]));
    }

    [Fact]
    public void DeviceQuotaOverrides_NormalizesDeviceIdAndPersonPrefixes_AndRejectsInvalidOrDuplicateTargets()
    {
        Assert.Equal("device:a4bb518f9d71", AccountRiskPolicy.NormalizeOverrideTarget("  device_id:A4BB518F9D71\0\n "));
        Assert.Equal("device:c0ffee123456", AccountRiskPolicy.NormalizeOverrideTarget("person:C0FFEE123456"));

        var compatPolicy = AccountRiskPolicy.Default with
        {
            MaxActiveAccountsPerDevice = 1,
            DeviceQuotaOverrides =
            [
                new DeviceQuotaOverride("device_id:A4BB518F", 4),
                new DeviceQuotaOverride("person:c0ffee12", 8),
            ]
        };
        compatPolicy.Validate();
        Assert.Equal(4, DeviceSingleActiveCoordinator.ResolveEffectiveLimit(
            compatPolicy, "guest_a", ["a4bb518f00112233"], ["guest_a"]));
        Assert.Equal(8, DeviceSingleActiveCoordinator.ResolveEffectiveLimit(
            compatPolicy, "guest_b", ["c0ffee1299887766"], ["guest_b"]));

        Assert.Throws<InvalidOperationException>(() => (AccountRiskPolicy.Default with
        {
            DeviceQuotaOverrides = [new DeviceQuotaOverride("ip:a4bb518f9d71", 4)]
        }).Validate());
        Assert.Throws<InvalidOperationException>(() => (AccountRiskPolicy.Default with
        {
            DeviceQuotaOverrides = [new DeviceQuotaOverride("device_config:a4bb518f9d71", 4)]
        }).Validate());
        Assert.Throws<InvalidOperationException>(() => (AccountRiskPolicy.Default with
        {
            DeviceQuotaOverrides = [new DeviceQuotaOverride("device:xyz12345", 4)]
        }).Validate());
        Assert.Throws<InvalidOperationException>(() => (AccountRiskPolicy.Default with
        {
            DeviceQuotaOverrides = [new DeviceQuotaOverride("waxl\0bad", 4)]
        }).Validate());
        Assert.Throws<InvalidOperationException>(() => (AccountRiskPolicy.Default with
        {
            DeviceQuotaOverrides =
            [
                new DeviceQuotaOverride("waxl1992", 4),
                new DeviceQuotaOverride("Account:WAXL1992", 6),
            ]
        }).Validate());
    }

    /// <summary>验证适配器 ForceCompletelyOfflineAsync 走 SaveSectionsAsync 同步直写彻底离线投影并立即卸载内存实体。</summary>
    [Fact]
    public async Task Adapter_ForceCompletelyOfflineAsync_CallsSaveSectionsSynchronously_AndUnloads()
    {
        var gameData = GameDataCatalog.LoadEmbedded();
        var playerId = Guid.NewGuid();
        var aggregate = PlayerAggregate.Create(
            new PlayerId(playerId),
            new AccountId(Guid.NewGuid()),
            "落盘道友",
            BaseTime,
            gameData.Fingerprint);
        aggregate.SkipTutorial();
        var initialState = aggregate.ExportState();
        var sections = new SyncRecordingSectionRepo(initialState);
        var assets = new EmptyAssetRepo();
        var economy = new NoopEconomyStore();
        var clock = new FixedClock(BaseTime.AddSeconds(20));
        using var ecs = new EcsGameRuntime(gameData, BaseTime);
        await using var adapter = new EcsPlayerRuntimeAdapter(
            ecs, sections, assets, economy, gameData, NullLogger<EcsPlayerRuntimeAdapter>.Instance, clock);

        await adapter.AttachConnectionAsync(playerId);
        Assert.NotNull(adapter.TryGetLoaded(playerId));
        Assert.Equal(PresenceState.Online, adapter.TryGetLoaded(playerId)!.State.Presence);

        var forceAt = BaseTime.AddSeconds(45);
        await adapter.ForceCompletelyOfflineAsync(playerId, forceAt);

        Assert.Null(adapter.TryGetLoaded(playerId));
        Assert.True(sections.SaveSectionsCount >= 1);
        var savedState = SectionCodec.DecodeAggregate((await sections.LoadAsync(playerId))!);
        Assert.Equal(PresenceState.Offline, savedState.Presence);
        Assert.Equal(PlayerLifecycleRules.ComputeForcedCompletelyOfflineAnchor(forceAt), savedState.OfflineSinceAt);
    }

    private sealed class FixedClock(DateTimeOffset utcNow) : IPlayerSimulationClock
    {
        public DateTimeOffset UtcNow { get; private set; } = utcNow;
        public bool IsDeterministic => true;
        public void AdvanceTo(DateTimeOffset target) => UtcNow = target;
    }

    private sealed class SyncRecordingSectionRepo : IPlayerStateRepository
    {
        private PlayerStateBundle _bundle;
        public int SaveSectionsCount { get; private set; }

        public SyncRecordingSectionRepo(PlayerAggregateState state)
        {
            var writes = SectionCodec.EncodeAggregateFull(state, state.LastSimulatedAt);
            var map = writes.ToDictionary(
                w => w.SectionKind,
                w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec, w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
                StringComparer.Ordinal);
            _bundle = new PlayerStateBundle(
                new PlayerIdentity(state.PlayerId.Value, state.AccountId.Value, state.DisplayName, state.CreatedAt),
                new PlayerStateHead(state.PlayerId.Value, state.StateVersion, SectionCodec.CurrentSchemaVersion,
                    state.LastSimulatedAt, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(map.Values), state.LastSimulatedAt),
                map,
                []);
        }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid playerId, CancellationToken cancellationToken = default)
            => ValueTask.FromResult<PlayerStateBundle?>(_bundle);

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default)
        {
            Apply(sections);
            return ValueTask.CompletedTask;
        }

        public ValueTask SaveSectionsAsync(
            IReadOnlyCollection<SectionWrite> sections,
            IReadOnlyCollection<CommandReceipt> receipts,
            CancellationToken cancellationToken = default)
        {
            SaveSectionsCount++;
            Apply(sections);
            return ValueTask.CompletedTask;
        }

        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default)
            => ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));

        private void Apply(IReadOnlyCollection<SectionWrite> writes)
        {
            if (writes.Count == 0) return;
            var first = writes.First();
            var map = _bundle.Sections.ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal);
            foreach (var w in writes)
                map[w.SectionKind] = new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec, w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt);
            _bundle = _bundle with
            {
                Head = new PlayerStateHead(first.PlayerId, writes.Max(s => s.StateVersion), first.SchemaVersion,
                    writes.Max(s => s.LastSimulatedAt ?? first.UpdatedAt), first.GameDataFingerprint,
                    SectionCodec.ComputeHeadChecksum(map.Values), first.UpdatedAt),
                Sections = map,
            };
        }
    }

    private sealed class EmptyAssetRepo : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default)
            => ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>([]);
    }

    private sealed class NoopEconomyStore : IEconomyTransactionStore
    {
        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
            => ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, BaseTime, request.ResultPayload));
        public ValueTask<EconomyTransactionResult?> FindCommittedAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
            => ValueTask.FromResult<EconomyTransactionResult?>(null);
    }
}
