using System.Text.Json;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Microsoft.Extensions.Logging.Abstractions;
using Protocol;
using Server.Clean;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 第 42 轮服务端纯内存回归门禁：
/// 覆盖组队秘境非 Dissolve 终局（直接散场通知、条件失效、离线超时、配表指纹变更）统一复位准备态并派发自然终局通知，
/// 以及论坛富文本胶囊可见文本抽取与提问帖自动标题净化规则。
/// </summary>
public sealed class Round42ServerFixesTests
{
    private static readonly DateTimeOffset StartedAt = new(2026, 12, 13, 0, 0, 0, TimeSpan.Zero);
    private const string QingyunDungeonId = "dungeon.qingyun-secret-gorge";

    /// <summary>
    /// GA-FIX-20261213-17：适配器以 notifySessionEnded: true 直接结束秘境会话时，
    /// 必须同时将 resetDungeonPreparation=true 传给持久化提交并异步派发 SessionNaturallyEnded。
    /// </summary>
    [Fact]
    public async Task EndAsync_WithNotifySessionEndedTrue_ResetsDungeonPrepAndFiresEndedEvent()
    {
        using var fixture = new ParticipationEndFixture(isDungeon: true);
        var partyId = Guid.NewGuid();
        await fixture.Runtime.CreateAsync(partyId, fixture.Spec);

        var endedTcs = SubscribeEnded(fixture.Runtime);
        await fixture.Runtime.EndAsync(
            fixture.Spec.SessionId,
            StartedAt.AddSeconds(15),
            "member-node-changed",
            notifySessionEnded: true);

        var commit = Assert.Single(fixture.Store.Commits);
        Assert.True(commit.ResetDungeonPreparation);
        Assert.Equal("member-node-changed", commit.EndReason);

        var notified = await endedTcs.Task.WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(partyId, notified.PartyId);
        Assert.Equal(fixture.Spec.SessionId, notified.SessionId);
        Assert.Equal("member-node-changed", notified.EndReason);
        Assert.Equal(fixture.Members, notified.Members);
    }

    /// <summary>
    /// GA-FIX-20261213-17：SocialRuntime.DissolveSessionAsync 默认 notifySessionEnded: false 结束秘境会话时，
    /// 仍须在事务内复位秘境准备态，但绝不反向派发 SessionNaturallyEnded 避免重入队伍门。
    /// </summary>
    [Fact]
    public async Task EndAsync_WithDefaultNotifyFalse_ResetsDungeonPrepWithoutFiringEndedEvent()
    {
        using var fixture = new ParticipationEndFixture(isDungeon: true);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);

        var endedTcs = SubscribeEnded(fixture.Runtime);
        await fixture.Runtime.EndAsync(
            fixture.Spec.SessionId,
            StartedAt.AddSeconds(15),
            "party-dissolved");

        var commit = Assert.Single(fixture.Store.Commits);
        Assert.True(commit.ResetDungeonPreparation);
        Assert.Equal("party-dissolved", commit.EndReason);

        await Task.Delay(80);
        Assert.False(endedTcs.Task.IsCompleted);
    }

    /// <summary>
    /// GA-FIX-20261213-17：门内复核发现条件失效（GetInvalidationReasonAsync）或离线宽限到期（member-offline-timeout）时，
    /// 秘境会话必须复位准备态并触发 SessionNaturallyEnded；非秘境野外讨伐则保持 resetDungeonPreparation=false。
    /// </summary>
    [Theory]
    [InlineData(true, "invalidation", "roster-drifted", true)]
    [InlineData(true, "offline-timeout", "member-offline-timeout", true)]
    [InlineData(false, "invalidation", "roster-drifted", false)]
    public async Task AdvanceSession_InGateInvalidationAndOfflineTimeout_ResetsDungeonPrepOnlyForDungeonsAndNotifies(
        bool isDungeon,
        string triggerKind,
        string expectedReason,
        bool expectedResetPrep)
    {
        using var fixture = new ParticipationEndFixture(isDungeon);
        var partyId = Guid.NewGuid();
        await fixture.Runtime.CreateAsync(partyId, fixture.Spec);

        if (triggerKind == "invalidation")
        {
            fixture.Store.InvalidationReason = "roster-drifted";
        }
        else
        {
            fixture.Store.OfflineExpiry = StartedAt.AddSeconds(20);
        }

        var endedTcs = SubscribeEnded(fixture.Runtime);
        await fixture.Presence.RegisterAsync(fixture.Members[0], "甲", fixture.Spec.NodeId);
        await fixture.Runtime.AdvanceForMemberAsync(fixture.Members[0], StartedAt.AddSeconds(30));

        var commit = Assert.Single(fixture.Store.Commits);
        Assert.Equal(expectedResetPrep, commit.ResetDungeonPreparation);
        Assert.Equal(expectedReason, commit.EndReason);

        var notified = await endedTcs.Task.WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(partyId, notified.PartyId);
        Assert.Equal(fixture.Spec.SessionId, notified.SessionId);
        Assert.Equal(expectedReason, notified.EndReason);
    }

    /// <summary>
    /// GA-FIX-20261213-17：热更后配表指纹失配（game-data-changed）终结秘境会话时，
    /// 必须复位秘境准备态并派发 SessionNaturallyEnded。
    /// </summary>
    [Fact]
    public async Task AdvanceSession_GameDataFingerprintChanged_ResetsDungeonPrepAndNotifies()
    {
        using var fixture = new ParticipationEndFixture(isDungeon: true);
        var partyId = Guid.NewGuid();
        await fixture.Runtime.CreateAsync(partyId, fixture.Spec);
        fixture.Store.TamperFingerprint(fixture.Spec.SessionId, "stale-fingerprint-v0");

        var reloadedRuntime = fixture.NewRuntime();
        var endedTcs = SubscribeEnded(reloadedRuntime);
        await fixture.Presence.RegisterAsync(fixture.Members[0], "甲", fixture.Spec.NodeId);
        await reloadedRuntime.AdvanceForMemberAsync(fixture.Members[0], StartedAt.AddSeconds(10));

        var commit = Assert.Single(fixture.Store.Commits);
        Assert.True(commit.ResetDungeonPreparation);
        Assert.Equal("game-data-changed", commit.EndReason);

        var notified = await endedTcs.Task.WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(partyId, notified.PartyId);
        Assert.Equal(fixture.Spec.SessionId, notified.SessionId);
        Assert.Equal("game-data-changed", notified.EndReason);
    }

    /// <summary>
    /// GA-FIX-20261213-24：富文本胶囊纯文本抽取按 kind 精确分派——
    /// tip 取首管道符前的可见词条，item 合并三段强化/数量后缀并剥离单段 :level，其余类型取管道显示名或 :alias。
    /// </summary>
    [Theory]
    [InlineData("tip:灵力护盾|承受伤害前优先扣减灵力", "灵力护盾")]
    [InlineData("TIP:破甲一击|无视目标 30% 防御", "破甲一击")]
    [InlineData("item:item.bronze-sword|青铜剑|+15", "青铜剑 +15")]
    [InlineData("item:item.bronze-sword|青铜剑|15", "青铜剑 +15")]
    [InlineData("item:item.spirit-stone|下品灵石|×5000", "下品灵石 ×5000")]
    [InlineData("item:item.bronze-sword|青铜剑|0", "青铜剑")]
    [InlineData("item:item.bronze-sword|青铜剑|+0", "青铜剑")]
    [InlineData("item:item.bronze-sword|青铜剑|", "青铜剑")]
    [InlineData("item:item.bronze-sword|青铜剑", "青铜剑")]
    [InlineData("item:item.bronze-sword:15", "item.bronze-sword")]
    [InlineData("buff:ability-buff:ability.thunder:雷殛印", "雷殛印")]
    [InlineData("buff:ability-buff:ability.thunder", "ability-buff:ability.thunder")]
    [InlineData("buff:ability-buff:ability.thunder|感电", "感电")]
    [InlineData("monster:monster.wolf|妖狼", "妖狼")]
    public void ExtractReadableCapsuleText_DispatchesByCapsuleKind(string inner, string expected)
    {
        var actual = PostgresGuideRepository.ExtractReadableCapsuleText(inner.AsSpan());
        Assert.Equal(expected, actual);
    }

    /// <summary>
    /// GA-FIX-20261213-24：提问帖未填标题自动推导时，跳过裸图片 URL、水平分割线、代码块围栏及空引用/空标题行，
    /// 保留形如 [求助] 的有效括号前缀；若全文无可读正文则回退为“提问”。
    /// </summary>
    [Fact]
    public void ValidateGeneralPostContent_QuestionAutoTitle_SkipsMediaRulesFencesAndKeepsBracketedText()
    {
        const string bodyWithNoise = """
            ---
            https://img.example.com/upload/snap_01.webp?width=1080
            >   
            ###   
            ```txt
            [求助] 筑基圆满怎么过青云秘境第三波？
            """;

        var (derivedTitle, _, _) = GuideRuntime.ValidateGeneralPostContent(
            ForumBoards.Question,
            rawTitle: "",
            rawBody: bodyWithNoise,
            rawTradeSide: null);

        Assert.Equal("[求助] 筑基圆满怎么过青云秘境第三波？", derivedTitle);

        const string mediaAndRulesOnly = """
            ***
            https://cdn.example.org/a/b/screenshot.PNG?token=abc
            ~~~
            >
            ___
            """;

        var (fallbackTitle, _, _) = GuideRuntime.ValidateGeneralPostContent(
            ForumBoards.Question,
            rawTitle: "   ",
            rawBody: mediaAndRulesOnly,
            rawTradeSide: null);

        Assert.Equal("提问", fallbackTitle);
    }

    private static TaskCompletionSource<(Guid PartyId, string SessionId, string EndReason, IReadOnlyList<Guid> Members)> SubscribeEnded(
        ActionParticipationRuntime runtime)
    {
        var tcs = new TaskCompletionSource<(Guid, string, string, IReadOnlyList<Guid>)>(
            TaskCreationOptions.RunContinuationsAsynchronously);
        runtime.SessionNaturallyEnded += (partyId, sessionId, reason, members) =>
        {
            tcs.TrySetResult((partyId, sessionId, reason, members));
            return ValueTask.CompletedTask;
        };
        return tcs;
    }

    private sealed class ParticipationEndFixture : IDisposable
    {
        public readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
        public readonly RecordingSessionStore Store = new();
        public readonly OnlinePresenceRegistry Presence = new();
        public readonly Guid[] Members = [Guid.NewGuid(), Guid.NewGuid()];
        public readonly ActionParticipationSpec Spec;
        public readonly EcsGameRuntime Ecs;
        public readonly ActionParticipationRuntime Runtime;

        public ParticipationEndFixture(bool isDungeon)
        {
            var stats = CombatantStats.Create(50_000, 2_000, 500, 1);
            var members = Members.Select((member, index) => new ActionParticipantSnapshot(
                member.ToString("D"),
                index == 0 ? "甲" : "乙",
                1,
                0,
                0,
                stats.MaxHitpoints,
                stats.MaxManapoints,
                stats,
                [],
                CombatSkills: PlayerCombatSkillState.Empty)).ToArray();

            if (isDungeon)
            {
                var dungeon = Catalog.Dungeons[QingyunDungeonId];
                Spec = new ActionParticipationSpec(
                    $"party:{Guid.NewGuid():N}",
                    QingyunDungeonId,
                    dungeon.NodeId,
                    42,
                    0,
                    StartedAt.ToUnixTimeMilliseconds() / 1000d,
                    members)
                {
                    ActionId = new ActionId(QingyunDungeonId),
                    DungeonId = QingyunDungeonId,
                    Difficulty = 0
                };
            }
            else
            {
                Spec = new ActionParticipationSpec(
                    $"action:{Guid.NewGuid():N}",
                    "encounter.qi-beast",
                    "node.test",
                    42,
                    0,
                    StartedAt.ToUnixTimeMilliseconds() / 1000d,
                    members)
                {
                    ActionId = new ActionId("combat.hunt-qi-beast")
                };
            }

            Ecs = new EcsGameRuntime(Catalog, StartedAt);
            Runtime = NewRuntime();
        }

        public ActionParticipationRuntime NewRuntime() => new(
            Catalog,
            Store,
            Presence,
            TestSimulationClock.Fixed(StartedAt, throwOnAdvance: true),
            Ecs,
            NullLogger<ActionParticipationRuntime>.Instance);

        public void Dispose() => Ecs.Dispose();
    }

    private sealed record RecordedCommit(string SessionId, string? EndReason, bool ResetDungeonPreparation);

    private sealed class RecordingSessionStore : IParticipationSessionStore
    {
        private readonly object _gate = new();
        private readonly Dictionary<string, ActionParticipationSessionRecord> _sessions = new(StringComparer.Ordinal);
        private readonly List<RecordedCommit> _commits = [];

        public string? InvalidationReason { get; set; }
        public DateTimeOffset? OfflineExpiry { get; set; }

        public IReadOnlyList<RecordedCommit> Commits
        {
            get
            {
                lock (_gate) return [.. _commits];
            }
        }

        public void TamperFingerprint(string sessionId, string fingerprint)
        {
            lock (_gate)
            {
                var current = _sessions[sessionId];
                var doc = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(current.StateJson, PersistenceJson.Options)!;
                var tampered = doc with { GameDataFingerprint = fingerprint };
                _sessions[sessionId] = current with
                {
                    StateJson = JsonSerializer.Serialize(tampered, PersistenceJson.Options)
                };
            }
        }

        public ValueTask<ActionParticipationSessionRecord?> LoadAsync(string sessionId, CancellationToken cancellationToken = default)
        {
            lock (_gate) return ValueTask.FromResult(_sessions.GetValueOrDefault(sessionId));
        }

        public ValueTask<IReadOnlyList<ActionParticipationSessionRecord>> ListActiveAsync(CancellationToken cancellationToken = default)
        {
            lock (_gate)
            {
                return ValueTask.FromResult<IReadOnlyList<ActionParticipationSessionRecord>>(
                    _sessions.Values.Where(s => s.EndedAt is null).ToArray());
            }
        }

        public ValueTask<IReadOnlyList<ActionParticipationSessionRecord>> ListActiveForMemberAsync(Guid playerId, CancellationToken cancellationToken = default)
        {
            lock (_gate)
            {
                var idText = playerId.ToString("D");
                return ValueTask.FromResult<IReadOnlyList<ActionParticipationSessionRecord>>(
                    _sessions.Values.Where(s => s.EndedAt is null
                        && JsonSerializer.Deserialize<ActionParticipationSpec>(s.SpecJson, PersistenceJson.Options)!.Members
                            .Any(m => m.PlayerId == idText)).ToArray());
            }
        }

        public ValueTask<string?> GetInvalidationReasonAsync(string sessionId, CancellationToken cancellationToken = default)
            => ValueTask.FromResult(InvalidationReason);

        public ValueTask<DateTimeOffset?> GetOfflineExpiryAsync(
            string sessionId,
            TimeSpan offlineLimit,
            IReadOnlyCollection<Guid> onlinePlayerIds,
            CancellationToken cancellationToken = default)
            => ValueTask.FromResult(OfflineExpiry);

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadConsumableBalancesAsync(
            IReadOnlyList<ParticipationAssetKey> keys,
            CancellationToken cancellationToken = default)
            => ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(
                keys.Distinct().Select(k => new AssetBalanceRecord(k.PlayerId, k.AssetId, k.Variant, 0, 0)).ToArray());

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadConsumableBalancesForItemsAsync(
            IReadOnlyList<ParticipationAssetKey> keys,
            CancellationToken cancellationToken = default)
            => LoadConsumableBalancesAsync(keys, cancellationToken);

        public ValueTask<ActionParticipationSessionRecord> CreateOrInitializeAsync(
            ActionParticipationSessionRecord session,
            ParticipationSessionEconomyCommit? economy = null,
            IReadOnlyList<ParticipationInboxItem>? inbox = null,
            CancellationToken cancellationToken = default)
        {
            lock (_gate)
            {
                if (_sessions.TryGetValue(session.SessionId, out var existing))
                    return ValueTask.FromResult(existing);
                _sessions[session.SessionId] = session;
                return ValueTask.FromResult(session);
            }
        }

        public ValueTask<bool> CommitAdvanceAsync(
            string sessionId,
            long expectedVersion,
            string stateJson,
            DateTimeOffset lastSimulatedAt,
            IReadOnlyList<ParticipationInboxItem> inbox,
            DateTimeOffset? endedAt = null,
            string? endReason = null,
            ParticipationSessionEconomyCommit? economy = null,
            CancellationToken cancellationToken = default)
            => CommitAdvanceAsync(
                sessionId,
                expectedVersion,
                stateJson,
                lastSimulatedAt,
                inbox,
                endedAt,
                endReason,
                economy,
                resetDungeonPreparation: false,
                cancellationToken);

        public ValueTask<bool> CommitAdvanceAsync(
            string sessionId,
            long expectedVersion,
            string stateJson,
            DateTimeOffset lastSimulatedAt,
            IReadOnlyList<ParticipationInboxItem> inbox,
            DateTimeOffset? endedAt,
            string? endReason,
            ParticipationSessionEconomyCommit? economy,
            bool resetDungeonPreparation,
            CancellationToken cancellationToken)
        {
            lock (_gate)
            {
                var before = _sessions[sessionId];
                if (before.Version != expectedVersion || before.EndedAt is not null)
                    return ValueTask.FromResult(false);

                _sessions[sessionId] = before with
                {
                    Version = expectedVersion + 1,
                    StateJson = stateJson,
                    LastSimulatedAt = lastSimulatedAt,
                    EndedAt = endedAt,
                    EndReason = endReason
                };
                _commits.Add(new RecordedCommit(sessionId, endReason, resetDungeonPreparation));
                return ValueTask.FromResult(true);
            }
        }

        public ValueTask<IReadOnlyList<ParticipationInboxItem>> LoadPendingAsync(Guid playerId, CancellationToken cancellationToken = default)
            => ValueTask.FromResult<IReadOnlyList<ParticipationInboxItem>>([]);
    }
}
