using System.Diagnostics;
using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server.Clean;
using Server.Clean.Leaderboards;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 道友攻略板块与角色名片配装付费查阅（TASK-20261124-02）确定性与真实 PostgreSQL 集成测试：
/// 1. 校验万字 Unicode Rune 计数、10% 手续费向下取整、付费帖导语不泄露正文及北京时间零点窗口计算；
/// 2. 校验个人榜 Top 50 发帖资格（排除未上榜与宗门榜）、每日 1 帖硬上限（删帖不退额度，跨零点重置）、
///    付费解锁、自由打赏、热度/打赏双排序与第⑤类白名单账本 guide.reward 沉淀；
/// 3. 校验隐私付费查看角色名片配装（滑点保护、privacy.inspect 结算、当日零点前有效、跨过零点自动恢复隐藏）。
/// </summary>
[Collection("PostgresIntegration")]
public sealed class GuideAndInspectIntegrationTests
{
    private sealed class MutableSimulationClock(DateTimeOffset initialUtc) : IPlayerSimulationClock
    {
        public DateTimeOffset UtcNow { get; set; } = initialUtc;
        public bool IsDeterministic => true;
        public void AdvanceTo(DateTimeOffset target) => UtcNow = target;
    }

    [Fact]
    public void PureRules_Validate10kRunesTaxAndCstMidnightWindow()
    {
        // 含四字节 Emoji 与颜文字的 10,000 字正文合法，10,001 字拒绝。
        var body10k = string.Concat(Enumerable.Repeat("剑😀", 5000));
        Assert.Equal(10_000, GuideRuntime.CountUnicodeRunes(body10k));
        var validated = GuideRuntime.ValidatePostContent("剑修攻略", "导语", body10k, 100d);
        Assert.Equal(100d, validated.UnlockPrice);

        var bodyOver = body10k + "溢";
        var ex = Assert.Throws<GuideOperationException>(() =>
            GuideRuntime.ValidatePostContent("超长攻略", "", bodyOver, 0d));
        Assert.Equal(GuideOperationFailure.InvalidArgument, ex.Failure);

        // 10% 手续费向下取整：9 灵石税 0 实收 9；100 灵石税 10 实收 90。
        Assert.Equal((0d, 9d), PostgresGuideRepository.ComputeTaxAndNet(9d));
        Assert.Equal((10d, 90d), PostgresGuideRepository.ComputeTaxAndNet(100d));

        // 付费帖未填导语时绝不截取泄露正文。
        Assert.Equal("", PostgresGuideRepository.BuildSafeExcerpt("", "核心绝密功法连招", unlockPrice: 50d));
        Assert.Contains("公开心得", PostgresGuideRepository.BuildSafeExcerpt("", "公开心得正文", unlockPrice: 0d));

        // 北京时间 2026-11-24 23:30:00+08:00 (UTC 15:30) -> 当日结束零点为 2026-11-25 00:00:00+08:00 (UTC 16:00)。
        var sampleUtc = new DateTimeOffset(2026, 11, 24, 15, 30, 0, TimeSpan.Zero);
        var (accessDate, nextMidnightUtc) = PostgresGuideRepository.ResolveCstDayWindow(sampleUtc);
        Assert.Equal(new DateOnly(2026, 11, 24), accessDate);
        Assert.Equal(new DateTimeOffset(2026, 11, 24, 16, 0, 0, TimeSpan.Zero), nextMidnightUtc);
    }

    [Fact]
    public void PureRules_SanitizeForumTextAndTeleportAnchorLabel_StripsNullBytesControlCharsAndLoneSurrogates()
    {
        // 1. 论坛文本清洗：剥离 \0、非法控制字符与孤立 UTF-16 代理项，保留 \n、\t 与合法四字节 Emoji
        var dirtyText = "剑道\0心得\u0007\r\n\t第一式😀" + "\uD800" + "收剑" + "\uDC00";
        var cleaned = GuideRuntime.SanitizeForumText(dirtyText);
        Assert.DoesNotContain('\0', cleaned);
        Assert.DoesNotContain('\u0007', cleaned);
        Assert.Equal("剑道心得\n\t第一式😀收剑", cleaned);

        var post = GuideRuntime.ValidatePostContent("青云\0剑诀\u0001", "导\0语", "正\0文\r\n第二行", 0d);
        Assert.Equal("青云剑诀", post.Title);
        Assert.Equal("导语", post.Summary);
        Assert.Equal("正文\n第二行", post.Body);

        var generalBug = GuideRuntime.ValidateGeneralPostContent(ForumBoards.Bug, "采\0集异常", "步骤一\0\r\n\t步骤二", null);
        Assert.Equal("采集异常", generalBug.Title);
        Assert.Equal("步骤一\n\t步骤二", generalBug.Body);

        var comment = GuideRuntime.ValidateCommentBody("好帖\0支持\u001F！");
        Assert.Equal("好帖支持！", comment);

        // 2. 命石传送锚点备注清洗：剥离 \0、控制字符、换行制表符与孤立代理项，并在 Rune 边界安全截断
        var dirtyLabel = "  青云\0山门\r\n\t秘境😀" + "\uD83D" + "  ";
        var cleanLabel = PlayerAggregate.SanitizeTeleportAnchorLabel(dirtyLabel);
        Assert.Equal("青云山门秘境😀", cleanLabel);
        Assert.Null(PlayerAggregate.SanitizeTeleportAnchorLabel("\0\u0007  \r\n"));

        var epoch = new DateTimeOffset(2026, 12, 7, 0, 0, 0, TimeSpan.Zero);
        var player = PlayerAggregate.Create(Domain.Common.PlayerId.New(), Domain.Common.AccountId.New(), "洗字测试", epoch, "fp");
        var anchor = player.SetTeleportAnchor(0, "node.yunxi-village", epoch, 1, "云溪\0客栈\u0003");
        Assert.Equal("云溪客栈", anchor.Label);
    }

    [Fact]
    [Trait("Category", "PostgresIntegration")]
    public async Task GuideLifecycle_EnforcesTop50PersonalRank_DailyLimit_Paywall_Tipping_AndDualSorting()
    {
        var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("道友攻略全链路测试"));
        await PostgresTestSchema.EnsureAsync(source);

        var catalog = GameDataCatalog.LoadEmbedded();
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        // 北京时间 2026-11-24 20:00:00+08:00 (UTC 12:00)
        var clock = new MutableSimulationClock(new DateTimeOffset(2026, 11, 24, 12, 0, 0, TimeSpan.Zero));

        var rankedAuthorId = Guid.NewGuid();
        var secondRankedId = Guid.NewGuid();
        var sectOnlyPlayerId = Guid.NewGuid();
        var viewerId = Guid.NewGuid();
        var sectId = Guid.NewGuid();

        await SeedPlayersAsync(
            source,
            clock.UtcNow,
            sections,
            catalog.Fingerprint,
            (rankedAuthorId, "榜首剑修", 45, 500d, true, 0d),
            (secondRankedId, "丹道大师", 38, 500d, true, 0d),
            (sectOnlyPlayerId, "宗门杂役", 1, 500d, true, 0d),
            (viewerId, "求道散修", 10, 1000d, true, 0d));

        // 构造榜单名次：rankedAuthorId 在境界榜 #1，secondRankedId 在炼丹榜 #2；
        // sectOnlyPlayerId 仅在宗门榜或名次 > 50（51 名），无个人榜 Top 50 资格。
        await using (var conn = await source.OpenConnectionAsync())
        {
            var sectName = $"太初{sectId:N}"[..12];
            await using var batch = new NpgsqlBatch(conn)
            {
                BatchCommands =
                {
                    new NpgsqlBatchCommand("DELETE FROM game.leaderboard_ranks WHERE player_id = ANY($1)")
                    {
                        Parameters = { new NpgsqlParameter { Value = new[] { rankedAuthorId, secondRankedId, sectOnlyPlayerId, viewerId } } }
                    },
                    new NpgsqlBatchCommand("""
                        INSERT INTO game.leaderboard_ranks(player_id, board_id, rank, score, updated_at)
                        VALUES ($1, 'realm', 1, 45, $4),
                               ($2, 'technique.alchemy', 2, 20, $4),
                               ($3, 'realm', 51, 1, $4)
                        """)
                    {
                        Parameters =
                        {
                            new NpgsqlParameter { Value = rankedAuthorId },
                            new NpgsqlParameter { Value = secondRankedId },
                            new NpgsqlParameter { Value = sectOnlyPlayerId },
                            new NpgsqlParameter { Value = clock.UtcNow },
                        }
                    },
                    new NpgsqlBatchCommand("""
                        INSERT INTO social.zongmen(zongmen_id, name, name_normalized, prefix, leader_id, anchor_node_id, created_at)
                        VALUES ($1, $2, $2, '剑', $3, 'node.yunxi-village', $4)
                        """)
                    {
                        Parameters =
                        {
                            new NpgsqlParameter { Value = sectId },
                            new NpgsqlParameter { Value = sectName },
                            new NpgsqlParameter { Value = sectOnlyPlayerId },
                            new NpgsqlParameter { Value = clock.UtcNow },
                        }
                    },
                    new NpgsqlBatchCommand("""
                        INSERT INTO social.zongmen_members(zongmen_id, player_id, role, joined_at)
                        VALUES ($1, $2, 0, $3)
                        """)
                    {
                        Parameters =
                        {
                            new NpgsqlParameter { Value = sectId },
                            new NpgsqlParameter { Value = sectOnlyPlayerId },
                            new NpgsqlParameter { Value = clock.UtcNow },
                        }
                    },
                }
            };
            await batch.ExecuteNonQueryAsync();
        }

        // 未装载预热内存快照时，LeaderboardRuntime 回退直读 game.leaderboard_ranks 表
        var leaderboards = new LeaderboardRuntime(source, sections, new NullPlayerRuntime(), null, catalog, NullLogger<LeaderboardRuntime>.Instance);
        var guideRepo = new PostgresGuideRepository(source);
        var guideRuntime = new GuideRuntime(guideRepo, leaderboards, catalog, clock: clock);

        // 1. 排名 51（未进前 50）且仅在宗门中的玩家无发帖资格
        var unrankedPerms = await guideRuntime.GetPermissionsAsync(sectOnlyPlayerId);
        Assert.False(unrankedPerms.IsRanked);
        Assert.Null(unrankedPerms.TopRank);
        Assert.Equal(1, (await guideRuntime.GetPermissionsAsync(rankedAuthorId)).TopRank?.Rank);
        Assert.False(unrankedPerms.CanCreate);
        var notRankedEx = await Assert.ThrowsAsync<GuideOperationException>(() =>
            guideRuntime.CreateAsync(sectOnlyPlayerId, new CreateGuidePostRequest("越权帖", "", "正文", 0)).AsTask());
        Assert.Equal(GuideOperationFailure.NotRanked, notRankedEx.Failure);

        // 2. 榜首剑修发布付费攻略（解锁价 100 灵石），含内置表情、颜文字与图片直链
        var createdPaid = await guideRuntime.CreateAsync(
            rankedAuthorId,
            new CreateGuidePostRequest(
                "破军一剑流终极指南",
                "筑基期越阶斩妖核心配装导语",
                "# 核心配装\n起手 [微笑] 配合 (๑•̀ㅂ•́)و✧ https://example.com/build.webp",
                UnlockPrice: 100d));
        Assert.False(createdPaid.Locked);
        Assert.Equal(1, createdPaid.ViewCount);
        Assert.NotNull(createdPaid.AuthorTopRank);
        Assert.Equal(1, createdPaid.AuthorTopRank!.Rank);

        // 3. 同日再次发布第 2 篇被每日限额拦截
        var quotaEx = await Assert.ThrowsAsync<GuideOperationException>(() =>
            guideRuntime.CreateAsync(rankedAuthorId, new CreateGuidePostRequest("同日第二篇", "", "正文", 0)).AsTask());
        Assert.Equal(GuideOperationFailure.DailyQuotaExceeded, quotaEx.Failure);

        // 4. 第二位上榜修士发布免费高赞攻略（用于对比热度排序 vs 打赏排序）
        var createdFree = await guideRuntime.CreateAsync(
            secondRankedId,
            new CreateGuidePostRequest("炼丹冲级省材攻略", "", "免费公开正文", UnlockPrice: 0d));
        var freePostId = Guid.Parse(createdFree.PostId);
        var duplicateLikes = await Task.WhenAll(Enumerable.Range(0, 4)
            .Select(_ => guideRuntime.SetLikeAsync(viewerId, freePostId, true).AsTask()));
        Assert.All(duplicateLikes, like => Assert.Equal(1, like.LikeCount));
        Assert.Equal(0, (await guideRuntime.SetLikeAsync(viewerId, freePostId, false)).LikeCount);
        Assert.Equal(0, (await guideRuntime.SetLikeAsync(viewerId, freePostId, false)).LikeCount);
        await guideRuntime.SetLikeAsync(viewerId, Guid.Parse(createdFree.PostId), true);
        await guideRuntime.SetLikeAsync(rankedAuthorId, Guid.Parse(createdFree.PostId), true);
        await guideRuntime.SetLikeAsync(sectOnlyPlayerId, Guid.Parse(createdFree.PostId), true);
        var byHeat = await guideRuntime.ListAsync(viewerId, "hot", mineOnly: false);
        Assert.Equal([createdFree.PostId, createdPaid.PostId], byHeat.Items.Select(i => i.PostId)
            .Where(id => id == createdPaid.PostId || id == createdFree.PostId));
        Assert.Equal(3, byHeat.Items.Single(i => i.PostId == createdFree.PostId).LikeCount);

        // 5. 未解锁读者查看付费帖：locked=true 且 body 严格为 null，不泄露正文
        var lockedView = await guideRuntime.GetDetailAsync(viewerId, Guid.Parse(createdPaid.PostId));
        Assert.True(lockedView.Locked);
        Assert.Null(lockedView.Body);
        Assert.Equal("筑基期越阶斩妖核心配装导语", lockedView.Summary);

        // 6. 读者支付 100 灵石永久解锁付费帖，再追加打赏 200 灵石（共付 300，作者实得 90 + 180 = 270）
        var unlockedView = await guideRuntime.UnlockAsync(
            viewerId,
            Guid.Parse(createdPaid.PostId),
            new UnlockGuidePostRequest("req-unlock-1", ExpectedPrice: 100d));
        Assert.False(unlockedView.Locked);
        Assert.Contains("https://example.com/build.webp", unlockedView.Body);

        // 已支付重试、查看免费帖和作者本人查看均无需再扣款，单连接池中也必须能返回详情。
        var settings = new NpgsqlConnectionStringBuilder(PostgresTestSchema.RequireConnectionString("攻略单连接重复解锁"))
        {
            MaxPoolSize = 1, MinPoolSize = 0, Timeout = 3
        };
        await using (var single = NpgsqlDataSource.Create(settings.ConnectionString))
        {
            var singleRepo = new PostgresGuideRepository(single);
            var paidId = Guid.Parse(createdPaid.PostId);
            var replay = await singleRepo.UnlockPostAsync(paidId, viewerId, 100d, clock.UtcNow);
            Assert.False(replay.NewlyPaid);
            Assert.Equal(unlockedView.Body, replay.Row.Body);
            Assert.Equal(unlockedView.ViewCount, replay.Row.ViewCount);
            var free = await singleRepo.UnlockPostAsync(Guid.Parse(createdFree.PostId), viewerId, 0d, clock.UtcNow);
            Assert.False(free.NewlyPaid);
            Assert.Equal(createdFree.Body, free.Row.Body);
            var owner = await singleRepo.UnlockPostAsync(paidId, rankedAuthorId, 0d, clock.UtcNow);
            Assert.False(owner.NewlyPaid);
            Assert.Equal(createdPaid.Body, owner.Row.Body);
        }
        Assert.Equal(900d, await ReadSpiritStonesAsync(source, viewerId));
        Assert.Equal(590d, await ReadSpiritStonesAsync(source, rankedAuthorId));

        var tipRes = await guideRuntime.TipAsync(
            viewerId,
            Guid.Parse(createdPaid.PostId),
            new TipGuidePostRequest("req-tip-1", Amount: 200d));
        Assert.Equal(300d, tipRes.TotalRewardStones);
        Assert.Equal(1, tipRes.TipperCount);

        Assert.Equal(700d, await ReadSpiritStonesAsync(source, viewerId));
        Assert.Equal(770d, await ReadSpiritStonesAsync(source, rankedAuthorId));

        // 7. 排序对比：reward 打赏排序下 300 灵石的付费帖排在 0 灵石的免费帖前面
        var byReward = await guideRuntime.ListAsync(viewerId, "reward", mineOnly: false);
        var targetIdsInReward = byReward.Items
            .Where(i => i.PostId == createdPaid.PostId || i.PostId == createdFree.PostId)
            .Select(i => i.PostId)
            .ToArray();
        Assert.Equal([createdPaid.PostId, createdFree.PostId], targetIdsInReward);

        // 8. 删帖不退当日额度；跨过北京时间次日零点后恢复可发布
        await guideRuntime.DeleteAsync(secondRankedId, Guid.Parse(createdFree.PostId));
        var afterDeleteEx = await Assert.ThrowsAsync<GuideOperationException>(() =>
            guideRuntime.CreateAsync(secondRankedId, new CreateGuidePostRequest("删后重发", "", "正文", 0)).AsTask());
        Assert.Equal(GuideOperationFailure.DailyQuotaExceeded, afterDeleteEx.Failure);

        // 拨至北京时间次日 00:05:00+08:00 (UTC 16:05)
        clock.AdvanceTo(new DateTimeOffset(2026, 11, 24, 16, 5, 0, TimeSpan.Zero));
        var nextDayPost = await guideRuntime.CreateAsync(
            secondRankedId,
            new CreateGuidePostRequest("次日新篇", "", "跨零点恢复额度", 0));
        Assert.Equal("次日新篇", nextDayPost.Title);
    }

    [Fact]
    [Trait("Category", "PostgresIntegration")]
    public async Task ForumHttp_CachesOnlyIdenticalAuthorizedViews_AndKeepsReadingSideEffects()
    {
        var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("论坛条件请求"));
        await PostgresTestSchema.EnsureAsync(source);
        var catalog = GameDataCatalog.LoadEmbedded();
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var clock = new MutableSimulationClock(new DateTimeOffset(2026, 12, 7, 2, 0, 0, TimeSpan.Zero));
        var author = Guid.NewGuid();
        var reader = Guid.NewGuid();
        await SeedPlayersAsync(source, clock.UtcNow, sections, catalog.Fingerprint,
            (author, "攻略作者", 25, 100d, true, 0d), (reader, "未付费读者", 10, 100d, true, 0d));
        var repo = new PostgresGuideRepository(source);
        var ranks = new LeaderboardRuntime(source, sections, new NullPlayerRuntime(), null, catalog, NullLogger<LeaderboardRuntime>.Instance);
        var sessions = new SessionRegistry();
        var authorTab = new WebSocketSession(author, 8);
        authorTab.CommitHelloAck();
        Assert.True(sessions.TryAdd(authorTab));
        var runtime = new GuideRuntime(repo, ranks, catalog, clock: clock, sessions: sessions);
        var post = await repo.CreatePostAsync(author, "长攻略", "导语", new string('道', 10_000), 10d, clock.UtcNow);
        // 冷启动时榜单尚未进内存。按当前调用链记录真实 Npgsql 命令，避免把并行测试算入。
        var summaryReads = await CountDatabaseCallsAsync(() => runtime.GetForumSummaryAsync(author).AsTask());
        var permissionReads = await CountDatabaseCallsAsync(() => runtime.GetPermissionsAsync(author).AsTask());
        var listReads = await CountDatabaseCallsAsync(() => runtime.ListAsync(author, "hot", mineOnly: true).AsTask());
        Assert.Equal((1, 2, 3), (summaryReads, permissionReads, listReads));
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Services.AddAuthentication();
        builder.Services.AddAuthorization();
        builder.Services.AddSingleton(runtime);
        await using var app = builder.Build();
        app.Use(async (context, next) =>
        {
            context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("player_id", context.Request.Headers["X-Test-Player"].ToString())], "test"));
            await next();
        });
        app.UseAuthorization();
        GuideEndpoints.Map(app);
        await app.StartAsync();
        using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single() + "/api/v1/") };

        async Task<(string Tag, string Body)> ReadAsync(Guid player, string path, string? tag = null, HttpStatusCode status = HttpStatusCode.OK)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            request.Headers.Add("X-Test-Player", player.ToString("D"));
            if (tag is not null) request.Headers.IfNoneMatch.ParseAdd(tag);
            using var response = await client.SendAsync(request);
            Assert.Equal(status, response.StatusCode);
            Assert.True(response.Headers.CacheControl is { Private: true, NoStore: true });
            return (response.Headers.ETag?.ToString() ?? "", await response.Content.ReadAsStringAsync());
        }

        var list = await ReadAsync(author, "guides?mine=true");
        Assert.NotEmpty(list.Tag);
        using var firstPage = JsonDocument.Parse(list.Body);
        Assert.Equal(["items", "permissions", "totalCount"], firstPage.RootElement.EnumerateObject()
            .Select(property => property.Name).Order(StringComparer.Ordinal));
        var card = firstPage.RootElement.GetProperty("items")[0];
        foreach (var field in new[] { "body", "board", "resolutionNote", "resolvedAt", "updatedAt", "hotScore", "tipperCount", "authorTopRank" })
            Assert.False(card.TryGetProperty(field, out _), field);
        Assert.Empty((await ReadAsync(author, "guides?mine=true", list.Tag, HttpStatusCode.NotModified)).Body);
        var beyond = await ReadAsync(author, "guides?mine=true&offset=1");
        Assert.Empty(beyond.Tag);
        using var emptyPage = JsonDocument.Parse(beyond.Body);
        Assert.Equal(1, emptyPage.RootElement.GetProperty("totalCount").GetInt32());
        Assert.Equal(0, emptyPage.RootElement.GetProperty("items").GetArrayLength());
        var path = $"guides/{post.PostId:D}";
        var own = await ReadAsync(author, path);
        Assert.Contains(post.Body, own.Body);
        Assert.Empty((await ReadAsync(author, path, own.Tag, HttpStatusCode.NotModified)).Body);
        var locked = await ReadAsync(reader, path, own.Tag);
        Assert.NotEqual(own.Tag, locked.Tag);
        Assert.DoesNotContain(post.Body, locked.Body);
        await runtime.UnlockAsync(reader, post.PostId, new UnlockGuidePostRequest("http-unlock", 10d));
        var paid = await ReadAsync(reader, path, locked.Tag);
        Assert.Contains(post.Body, paid.Body);
        Assert.Empty((await ReadAsync(reader, path, paid.Tag, HttpStatusCode.NotModified)).Body);
        Assert.Equal(2, (await runtime.GetDetailAsync(reader, post.PostId)).ViewCount);
        var question = await runtime.CreateAsync(author, new CreateGuidePostRequest("", null, "如何提升修为？", 0d, ForumBoards.Question));
        var questionId = Guid.Parse(question.PostId);
        var before = await ReadAsync(author, $"guides/{questionId:D}");
        Assert.False(authorTab.Outbound.TryRead(out _));
        await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => runtime.GetDetailAsync(reader, questionId).AsTask()));
        Assert.Equal(2, (await runtime.GetDetailAsync(reader, questionId)).ViewCount);
        await runtime.CreateCommentAsync(reader, questionId, new CreateForumCommentRequest("可以修炼。"));
        Assert.True(authorTab.Outbound.TryRead(out var unread));
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<ForumSummaryDto>(WireEnvelopeCodec.Decode(unread), out var pending));
        Assert.Equal(1, pending!.UnreadQuestionCount);
        Assert.Equal(1, (await runtime.GetForumSummaryAsync(author)).UnreadQuestionCount);
        var after = await ReadAsync(author, $"guides/{questionId:D}", before.Tag);
        Assert.True(authorTab.Outbound.TryRead(out var cleared));
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<ForumSummaryDto>(WireEnvelopeCodec.Decode(cleared), out var confirmed));
        Assert.Equal(0, confirmed!.UnreadQuestionCount);
        Assert.Contains("可以修炼。", after.Body);
        using var questionView = JsonDocument.Parse(after.Body);
        var reply = questionView.RootElement.GetProperty("comments")[0];
        Assert.Equal(["authorAvatar", "authorId", "authorName", "body", "commentId", "createdAt"],
            reply.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
        Assert.False(questionView.RootElement.TryGetProperty("acceptedResponderId", out _));
        Assert.False(questionView.RootElement.TryGetProperty("isUnlocked", out _));
        Assert.Equal(0, (await runtime.GetForumSummaryAsync(author)).UnreadQuestionCount);
        var detailReads = await CountDatabaseCallsAsync(() => runtime.GetDetailAsync(author, questionId).AsTask());
        Assert.Equal(5, detailReads);
        Assert.False(authorTab.Outbound.TryRead(out _));

        var unavailable = Guid.NewGuid();
        Assert.Equal(0, (await runtime.GetForumSummaryAsync(unavailable)).UnreadQuestionCount);
        var missing = await Assert.ThrowsAsync<GuideOperationException>(() => runtime.GetPermissionsAsync(unavailable).AsTask());
        Assert.Equal(GuideOperationFailure.NotFound, missing.Failure);

        // 角色在发帖后被转为机器人也不能操作旧帖。
        sessions.Remove(author, authorTab);
        await runtime.CreateCommentAsync(reader, questionId, new CreateForumCommentRequest("还有新回复。"));
        Assert.Equal(1, (await runtime.GetForumSummaryAsync(author)).UnreadQuestionCount);
        await using var markBot = source.CreateCommand("UPDATE identity.accounts SET is_bot = true WHERE account_id = $1");
        markBot.Parameters.AddWithValue(author);
        Assert.Equal(1, await markBot.ExecuteNonQueryAsync());
        Assert.Equal(0, (await runtime.GetForumSummaryAsync(author)).UnreadQuestionCount);
        var bot = await runtime.GetPermissionsAsync(author);
        Assert.True(bot.IsBot);
        Assert.False(bot.CanCreate);
        Assert.False(bot.CanCreateGeneral);
        Assert.Equal(0, bot.UnreadQuestionCount);
        Assert.Equal(0, bot.GeneralTodayPublishedCount);
        Assert.Equal(0, bot.GeneralWeekPublishedCount);
        Assert.Equal(bot, (await runtime.ListAsync(author, "hot", mineOnly: true)).Permissions);
        var restricted = await Assert.ThrowsAsync<GuideOperationException>(() => runtime.DeleteAsync(author, questionId).AsTask());
        Assert.Equal(GuideOperationFailure.BotRestricted, restricted.Failure);
        Assert.NotNull(await repo.GetPostMetaAsync(questionId));
    }

    private static async Task<int> CountDatabaseCallsAsync(Func<Task> run)
    {
        using var scope = new Activity("forum-read").Start();
        int count = 0;
        using var listener = new ActivityListener
        {
            ShouldListenTo = source => source.Name == "Npgsql",
            Sample = (ref ActivityCreationOptions<ActivityContext> _) => ActivitySamplingResult.AllData,
            ActivityStarted = activity =>
            {
                if (activity.Kind == ActivityKind.Client && activity.TraceId == scope.TraceId)
                    Interlocked.Increment(ref count);
            }
        };
        ActivitySource.AddActivityListener(listener);
        await run();
        return count;
    }

    [Fact]
    [Trait("Category", "PostgresIntegration")]
    public async Task PaidLoadoutInspection_UnlocksUntilBeijingMidnight_AndExpiresAfterZeroHour()
    {
        var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("名片配装付费查阅测试"));
        await PostgresTestSchema.EnsureAsync(source);

        var catalog = GameDataCatalog.LoadEmbedded();
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        // 北京时间 2026-11-24 23:50:00+08:00 (UTC 15:50)
        var clock = new MutableSimulationClock(new DateTimeOffset(2026, 11, 24, 15, 50, 0, TimeSpan.Zero));

        var targetId = Guid.NewGuid();
        var viewerId = Guid.NewGuid();

        await SeedPlayersAsync(
            source,
            clock.UtcNow,
            sections,
            catalog.Fingerprint,
            (targetId, "隐世高人", 35, 100d, false, 80d),
            (viewerId, "观摩道友", 20, 500d, true, 0d));

        var socialRepo = new PostgresSocialRepository(source);
        var chatRepo = new PostgresChatRepository(source);
        var presence = new OnlinePresenceRegistry();
        var runtimeStub = new NullPlayerRuntime();
        var valuation = new PartyValuationService(runtimeStub, sections, null, catalog);
        var chatRuntime = new ChatRuntime(chatRepo, socialRepo, presence);
        var guideRepo = new PostgresGuideRepository(source);
        var leaderboards = new LeaderboardRuntime(source, sections, runtimeStub, null, catalog, NullLogger<LeaderboardRuntime>.Instance);
        var assetRepo = new PostgresAssetRepository(source);

        var socialRuntime = new SocialRuntime(
            socialRepo,
            presence,
            valuation,
            chatRuntime,
            catalog,
            NullLogger<SocialRuntime>.Instance,
            simulationClock: clock,
            sections: sections,
            assetBalances: assetRepo,
            guides: guideRepo);

        var guideRuntime = new GuideRuntime(
            guideRepo,
            leaderboards,
            catalog,
            sectionRepository: sections,
            clock: clock);

        // 1. 付费前查询名片：配装隐藏，且返回查阅价格 80 灵石
        var hiddenCard = await socialRuntime.BuildPlayerCardAsync(viewerId, new PlayerCardRequestDto("req-1", targetId.ToString("D")));
        Assert.True(hiddenCard.LoadoutHidden);
        Assert.Equal(80d, hiddenCard.LoadoutInspectPrice);
        Assert.Null(hiddenCard.Equipment);

        // 2. 防涨价滑点校验：客户端预期 50 < 实际 80 时拒绝扣款
        var priceEx = await Assert.ThrowsAsync<GuideOperationException>(() =>
            guideRuntime.UnlockPlayerLoadoutAsync(viewerId, targetId, new UnlockPlayerLoadoutRequest("req-low", 50d)).AsTask());
        Assert.Equal(GuideOperationFailure.PriceChanged, priceEx.Failure);

        // 3. 按 80 灵石付费解锁（访客 -80 -> 420，目标 +72 -> 172）
        var unlockResp = await guideRuntime.UnlockPlayerLoadoutAsync(
            viewerId,
            targetId,
            new UnlockPlayerLoadoutRequest("req-ok", 80d));
        Assert.Equal(80d, unlockResp.PaidStones);
        Assert.Equal(72d, unlockResp.TargetReceivedStones);
        Assert.Equal(420d, await ReadSpiritStonesAsync(source, viewerId));
        Assert.Equal(172d, await ReadSpiritStonesAsync(source, targetId));

        // 4. 北京时间当日 23:59:59+08:00 (UTC 15:59:59) 仍可查看完整配装
        clock.AdvanceTo(new DateTimeOffset(2026, 11, 24, 15, 59, 59, TimeSpan.Zero));
        var unlockedCard = await socialRuntime.BuildPlayerCardAsync(viewerId, new PlayerCardRequestDto("req-2", targetId.ToString("D")));
        Assert.False(unlockedCard.LoadoutHidden);
        Assert.NotNull(unlockedCard.Equipment);
        Assert.NotNull(unlockedCard.LoadoutUnlockedUntilUnixSeconds);

        // 5. 跨过北京时间当日零点（2026-11-25 00:00:01+08:00 / UTC 16:00:01），授权立即失效，恢复隐藏态
        clock.AdvanceTo(new DateTimeOffset(2026, 11, 24, 16, 0, 1, TimeSpan.Zero));
        var expiredCard = await socialRuntime.BuildPlayerCardAsync(viewerId, new PlayerCardRequestDto("req-3", targetId.ToString("D")));
        Assert.True(expiredCard.LoadoutHidden);
        Assert.Equal(80d, expiredCard.LoadoutInspectPrice);
        Assert.Null(expiredCard.Equipment);
    }

    private static async Task SeedPlayersAsync(
        NpgsqlDataSource source,
        DateTimeOffset now,
        PostgresSectionRepository sections,
        string fingerprint,
        params (Guid Id, string Name, int Realm, double Stones, bool PublicLoadout, double InspectPrice)[] specs)
    {
        var allWrites = new List<SectionWrite>();
        await using (var conn = await source.OpenConnectionAsync())
        {
            foreach (var spec in specs)
            {
                await using var batch = new NpgsqlBatch(conn)
                {
                    BatchCommands =
                    {
                        new NpgsqlBatchCommand("""
                            INSERT INTO identity.accounts(account_id, login_normalized, password_hash, password_salt, password_iterations, created_at, updated_at, is_bot)
                            VALUES ($1, $2, '\x00'::bytea, '\x00'::bytea, 100000, $3, $3, false)
                            """)
                        {
                            Parameters =
                            {
                                new NpgsqlParameter { Value = spec.Id },
                                new NpgsqlParameter { Value = $"login_{spec.Id:N}" },
                                new NpgsqlParameter { Value = now },
                            }
                        },
                        new NpgsqlBatchCommand("""
                            INSERT INTO identity.players(player_id, account_id, display_name, display_name_normalized, created_at, last_seen_at, status)
                            VALUES ($1, $1, $2, $3, $4, $4, 1)
                            """)
                        {
                            Parameters =
                            {
                                new NpgsqlParameter { Value = spec.Id },
                                new NpgsqlParameter { Value = spec.Name },
                                new NpgsqlParameter { Value = $"NAME_{spec.Id:N}" },
                                new NpgsqlParameter { Value = now },
                            }
                        },
                        new NpgsqlBatchCommand("""
                            INSERT INTO economy.player_asset_balances(player_id, asset_id, variant, quantity, version, updated_at)
                            VALUES ($1, 'currency.spirit-stone', '', $2, 1, $3)
                            """)
                        {
                            Parameters =
                            {
                                new NpgsqlParameter { Value = spec.Id },
                                new NpgsqlParameter { Value = spec.Stones },
                                new NpgsqlParameter { Value = now },
                            }
                        },
                    }
                };
                await batch.ExecuteNonQueryAsync();

                var agg = PlayerAggregate.Create(new(spec.Id), new(spec.Id), spec.Name, now, fingerprint);
                agg.Progression.RealmLevel = spec.Realm;
                agg.SetLoadoutPrivacy(spec.PublicLoadout, spec.InspectPrice);
                allWrites.AddRange(SectionCodec.EncodeAggregateFull(agg.ExportState(), now));
            }
        }

        await sections.EnqueueSectionsAsync(allWrites);
        await sections.FlushPendingAsync(256, TimeSpan.FromSeconds(30));
    }

    private static async Task<double> ReadSpiritStonesAsync(NpgsqlDataSource source, Guid playerId)
        => await ReadAssetBalanceAsync(source, playerId, PostgresGuideRepository.SpiritStoneAssetId);

    private static async Task<double> ReadAssetBalanceAsync(NpgsqlDataSource source, Guid playerId, string assetId)
    {
        await using var conn = await source.OpenConnectionAsync();
        await using var cmd = new NpgsqlCommand("""
            SELECT COALESCE((
                SELECT quantity FROM economy.player_asset_balances
                WHERE player_id = $1 AND asset_id = $2 AND variant = ''
            ), 0)
            """, conn);
        cmd.Parameters.AddWithValue(playerId);
        cmd.Parameters.AddWithValue(assetId);
        return Convert.ToDouble(await cmd.ExecuteScalarAsync() ?? 0d);
    }

    private static async Task SeedAssetBalanceAsync(NpgsqlDataSource source, Guid playerId, string assetId, double amount, DateTimeOffset now)
    {
        await using var conn = await source.OpenConnectionAsync();
        await using var cmd = new NpgsqlCommand("""
            INSERT INTO economy.player_asset_balances(player_id, asset_id, variant, quantity, version, updated_at)
            VALUES ($1, $2, '', $3, 1, $4)
            ON CONFLICT (player_id, asset_id, variant) DO UPDATE
                SET quantity = EXCLUDED.quantity,
                    version = economy.player_asset_balances.version + 1,
                    updated_at = EXCLUDED.updated_at
            """, conn);
        cmd.Parameters.AddWithValue(playerId);
        cmd.Parameters.AddWithValue(assetId);
        cmd.Parameters.AddWithValue(amount);
        cmd.Parameters.AddWithValue(now);
        await cmd.ExecuteNonQueryAsync();
    }

    [Fact]
    public void ForumPureRules_ValidateQuestion200Runes_AndCstMondayWeekStart()
    {
        // 提问单次最多 200 字（Unicode Rune），201 字拒绝。
        var q200 = new string('问', 200);
        var (title, body, side) = GuideRuntime.ValidateGeneralPostContent(ForumBoards.Question, "", q200, null);
        Assert.Equal(200, GuideRuntime.CountUnicodeRunes(body));
        Assert.Null(side);
        Assert.True(GuideRuntime.CountUnicodeRunes(title) <= GuideRuntime.MaxQuestionTitleRunes + 1);

        var overEx = Assert.Throws<GuideOperationException>(() =>
            GuideRuntime.ValidateGeneralPostContent(ForumBoards.Question, "", q200 + "超", null));
        Assert.Equal(GuideOperationFailure.InvalidArgument, overEx.Failure);

        // 交易帖必须选择 buy 或 sell。
        var badTradeEx = Assert.Throws<GuideOperationException>(() =>
            GuideRuntime.ValidateGeneralPostContent(ForumBoards.Trade, "收购玄铁", "价格私聊", "invalid"));
        Assert.Equal(GuideOperationFailure.InvalidArgument, badTradeEx.Failure);

        // 北京时间 2026-12-06（周日）23:30+08:00 -> 周一为 2026-11-30；跨过零点到 2026-12-07（周一）00:05+08:00 -> 周一为 2026-12-07。
        var sundayNightUtc = new DateTimeOffset(2026, 12, 6, 15, 30, 0, TimeSpan.Zero);
        var mondayMorningUtc = new DateTimeOffset(2026, 12, 6, 16, 5, 0, TimeSpan.Zero);
        Assert.Equal(new DateOnly(2026, 11, 30), PostgresGuideRepository.ResolveCstWeekStart(sundayNightUtc));
        Assert.Equal(new DateOnly(2026, 12, 7), PostgresGuideRepository.ResolveCstWeekStart(mondayMorningUtc));
    }

    [Fact]
    [Trait("Category", "PostgresIntegration")]
    public async Task ForumLifecycle_EnforcesSharedQuota_QuestionAcceptCooldown_TradableMeritOnly_RedDot_BugAndTradeApis()
    {
        var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("道友论坛全链路测试"));
        await PostgresTestSchema.EnsureAsync(source);

        var catalog = GameDataCatalog.LoadEmbedded();
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        // 北京时间 2026-12-07（周一）10:00:00+08:00 (UTC 02:00)
        var clock = new MutableSimulationClock(new DateTimeOffset(2026, 12, 7, 2, 0, 0, TimeSpan.Zero));

        var askerA = Guid.NewGuid();
        var responderB = Guid.NewGuid();
        var askerC = Guid.NewGuid();

        await SeedPlayersAsync(
            source,
            clock.UtcNow,
            sections,
            catalog.Fingerprint,
            (askerA, "问道甲", 12, 500d, true, 0d),
            (responderB, "解惑乙", 35, 500d, true, 0d),
            (askerC, "问道丙", 15, 500d, true, 0d));

        // 仅给 askerA 发放绑定功德 500，流通功德为 0，验证手动打赏严禁使用绑定功德。
        await SeedAssetBalanceAsync(source, askerA, PostgresGuideRepository.BoundMeritAssetId, 500d, clock.UtcNow);

        var leaderboards = new LeaderboardRuntime(source, sections, new NullPlayerRuntime(), null, catalog, NullLogger<LeaderboardRuntime>.Instance);
        var guideRepo = new PostgresGuideRepository(source);
        var runtime = new GuideRuntime(guideRepo, leaderboards, catalog, new NullPlayerRuntime(), sections, clock);

        // 1. 提问发帖、未读红点点亮与查看熄灭、采纳结帖系统发 10 绑定功德 + A-B 每日冷却 + C-B 不受限 + 结帖禁评
        var q1 = await runtime.CreateAsync(askerA, new CreateGuidePostRequest("", null, "练气十层如何快速突破筑基？", 0d, ForumBoards.Question));
        Assert.Equal(ForumBoards.Question, q1.Board);
        Assert.Equal(ForumPostStatuses.Open, q1.Status);
        Assert.Equal(1, q1.ViewCount);
        Assert.Equal(0, (await runtime.GetForumSummaryAsync(askerA)).UnreadQuestionCount);

        // 帖主自评不亮红点
        await runtime.CreateCommentAsync(askerA, Guid.Parse(q1.PostId), new CreateForumCommentRequest("补充：当前灵根为木火双灵根"));
        Assert.Equal(0, (await runtime.GetForumSummaryAsync(askerA)).UnreadQuestionCount);

        // B 回复 -> A 红点立即亮起（1）
        var bReply1 = await runtime.CreateCommentAsync(responderB, Guid.Parse(q1.PostId), new CreateForumCommentRequest("先把内功与根基补齐，再去苍梧采集凝练。"));
        Assert.Equal(1, (await runtime.GetForumSummaryAsync(askerA)).UnreadQuestionCount);
        var qListBeforeRead = await runtime.ListAsync(askerA, null, mineOnly: true, board: ForumBoards.Question);
        Assert.True(qListBeforeRead.Items.Single(i => i.PostId == q1.PostId).HasUnreadReplies);

        // A 点开详情 -> 红点熄灭
        var q1DetailRead = await runtime.GetDetailAsync(askerA, Guid.Parse(q1.PostId));
        Assert.Equal(q1.ViewCount, q1DetailRead.ViewCount);
        Assert.Equal(0, q1DetailRead.ForumSummary?.UnreadQuestionCount);
        Assert.Equal(0, (await runtime.GetForumSummaryAsync(askerA)).UnreadQuestionCount);

        // 尝试仅用绑定功德打赏流通功德 -> 拒绝且绑定功德不被扣
        var noTradableEx = await Assert.ThrowsAsync<GuideOperationException>(async () =>
            await runtime.TipCommentMeritAsync(askerA, Guid.Parse(q1.PostId), Guid.Parse(bReply1.CommentId), new TipForumCommentMeritRequest("merit-tip-fail-1", 10d)));
        Assert.Equal(GuideOperationFailure.InsufficientMerit, noTradableEx.Failure);
        Assert.Equal(500d, await ReadAssetBalanceAsync(source, askerA, PostgresGuideRepository.BoundMeritAssetId));

        // 注入 100 流通功德给 A，采纳 B 回答并附带打赏 100 流通功德（10% 扣税实得 90）
        await SeedAssetBalanceAsync(source, askerA, PostgresGuideRepository.TradableMeritAssetId, 100d, clock.UtcNow);
        var accept1 = await runtime.AcceptQuestionCommentAsync(
            askerA,
            Guid.Parse(q1.PostId),
            new AcceptQuestionCommentRequest(bReply1.CommentId, "accept-tip-1", 100d));
        Assert.Equal(ForumPostStatuses.Resolved, accept1.Detail.Status);
        Assert.Equal(10d, accept1.SystemMeritGranted);
        Assert.False(accept1.PairCooldownHit);
        Assert.Equal(100d, accept1.TipPaidMerit);
        Assert.Equal(90d, accept1.TipReceivedMerit);
        var accepted = Assert.Single(accept1.Detail.Comments!, comment => comment.IsAccepted);
        Assert.Equal(bReply1.CommentId, accepted.CommentId);
        Assert.Equal(100d, accepted.MeritTippedTotal);
        Assert.Equal(10d, await ReadAssetBalanceAsync(source, responderB, PostgresGuideRepository.BoundMeritAssetId));
        Assert.Equal(90d, await ReadAssetBalanceAsync(source, responderB, PostgresGuideRepository.TradableMeritAssetId));
        Assert.Equal(0d, await ReadAssetBalanceAsync(source, askerA, PostgresGuideRepository.TradableMeritAssetId));
        Assert.Equal(500d, await ReadAssetBalanceAsync(source, askerA, PostgresGuideRepository.BoundMeritAssetId));

        // 结帖后禁止再评论
        var lockedCommentEx = await Assert.ThrowsAsync<GuideOperationException>(async () =>
            await runtime.CreateCommentAsync(responderB, Guid.Parse(q1.PostId), new CreateForumCommentRequest("结帖后追评应被拒")));
        Assert.Equal(GuideOperationFailure.PostLocked, lockedCommentEx.Failure);

        // 拒绝操作时应返回领域原因，读取游标不能占用事务的回滚命令。
        var questionId = Guid.Parse(q1.PostId);
        var acceptedId = Guid.Parse(bReply1.CommentId);
        static async Task Denied(GuideOperationFailure reason, Func<Task> action) =>
            Assert.Equal(reason, (await Assert.ThrowsAsync<GuideOperationException>(action)).Failure);
        await Denied(GuideOperationFailure.Forbidden, () => runtime.SetTradePostStatusAsync(responderB, questionId, true).AsTask());
        await Denied(GuideOperationFailure.InvalidArgument, () => runtime.SetTradePostStatusAsync(askerA, questionId, true).AsTask());
        await Denied(GuideOperationFailure.PostLocked, () => runtime.UpdateAsync(askerA, questionId, new UpdateGuidePostRequest("", null, "改写已结帖问题", 0d)).AsTask());
        await Denied(GuideOperationFailure.Forbidden, () => runtime.DeleteCommentAsync(askerA, questionId, acceptedId).AsTask());
        await Denied(GuideOperationFailure.PostLocked, () => runtime.DeleteCommentAsync(responderB, questionId, acceptedId).AsTask());
        await Denied(GuideOperationFailure.NotFound, () => runtime.DeleteCommentAsync(askerA, questionId, Guid.NewGuid()).AsTask());
        await Denied(GuideOperationFailure.NotFound, () => runtime.CreateCommentAsync(responderB, Guid.NewGuid(), new CreateForumCommentRequest("不存在")).AsTask());
        var unchanged = await runtime.GetDetailAsync(askerA, questionId);
        Assert.Equal(q1.Body, unchanged.Body);
        Assert.Contains(unchanged.Comments!, comment => comment.CommentId == bReply1.CommentId && comment.IsAccepted);

        // 同日 A 再问、B 再答、A 再采纳 -> 触发 A-B 每日冷却，照常结帖但不重复发系统 10 绑定功德
        var q2 = await runtime.CreateAsync(askerA, new CreateGuidePostRequest("", null, "当日第二个提问", 0d, ForumBoards.Question));
        var bReply2 = await runtime.CreateCommentAsync(responderB, Guid.Parse(q2.PostId), new CreateForumCommentRequest("同日二次回答"));
        var accept2 = await runtime.AcceptQuestionCommentAsync(
            askerA,
            Guid.Parse(q2.PostId),
            new AcceptQuestionCommentRequest(bReply2.CommentId, "accept-2", 0d));
        Assert.True(accept2.PairCooldownHit);
        Assert.Equal(0d, accept2.SystemMeritGranted);
        Assert.Equal(10d, await ReadAssetBalanceAsync(source, responderB, PostgresGuideRepository.BoundMeritAssetId));

        // 同日 C 提问、B 回答、C 采纳 -> C-B 不受 A-B 冷却影响，B 再得 10 绑定功德（累计 20）
        var q3 = await runtime.CreateAsync(askerC, new CreateGuidePostRequest("", null, "丙道友的提问", 0d, ForumBoards.Question));
        var bReply3 = await runtime.CreateCommentAsync(responderB, Guid.Parse(q3.PostId), new CreateForumCommentRequest("给丙道友的解答"));
        var accept3 = await runtime.AcceptQuestionCommentAsync(
            askerC,
            Guid.Parse(q3.PostId),
            new AcceptQuestionCommentRequest(bReply3.CommentId, "accept-3", 0d));
        Assert.False(accept3.PairCooldownHit);
        Assert.Equal(10d, accept3.SystemMeritGranted);
        Assert.Equal(20d, await ReadAssetBalanceAsync(source, responderB, PostgresGuideRepository.BoundMeritAssetId));

        // 2. Bug 板块公开只读 API 与 Ops 内部解决/重开 API
        var bug = await runtime.CreateAsync(askerA, new CreateGuidePostRequest("灵脉采集卡顿", null, "复现步骤：进入青霜矿脉后点击采集。", 0d, ForumBoards.Bug));
        await runtime.CreateCommentAsync(responderB, Guid.Parse(bug.PostId), new CreateForumCommentRequest("我也遇到过同样问题"));

        var publicOpenBefore = await runtime.ListPublicOpenBugsAsync();
        var bugItem = Assert.Single(publicOpenBefore.Items, i => i.PostId == bug.PostId);
        Assert.Single(bugItem.Comments);

        var resolvedBug = await runtime.OpsSetBugStatusAsync(Guid.Parse(bug.PostId), resolved: true, "已于 v1.0.9 修复采集定时器");
        Assert.Equal(ForumPostStatuses.Resolved, resolvedBug.Status);
        Assert.Equal("已于 v1.0.9 修复采集定时器", resolvedBug.ResolutionNote);

        var publicOpenAfter = await runtime.ListPublicOpenBugsAsync();
        Assert.DoesNotContain(publicOpenAfter.Items, i => i.PostId == bug.PostId);
        var opsResolved = await runtime.OpsListBugsAsync(ForumPostStatuses.Resolved);
        Assert.Contains(opsResolved.Items, i => i.PostId == bug.PostId && i.ResolutionNote == "已于 v1.0.9 修复采集定时器");

        // 反馈五档状态流转（待解决 open / 已采纳 adopted / 已解决 resolved / 已修复 fixed）与已处理帖继续追评
        var adoptedBug = await runtime.OpsSetBugStatusAsync(Guid.Parse(bug.PostId), ForumPostStatuses.Adopted, "已采纳快捷筛选优化");
        Assert.Equal(ForumPostStatuses.Adopted, adoptedBug.Status);
        var adoptedList = await runtime.ListAsync(askerA, "latest", mineOnly: false, board: ForumBoards.Bug, status: ForumPostStatuses.Adopted);
        Assert.Contains(adoptedList.Items, i => i.PostId == bug.PostId && i.Status == ForumPostStatuses.Adopted);

        var fixedBug = await runtime.OpsSetBugStatusAsync(Guid.Parse(bug.PostId), ForumPostStatuses.Fixed, "已修复采集定时器");
        Assert.Equal(ForumPostStatuses.Fixed, fixedBug.Status);
        Assert.DoesNotContain((await runtime.ListPublicOpenBugsAsync()).Items, i => i.PostId == bug.PostId);
        var fixedList = await runtime.ListAsync(askerA, "latest", mineOnly: false, board: ForumBoards.Bug, status: ForumPostStatuses.Fixed);
        Assert.Contains(fixedList.Items, i => i.PostId == bug.PostId && i.Status == ForumPostStatuses.Fixed);
        var followUpOnFixed = await runtime.CreateCommentAsync(askerA, Guid.Parse(bug.PostId), new CreateForumCommentRequest("更新后实测已修复，补充感谢"));
        Assert.Contains("实测已修复", followUpOnFixed.Body);

        // 3. 交易板块求购/出售与关闭禁评
        var trade = await runtime.CreateAsync(askerA, new CreateGuidePostRequest("求购 30 级玄铁", null, "2000 灵石每块，有意评论报价。", 0d, ForumBoards.Trade, ForumTradeSides.Buy));
        Assert.Equal(ForumTradeSides.Buy, trade.TradeSide);
        await runtime.CreateCommentAsync(responderB, Guid.Parse(trade.PostId), new CreateForumCommentRequest("我有 50 块，坊市挂 2100 行吗？"));
        var closedTrade = await runtime.SetTradePostStatusAsync(askerA, Guid.Parse(trade.PostId), closed: true);
        Assert.Equal(ForumPostStatuses.Closed, closedTrade.Status);
        var closedTradeCommentEx = await Assert.ThrowsAsync<GuideOperationException>(async () =>
            await runtime.CreateCommentAsync(responderB, Guid.Parse(trade.PostId), new CreateForumCommentRequest("关闭后议价应被拒")));
        Assert.Equal(GuideOperationFailure.PostLocked, closedTradeCommentEx.Failure);

        // 4. 提问/Bug/交易共享日 10 / 周 30 限额验证（askerA 今日已发 q1, q2, bug, trade 共 4 篇）
        for (var i = 0; i < 6; i++)
            await runtime.CreateAsync(askerA, new CreateGuidePostRequest("", null, $"第 {i + 5} 条测试帖", 0d, ForumBoards.Question));
        var dailyCapEx = await Assert.ThrowsAsync<GuideOperationException>(async () =>
            await runtime.CreateAsync(askerA, new CreateGuidePostRequest("第 11 条超日限", null, "应当触发每日 10 篇上限", 0d, ForumBoards.Bug)));
        Assert.Equal(GuideOperationFailure.DailyQuotaExceeded, dailyCapEx.Failure);

        // 推进到周二发 10 篇 + 周三发 10 篇 -> 周累计满 30 篇；推进到周四第 31 篇应命中周限额 30
        clock.AdvanceTo(clock.UtcNow.AddDays(1));
        for (var i = 0; i < 10; i++)
            await runtime.CreateAsync(askerA, new CreateGuidePostRequest("", null, $"周二第 {i + 1} 条", 0d, ForumBoards.Question));
        clock.AdvanceTo(clock.UtcNow.AddDays(1));
        for (var i = 0; i < 10; i++)
            await runtime.CreateAsync(askerA, new CreateGuidePostRequest("", null, $"周三第 {i + 1} 条", 0d, ForumBoards.Question));
        clock.AdvanceTo(clock.UtcNow.AddDays(1));
        var weeklyCapEx = await Assert.ThrowsAsync<GuideOperationException>(async () =>
            await runtime.CreateAsync(askerA, new CreateGuidePostRequest("", null, "周四第 31 条应超周限", 0d, ForumBoards.Question)));
        Assert.Equal(GuideOperationFailure.WeeklyQuotaExceeded, weeklyCapEx.Failure);

        // 推进到下周一（2026-12-14）-> 周额度归零，恢复发帖
        clock.AdvanceTo(new DateTimeOffset(2026, 12, 14, 2, 0, 0, TimeSpan.Zero));
        var nextWeekPost = await runtime.CreateAsync(askerA, new CreateGuidePostRequest("", null, "下周一额度刷新成功", 0d, ForumBoards.Question));
        Assert.Equal(ForumBoards.Question, nextWeekPost.Board);

        // 5. 第22轮安全加固回归：
        // (a) 非攻略板块（question / bug / trade）严禁灵石付费解锁或灵石打赏，防止绕过个人榜 Top 50 定向倒金
        foreach (var nonGuidePostId in new[] { Guid.Parse(nextWeekPost.PostId), Guid.Parse(bug.PostId), Guid.Parse(trade.PostId) })
        {
            var unlockNonGuideEx = await Assert.ThrowsAsync<GuideOperationException>(async () =>
                await runtime.UnlockAsync(responderB, nonGuidePostId, new UnlockGuidePostRequest($"illegal-unlock-{nonGuidePostId:N}", 0d)));
            Assert.Equal(GuideOperationFailure.InvalidArgument, unlockNonGuideEx.Failure);

            var tipNonGuideEx = await Assert.ThrowsAsync<GuideOperationException>(async () =>
                await runtime.TipAsync(responderB, nonGuidePostId, new TipGuidePostRequest($"illegal-tip-{nonGuidePostId:N}", 10d)));
            Assert.Equal(GuideOperationFailure.InvalidArgument, tipNonGuideEx.Failure);
        }

        // (b) 含 \0 空字节与控制字符的发帖/评论可安全落入 PostgreSQL UTF-8（不抛 22021），
        //     且删评后未读红点与评论计数精确重算（不会因新回复抹空 author_last_read_comment_at 而永久卡亮）
        var qRedDot = await runtime.CreateAsync(askerC, new CreateGuidePostRequest("红点\0测试", null, "删评后\0红点应当准确熄灭", 0d, ForumBoards.Question));
        var qRedDotId = Guid.Parse(qRedDot.PostId);
        var firstReply = await runtime.CreateCommentAsync(responderB, qRedDotId, new CreateForumCommentRequest("第一条\0回复"));
        Assert.DoesNotContain('\0', firstReply.Body);
        Assert.Equal(1, (await runtime.GetForumSummaryAsync(askerC)).UnreadQuestionCount);

        // C 阅读详情将 author_last_read_comment_at 推进至 firstReply 之后，红点归 0
        await runtime.GetDetailAsync(askerC, qRedDotId);
        Assert.Equal(0, (await runtime.GetForumSummaryAsync(askerC)).UnreadQuestionCount);

        // B 再发第二条新回复（即使在同毫秒时钟下也单调推进 +1µs）-> C 红点再次亮为 1
        var secondReply = await runtime.CreateCommentAsync(responderB, qRedDotId, new CreateForumCommentRequest("第二条待撤回回复"));
        Assert.Equal(1, (await runtime.GetForumSummaryAsync(askerC)).UnreadQuestionCount);

        // B 自删第二条新回复 -> 因 author_last_read_comment_at 未被置空且 >= firstReply.CreatedAt，C 红点必须精准退回 0！
        await runtime.DeleteCommentAsync(responderB, qRedDotId, Guid.Parse(secondReply.CommentId));
        var afterDeleteDetail = await runtime.GetDetailAsync(responderB, qRedDotId);
        Assert.Equal(1, afterDeleteDetail.CommentCount);
        Assert.Equal(0, (await runtime.GetForumSummaryAsync(askerC)).UnreadQuestionCount);

        // (c) 评论分页/上限保护：已采纳回复置顶保留 + 最新有效回复不被旧 ASC LIMIT 截断
        var qMany = await runtime.CreateAsync(askerC, new CreateGuidePostRequest("", null, "大量评论置顶与最新保留测试", 0d, ForumBoards.Question));
        var qManyId = Guid.Parse(qMany.PostId);
        var earlyAccepted = await runtime.CreateCommentAsync(responderB, qManyId, new CreateForumCommentRequest("最早的标准答案"));
        for (var i = 0; i < 6; i++)
        {
            clock.AdvanceTo(clock.UtcNow.AddSeconds(1));
            await runtime.CreateCommentAsync(responderB, qManyId, new CreateForumCommentRequest($"后续补充 #{i + 1}"));
        }
        await runtime.AcceptQuestionCommentAsync(askerC, qManyId, new AcceptQuestionCommentRequest(earlyAccepted.CommentId, "accept-many-limit", 0d));
        var limitedComments = await guideRepo.ListCommentsAsync(qManyId, limit: 3);
        Assert.Equal(3, limitedComments.Count);
        Assert.Equal(Guid.Parse(earlyAccepted.CommentId), limitedComments[0].CommentId);
        Assert.Equal("后续补充 #5", limitedComments[1].Body);
        Assert.Equal("后续补充 #6", limitedComments[2].Body);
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
