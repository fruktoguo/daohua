using System.Collections.Concurrent;
using System.Reflection;
using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Social;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server.Clean;
using Server.Clean.Social;
using Xunit;
using StoredHead = Domain.Persistence.PlayerStateHead;

namespace Server.Tests;

/// <summary>
/// 第 43 轮服务端纯内存回归单测（<c>GA-FIX-20261213-33</c>、<c>GA-FIX-20261213-39</c>、<c>GA-FIX-20261213-40</c>）：
/// 1. <c>progression.heaven_gate</c> 在已入天门但尚未执行 <c>reroll</c>（<c>HeavenGateRolled == HeavenGateConfirmed</c>）时拒绝 <c>accept</c> 与 <c>discard</c>（<c>NO_PENDING_REROLL</c>）；
/// 2. 斗地主终局一手（<see cref="DouDiZhuGamePhase.Finished"/>）遭遇调用方请求 <see cref="CancellationToken"/> 取消时，仍以 <see cref="CancellationToken.None"/> 完成三方 <c>FlushAsync</c>、<c>TryCommitDouDiZhuGameAsync</c>、三方 <c>ReloadWalletAndNotifyAsync</c> 与对局同伴 <c>StateChanged</c> 推送，并在提交异常时尽力热刷三方钱包；
/// 3. <c>loadout.preset.save</c> 提交互斥特质或未持有装备时返回 <c>LOADOUT_PRESET_INVALID_ITEMS</c> 且在 <c>Data</c> 中附带 <c>loadoutPresetRejected</c> 明细。
/// </summary>
public sealed class Round43ServerFixesTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 12, 13, 4, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261213-33</c>：入天门生效后尚未发起逆天改命时，直接发送 <c>accept</c> 或 <c>discard</c> 必须被 <c>NO_PENDING_REROLL</c> 拦截；
    /// 真实执行一次 <c>reroll</c> 产生新候选灵根后 <c>discard</c> 方可放行，且放弃后再次提交 <c>accept</c> 仍被拦截。
    /// </summary>
    [Fact]
    public async Task HeavenGate_AcceptOrDiscardWithoutPendingReroll_ReturnsNoPendingReroll()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var playerId = Guid.NewGuid();
        var baseGateCap = catalog.RealmProgression!.UpgradeExpCapFor(HeavenGateRules.HeavenGateRealmLevel);

        await using var runtime = CreateAdapter(catalog, playerId, aggregate =>
        {
            aggregate.SkipTutorial();
            aggregate.Progression.RealmLevel = HeavenGateRules.HeavenGateRealmLevel;
            aggregate.Progression.Experience = baseGateCap * 20d;
            aggregate.Progression.Foundation = baseGateCap * 20d;
        });
        await runtime.LoadAsync(playerId);

        var rolledResult = await ExecuteCommandAsync(runtime, playerId, "progression.heaven_gate", new { action = "roll" });
        Assert.True(rolledResult.Success, $"{rolledResult.Code}: {rolledResult.Message}");
        var rolled = rolledResult.Snapshot.State.Progression.HeavenGateRolled!.Value;

        var candidate = BuildValidEnterAllocation(rolled);
        var enterResult = await ExecuteCommandAsync(runtime, playerId, "progression.heaven_gate", new
        {
            action = "enter",
            metal = candidate.Metal,
            wood = candidate.Wood,
            water = candidate.Water,
            fire = candidate.Fire,
            earth = candidate.Earth
        });
        Assert.True(enterResult.Success, $"{enterResult.Code}: {enterResult.Message}");
        Assert.True(enterResult.Snapshot.State.Progression.HeavenGateEntered);
        Assert.Equal(candidate, enterResult.Snapshot.State.Progression.HeavenGateConfirmed);
        Assert.Equal(candidate, enterResult.Snapshot.State.Progression.HeavenGateRolled);

        // 未执行 reroll 时直接提交 accept / discard：一律返回 NO_PENDING_REROLL，不产生伪造确认
        var prematureAccept = await ExecuteCommandAsync(runtime, playerId, "progression.heaven_gate", new { action = "accept" });
        Assert.False(prematureAccept.Success);
        Assert.Equal("NO_PENDING_REROLL", prematureAccept.Code);

        var prematureDiscard = await ExecuteCommandAsync(runtime, playerId, "progression.heaven_gate", new { action = "discard" });
        Assert.False(prematureDiscard.Success);
        Assert.Equal("NO_PENDING_REROLL", prematureDiscard.Code);

        // 真实发起 reroll 直至抽取值异于当前确认值，随后 discard 应成功复位，且复位后再次 accept 仍返回 NO_PENDING_REROLL
        PlayerCommandResult? rerollResult = null;
        for (var attempt = 0; attempt < 8; attempt++)
        {
            rerollResult = await ExecuteCommandAsync(runtime, playerId, "progression.heaven_gate", new { action = "reroll", usePill = false });
            Assert.True(rerollResult.Success, $"{rerollResult.Code}: {rerollResult.Message}");
            if (rerollResult.Snapshot.State.Progression.HeavenGateRolled != candidate)
                break;
        }
        Assert.NotNull(rerollResult);
        Assert.NotEqual(candidate, rerollResult!.Snapshot.State.Progression.HeavenGateRolled);

        var discardAfterReroll = await ExecuteCommandAsync(runtime, playerId, "progression.heaven_gate", new { action = "discard" });
        Assert.True(discardAfterReroll.Success, $"{discardAfterReroll.Code}: {discardAfterReroll.Message}");
        Assert.Equal(candidate, discardAfterReroll.Snapshot.State.Progression.HeavenGateRolled);
        Assert.Equal(candidate, discardAfterReroll.Snapshot.State.Progression.HeavenGateConfirmed);

        var acceptAfterDiscard = await ExecuteCommandAsync(runtime, playerId, "progression.heaven_gate", new { action = "accept" });
        Assert.False(acceptAfterDiscard.Success);
        Assert.Equal("NO_PENDING_REROLL", acceptAfterDiscard.Code);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-39</c>：斗地主最后一手出牌触发终局结算（<see cref="DouDiZhuGamePhase.Finished"/>）时，
    /// 即使调用方请求 <see cref="CancellationToken"/> 已在结算前取消，仍使用 <see cref="CancellationToken.None"/> 完成三方 <c>FlushAsync</c>、
    /// <c>TryCommitDouDiZhuGameAsync</c>、三方 <c>ReloadWalletAndNotifyAsync</c> 及在场牌友状态推送；若提交抛出异常，同样尽力热刷三方钱包后再重抛。
    /// </summary>
    [Fact]
    public async Task DouDiZhu_FinalPlayWithCancelledRequestToken_CompletesCommitFlushesAndReloadsThreeWallets()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var defaultNodeId = catalog.WorldGraph.Nodes.First().Id;
        var p0 = Guid.NewGuid();
        var p1 = Guid.NewGuid();
        var p2 = Guid.NewGuid();
        var players = new[] { p0, p1, p2 };

        using var cts = new CancellationTokenSource();
        var socialRepo = DouDiZhuSocialRepoProxy.Create();
        var playerRuntime = TrackingDouDiZhuPlayerRuntimeProxy.Create();
        var presence = new OnlinePresenceRegistry();
        foreach (var (pid, idx) in players.Select((id, i) => (id, i)))
            await presence.RegisterAsync(pid, $"牌友{idx}", defaultNodeId);

        var valuation = new PartyValuationService(playerRuntime.Proxy, null!, null, catalog);
        await using var unusedSource = NpgsqlDataSource.Create("Host=127.0.0.1;Database=unused_round43_ddz");
        var chat = new ChatRuntime(new PostgresChatRepository(unusedSource), socialRepo.Proxy, presence);
        var clock = TestSimulationClock.Fixed(Epoch);
        var social = new SocialRuntime(
            socialRepo.Proxy,
            presence,
            valuation,
            chat,
            catalog,
            NullLogger<SocialRuntime>.Instance,
            players: playerRuntime.Proxy,
            simulationClock: clock);

        var notifiedPeers = new ConcurrentBag<Guid>();
        social.StateChanged += recipientId =>
        {
            notifiedPeers.Add(recipientId);
            return ValueTask.CompletedTask;
        };

        var gameId = Guid.NewGuid();
        socialRepo.ActiveGame = BuildLastCardPlayingState(gameId, players, Epoch);
        socialRepo.OnGetVisibleGame = () => cts.Cancel();

        var outcome = await social.ApplyAsync(
            p0,
            new SocialActionDto(
                Guid.NewGuid().ToString("D"),
                SocialActions.DouDiZhuPlay,
                GameId: gameId.ToString("D"),
                GameVersion: 10,
                Cards: [0]),
            cts.Token);

        Assert.True(cts.IsCancellationRequested);
        Assert.Equal(SocialFailure.None, outcome.Failure);
        Assert.NotNull(socialRepo.CommittedGame);
        Assert.Equal(DouDiZhuGamePhase.Finished, socialRepo.CommittedGame!.Phase);
        Assert.Equal(players, playerRuntime.FlushedPlayers);
        Assert.Equal(players, playerRuntime.ReloadedPlayers);
        Assert.Contains(p1, notifiedPeers);
        Assert.Contains(p2, notifiedPeers);

        // 验证异常兜底分支：若 TryCommitDouDiZhuGameAsync 抛出异常（如提交响应网络闪断），捕获块仍对三方执行尽力热刷后再重抛
        playerRuntime.Reset();
        using var cts2 = new CancellationTokenSource();
        var failGameId = Guid.NewGuid();
        socialRepo.ActiveGame = BuildLastCardPlayingState(failGameId, players, Epoch);
        socialRepo.OnGetVisibleGame = () => cts2.Cancel();
        socialRepo.CommitException = new InvalidOperationException("模拟提交后连接中断");

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            social.ApplyAsync(
                p0,
                new SocialActionDto(
                    Guid.NewGuid().ToString("D"),
                    SocialActions.DouDiZhuPlay,
                    GameId: failGameId.ToString("D"),
                    GameVersion: 10,
                    Cards: [0]),
                cts2.Token).AsTask());

        Assert.Equal(players, playerRuntime.FlushedPlayers);
        Assert.Equal(players, playerRuntime.ReloadedPlayers);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-40</c>：<c>loadout.preset.save</c> 包含未持有装备或互斥特质时，
    /// 适配器捕获 <see cref="LoadoutPresetValidationException"/>，返回 <c>LOADOUT_PRESET_INVALID_ITEMS</c> 并在 <c>Data</c> 中暴露 <c>loadoutPresetRejected</c>。
    /// </summary>
    [Fact]
    public async Task LoadoutPresetSave_WithInvalidOrMutuallyExclusiveItems_ReturnsRejectedErrorCodeAndPayload()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var playerId = Guid.NewGuid();
        var exclusivePair = CombatTraitRules.AllTraits.Keys
            .SelectMany(first => CombatTraitRules.AllTraits.Keys
                .Where(second => string.CompareOrdinal(first, second) < 0 && CombatTraitRules.AreMutuallyExclusive(first, second))
                .Select(second => (First: first, Second: second)))
            .First();

        var unownedEquipId = catalog.RawEquipments.Keys.First();
        var equipSlot = JsonRead.Text(catalog.RawEquipments[unownedEquipId], "slot")!;

        await using var runtime = CreateAdapter(catalog, playerId, aggregate =>
        {
            aggregate.SkipTutorial();
            aggregate.Progression.RealmLevel = 40;
            aggregate.Progression.UnlockedTraits[exclusivePair.First] = new TraitProgressState(exclusivePair.First, 1, 0);
            aggregate.Progression.UnlockedTraits[exclusivePair.Second] = new TraitProgressState(exclusivePair.Second, 1, 0);
        });
        await runtime.LoadAsync(playerId);

        var invalidConfig = new PlayerLoadoutPresetConfig(
            [new PlayerLoadoutPresetEquipment(equipSlot, unownedEquipId, 0)],
            [],
            [exclusivePair.First, exclusivePair.Second],
            []);

        var result = await ExecuteCommandAsync(runtime, playerId, "loadout.preset.save", new
        {
            createId = Guid.NewGuid(),
            name = "冲突预设",
            config = invalidConfig
        });

        Assert.False(result.Success);
        Assert.Equal("LOADOUT_PRESET_INVALID_ITEMS", result.Code);
        Assert.Empty(result.Snapshot.State.Loadout.Presets ?? []);
        Assert.NotNull(result.Data);

        var dataElement = JsonSerializer.SerializeToElement(result.Data, ProtocolJson.Options);
        Assert.True(dataElement.TryGetProperty("loadoutPresetRejected", out var rejectedArray));
        var rejectedItems = rejectedArray.EnumerateArray().Select(e => e.GetString()!).ToArray();
        Assert.Contains(unownedEquipId, rejectedItems);
        Assert.Contains(exclusivePair.Second, rejectedItems);
    }

    private static LinggenValues BuildValidEnterAllocation(LinggenValues rolled)
    {
        if (HeavenGateRules.IsValidFinalAllocation(rolled, rolled))
            return rolled;
        var othersZero = rolled with { Wood = 0, Water = 0, Fire = 0, Earth = 0 };
        var maxMetal = HeavenGateRules.ResolveMaxReachableValue(rolled, othersZero, LinggenElement.Metal);
        return new LinggenValues(maxMetal, 0, 0, 0, 0);
    }

    private static DouDiZhuGameState BuildLastCardPlayingState(Guid gameId, Guid[] players, DateTimeOffset now) =>
        new()
        {
            GameId = gameId,
            Tier = 2,
            PlayerIds = [.. players],
            BaseStake = 100d,
            EscrowedStake = 1_000d,
            Deck = [.. Enumerable.Range(0, 54)],
            Hands = [[0], [4], [8]],
            HostedSeats = [false, false, false],
            Phase = DouDiZhuGamePhase.Playing,
            LandlordSeat = 0,
            CurrentSeat = 0,
            ActionAvailableAt = now.AddSeconds(-5),
            TurnDeadlineAt = now.AddSeconds(25),
            DealStartedAt = now.AddSeconds(-30),
            LandlordConfirmedAt = now.AddSeconds(-20),
            LandlordPlayCount = 1,
            FarmerPlayCount = 1,
            Version = 10,
            UpdatedAt = now.AddSeconds(-5),
        };

    private static EcsPlayerRuntimeAdapter CreateAdapter(GameDataCatalog catalog, Guid playerId, Action<PlayerAggregate> configure)
        => EcsRuntimeFactory.Create(
            new InMemorySinglePlayerRepository(playerId, catalog.Fingerprint, configure),
            new EmptyAssetBalances(),
            new NoopEconomyStore(),
            catalog,
            TestSimulationClock.Fixed(Epoch),
            Epoch);

    private static ValueTask<PlayerCommandResult> ExecuteCommandAsync(
        EcsPlayerRuntimeAdapter runtime,
        Guid playerId,
        string command,
        object fields)
    {
        var requestId = Guid.NewGuid();
        var values = new Dictionary<string, JsonElement>
        {
            ["requestId"] = JsonSerializer.SerializeToElement(requestId.ToString("D"), ProtocolJson.Options)
        };
        using (var document = JsonDocument.Parse(JsonSerializer.Serialize(fields, ProtocolJson.Options)))
        {
            foreach (var property in document.RootElement.EnumerateObject())
                values[property.Name] = property.Value.Clone();
        }
        return runtime.ExecuteAsync(playerId, command, JsonSerializer.SerializeToElement(values, ProtocolJson.Options), 0, requestId);
    }

    /// <summary>单角色全套八分段内存假仓储。</summary>
    private sealed class InMemorySinglePlayerRepository : IPlayerStateRepository
    {
        private PlayerStateBundle _bundle;

        public InMemorySinglePlayerRepository(Guid playerId, string fingerprint, Action<PlayerAggregate> configure)
        {
            var aggregate = PlayerAggregate.Create(new PlayerId(playerId), AccountId.New(), "四十三轮测试修士", Epoch, fingerprint);
            configure(aggregate);
            var state = aggregate.ExportState();
            var writes = SectionCodec.EncodeAggregateFull(state, Epoch);
            var sections = writes.ToDictionary(
                w => w.SectionKind,
                w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec, w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
                StringComparer.Ordinal);
            var head = new StoredHead(playerId, state.StateVersion, SectionCodec.CurrentSchemaVersion, Epoch, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), Epoch);
            _bundle = new PlayerStateBundle(new PlayerIdentity(playerId, Guid.NewGuid(), "四十三轮测试修士", Epoch), head, sections, []);
        }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid playerId, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<PlayerStateBundle?>(_bundle);

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) =>
            ValueTask.CompletedTask;

        public ValueTask EnqueueSectionsAsync(
            IReadOnlyCollection<SectionWrite> sections,
            IReadOnlyCollection<CommandReceipt> receipts,
            CancellationToken cancellationToken = default) =>
            ValueTask.CompletedTask;

        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    private sealed class EmptyAssetBalances : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>([]);
    }

    private sealed class NoopEconomyStore : IEconomyTransactionStore
    {
        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, Epoch, request.ResultPayload));
    }

    /// <summary>记录并校验斗地主终局落盘与钱包热刷取消令牌的内存社交仓储代理。</summary>
    internal class DouDiZhuSocialRepoProxy : DispatchProxy
    {
        public ISocialRepository Proxy { get; private set; } = null!;
        public DouDiZhuGameState? ActiveGame { get; set; }
        public DouDiZhuGameState? CommittedGame { get; private set; }
        public Action? OnGetVisibleGame { get; set; }
        public Exception? CommitException { get; set; }

        public static DouDiZhuSocialRepoProxy Create()
        {
            var proxy = Create<ISocialRepository, DouDiZhuSocialRepoProxy>();
            var impl = (DouDiZhuSocialRepoProxy)(object)proxy;
            impl.Proxy = proxy;
            return impl;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            switch (targetMethod?.Name)
            {
                case nameof(ISocialRepository.GetVisibleDouDiZhuGameAsync):
                    OnGetVisibleGame?.Invoke();
                    return ValueTask.FromResult(ActiveGame);
                case nameof(ISocialRepository.TryCommitDouDiZhuGameAsync):
                {
                    var state = (DouDiZhuGameState)args![0]!;
                    var ct = (CancellationToken)args[2]!;
                    Assert.False(ct.CanBeCanceled, "斗地主终局 TryCommitDouDiZhuGameAsync 必须使用不可取消的 CancellationToken.None。");
                    Assert.False(ct.IsCancellationRequested);
                    if (CommitException is not null)
                        throw CommitException;
                    CommittedGame = state;
                    ActiveGame = state;
                    return ValueTask.FromResult(true);
                }
                case nameof(ISocialRepository.LoadStateSnapshotAsync):
                    return ValueTask.FromResult(new SocialStateSnapshot([], [], [], null, null, null));
                case nameof(ISocialRepository.ListPublicPartiesAsync):
                    return ValueTask.FromResult<IReadOnlyList<PartyRecord>>([]);
                case nameof(ISocialRepository.ListFriendsAsync):
                    return ValueTask.FromResult<IReadOnlyList<FriendRecord>>([]);
                case nameof(ISocialRepository.GetPartyIdAsync):
                    return ValueTask.FromResult<Guid?>(null);
                case nameof(ISocialRepository.GetPartyAsync):
                    return ValueTask.FromResult<PartyRecord?>(null);
                case nameof(ISocialRepository.GetPartySeekerAsync):
                    return ValueTask.FromResult<PartySeekerRecord?>(null);
                case nameof(ISocialRepository.GetActivePartySessionAsync):
                    return ValueTask.FromResult<PartySessionRecord?>(null);
                default:
                    throw new NotSupportedException($"未桩化的 ISocialRepository 方法: {targetMethod?.Name}");
            }
        }
    }

    /// <summary>记录并断言三方 <c>FlushAsync</c> 与 <c>ReloadWalletAndNotifyAsync</c> 均收到 <see cref="CancellationToken.None"/> 的运行时代理。</summary>
    internal class TrackingDouDiZhuPlayerRuntimeProxy : DispatchProxy
    {
        public IPlayerRuntime Proxy { get; private set; } = null!;
        public List<Guid> FlushedPlayers { get; } = [];
        public List<Guid> ReloadedPlayers { get; } = [];

        public static TrackingDouDiZhuPlayerRuntimeProxy Create()
        {
            var proxy = Create<IPlayerRuntime, TrackingDouDiZhuPlayerRuntimeProxy>();
            var impl = (TrackingDouDiZhuPlayerRuntimeProxy)(object)proxy;
            impl.Proxy = proxy;
            return impl;
        }

        public void Reset()
        {
            FlushedPlayers.Clear();
            ReloadedPlayers.Clear();
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            switch (targetMethod?.Name)
            {
                case nameof(IPlayerRuntime.FlushAsync):
                {
                    var pid = (Guid)args![0]!;
                    var force = (bool)args[1]!;
                    var ct = (CancellationToken)args[2]!;
                    Assert.True(force);
                    Assert.False(ct.CanBeCanceled, "斗地主终局 FlushAsync 必须使用不可取消的 CancellationToken.None。");
                    Assert.False(ct.IsCancellationRequested);
                    FlushedPlayers.Add(pid);
                    return ValueTask.CompletedTask;
                }
                case nameof(IPlayerRuntime.ReloadWalletAndNotifyAsync):
                {
                    var pid = (Guid)args![0]!;
                    var ct = (CancellationToken)args[1]!;
                    Assert.False(ct.CanBeCanceled, "斗地主终局 ReloadWalletAndNotifyAsync 必须使用不可取消的 CancellationToken.None。");
                    Assert.False(ct.IsCancellationRequested);
                    ReloadedPlayers.Add(pid);
                    return ValueTask.CompletedTask;
                }
                default:
                    throw new NotSupportedException($"未桩化的 IPlayerRuntime 方法: {targetMethod?.Name}");
            }
        }
    }
}
