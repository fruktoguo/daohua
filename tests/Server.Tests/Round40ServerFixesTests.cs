using System.Net;
using System.Reflection;
using System.Text.Json;
using DaoHua.ComputeNode;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server;
using Server.Clean;
using Server.Clean.AccountAbuse;
using Server.Clean.Leaderboards;
using Server.Clean.Ops;
using Server.Clean.Social;
using Xunit;
using NodeJobRequest = DaoHua.ComputeNode.AdvanceJobRequest;

namespace Server.Tests;

/// <summary>
/// 第 40 轮服务端非 PG 回归单测（<c>GA-FIX-20261212-47</c>、<c>GA-FIX-20261212-49</c>）：
/// 1. 论坛五分类 <see cref="ForumPostStatuses.NormalizeToken"/> 大小写与空白归一化、<see cref="GuideRuntime.OpsListBugsAsync"/> 非法状态词条拦截与 <c>GET /api/forum/bugs</c> HTTP 400 响应；
/// 2. 开放准入多标签共存连接下，传音广播（<see cref="WebSocketEndpoint.CompleteChatSendAsync"/> / <see cref="WebSocketEndpoint.BroadcastChat"/>）、论坛红点（<c>PushForumSummaryToSession</c>）与邮件红点（<see cref="MailRuntime.PushSummaryToSession"/>）全量覆盖主副连接；
/// 3. 冷挂机节点清理已过期 <c>Combat.TalismanCooldowns</c> 时推进 <c>TargetStateVersion</c> 并通过 <see cref="EcsComputeResultVerifier"/> 字节级重演校验。
/// </summary>
public sealed class Round40ServerFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly DeterministicBatchEngine NodeEngine = new(Catalog);
    private static readonly JsonSerializerOptions WireJson = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// <c>GA-FIX-20261212-49</c>：验证 <see cref="ForumPostStatuses.NormalizeToken"/> 裁剪空白并转小写，
    /// <see cref="GuideRuntime.OpsListBugsAsync"/> 对非法状态（如 <c>closed</c>、<c>invalid</c>）直接抛出 <see cref="GuideOperationFailure.InvalidArgument"/>，
    /// 且运维端点 <c>GET /api/forum/bugs?status=...</c> 返回 <c>400 BadRequest</c>（<c>BUG_INVALID_ARGUMENT</c>）而非静默回落为 <c>all</c>。
    /// </summary>
    [Fact]
    public async Task ForumPostStatuses_AndOpsForumBugsEndpoint_NormalizeTokensAndRejectInvalidBugStatusWith400()
    {
        Assert.Equal("", ForumPostStatuses.NormalizeToken(null));
        Assert.Equal("", ForumPostStatuses.NormalizeToken("   "));
        Assert.Equal("fixed", ForumPostStatuses.NormalizeToken(" FIXED "));
        Assert.Equal("adopted", ForumPostStatuses.NormalizeToken(" Adopted\t"));
        Assert.Equal("all", ForumPostStatuses.NormalizeToken(" ALL "));

        await using var dummyDataSource = NpgsqlDataSource.Create("Host=127.0.0.1;Port=1;Database=unused;Username=unused;Password=unused;Pooling=false");
        var guideRepo = new PostgresGuideRepository(dummyDataSource);
        var sectionRepo = new PostgresSectionRepository(dummyDataSource, NullLogger<PostgresSectionRepository>.Instance);
        var leaderboards = new LeaderboardRuntime(dummyDataSource, sectionRepo, new NullPlayerRuntime(), null, Catalog, NullLogger<LeaderboardRuntime>.Instance);
        var guideRuntime = new GuideRuntime(guideRepo, leaderboards, Catalog);

        var closedEx = await Assert.ThrowsAsync<GuideOperationException>(
            async () => await guideRuntime.OpsListBugsAsync("CLOSED"));
        Assert.Equal(GuideOperationFailure.InvalidArgument, closedEx.Failure);

        var bogusEx = await Assert.ThrowsAsync<GuideOperationException>(
            async () => await guideRuntime.OpsListBugsAsync("unknown-filter"));
        Assert.Equal(GuideOperationFailure.InvalidArgument, bogusEx.Failure);

        // 启动轻量内网路由验证 OpsForumActions GET /api/forum/bugs 对非法 status 返回 HTTP 400 + BUG_INVALID_ARGUMENT
        var builder = WebApplication.CreateBuilder();
        builder.Environment.EnvironmentName = "Development";
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Services.AddSingleton(guideRuntime);
        builder.Services.AddSingleton(new OpsOptions(true, "/ops", 500, "r40-ops-token"));
        await using var app = builder.Build();
        app.MapGroup("/ops").MapOpsForumActions();
        await app.StartAsync();
        try
        {
            using var http = new HttpClient(new SocketsHttpHandler { UseProxy = false })
            {
                BaseAddress = new Uri(app.Urls.Single()),
            };
            using var resp = await http.GetAsync("/ops/api/forum/bugs?status=CLOSED");
            var body = await resp.Content.ReadAsStringAsync();
            Assert.True(resp.StatusCode == HttpStatusCode.BadRequest, $"Expected 400, got {(int)resp.StatusCode}: {body}");
            using var doc = JsonDocument.Parse(body);
            Assert.Equal("BUG_INVALID_ARGUMENT", doc.RootElement.GetProperty("code").GetString());
        }
        finally
        {
            await app.StopAsync();
        }
    }

    /// <summary>
    /// <c>GA-FIX-20261212-49</c>：验证同一角色多标签页共存（<c>TryAdd</c> 主连接 + <c>TrackSession</c> 副连接，以及仅剩副连接在册）时：
    /// 1) <see cref="WebSocketEndpoint.CompleteChatSendAsync"/> 向发言连接单推可靠回显，同时向发言者副连接及收件人全部共存连接广播 <see cref="WireMessageType.ChatMessage"/>；
    /// 2) <c>GuideRuntime.PushForumSummaryToSession</c> 向全部非机器人共存连接投递 <see cref="WireMessageType.ForumSummary"/>；
    /// 3) <see cref="MailRuntime.PushSummaryToSession"/> 向全部非机器人共存连接投递 <see cref="WireMessageType.MailSummary"/>。
    /// </summary>
    [Fact]
    public async Task MultiTabCoexistingSessions_DeliverChatFrames_ForumSummary_AndMailSummaryToAllTabs()
    {
        var senderId = Guid.NewGuid();
        var peerId = Guid.NewGuid();
        var senderTab1 = new WebSocketSession(senderId, 4);
        var senderTab2 = new WebSocketSession(senderId, 4);
        var peerTab1 = new WebSocketSession(peerId, 4);
        var peerTab2 = new WebSocketSession(peerId, 4);
        foreach (var session in new[] { senderTab1, senderTab2, peerTab1, peerTab2 }) session.CommitHelloAck();

        var sessions = new SessionRegistry();
        Assert.True(sessions.TryAdd(senderTab1));
        sessions.TrackSession(senderTab2);
        Assert.True(sessions.TryAdd(peerTab1));
        sessions.TrackSession(peerTab2);
        Assert.Equal(2, sessions.SnapshotSessions(senderId).Count);
        Assert.Equal(2, sessions.SnapshotSessions(peerId).Count);

        // 1. 传音多标签投递：senderTab1 仅收 1 帧原 requestId 回显，senderTab2、peerTab1、peerTab2 各收 1 帧广播
        var chatReqId = Guid.NewGuid();
        var chatMsg = new ChatMessageDto(Guid.NewGuid().ToString("D"), ChatChannels.World, "", senderId.ToString("D"), "多开道友", "道友安好", 120);
        await WebSocketEndpoint.CompleteChatSendAsync(
            senderTab1,
            sessions,
            chatReqId,
            new ChatSendOutcome(ChatSendStatus.Ok, chatMsg, [senderId, peerId]),
            CancellationToken.None);

        Assert.True(senderTab1.Outbound.TryRead(out var senderEchoBytes));
        Assert.False(senderTab1.Outbound.TryRead(out _));
        var senderEcho = WireEnvelopeCodec.Decode(senderEchoBytes);
        Assert.Equal(WireMessageType.ChatMessage, senderEcho.MessageType);
        Assert.Equal(chatReqId, senderEcho.RequestId);

        foreach (var tab in new[] { senderTab2, peerTab1, peerTab2 })
        {
            Assert.True(tab.Outbound.TryRead(out var broadcastBytes));
            Assert.False(tab.Outbound.TryRead(out _));
            var env = WireEnvelopeCodec.Decode(broadcastBytes);
            Assert.Equal(WireMessageType.ChatMessage, env.MessageType);
            Assert.NotEqual(chatReqId, env.RequestId);
            Assert.True(WireEnvelopeCodec.TryDeserializeJson<ChatMessageDto>(env, out var received));
            Assert.Equal(chatMsg, received);
        }

        // 2. 论坛红点摘要多标签投递（含模拟主连接已移除、仅副连接留存于 _trackedSessions 的场景）
        await using var dummyDataSource = NpgsqlDataSource.Create("Host=127.0.0.1;Port=1;Database=unused;Username=unused;Password=unused;Pooling=false");
        var guideRepo = new PostgresGuideRepository(dummyDataSource);
        var sectionRepo = new PostgresSectionRepository(dummyDataSource, NullLogger<PostgresSectionRepository>.Instance);
        var leaderboards = new LeaderboardRuntime(dummyDataSource, sectionRepo, new NullPlayerRuntime(), null, Catalog, NullLogger<LeaderboardRuntime>.Instance);
        var guideRuntime = new GuideRuntime(guideRepo, leaderboards, Catalog, sessions: sessions);
        var pushForumMethod = typeof(GuideRuntime).GetMethod("PushForumSummaryToSession", BindingFlags.Instance | BindingFlags.NonPublic)!;

        var forumSummary = new ForumSummaryDto(3);
        pushForumMethod.Invoke(guideRuntime, [peerId, forumSummary]);
        foreach (var tab in new[] { peerTab1, peerTab2 })
        {
            Assert.True(tab.Outbound.TryRead(out var forumBytes));
            var env = WireEnvelopeCodec.Decode(forumBytes);
            Assert.Equal(WireMessageType.ForumSummary, env.MessageType);
            Assert.True(WireEnvelopeCodec.TryDeserializeJson<ForumSummaryDto>(env, out var dto));
            Assert.Equal(3, dto!.UnreadQuestionCount);
        }

        // 3. 邮件红点摘要多标签投递
        var mailRuntime = new MailRuntime(new PostgresMailRepository(dummyDataSource), Catalog, sessions);
        var mailSummary = new MailSummaryDto(2, 1);
        mailRuntime.PushSummaryToSession(peerId, mailSummary);
        foreach (var tab in new[] { peerTab1, peerTab2 })
        {
            Assert.True(tab.Outbound.TryRead(out var mailBytes));
            var env = WireEnvelopeCodec.Decode(mailBytes);
            Assert.Equal(WireMessageType.MailSummary, env.MessageType);
            Assert.True(WireEnvelopeCodec.TryDeserializeJson<MailSummaryDto>(env, out var dto));
            Assert.Equal(2, dto!.UnreadCount);
            Assert.Equal(1, dto.ClaimableCount);
        }
    }

    /// <summary>
    /// <c>GA-FIX-20261212-47</c>：验证冷挂机计算节点在常规窗口（&lt; 48h）清理到期 <c>Combat.TalismanCooldowns</c> 时，
    /// 推进 <c>TargetStateVersion</c> 并输出清理后的 <c>Combat</c> 分段，且通过 <see cref="EcsComputeResultVerifier"/> 独立重演校验。
    /// </summary>
    [Fact]
    public async Task ComputeVerifier_AcceptsColdCatchupExpiredTalismanCooldownPruning()
    {
        using var verifier = new EcsComputeResultVerifier(Catalog, verifySampleRate: 1.0);
        var t0Unix = Baseline.ToUnixTimeMilliseconds() / 1000d;

        var playerId = PlayerId.New();
        var accountId = AccountId.New();
        var player = PlayerAggregate.Create(playerId, accountId, "冷算符冷修士", Baseline, Catalog.Fingerprint);
        player.SetPresence(PresenceState.Offline, Baseline);
        player.SkipTutorial();
        PlayerAttributeResolver.Apply(player, Catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.Combat.TalismanCooldowns["item.leiji-talisman"] = t0Unix + 3d;

        var writes = SectionCodec.EncodeAggregate(player, Baseline);
        var sections = writes.ToDictionary(
            w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
            StringComparer.Ordinal);
        var head = new PlayerStateHead(
            playerId.Value,
            player.StateVersion,
            SectionCodec.CurrentSchemaVersion,
            player.LastSimulatedAt,
            Catalog.Fingerprint,
            SectionCodec.ComputeHeadChecksum(sections.Values),
            Baseline);
        var bundle = new PlayerStateBundle(
            new PlayerIdentity(playerId.Value, accountId.Value, player.DisplayName, Baseline),
            head,
            sections,
            []);

        var target = Baseline.AddSeconds(10);
        var jobReq = new ComputeAdvanceJobRequest(
            PostgresComputeJobRepository.DeriveJobId(bundle.Identity.PlayerId, target.ToUnixTimeMilliseconds()),
            bundle.Identity.PlayerId,
            bundle.Identity.AccountId,
            bundle.Identity.DisplayName,
            bundle.Identity.CreatedAt.ToUnixTimeMilliseconds(),
            bundle.Head.StateVersion,
            bundle.Head.LastSimulatedAt.ToUnixTimeMilliseconds(),
            target.ToUnixTimeMilliseconds(),
            bundle.Head.Checksum,
            bundle.Head.GameDataFingerprint,
            bundle.Sections.Values.OrderBy(s => s.SectionKind, StringComparer.Ordinal).Select(ComputeSectionCodec.ToWire).ToArray(),
            [],
            $"cold:{bundle.Identity.PlayerId:D}:{target.ToUnixTimeMilliseconds()}");

        var wireReq = JsonSerializer.SerializeToUtf8Bytes(jobReq, ServerJson.Options);
        var nodeJob = JsonSerializer.Deserialize<NodeJobRequest>(wireReq, WireJson)!;
        var nodeRes = await NodeEngine.AdvanceAsync(nodeJob);
        var wireRes = JsonSerializer.SerializeToUtf8Bytes(nodeRes, WireJson);
        var jobRes = JsonSerializer.Deserialize<ComputeAdvanceJobResult>(wireRes, ServerJson.Options)!;

        Assert.True(jobRes.Success, $"{jobRes.ErrorCode}: {jobRes.ErrorMessage}");
        Assert.Equal(jobReq.SourceStateVersion + 1, jobRes.TargetStateVersion);
        Assert.Contains(jobRes.Sections!, s => s.Kind == PlayerSectionKinds.Combat);

        var verify = await verifier.VerifyAsync(jobReq, jobRes);
        Assert.True(verify.Accepted, verify.Error);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-63</c>：验证 <see cref="PostgresGuideRepository.BuildSafeExcerpt"/> 仅剥离纯视觉媒体标记（<c>img</c>/<c>sticker</c>/Markdown 图片）与 Markdown 控制符，
    /// 完整保留带连字符 ID 的行内实体标记（<c>item</c>/<c>location</c>/<c>order</c>/<c>party</c>/<c>map</c>）供前端多语言还原；
    /// 严守付费帖无导语返回空串防剧透契约，且在 120 字截断边界不会腰斩行内实体标记。
    /// </summary>
    [Fact]
    public void BuildSafeExcerpt_PreservesInlineEntityTags_StripsMediaAndMarkdown_AndProtectsPaidPosts()
    {
        // 1. 免费帖未填导语：保留带连字符 ID 的实体引用，剥离 img / sticker / ![...](...) / # > * `
        var richBody = "# 剑道进阶\n> 推荐携带 {{item:item.leiji-talisman|雷击符}} 前往 {{location:node.cloud-peak|云峰}}，" +
                       "{{img:https://example.com/a.webp}} {{sticker:smile}} ![配图](https://example.com/b.png) `核心` *要点*";
        var excerpt = PostgresGuideRepository.BuildSafeExcerpt("", richBody, unlockPrice: 0d);
        Assert.Contains("{{item:item.leiji-talisman|雷击符}}", excerpt);
        Assert.Contains("{{location:node.cloud-peak|云峰}}", excerpt);
        Assert.DoesNotContain("{{img:", excerpt);
        Assert.DoesNotContain("{{sticker:", excerpt);
        Assert.DoesNotContain("![", excerpt);
        Assert.DoesNotContain("#", excerpt);
        Assert.DoesNotContain("`", excerpt);

        // 2. 显式导语同样经过媒体剥离与空白折叠，同时保留实体标记
        var summaryWithTag = "  求购   {{item:item.juling-formation-disk|聚灵阵盘}}  {{sticker:wave}}  ";
        var summaryExcerpt = PostgresGuideRepository.BuildSafeExcerpt(summaryWithTag, "付费正文绝密内容", unlockPrice: 200d);
        Assert.Equal("求购 {{item:item.juling-formation-disk|聚灵阵盘}}", summaryExcerpt);

        // 3. 付费帖未填导语：严格返回空串，绝不泄露正文中的任何文字或实体标记
        Assert.Equal(string.Empty, PostgresGuideRepository.BuildSafeExcerpt("   ", richBody, unlockPrice: 50d));

        // 4. 120 字截断边界恰落在 {{item:...}} 标签内部时，回退至标签起点再拼省略号，不产出残缺半边花括号
        var prefix = new string('修', 112);
        var boundaryBody = prefix + "{{item:item.leiji-talisman|雷击符}}后续补充说明文字";
        var truncated = PostgresGuideRepository.BuildSafeExcerpt("", boundaryBody, unlockPrice: 0d);
        Assert.Equal(prefix + "…", truncated);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-59</c>：验证冷挂机计算节点（<see cref="DeterministicBatchEngine"/>）与主服重演校验器（<see cref="EcsComputeResultVerifier"/>）
    /// 在单人 PVE 战斗窗内自然边界触发条件型持续消耗品补能时输出逐字节一致的资产差量与状态分段。
    /// </summary>
    [Fact]
    public async Task ComputeVerifier_AcceptsColdCatchupMidWindowConditionalSustainedConsumableRecharge()
    {
        using var verifier = new EcsComputeResultVerifier(Catalog, verifySampleRate: 1.0);
        var combatDef = Catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? Catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var sustainedItem = Catalog.Items.Values.First(it =>
            it.Category == ItemDefinition.CategoryConsumable
            && it.Consumable is { IsContinuous: true, Durable: false, DurationSeconds: >= 20 } c
            && c.UsableInBars.Contains(AutoUseBar.Combat));

        var playerId = PlayerId.New();
        var accountId = AccountId.New();
        var player = PlayerAggregate.Create(playerId, accountId, "冷算阵盘修士", Baseline, Catalog.Fingerprint);
        player.SetPresence(PresenceState.Offline, Baseline);
        player.World.NodeId = nodeId;
        player.SkipTutorial();
        player.Progression.RealmLevel = 15;
        PlayerAttributeResolver.Apply(player, Catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, sustainedItem.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: Catalog);
        using var trigDoc = JsonDocument.Parse("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than","value":99.9}""");
        player.Loadout.ConsumableTriggers[sustainedItem.Id.Value] = [trigDoc.RootElement.Clone()];

        var q = player.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, Catalog.Actions);
        var encDef = SimulationEngine.ResolveCombatEncounterForAction(player, combatDef, 0, Catalog);
        var search = SimulationEngine.CreateCombatSearchState(player, q, encDef, CombatExpeditionPhase.InitialSearch, Catalog, seed: 19L);
        search = search with { PhaseElapsedSeconds = search.PhaseDurationSeconds };
        var seedWallet = new AssetWallet(playerId);
        seedWallet.Credit(new AssetKey(sustainedItem.Id), 3d, "seed");
        var entry = SimulationEngine.PrepareCombatEntry(player, q, combatDef, encDef, search, Catalog, seedWallet, Baseline);
        entry.Battle!.Player.RefreshStats(entry.Battle.Player.Stats with { Evasion = 0 });
        entry.Battle.Enemies[0].RefreshStats(entry.Battle.Enemies[0].Stats with { Accuracy = 1_000_000, AttackPower = Math.Max(20d, entry.Battle.Enemies[0].Stats.AttackPower) });
        q.Expedition = SimulationEngine.CaptureCombatState(entry.Battle, q.Expedition!);

        var writes = SectionCodec.EncodeAggregate(player, Baseline);
        var sections = writes.ToDictionary(
            w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
            StringComparer.Ordinal);
        var head = new PlayerStateHead(
            playerId.Value,
            player.StateVersion,
            SectionCodec.CurrentSchemaVersion,
            player.LastSimulatedAt,
            Catalog.Fingerprint,
            SectionCodec.ComputeHeadChecksum(sections.Values),
            Baseline);
        var assets = new[] { new ComputeAssetBalance(sustainedItem.Id.Value, "", 3d, 0) };
        var target = Baseline.AddSeconds(5);
        var jobReq = new ComputeAdvanceJobRequest(
            PostgresComputeJobRepository.DeriveJobId(playerId.Value, target.ToUnixTimeMilliseconds()),
            playerId.Value,
            accountId.Value,
            player.DisplayName,
            Baseline.ToUnixTimeMilliseconds(),
            head.StateVersion,
            head.LastSimulatedAt.ToUnixTimeMilliseconds(),
            target.ToUnixTimeMilliseconds(),
            head.Checksum,
            head.GameDataFingerprint,
            sections.Values.OrderBy(s => s.SectionKind, StringComparer.Ordinal).Select(ComputeSectionCodec.ToWire).ToArray(),
            assets,
            $"cold:{playerId.Value:D}:{target.ToUnixTimeMilliseconds()}");

        var wireReq = JsonSerializer.SerializeToUtf8Bytes(jobReq, ServerJson.Options);
        var nodeJob = JsonSerializer.Deserialize<NodeJobRequest>(wireReq, WireJson)!;
        var nodeRes = await NodeEngine.AdvanceAsync(nodeJob);
        var wireRes = JsonSerializer.SerializeToUtf8Bytes(nodeRes, WireJson);
        var jobRes = JsonSerializer.Deserialize<ComputeAdvanceJobResult>(wireRes, ServerJson.Options)!;

        Assert.True(jobRes.Success, $"{jobRes.ErrorCode}: {jobRes.ErrorMessage}");
        Assert.Contains(jobRes.AssetDeltas!, d => Math.Abs(d.QuantityDelta + 1d) < 1e-9);
        var verify = await verifier.VerifyAsync(jobReq, jobRes);
        Assert.True(verify.Accepted, verify.Error);
    }

    private sealed class NullPlayerRuntime : IPlayerRuntime
    {
        public int LoadedCount => 0;
        public DateTimeOffset? NextAdvanceBoundaryUtc => null;
#pragma warning disable CS0067
        public event Func<PlayerRuntimeSnapshot, ValueTask>? SnapshotUpdated;
        public event Func<Guid, IReadOnlyList<LogEventDto>, ValueTask>? LogBatchEmitted;
#pragma warning restore CS0067
        public PlayerRuntimeSnapshot? TryGetLoaded(Guid playerId) => null;
        public ValueTask<PlayerRuntimeSnapshot> LoadAsync(Guid playerId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public ValueTask<PlayerRuntimeSnapshot> AttachConnectionAsync(Guid playerId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public ValueTask<PlayerCommandResult> ExecuteAsync(Guid playerId, string command, JsonElement payload, long expectedStateVersion, Guid requestId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public ValueTask FlushAsync(Guid playerId, bool force, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask FlushAllAsync(bool force, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask AdvanceAllAsync(DateTimeOffset target, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask RemoveAsync(Guid playerId, bool flush, DateTimeOffset? offlineSince, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask<PlayerRuntimeSnapshot> MutateOwnedAsync(Guid playerId, Action<PlayerAggregate> mutate, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public IReadOnlyList<LogEventDto> GetRecentLogEvents(Guid playerId) => [];
        public ValueTask<IReadOnlyList<PlayerRuntimeSnapshot>> GetLoadedSnapshotsAsync(CancellationToken cancellationToken = default) => ValueTask.FromResult<IReadOnlyList<PlayerRuntimeSnapshot>>([]);
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}

/// <summary>
/// 第 40 轮 PostgreSQL 集成测试（<c>GA-FIX-20261212-48</c>、<c>GA-FIX-20261212-49</c>）：
/// 1. 验证 <c>migrations/0087_v86_to_v87.sql</c> 单条优先级幂等回填对「先自动采纳、后自动修复（评论或备注）」历史反馈帖归为 <c>fixed</c>，且在 <c>v87</c> 库二次重跑绝不覆盖运维人工改判；
/// 2. 验证真实 PG 下论坛五分类 <c>status</c>/<c>tradeSide</c> 大小写空白归一化过滤、提问回复多标签 <c>ForumSummary</c> 广播以及定时个人传书到点多标签 <c>MailSummary</c> 推送。
/// </summary>
[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class Round40PostgresFixesTests
{
    /// <summary>
    /// <c>GA-FIX-20261212-48</c>：验证 <c>migrations/0087_v86_to_v87.sql</c> 从 <c>v86</c> 升级至 <c>v87</c> 时：
    /// 1) 「先有官方【自动采纳】评论（甚至备注为“已采纳…”）、后有官方【自动修复回复】评论」的历史帖直接归为 <c>fixed</c> 而非锁死在 <c>adopted</c>；
    /// 2) 「先有【自动采纳】评论、后备注改为“已修复…”」的历史帖同样归为 <c>fixed</c>；
    /// 3) 仅含【自动采纳】的历史帖归为 <c>adopted</c>，普通答疑帖保持 <c>resolved</c>；
    /// 4) 升至 <c>v87</c> 后运维人工改判状态再幂等重跑 <c>0087</c> 脚本，人工改判结果保持不变。
    /// </summary>
    [Fact]
    public async Task Migration0087_BackfillsAdoptedThenFixedByPriority_AndRerunsIdempotentlyWithoutOverwritingManualStatus()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("第 40 轮 0087 迁移脚本优先级与幂等集成测试");
        var source = PostgresTestSchema.GetSharedDataSource(connectionString);
        await PostgresTestSchema.EnsureAsync(source);

        var migrationSql = ReadMigration0087SqlBody();
        await using var conn = await source.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        try
        {
            // 在外层事务内回退版本号至 v86，模拟升级前数据库状态（测试结束后整体 Rollback 不污染共享测试库）
            await ExecAsync(conn, tx, """
                INSERT INTO platform.schema_version(version, applied_at) VALUES (86, now()) ON CONFLICT (version) DO NOTHING;
                DELETE FROM platform.schema_version WHERE version > 86;
                """);

            Guid officialId;
            await using (var findBot = new NpgsqlCommand("SELECT player_id FROM identity.players WHERE display_name = '小师妹' LIMIT 1;", conn, tx))
            {
                var existing = await findBot.ExecuteScalarAsync();
                if (existing is Guid foundId)
                {
                    officialId = foundId;
                }
                else
                {
                    officialId = Guid.NewGuid();
                    await ExecAsync(conn, tx,
                        "INSERT INTO identity.accounts VALUES ($1, $2, '\\x00', '\\x00', 100000, 1, now(), now());",
                        officialId, $"bot_xsm_{officialId:N}"[..20]);
                    await ExecAsync(conn, tx,
                        "INSERT INTO identity.players(player_id, account_id, display_name, display_name_normalized, created_at, last_seen_at, status) VALUES ($1, $1, '小师妹', '小师妹', now(), now(), 1);",
                        officialId);
                }
            }

            var authorId = Guid.NewGuid();
            await ExecAsync(conn, tx,
                "INSERT INTO identity.accounts VALUES ($1, $2, '\\x00', '\\x00', 100000, 1, now(), now());",
                authorId, $"u0087_{authorId:N}"[..20]);
            await ExecAsync(conn, tx,
                "INSERT INTO identity.players(player_id, account_id, display_name, display_name_normalized, created_at, last_seen_at, status) VALUES ($1, $1, $2, $2, now(), now(), 1);",
                authorId, $"道友_{authorId:N}"[..12]);

            var t0 = new DateTimeOffset(2026, 12, 10, 0, 0, 0, TimeSpan.Zero);
            var postAdoptedThenFixedReply = Guid.NewGuid();
            var postAdoptedReplyThenFixedNote = Guid.NewGuid();
            var postPureAdopted = Guid.NewGuid();
            var postPlainResolved = Guid.NewGuid();

            await InsertBugPostAsync(conn, tx, postAdoptedThenFixedReply, authorId, "resolved", "已采纳：排期跟进", t0);
            await InsertCommentAsync(conn, tx, postAdoptedThenFixedReply, officialId, "【自动采纳】已收录优化排期。", t0.AddMinutes(5));
            await InsertCommentAsync(conn, tx, postAdoptedThenFixedReply, officialId, "【自动修复回复】已在最新版本闭环修复。", t0.AddMinutes(30));

            await InsertBugPostAsync(conn, tx, postAdoptedReplyThenFixedNote, authorId, "open", "  已修复：热更生效  ", t0);
            await InsertCommentAsync(conn, tx, postAdoptedReplyThenFixedNote, officialId, "【自动采纳】先记录。", t0.AddMinutes(3));

            await InsertBugPostAsync(conn, tx, postPureAdopted, authorId, "open", "", t0);
            await InsertCommentAsync(conn, tx, postPureAdopted, officialId, "【自动采纳】感谢道友建议。", t0.AddMinutes(8));

            await InsertBugPostAsync(conn, tx, postPlainResolved, authorId, "resolved", "机制答疑：符合预期结算", t0);
            await InsertCommentAsync(conn, tx, postPlainResolved, officialId, "此为正常境界压制结算。", t0.AddMinutes(4));

            // 首次执行 0087（v86 -> v87）
            await ExecAsync(conn, tx, migrationSql);

            await using (var verCmd = new NpgsqlCommand("SELECT max(version) FROM platform.schema_version;", conn, tx))
            {
                Assert.Equal(87, Convert.ToInt32(await verCmd.ExecuteScalarAsync()));
            }

            Assert.Equal("fixed", await QueryPostStatusAsync(conn, tx, postAdoptedThenFixedReply));
            Assert.Equal("fixed", await QueryPostStatusAsync(conn, tx, postAdoptedReplyThenFixedNote));
            Assert.Equal("adopted", await QueryPostStatusAsync(conn, tx, postPureAdopted));
            Assert.Equal("resolved", await QueryPostStatusAsync(conn, tx, postPlainResolved));

            await using (var tsCmd = new NpgsqlCommand("SELECT updated_at FROM social.guide_posts WHERE post_id = $1;", conn, tx))
            {
                tsCmd.Parameters.AddWithValue(postAdoptedThenFixedReply);
                await using var reader = await tsCmd.ExecuteReaderAsync();
                Assert.True(await reader.ReadAsync());
                var updatedAt = reader.GetFieldValue<DateTimeOffset>(0);
                Assert.Equal(t0.AddMinutes(30), updatedAt);
            }

            // 模拟升至 v87 后运维人工将两条帖子分别改判为 resolved 与 open，再幂等重跑 0087
            await ExecAsync(conn, tx, "UPDATE social.guide_posts SET status = 'resolved' WHERE post_id = $1;", postAdoptedThenFixedReply);
            await ExecAsync(conn, tx, "UPDATE social.guide_posts SET status = 'open' WHERE post_id = $1;", postPureAdopted);

            await ExecAsync(conn, tx, migrationSql);

            Assert.Equal("resolved", await QueryPostStatusAsync(conn, tx, postAdoptedThenFixedReply));
            Assert.Equal("open", await QueryPostStatusAsync(conn, tx, postPureAdopted));
        }
        finally
        {
            await tx.RollbackAsync();
        }
    }
    /// <summary>
    /// 验证 <see cref="GuideRuntime.ListAsync"/> 与 <see cref="GuideRuntime.OpsListBugsAsync"/> 对大小写及前后空白筛选词条精确命中对应记录，
    /// 以及评论提问帖和 <see cref="MailRuntime.ProcessDueScheduledMailsAsync"/> 对仅存在于 <c>SnapshotSessions</c> 的多标签副连接均能送达实时红点帧。
    /// </summary>
    [Fact]
    public async Task GuideFilteringAndScheduledPersonalMail_NormalizeFiltersAndPushSummariesToSecondaryTabs()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("第 40 轮论坛筛选与多标签推送集成测试");
        var source = PostgresTestSchema.GetSharedDataSource(connectionString);
        await PostgresTestSchema.EnsureAsync(source);

        var catalog = GameDataCatalog.LoadEmbedded();
        var options = new ServerOptions(
            "test", connectionString, 128,
            TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(30),
            64, TimeSpan.FromSeconds(1), TimeSpan.FromDays(30),
            64 * 1024, 128, 1, 0, EnableSchemaBootstrap: false);
        var accounts = new PostgresAccountRepository(
            source, options, NullLogger<PostgresAccountRepository>.Instance, new PostgresOutboxRepository(source),
            new AccountRiskPolicyRegistry(), new AccountRiskHasher("r40-test-pepper"),
            PostgresTestSchema.TestPbkdf2Iterations);

        var authorAcc = $"r40a_{Guid.NewGuid():N}"[..16];
        var helperAcc = $"r40b_{Guid.NewGuid():N}"[..16];
        var regA = await accounts.RegisterAsync(authorAcc, "pass-123456", null, null, new AccountRiskSignals(DeviceId: authorAcc));
        var regB = await accounts.RegisterAsync(helperAcc, "pass-123456", null, null, new AccountRiskSignals(DeviceId: helperAcc));
        Assert.True(regA.Success);
        Assert.True(regB.Success);
        var authorId = regA.PlayerId!.Value;
        var helperId = regB.PlayerId!.Value;

        var sessions = new SessionRegistry();
        var authorPrimary = new WebSocketSession(authorId, 8);
        var authorSecondary = new WebSocketSession(authorId, 8);
        authorPrimary.CommitHelloAck();
        authorSecondary.CommitHelloAck();
        Assert.True(sessions.TryAdd(authorPrimary));
        sessions.TrackSession(authorSecondary);

        var guideRepo = new PostgresGuideRepository(source);
        var sectionRepo = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var leaderboards = new LeaderboardRuntime(source, sectionRepo, new NullPlayerRuntime(), null, catalog, NullLogger<LeaderboardRuntime>.Instance);
        var guide = new GuideRuntime(guideRepo, leaderboards, catalog, sessions: sessions);

        // 1. 发布反馈帖与交易帖，测试大小写/空白归一化查询
        var bugPost = await guide.CreateAsync(authorId, new CreateGuidePostRequest("符箓冷却反馈", null, "测试五分类状态筛选", 0d, ForumBoards.Bug));
        var bugPostId = Guid.Parse(bugPost.PostId);
        await guide.OpsSetBugStatusAsync(bugPostId, " FIXED ", "已修复完成");

        var listFixed = await guide.ListAsync(authorId, "latest", mineOnly: true, board: ForumBoards.Bug, status: "  FiXeD ");
        Assert.Equal(ForumPostStatuses.Fixed, listFixed.StatusFilter);
        Assert.Contains(listFixed.Items, i => i.PostId == bugPost.PostId && i.Status == ForumPostStatuses.Fixed);

        var opsFixed = await guide.OpsListBugsAsync(" FIXED ");
        Assert.Equal(ForumPostStatuses.Fixed, opsFixed.Status);
        Assert.Contains(opsFixed.Items, i => i.PostId == bugPost.PostId);

        var opsAll = await guide.OpsListBugsAsync("  ALL  ");
        Assert.Equal("all", opsAll.Status);

        var tradeBuy = await guide.CreateAsync(authorId, new CreateGuidePostRequest("求购雷击符", null, "长期收购雷击符", 0d, ForumBoards.Trade, " BUY "));
        var listBuy = await guide.ListAsync(authorId, "latest", mineOnly: true, board: ForumBoards.Trade, tradeSide: "  BuY ");
        Assert.Equal(ForumTradeSides.Buy, listBuy.TradeSideFilter);
        Assert.Contains(listBuy.Items, i => i.PostId == tradeBuy.PostId);

        // 2. 提问帖他人回复触发 ForumSummary 同时送达主连接与副连接
        var question = await guide.CreateAsync(authorId, new CreateGuidePostRequest("", null, "请问神行符冷却如何继承？", 0d, ForumBoards.Question));
        await guide.CreateCommentAsync(helperId, Guid.Parse(question.PostId), new CreateForumCommentRequest("通用槽与术法槽共享最高冷却。"));
        Assert.True(authorPrimary.Outbound.TryRead(out var pForum));
        Assert.True(authorSecondary.Outbound.TryRead(out var sForum));
        Assert.Equal(WireMessageType.ForumSummary, WireEnvelopeCodec.Decode(pForum).MessageType);
        Assert.Equal(WireMessageType.ForumSummary, WireEnvelopeCodec.Decode(sForum).MessageType);

        // 3. 定时个人邮件到点派发：移除主连接仅保留 TrackSession 副连接在册时，ProcessDueScheduledMailsAsync 仍成功向副连接推送 MailSummary
        sessions.Remove(authorId, authorPrimary);
        var onlySecondaryTab = new WebSocketSession(authorId, 8);
        onlySecondaryTab.CommitHelloAck();
        sessions.UntrackSession(authorSecondary);
        sessions.TrackSession(onlySecondaryTab);

        var mailRuntime = new MailRuntime(new PostgresMailRepository(source), catalog, sessions);
        var baseNow = DateTimeOffset.UtcNow;
        await mailRuntime.CreateScheduledMailAsync(new OpsCreateScheduledMailRequest(
            MailKind: "personal",
            TargetPlayerId: authorId.ToString("D"),
            TargetDisplayName: null,
            Title: "个人定时飞剑传书",
            Body: "请查收补给。",
            SenderName: "执事堂",
            Attachments: [],
            ScheduledAt: baseNow.AddMinutes(5),
            Recurrence: "once",
            TimeZoneId: "Asia/Shanghai",
            OnlyExistingPlayers: false,
            ExpireDays: 7), nowOverride: baseNow);

        var outcomes = await mailRuntime.ProcessDueScheduledMailsAsync(now: baseNow.AddMinutes(5));
        Assert.Contains(outcomes, o => o.Succeeded && o.PersonalTargetPlayerId == authorId);
        Assert.True(onlySecondaryTab.Outbound.TryRead(out var mailFrame));
        Assert.Equal(WireMessageType.MailSummary, WireEnvelopeCodec.Decode(mailFrame).MessageType);
    }

    private static string ReadMigration0087SqlBody()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "migrations", "0087_v86_to_v87.sql")))
            directory = directory.Parent;
        var path = Path.Combine(
            (directory ?? throw new DirectoryNotFoundException("找不到 0087_v86_to_v87.sql 迁移脚本。")).FullName,
            "migrations",
            "0087_v86_to_v87.sql");
        return File.ReadAllText(path)
            .Replace("\r\n", "\n", StringComparison.Ordinal)
            .Replace("\nBEGIN;\n", "\n", StringComparison.Ordinal)
            .Replace("\nCOMMIT;", "\n", StringComparison.Ordinal);
    }

    private static async Task ExecAsync(NpgsqlConnection conn, NpgsqlTransaction tx, string sql, params object[] args)
    {
        await using var cmd = new NpgsqlCommand(sql, conn, tx);
        foreach (var arg in args)
            cmd.Parameters.AddWithValue(arg);
        await cmd.ExecuteNonQueryAsync();
    }

    private static Task InsertBugPostAsync(
        NpgsqlConnection conn,
        NpgsqlTransaction tx,
        Guid postId,
        Guid authorId,
        string status,
        string resolutionNote,
        DateTimeOffset createdAt) =>
        ExecAsync(
            conn,
            tx,
            """
            INSERT INTO social.guide_posts(post_id, author_id, board, status, title, summary, body, resolution_note, created_at, updated_at)
            VALUES ($1, $2, 'bug', $3, '历史反馈测试帖', '', '测试五分类迁移优先级回填', $4, $5, $5);
            """,
            postId,
            authorId,
            status,
            resolutionNote,
            createdAt);

    private static Task InsertCommentAsync(
        NpgsqlConnection conn,
        NpgsqlTransaction tx,
        Guid postId,
        Guid authorId,
        string body,
        DateTimeOffset createdAt) =>
        ExecAsync(
            conn,
            tx,
            """
            INSERT INTO social.forum_comments(comment_id, post_id, author_id, body, created_at)
            VALUES ($1, $2, $3, $4, $5);
            """,
            Guid.NewGuid(),
            postId,
            authorId,
            body,
            createdAt);

    private static async Task<string> QueryPostStatusAsync(NpgsqlConnection conn, NpgsqlTransaction tx, Guid postId)
    {
        await using var cmd = new NpgsqlCommand("SELECT status FROM social.guide_posts WHERE post_id = $1;", conn, tx);
        cmd.Parameters.AddWithValue(postId);
        return (string)(await cmd.ExecuteScalarAsync())!;
    }

    private sealed class NullPlayerRuntime : IPlayerRuntime
    {
        public int LoadedCount => 0;
        public DateTimeOffset? NextAdvanceBoundaryUtc => null;
#pragma warning disable CS0067
        public event Func<PlayerRuntimeSnapshot, ValueTask>? SnapshotUpdated;
        public event Func<Guid, IReadOnlyList<LogEventDto>, ValueTask>? LogBatchEmitted;
#pragma warning restore CS0067
        public PlayerRuntimeSnapshot? TryGetLoaded(Guid playerId) => null;
        public ValueTask<PlayerRuntimeSnapshot> LoadAsync(Guid playerId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public ValueTask<PlayerRuntimeSnapshot> AttachConnectionAsync(Guid playerId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public ValueTask<PlayerCommandResult> ExecuteAsync(Guid playerId, string command, JsonElement payload, long expectedStateVersion, Guid requestId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public ValueTask FlushAsync(Guid playerId, bool force, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask FlushAllAsync(bool force, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask AdvanceAllAsync(DateTimeOffset target, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask RemoveAsync(Guid playerId, bool flush, DateTimeOffset? offlineSince, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask<PlayerRuntimeSnapshot> MutateOwnedAsync(Guid playerId, Action<PlayerAggregate> mutate, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public IReadOnlyList<LogEventDto> GetRecentLogEvents(Guid playerId) => [];
        public ValueTask<IReadOnlyList<PlayerRuntimeSnapshot>> GetLoadedSnapshotsAsync(CancellationToken cancellationToken = default) => ValueTask.FromResult<IReadOnlyList<PlayerRuntimeSnapshot>>([]);
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}
