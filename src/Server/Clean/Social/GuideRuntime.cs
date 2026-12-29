using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Protocol;
using Server.Clean.Leaderboards;

namespace Server.Clean.Social;

/// <summary>
/// 道友论坛（攻略 / 提问 / Bug / 交易）与角色名片配装付费查阅应用层运行时：
/// - 攻略板块延续个人排行榜（除宗门榜外 11 榜）Top 50 准入与每日 1 篇独立额度；
/// - 提问 / Bug / 交易三板块面向所有正常认证玩家开放，共享北京时间每日 10 篇、自然周 30 篇发帖额度；
/// - 提问板块支持 200 字极简发帖、采纳结帖（系统发 10 绑定功德 + 同两人每日限 1 次）、流通功德手动打赏与未读回复 WS 实时红点推送；
/// - 协调在线玩家钱包前置冲刷（FlushAsync）与提交后实时热刷新通知（ReloadWalletAndNotifyAsync）。
/// </summary>
public sealed class GuideRuntime(
    PostgresGuideRepository repository,
    LeaderboardRuntime leaderboards,
    GameDataCatalog gameData,
    IPlayerRuntime? playerRuntime = null,
    IPlayerStateRepository? sectionRepository = null,
    IPlayerSimulationClock? clock = null,
    SessionRegistry? sessions = null,
    ISocialRepository? socialRepository = null)
{
    public const int MaxTitleRunes = 60;
    public const int MaxSummaryRunes = 200;
    public const int MaxBodyRunes = 10_000;
    public const int MaxQuestionBodyRunes = 200;
    public const int MaxQuestionTitleRunes = 30;
    public const int MaxBugBodyRunes = 2_000;
    public const int MaxTradeBodyRunes = 1_000;
    public const int MaxCommentBodyRunes = 300;
    public const int MaxResolutionNoteRunes = 200;
    public const string DefaultQuestionFallbackTitle = "提问";

    private static readonly Regex QuestionMediaStripRegex = new(
        @"\{\{(?:img|sticker):[^}]*\}\}|!\[[^\]]*\]\([^)]*\)|https?://\S+\.(?:png|jpe?g|gif|webp)(?:\?\S*)?",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    private static readonly Regex QuestionSkipControlLineRegex = new(
        @"^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|(?:`{3,}|~{3,}).*)$",
        RegexOptions.Compiled);

    private readonly IPlayerSimulationClock _clock = clock ?? PlayerSimulationClock.FromEnvironment();

    /// <summary>获取玩家当前的未读提问回复红点摘要（供 WS Hello 后台推送与 HTTP 轮询）。</summary>
    public async ValueTask<ForumSummaryDto> GetForumSummaryAsync(
        Guid playerId,
        bool? knownIsBot = null,
        CancellationToken ct = default)
    {
        if (knownIsBot == true)
            return new ForumSummaryDto(0);
        if (knownIsBot is null)
        {
            var flags = await repository.GetPlayerFlagsAsync(playerId, ct).ConfigureAwait(false);
            if (flags is null || flags.Value.IsBot)
                return new ForumSummaryDto(0);
        }
        var unread = await repository.GetUnreadQuestionCountAsync(playerId, ct).ConfigureAwait(false);
        return new ForumSummaryDto(unread);
    }

    /// <summary>获取玩家当前在道友论坛的发帖资格、分板块配额与未读提问红点摘要。</summary>
    public async ValueTask<GuidePermissionsDto> GetPermissionsAsync(Guid playerId, CancellationToken ct = default)
    {
        var flags = await repository.GetPlayerFlagsAsync(playerId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在或不可用。");

        var nowUtc = _clock.UtcNow;
        var (cstDate, _) = PostgresGuideRepository.ResolveCstDayWindow(nowUtc);
        var cstWeekStart = PostgresGuideRepository.ResolveCstWeekStart(nowUtc);
        var todayCount = await repository.GetDailyPublishedCountAsync(playerId, cstDate, ct).ConfigureAwait(false);
        var (generalToday, generalWeek) = flags.IsBot
            ? (0, 0)
            : await repository.GetGeneralQuotaUsageAsync(playerId, cstDate, cstWeekStart, ct).ConfigureAwait(false);
        var unreadQuestions = flags.IsBot
            ? 0
            : await repository.GetUnreadQuestionCountAsync(playerId, ct).ConfigureAwait(false);
        var ranks = flags.IsBot
            ? []
            : await leaderboards.GetPersonalTopRanksAsync(playerId, LeaderboardAssembler.TopN, ct).ConfigureAwait(false);

        var isRanked = !flags.IsBot && ranks.Count > 0;
        var canCreate = isRanked && todayCount < PostgresGuideRepository.DailyPublishLimit;
        var canCreateGeneral = !flags.IsBot
            && generalToday < PostgresGuideRepository.GeneralDailyPublishLimit
            && generalWeek < PostgresGuideRepository.GeneralWeeklyPublishLimit;

        return new GuidePermissionsDto(
            CanCreate: canCreate,
            IsRanked: isRanked,
            IsBot: flags.IsBot,
            DailyLimit: PostgresGuideRepository.DailyPublishLimit,
            TodayPublishedCount: todayCount,
            RankedBoards: ranks,
            CanCreateGeneral: canCreateGeneral,
            GeneralDailyLimit: PostgresGuideRepository.GeneralDailyPublishLimit,
            GeneralTodayPublishedCount: generalToday,
            GeneralWeeklyLimit: PostgresGuideRepository.GeneralWeeklyPublishLimit,
            GeneralWeekPublishedCount: generalWeek,
            UnreadQuestionCount: unreadQuestions);
    }

    /// <summary>分页查询指定板块论坛列表，附带当前玩家发帖配额、红点摘要与各作者当前最优上榜头衔。</summary>
    public async ValueTask<GuideListResponseDto> ListAsync(
        Guid viewerId,
        string? sort,
        bool mineOnly,
        int limit = 50,
        int offset = 0,
        CancellationToken ct = default,
        string? board = null,
        string? status = null,
        string? tradeSide = null)
    {
        var normalizedBoard = ForumBoards.Normalize(board);
        var normalizedSort = normalizedBoard == ForumBoards.Guide
            ? (string.Equals(sort, "reward", StringComparison.OrdinalIgnoreCase)
                ? "reward"
                : string.Equals(sort, "latest", StringComparison.OrdinalIgnoreCase) ? "latest" : "hot")
            : (string.Equals(sort, "hot", StringComparison.OrdinalIgnoreCase) ? "hot" : "latest");
        var statusToken = ForumPostStatuses.NormalizeToken(status);
        var normalizedStatus = ForumPostStatuses.IsValidFilter(statusToken)
            ? statusToken
            : "all";
        var tradeSideToken = (tradeSide ?? string.Empty).Trim().ToLowerInvariant();
        var normalizedTradeSide = normalizedBoard == ForumBoards.Trade && tradeSideToken is ForumTradeSides.Buy or ForumTradeSides.Sell
            ? tradeSideToken
            : "all";

        var permissions = await GetPermissionsAsync(viewerId, ct).ConfigureAwait(false);
        var (totalCount, rows) = await repository.ListPostsAsync(
            viewerId,
            normalizedSort,
            mineOnly,
            limit,
            offset,
            ct,
            normalizedBoard,
            normalizedStatus == "all" ? null : normalizedStatus,
            normalizedTradeSide == "all" ? null : normalizedTradeSide).ConfigureAwait(false);

        var authorIds = rows.Select(r => r.AuthorId).Distinct().ToArray();
        var bestRanks = await leaderboards.GetBestPersonalRanksAsync(authorIds, LeaderboardAssembler.TopN, ct).ConfigureAwait(false);

        var items = new List<GuidePostSummaryDto>(rows.Count);
        foreach (var row in rows)
        {
            var (authorAvatar, authorRealm) = ResolveAuthorAppearance(row.AuthorId, row.AuthorAvatar, row.AuthorRealmLevel);
            bestRanks.TryGetValue(row.AuthorId, out var topRank);
            items.Add(new GuidePostSummaryDto(
                PostId: row.PostId.ToString("D"),
                AuthorId: row.AuthorId.ToString("D"),
                AuthorName: row.AuthorName,
                AuthorAvatar: authorAvatar,
                AuthorRealmLevel: authorRealm,
                AuthorZongmenPrefix: row.AuthorZongmenPrefix,
                AuthorTopRank: topRank,
                Title: row.Title,
                Excerpt: PostgresGuideRepository.BuildSafeExcerpt(row.Summary, row.Body, row.UnlockPrice),
                UnlockPrice: row.UnlockPrice,
                IsUnlocked: row.IsUnlockedByViewer,
                LikedByMe: row.LikedByViewer,
                ViewCount: row.ViewCount,
                LikeCount: row.LikeCount,
                TipperCount: row.TipperCount,
                TotalRewardStones: row.TotalRewardStones,
                HotScore: PostgresGuideRepository.ComputeHotScore(row.ViewCount, row.LikeCount, row.TipperCount, row.TotalRewardStones),
                CreatedAt: row.CreatedAt,
                UpdatedAt: row.UpdatedAt,
                Board: row.Board,
                Status: row.Status,
                TradeSide: row.TradeSide,
                CommentCount: row.CommentCount,
                HasUnreadReplies: row.HasUnreadReplies,
                AcceptedResponderName: row.AcceptedResponderName,
                SystemMeritGranted: row.SystemMeritGranted,
                TotalMeritTipped: row.TotalMeritTipped,
                ResolutionNote: row.ResolutionNote,
                ResolvedAt: row.ResolvedAt));
        }

        return new GuideListResponseDto(
            normalizedSort,
            mineOnly,
            totalCount,
            permissions,
            items,
            normalizedBoard,
            normalizedStatus,
            normalizedTradeSide);
    }

    /// <summary>获取单篇帖子详情（攻略已解锁时计一次阅读；提问帖主打开时自动清除该帖未读红点并实时推送最新红点摘要）。</summary>
    public async ValueTask<GuidePostDetailDto> GetDetailAsync(
        Guid viewerId,
        Guid postId,
        CancellationToken ct = default)
    {
        var flags = await repository.GetPlayerFlagsAsync(viewerId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");

        var row = await repository.GetPostDetailAsync(postId, viewerId, recordView: !flags.IsBot, _clock.UtcNow, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "该帖子不存在或已删除。");

        IReadOnlyList<ForumCommentRow> commentRows = row.IsUnlockedByViewer
            ? await repository.ListCommentsAsync(postId, PostgresGuideRepository.DefaultCommentListLimit, ct).ConfigureAwait(false)
            : [];

        ForumSummaryDto? summary = null;
        if (row.Board == ForumBoards.Question && row.AuthorId == viewerId && !flags.IsBot)
        {
            summary = await GetForumSummaryAsync(viewerId, knownIsBot: false, ct).ConfigureAwait(false);
            PushForumSummaryToSession(viewerId, summary);
        }

        return await MapDetailDtoAsync(row, commentRows, summary, ct).ConfigureAwait(false);
    }

    /// <summary>发布新帖（攻略要求 Top 50 且每日 1 篇；提问/Bug/交易向全服正常玩家开放，共享每日 10 / 每周 30 额度）。</summary>
    public async ValueTask<GuidePostDetailDto> CreateAsync(
        Guid authorId,
        CreateGuidePostRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var board = string.IsNullOrWhiteSpace(request.Board)
            ? ForumBoards.Guide
            : request.Board.Trim().ToLowerInvariant();
        if (!ForumBoards.IsValid(board))
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "无效的论坛板块类型。");

        if (board == ForumBoards.Guide)
        {
            var (title, summary, body, unlockPrice) = ValidatePostContent(request.Title, request.Summary, request.Body, request.UnlockPrice);
            var permissions = await GetPermissionsAsync(authorId, ct).ConfigureAwait(false);
            if (permissions.IsBot)
                throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止发布攻略。");
            if (!permissions.IsRanked)
                throw new GuideOperationException(GuideOperationFailure.NotRanked, "仅身处个人排行榜（前 50 名）的修士可发布新攻略。");
            if (permissions.TodayPublishedCount >= permissions.DailyLimit)
                throw new GuideOperationException(GuideOperationFailure.DailyQuotaExceeded, "今日已发布过攻略，每日最多发布 1 篇。");

            var row = await repository.CreatePostAsync(authorId, title, summary, body, unlockPrice, _clock.UtcNow, ct).ConfigureAwait(false);
            return await MapDetailDtoAsync(row, [], null, ct).ConfigureAwait(false);
        }
        else
        {
            var flags = await repository.GetPlayerFlagsAsync(authorId, ct).ConfigureAwait(false)
                ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在或不可用。");
            if (flags.IsBot)
                throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止在论坛发帖。");

            var (title, body, tradeSide) = ValidateGeneralPostContent(board, request.Title, request.Body, request.TradeSide);
            var row = await repository.CreateGeneralForumPostAsync(authorId, board, tradeSide, title, body, _clock.UtcNow, ct).ConfigureAwait(false);
            return await MapDetailDtoAsync(row, [], null, ct).ConfigureAwait(false);
        }
    }

    /// <summary>编辑本人已发布的帖子（攻略掉榜后仍可维护；提问结帖后不可修改；均不消耗额度）。</summary>
    public async ValueTask<GuidePostDetailDto> UpdateAsync(
        Guid authorId,
        Guid postId,
        UpdateGuidePostRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var flags = await repository.GetPlayerFlagsAsync(authorId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");
        if (flags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止编辑帖子。");

        var meta = await repository.GetPostMetaAsync(postId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "该帖子不存在或已删除。");
        if (meta.AuthorId != authorId)
            throw new GuideOperationException(GuideOperationFailure.Forbidden, "只能编辑自己发布的帖子。");

        GuidePostRow row;
        if (meta.Board == ForumBoards.Guide)
        {
            var (title, summary, body, unlockPrice) = ValidatePostContent(request.Title, request.Summary, request.Body, request.UnlockPrice);
            row = await repository.UpdateForumPostAsync(postId, authorId, title, summary, body, unlockPrice, null, _clock.UtcNow, ct).ConfigureAwait(false);
        }
        else
        {
            var (title, body, tradeSide) = ValidateGeneralPostContent(meta.Board, request.Title, request.Body, request.TradeSide);
            row = await repository.UpdateForumPostAsync(postId, authorId, title, string.Empty, body, 0d, tradeSide, _clock.UtcNow, ct).ConfigureAwait(false);
        }

        var comments = await repository.ListCommentsAsync(postId, PostgresGuideRepository.DefaultCommentListLimit, ct).ConfigureAwait(false);
        return await MapDetailDtoAsync(row, comments, null, ct).ConfigureAwait(false);
    }

    /// <summary>删除本人已发布的帖子（已用额度不退还；删提问帖时同步刷新红点）。</summary>
    public async ValueTask DeleteAsync(Guid authorId, Guid postId, CancellationToken ct = default)
    {
        var flags = await repository.GetPlayerFlagsAsync(authorId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");
        if (flags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止删除帖子。");
        var meta = await repository.GetPostMetaAsync(postId, ct).ConfigureAwait(false);
        await repository.DeletePostAsync(postId, authorId, _clock.UtcNow, ct).ConfigureAwait(false);
        if (meta is { Board: ForumBoards.Question })
        {
            var summary = await GetForumSummaryAsync(authorId, knownIsBot: false, ct).ConfigureAwait(false);
            PushForumSummaryToSession(authorId, summary);
        }
    }

    /// <summary>发表论坛评论；若他人回复未结帖提问帖，实时推送红点摘要给在线帖主。</summary>
    public async ValueTask<ForumCommentDto> CreateCommentAsync(
        Guid authorId,
        Guid postId,
        CreateForumCommentRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var flags = await repository.GetPlayerFlagsAsync(authorId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");
        if (flags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止发表评论。");

        var body = ValidateCommentBody(request.Body);
        var (row, notifyQuestionAuthorId) = await repository.CreateCommentAsync(postId, authorId, body, _clock.UtcNow, ct).ConfigureAwait(false);

        if (notifyQuestionAuthorId is { } targetAuthorId)
        {
            var summary = await GetForumSummaryAsync(targetAuthorId, knownIsBot: false, ct).ConfigureAwait(false);
            PushForumSummaryToSession(targetAuthorId, summary);
        }

        var mapped = await MapCommentsAsync([row], ct).ConfigureAwait(false);
        return mapped[0];
    }

    /// <summary>删除本人未被采纳的评论，并按需刷新提问帖主红点。</summary>
    public async ValueTask DeleteCommentAsync(
        Guid actorId,
        Guid postId,
        Guid commentId,
        CancellationToken ct = default)
    {
        var flags = await repository.GetPlayerFlagsAsync(actorId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");
        if (flags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止删除评论。");

        var questionAuthorId = await repository.DeleteCommentAsync(postId, commentId, actorId, _clock.UtcNow, ct).ConfigureAwait(false);
        if (questionAuthorId is { } targetAuthorId)
        {
            var summary = await GetForumSummaryAsync(targetAuthorId, knownIsBot: false, ct).ConfigureAwait(false);
            PushForumSummaryToSession(targetAuthorId, summary);
        }
    }

    /// <summary>提问帖主采纳回答并结帖（系统发放 10 绑定功德且同两人每日限 1 次 + 可选流通功德打赏）。</summary>
    public async ValueTask<AcceptQuestionCommentResponse> AcceptQuestionCommentAsync(
        Guid askerId,
        Guid postId,
        AcceptQuestionCommentRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var flags = await repository.GetPlayerFlagsAsync(askerId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");
        if (flags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止采纳提问。");

        if (!Guid.TryParse(request.CommentId, out var commentId) || commentId == Guid.Empty)
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "回答标识 commentId 无效。");

        var tipAmount = ValidateOptionalMeritTip(request.TipMeritAmount);
        if (tipAmount > 0d)
            await FlushOnlineWalletIfLoadedAsync(askerId, ct).ConfigureAwait(false);

        var (row, comments, responderId, systemGranted, pairCooldownHit, tipPaid, tipReceived) =
            await repository.AcceptQuestionCommentAsync(postId, askerId, commentId, request.RequestId, tipAmount, _clock.UtcNow, ct).ConfigureAwait(false);

        if (systemGranted > 0d || tipPaid > 0d)
            await ReloadOnlineWalletsAsync(askerId, responderId).ConfigureAwait(false);

        var summary = await GetForumSummaryAsync(askerId, knownIsBot: false, ct).ConfigureAwait(false);
        PushForumSummaryToSession(askerId, summary);

        var detail = await MapDetailDtoAsync(row, comments, summary, ct).ConfigureAwait(false);
        return new AcceptQuestionCommentResponse(detail, systemGranted, pairCooldownHit, tipPaid, tipReceived);
    }

    /// <summary>提问帖主向某条非本人回答单独手动打赏流通功德（item.gongde，10% 扣税，严禁绑定功德）。</summary>
    public async ValueTask<TipForumCommentMeritResponse> TipCommentMeritAsync(
        Guid tipperId,
        Guid postId,
        Guid commentId,
        TipForumCommentMeritRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var flags = await repository.GetPlayerFlagsAsync(tipperId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");
        if (flags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止打赏功德。");

        var amount = ValidatePositiveIntegerMerit(request.Amount, "打赏流通功德数额");
        await FlushOnlineWalletIfLoadedAsync(tipperId, ct).ConfigureAwait(false);

        var (response, responderId, newlyPaid) = await repository.TipQuestionCommentMeritAsync(
            postId, commentId, tipperId, request.RequestId, amount, _clock.UtcNow, ct).ConfigureAwait(false);

        if (newlyPaid)
            await ReloadOnlineWalletsAsync(tipperId, responderId).ConfigureAwait(false);

        return response;
    }

    /// <summary>交易帖主手动切换已成交关闭（closed）或进行中（open）状态。</summary>
    public async ValueTask<GuidePostDetailDto> SetTradePostStatusAsync(
        Guid authorId,
        Guid postId,
        bool closed,
        CancellationToken ct = default)
    {
        var flags = await repository.GetPlayerFlagsAsync(authorId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");
        if (flags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止操作交易帖。");

        var row = await repository.SetTradePostStatusAsync(postId, authorId, closed, _clock.UtcNow, ct).ConfigureAwait(false);
        var comments = await repository.ListCommentsAsync(postId, PostgresGuideRepository.DefaultCommentListLimit, ct).ConfigureAwait(false);
        return await MapDetailDtoAsync(row, comments, null, ct).ConfigureAwait(false);
    }

    /// <summary>公开只读查询全部未解决 Bug 反馈（免登录公网可读，返回脱敏结构）。</summary>
    public ValueTask<PublicBugListResponseDto> ListPublicOpenBugsAsync(
        int limit = 100,
        int offset = 0,
        bool includeComments = true,
        CancellationToken ct = default)
        => repository.ListPublicBugsAsync(ForumPostStatuses.Open, limit, offset, includeComments, ct);

    /// <summary>内部运维查询反馈列表（支持按 open/adopted/resolved/fixed/all 筛选；非法状态词条抛出 InvalidArgument）。</summary>
    public ValueTask<PublicBugListResponseDto> OpsListBugsAsync(
        string? status = null,
        int limit = 100,
        int offset = 0,
        bool includeComments = true,
        CancellationToken ct = default)
    {
        var token = ForumPostStatuses.NormalizeToken(status);
        if (token.Length == 0 || token == "all")
            return repository.ListPublicBugsAsync("all", limit, offset, includeComments, ct);
        if (!ForumPostStatuses.IsBugStatus(token))
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "反馈筛选状态仅支持 all / open / adopted / resolved / fixed。");
        return repository.ListPublicBugsAsync(token, limit, offset, includeComments, ct);
    }

    /// <summary>内部运维标记指定反馈帖为已解决或重新打开为待解决。</summary>
    public ValueTask<PublicBugItemDto> OpsSetBugStatusAsync(
        Guid postId,
        bool resolved,
        string? rawResolutionNote,
        CancellationToken ct = default)
        => OpsSetBugStatusAsync(
            postId,
            resolved ? ForumPostStatuses.Resolved : ForumPostStatuses.Open,
            rawResolutionNote,
            ct);

    /// <summary>内部运维更新指定反馈帖归类状态（open / adopted / resolved / fixed）。</summary>
    public ValueTask<PublicBugItemDto> OpsSetBugStatusAsync(
        Guid postId,
        string status,
        string? rawResolutionNote,
        CancellationToken ct = default)
    {
        var normalized = (status ?? string.Empty).Trim().ToLowerInvariant();
        if (!ForumPostStatuses.IsBugStatus(normalized))
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "反馈状态仅支持 open / adopted / resolved / fixed。");
        var note = NormalizeLineEndings(rawResolutionNote).Trim();
        if (CountUnicodeRunes(note) > MaxResolutionNoteRunes)
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"修复说明最多 {MaxResolutionNoteRunes} 字。");
        return repository.OpsSetBugStatusAsync(postId, normalized, note, _clock.UtcNow, ct);
    }

    /// <summary>点赞或取消点赞帖子。</summary>
    public async ValueTask<SetGuideLikeResponse> SetLikeAsync(
        Guid playerId,
        Guid postId,
        bool liked,
        CancellationToken ct = default)
    {
        var flags = await repository.GetPlayerFlagsAsync(playerId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");
        if (flags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止点赞。");

        return await repository.SetLikeAsync(postId, playerId, liked, _clock.UtcNow, ct).ConfigureAwait(false);
    }

    /// <summary>支付灵石永久解锁付费攻略正文。</summary>
    public async ValueTask<GuidePostDetailDto> UnlockAsync(
        Guid viewerId,
        Guid postId,
        UnlockGuidePostRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var flags = await repository.GetPlayerFlagsAsync(viewerId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");
        if (flags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止付费解锁攻略。");
        if (!double.IsFinite(request.ExpectedPrice) || request.ExpectedPrice < 0d || request.ExpectedPrice > PostgresGuideRepository.MaxPriceOrTipStones)
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "预期解锁价格参数无效。");

        await FlushOnlineWalletIfLoadedAsync(viewerId, ct).ConfigureAwait(false);

        var (row, authorId, newlyPaid) = await repository.UnlockPostAsync(postId, viewerId, request.ExpectedPrice, _clock.UtcNow, ct).ConfigureAwait(false);
        if (newlyPaid)
        {
            await ReloadOnlineWalletsAsync(viewerId, authorId).ConfigureAwait(false);
        }
        var comments = row.IsUnlockedByViewer
            ? await repository.ListCommentsAsync(postId, PostgresGuideRepository.DefaultCommentListLimit, ct).ConfigureAwait(false)
            : [];
        return await MapDetailDtoAsync(row, comments, null, ct).ConfigureAwait(false);
    }

    /// <summary>向攻略自由打赏灵石。</summary>
    public async ValueTask<TipGuidePostResponse> TipAsync(
        Guid tipperId,
        Guid postId,
        TipGuidePostRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var flags = await repository.GetPlayerFlagsAsync(tipperId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "角色不存在。");
        if (flags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止打赏攻略。");

        var amount = ValidatePositiveIntegerStones(request.Amount, "打赏灵石数额");
        await FlushOnlineWalletIfLoadedAsync(tipperId, ct).ConfigureAwait(false);

        var (response, authorId, newlyPaid) = await repository.TipPostAsync(postId, tipperId, request.RequestId, amount, _clock.UtcNow, ct).ConfigureAwait(false);
        if (newlyPaid)
        {
            await ReloadOnlineWalletsAsync(tipperId, authorId).ConfigureAwait(false);
        }
        return response;
    }

    /// <summary>支付灵石解锁查阅目标玩家的角色名片配装（权限维持至北京时间当日结束零点）。</summary>
    public async ValueTask<UnlockPlayerLoadoutResponse> UnlockPlayerLoadoutAsync(
        Guid viewerId,
        Guid targetId,
        UnlockPlayerLoadoutRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (viewerId == targetId)
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "本人配装始终可见，无需付费解锁。");
        if (!double.IsFinite(request.ExpectedPrice) || request.ExpectedPrice <= 0d || request.ExpectedPrice > PostgresGuideRepository.MaxPriceOrTipStones)
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "预期查阅价格无效。");

        var viewerFlags = await repository.GetPlayerFlagsAsync(viewerId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "当前角色不存在。");
        if (viewerFlags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "系统或机器人账号禁止付费查阅他人配装。");

        var targetFlags = await repository.GetPlayerFlagsAsync(targetId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "目标修士不存在。");
        if (targetFlags.IsBot)
            throw new GuideOperationException(GuideOperationFailure.BotRestricted, "无法对系统或机器人角色执行付费查阅。");

        var actualPrice = await ValidateAndResolveUnlockPriceAsync(viewerId, targetId, request.ExpectedPrice, ct).ConfigureAwait(false);

        await FlushOnlineWalletIfLoadedAsync(viewerId, ct).ConfigureAwait(false);
        var (response, newlyPaid) = await repository.UnlockPlayerLoadoutAsync(
            viewerId,
            targetId,
            actualPrice,
            _clock.UtcNow,
            ct,
            token => ValidateAndResolveUnlockPriceAsync(viewerId, targetId, request.ExpectedPrice, token)).ConfigureAwait(false);
        if (newlyPaid)
        {
            await ReloadOnlineWalletsAsync(viewerId, targetId).ConfigureAwait(false);
        }
        return response;
    }

    /// <summary>
    /// 复核名片配装付费解锁资格与当前权威价格（门前快检与 <c>PlayerCommitGates</c> 门内防 TOCTOU 二次校验共用）：
    /// 同队免费、免费公开与涨价超预期均抛出 <see cref="GuideOperationFailure.PriceChanged"/> 零扣费；
    /// 完全隐藏（价格 &lt;= 0）抛出 <see cref="GuideOperationFailure.Forbidden"/> 拒绝写入授权；降价则按门内最新实价扣费。
    /// </summary>
    private async ValueTask<double> ValidateAndResolveUnlockPriceAsync(
        Guid viewerId,
        Guid targetId,
        double expectedPrice,
        CancellationToken ct)
    {
        if (await AreTeammatesAsync(viewerId, targetId, ct).ConfigureAwait(false))
            throw new GuideOperationException(GuideOperationFailure.PriceChanged, "当前与该修士处于同一队伍，配装已免费可见，请刷新名片直接查看。");

        var targetSettings = await ResolveTargetSettingsAsync(targetId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "目标修士不存在。");

        if (targetSettings.PublicLoadoutVisible)
            throw new GuideOperationException(GuideOperationFailure.PriceChanged, "该修士已免费公开配装，请刷新名片直接查看。");

        var actualPrice = PlayerSettingsState.NormalizeLoadoutInspectPrice(
            targetSettings.LoadoutInspectPrice, targetSettings.PublicLoadoutVisible);
        if (actualPrice <= 0d)
            throw new GuideOperationException(GuideOperationFailure.Forbidden, "该修士已完全隐藏配装，暂未开放付费查阅。");

        if (actualPrice > expectedPrice)
            throw new GuideOperationException(GuideOperationFailure.PriceChanged, $"查阅价格已更新为 {actualPrice:0} 灵石，请刷新名片确认。");

        return actualPrice;
    }

    private async ValueTask<bool> AreTeammatesAsync(Guid viewerId, Guid targetId, CancellationToken ct)
    {
        if (socialRepository is null || viewerId == targetId) return false;
        var partyId = await socialRepository.GetPartyIdAsync(viewerId, ct).ConfigureAwait(false);
        if (partyId is not { } id) return false;
        var party = await socialRepository.GetPartyAsync(id, ct).ConfigureAwait(false);
        return party is not null
            && party.Members.Any(member => member.PlayerId == viewerId)
            && party.Members.Any(member => member.PlayerId == targetId);
    }

    private void PushForumSummaryToSession(Guid playerId, ForumSummaryDto summary)
    {
        if (sessions is null) return;
        var playerSessions = sessions.SnapshotSessions(playerId);
        if (playerSessions.Count == 0) return;
        ReadOnlyMemory<byte>? bytes = null;
        foreach (var session in playerSessions)
        {
            if (session.IsBot) continue;
            bytes ??= JsonSerializer.SerializeToUtf8Bytes(summary, ProtocolJson.Options);
            try { session.TrySendDroppableEnvelope(WireMessageType.ForumSummary, Guid.NewGuid(), bytes.Value); }
            catch { /* 单会话通道异常或已关闭，忽略以防阻断其余共存标签页 */ }
        }
    }

    private async ValueTask<PlayerSettingsStateDocument?> ResolveTargetSettingsAsync(Guid targetId, CancellationToken ct)
    {
        if (playerRuntime?.TryGetLoaded(targetId) is { } loaded)
            return loaded.State.Settings;
        if (sectionRepository is null)
            return null;
        var bundle = await sectionRepository.LoadAsync(targetId, ct).ConfigureAwait(false);
        if (bundle is null)
            return null;
        var state = bundle.Head.StateVersion > 0 || bundle.Sections.Count > 0
            ? SectionCodec.DecodeAggregate(bundle)
            : PlayerAggregate.Create(new PlayerId(targetId), new AccountId(bundle.Identity.AccountId),
                bundle.Identity.DisplayName, bundle.Identity.CreatedAt, gameData.Fingerprint).ExportState();
        return state.Settings;
    }

    private async ValueTask FlushOnlineWalletIfLoadedAsync(Guid playerId, CancellationToken ct)
    {
        if (playerRuntime is not null && playerRuntime.TryGetLoaded(playerId) is not null)
        {
            await playerRuntime.FlushAsync(playerId, force: true, ct).ConfigureAwait(false);
        }
    }

    private async ValueTask ReloadOnlineWalletsAsync(Guid payerId, Guid recipientId)
    {
        if (playerRuntime is null) return;
        await playerRuntime.ReloadWalletAndNotifyAsync(payerId, CancellationToken.None).ConfigureAwait(false);
        if (recipientId != payerId)
            await playerRuntime.ReloadWalletAndNotifyAsync(recipientId, CancellationToken.None).ConfigureAwait(false);
    }

    private (string Avatar, int RealmLevel) ResolveAuthorAppearance(Guid authorId, string dbAvatar, int dbRealmLevel)
    {
        if (playerRuntime?.TryGetLoaded(authorId) is { } online)
        {
            var av = string.IsNullOrWhiteSpace(online.State.Settings.Avatar) ? dbAvatar : online.State.Settings.Avatar;
            return (av, Math.Max(1, online.State.Progression.RealmLevel));
        }
        return (dbAvatar, Math.Max(1, dbRealmLevel));
    }

    private async ValueTask<IReadOnlyList<ForumCommentDto>> MapCommentsAsync(
        IReadOnlyList<ForumCommentRow> rows,
        CancellationToken ct)
    {
        if (rows.Count == 0) return [];
        var authorIds = rows.Select(r => r.AuthorId).Distinct().ToArray();
        var bestRanks = await leaderboards.GetBestPersonalRanksAsync(authorIds, LeaderboardAssembler.TopN, ct).ConfigureAwait(false);
        var list = new List<ForumCommentDto>(rows.Count);
        foreach (var row in rows)
        {
            var (avatar, realm) = ResolveAuthorAppearance(row.AuthorId, row.AuthorAvatar, row.AuthorRealmLevel);
            bestRanks.TryGetValue(row.AuthorId, out var topRank);
            list.Add(new ForumCommentDto(
                CommentId: row.CommentId.ToString("D"),
                PostId: row.PostId.ToString("D"),
                AuthorId: row.AuthorId.ToString("D"),
                AuthorName: row.AuthorName,
                AuthorAvatar: avatar,
                AuthorRealmLevel: realm,
                AuthorZongmenPrefix: row.AuthorZongmenPrefix,
                AuthorTopRank: topRank,
                Body: row.Body,
                IsAccepted: row.IsAccepted,
                MeritTippedTotal: row.MeritTippedTotal,
                CreatedAt: row.CreatedAt));
        }
        return list;
    }

    private async ValueTask<GuidePostDetailDto> MapDetailDtoAsync(
        GuidePostRow row,
        IReadOnlyList<ForumCommentRow> commentRows,
        ForumSummaryDto? forumSummary,
        CancellationToken ct)
    {
        var (authorAvatar, authorRealm) = ResolveAuthorAppearance(row.AuthorId, row.AuthorAvatar, row.AuthorRealmLevel);
        var bestRanks = await leaderboards.GetBestPersonalRanksAsync([row.AuthorId], LeaderboardAssembler.TopN, ct).ConfigureAwait(false);
        bestRanks.TryGetValue(row.AuthorId, out var topRank);
        var locked = !row.IsUnlockedByViewer;
        var comments = locked ? [] : await MapCommentsAsync(commentRows, ct).ConfigureAwait(false);
        return new GuidePostDetailDto(
            PostId: row.PostId.ToString("D"),
            AuthorId: row.AuthorId.ToString("D"),
            AuthorName: row.AuthorName,
            AuthorAvatar: authorAvatar,
            AuthorRealmLevel: authorRealm,
            AuthorZongmenPrefix: row.AuthorZongmenPrefix,
            AuthorTopRank: topRank,
            Title: row.Title,
            Summary: row.Summary,
            Body: locked ? null : row.Body,
            UnlockPrice: row.UnlockPrice,
            Locked: locked,
            IsUnlocked: row.IsUnlockedByViewer,
            LikedByMe: row.LikedByViewer,
            MyTippedStones: row.ViewerTippedStones,
            ViewCount: row.ViewCount,
            LikeCount: row.LikeCount,
            TipperCount: row.TipperCount,
            TotalRewardStones: row.TotalRewardStones,
            HotScore: PostgresGuideRepository.ComputeHotScore(row.ViewCount, row.LikeCount, row.TipperCount, row.TotalRewardStones),
            CreatedAt: row.CreatedAt,
            UpdatedAt: row.UpdatedAt,
            Board: row.Board,
            Status: row.Status,
            TradeSide: row.TradeSide,
            CommentCount: row.CommentCount,
            HasUnreadReplies: row.HasUnreadReplies,
            AcceptedCommentId: row.AcceptedCommentId?.ToString("D"),
            AcceptedResponderId: row.AcceptedResponderId?.ToString("D"),
            AcceptedResponderName: row.AcceptedResponderName,
            AcceptedAt: row.AcceptedAt,
            SystemMeritGranted: row.SystemMeritGranted,
            TotalMeritTipped: row.TotalMeritTipped,
            ResolutionNote: row.ResolutionNote,
            ResolvedAt: row.ResolvedAt,
            Comments: comments,
            ForumSummary: forumSummary);
    }

    public static int CountUnicodeRunes(string? text)
    {
        if (string.IsNullOrEmpty(text)) return 0;
        var count = 0;
        foreach (var _ in text.EnumerateRunes())
            count++;
        return count;
    }

    public static (string Title, string Summary, string Body, double UnlockPrice) ValidatePostContent(
        string? rawTitle,
        string? rawSummary,
        string? rawBody,
        double rawUnlockPrice)
    {
        var title = NormalizeLineEndings(rawTitle).Trim();
        var titleLen = CountUnicodeRunes(title);
        if (titleLen < 1 || titleLen > MaxTitleRunes)
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"攻略标题须为 1 至 {MaxTitleRunes} 字。");
        if (title.Contains('\n') || title.Contains('\r'))
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "攻略标题不得包含换行符。");

        var summary = NormalizeLineEndings(rawSummary).Trim();
        var summaryLen = CountUnicodeRunes(summary);
        if (summaryLen > MaxSummaryRunes)
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"攻略导语最多 {MaxSummaryRunes} 字。");

        var body = NormalizeLineEndings(rawBody).Trim();
        var bodyLen = CountUnicodeRunes(body);
        if (bodyLen < 1 || bodyLen > MaxBodyRunes)
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"攻略正文须为 1 至 {MaxBodyRunes:N0} 字（当前 {bodyLen:N0} 字）。");

        if (!double.IsFinite(rawUnlockPrice) || rawUnlockPrice < 0d
            || rawUnlockPrice > PostgresGuideRepository.MaxPriceOrTipStones
            || Math.Floor(rawUnlockPrice) != rawUnlockPrice)
        {
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"解锁门槛须为 0 至 {PostgresGuideRepository.MaxPriceOrTipStones:N0} 的整数灵石。");
        }

        return (title, summary, body, rawUnlockPrice);
    }

    public static (string Title, string Body, string? TradeSide) ValidateGeneralPostContent(
        string board,
        string? rawTitle,
        string? rawBody,
        string? rawTradeSide)
    {
        var body = NormalizeLineEndings(rawBody).Trim();
        var bodyLen = CountUnicodeRunes(body);

        if (board == ForumBoards.Question)
        {
            if (bodyLen < 1 || bodyLen > MaxQuestionBodyRunes)
                throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"提问内容须为 1 至 {MaxQuestionBodyRunes} 字（当前 {bodyLen} 字）。");

            var explicitTitle = NormalizeLineEndings(rawTitle).Trim().Replace('\n', ' ');
            string title;
            if (!string.IsNullOrWhiteSpace(explicitTitle))
            {
                if (CountUnicodeRunes(explicitTitle) > MaxQuestionTitleRunes)
                    throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"提问标题最多 {MaxQuestionTitleRunes} 字。");
                title = explicitTitle;
            }
            else
            {
                title = DeriveQuestionAutoTitle(body);
            }
            return (title, body, null);
        }

        var titleText = NormalizeLineEndings(rawTitle).Trim();
        var titleLen = CountUnicodeRunes(titleText);
        if (titleLen < 1 || titleLen > MaxTitleRunes)
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"帖子标题须为 1 至 {MaxTitleRunes} 字。");
        if (titleText.Contains('\n') || titleText.Contains('\r'))
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "帖子标题不得包含换行符。");

        if (board == ForumBoards.Bug)
        {
            if (bodyLen < 1 || bodyLen > MaxBugBodyRunes)
                throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"Bug 描述须为 1 至 {MaxBugBodyRunes:N0} 字（当前 {bodyLen:N0} 字）。");
            return (titleText, body, null);
        }

        if (board == ForumBoards.Trade)
        {
            if (bodyLen < 1 || bodyLen > MaxTradeBodyRunes)
                throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"交易说明须为 1 至 {MaxTradeBodyRunes:N0} 字（当前 {bodyLen:N0} 字）。");
            var side = (rawTradeSide ?? string.Empty).Trim().ToLowerInvariant();
            if (side is not (ForumTradeSides.Buy or ForumTradeSides.Sell))
                throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "交易帖必须选择「求购」或「出售」方向。");
            return (titleText, body, side);
        }

        throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "无效的论坛板块类型。");
    }

    public static string ValidateCommentBody(string? rawBody)
    {
        var body = NormalizeLineEndings(rawBody).Trim();
        var len = CountUnicodeRunes(body);
        if (len < 1 || len > MaxCommentBodyRunes)
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"评论内容须为 1 至 {MaxCommentBodyRunes} 字（当前 {len} 字）。");
        return body;
    }

    private static double ValidateOptionalMeritTip(double rawAmount)
    {
        if (!double.IsFinite(rawAmount) || rawAmount == 0d)
            return 0d;
        return ValidatePositiveIntegerMerit(rawAmount, "打赏流通功德数额");
    }

    private static double ValidatePositiveIntegerMerit(double amount, string fieldName)
    {
        if (!double.IsFinite(amount) || amount < 1d
            || amount > PostgresGuideRepository.MaxMeritTipAmount
            || Math.Floor(amount) != amount)
        {
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"{fieldName}须为 1 至 {PostgresGuideRepository.MaxMeritTipAmount:N0} 的整数流通功德。");
        }
        return amount;
    }

    private static double ValidatePositiveIntegerStones(double amount, string fieldName)
    {
        if (!double.IsFinite(amount) || amount < 1d
            || amount > PostgresGuideRepository.MaxPriceOrTipStones
            || Math.Floor(amount) != amount)
        {
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, $"{fieldName}须为 1 至 {PostgresGuideRepository.MaxPriceOrTipStones:N0} 的整数灵石。");
        }
        return amount;
    }

    /// <summary>
    /// 从提问帖正文自动推导胶囊安全标题：先剥离 <c>{{img:...}}</c>、<c>{{sticker:...}}</c>、Markdown 图片与行首 <c>#</c> 标记，
    /// 提取首个非空文本行（纯图片/表情帖回退默认标题「提问」），并在不切碎 <c>{{...}}</c> 实体胶囊的前提下确保总 Rune 数不超过 <see cref="MaxTitleRunes"/>。
    /// </summary>
    private static string DeriveQuestionAutoTitle(string body)
    {
        var strippedMedia = QuestionMediaStripRegex.Replace(body, " ");
        string? firstLine = null;
        foreach (var rawLine in strippedMedia.Split('\n'))
        {
            var rawTrimmed = rawLine.Trim();
            if (rawTrimmed.Length == 0 || QuestionSkipControlLineRegex.IsMatch(rawTrimmed))
                continue;
            var span = rawTrimmed.AsSpan();
            while (!span.IsEmpty && (char.IsWhiteSpace(span[0]) || span[0] == '#' || span[0] == '>'))
                span = span[1..];
            if (span.IsEmpty) continue;
            var candidate = span.ToString();
            if (QuestionSkipControlLineRegex.IsMatch(candidate))
                continue;
            var collapsed = string.Join(' ', candidate.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
            if (collapsed.Length > 0)
            {
                firstLine = collapsed;
                break;
            }
        }

        if (string.IsNullOrWhiteSpace(firstLine))
            return DefaultQuestionFallbackTitle;

        var rawRunes = 0;
        var visibleRunes = 0;
        var idx = 0;
        var cutIndex = 0;
        var truncated = false;

        while (idx < firstLine.Length)
        {
            var remaining = firstLine.AsSpan(idx);
            if (remaining.StartsWith("{{", StringComparison.Ordinal))
            {
                var closeIdx = firstLine.IndexOf("}}", idx + 2, StringComparison.Ordinal);
                if (closeIdx < 0)
                {
                    if (cutIndex == 0)
                    {
                        var readableUnclosed = PostgresGuideRepository.ExtractReadableCapsuleText(remaining[2..]);
                        if (string.IsNullOrWhiteSpace(readableUnclosed))
                            return DefaultQuestionFallbackTitle;
                        return TruncatePlainTitle(readableUnclosed, forceEllipsis: false);
                    }
                    truncated = true;
                    break;
                }

                var capsuleEnd = closeIdx + 2;
                var capsuleSpan = firstLine.AsSpan(idx, capsuleEnd - idx);
                var capsuleRawRunes = CountSpanRunes(capsuleSpan);
                var readable = PostgresGuideRepository.ExtractReadableCapsuleText(firstLine.AsSpan(idx + 2, closeIdx - (idx + 2)));
                var capsuleVisibleRunes = Math.Max(1, CountUnicodeRunes(readable));
                var atEnd = capsuleEnd == firstLine.Length;
                var rawBudget = atEnd ? MaxTitleRunes : MaxTitleRunes - 1;

                if (rawRunes + capsuleRawRunes <= rawBudget && visibleRunes + capsuleVisibleRunes <= MaxQuestionTitleRunes)
                {
                    rawRunes += capsuleRawRunes;
                    visibleRunes += capsuleVisibleRunes;
                    idx = capsuleEnd;
                    cutIndex = idx;
                    continue;
                }

                if (cutIndex == 0)
                {
                    if (string.IsNullOrWhiteSpace(readable))
                        return DefaultQuestionFallbackTitle;
                    return TruncatePlainTitle(readable, forceEllipsis: !atEnd);
                }

                truncated = true;
                break;
            }

            if (Rune.DecodeFromUtf16(remaining, out _, out var charsConsumed) != System.Buffers.OperationStatus.Done || charsConsumed <= 0)
                charsConsumed = 1;

            var runeAtEnd = idx + charsConsumed == firstLine.Length;
            var runeRawBudget = runeAtEnd ? MaxTitleRunes : MaxTitleRunes - 1;
            var runeVisibleBudget = runeAtEnd ? MaxQuestionTitleRunes : MaxQuestionTitleRunes - 1;
            if (rawRunes + 1 <= runeRawBudget && visibleRunes + 1 <= runeVisibleBudget)
            {
                rawRunes++;
                visibleRunes++;
                idx += charsConsumed;
                cutIndex = idx;
            }
            else
            {
                truncated = true;
                break;
            }
        }

        if (!truncated)
            return firstLine;

        var prefix = firstLine.AsSpan(0, cutIndex).TrimEnd();
        return prefix.IsEmpty ? DefaultQuestionFallbackTitle : string.Concat(prefix, "…");
    }

    private static string TruncatePlainTitle(string plain, bool forceEllipsis)
    {
        var runeCount = CountUnicodeRunes(plain);
        if (runeCount <= MaxQuestionTitleRunes && !forceEllipsis)
            return plain.Trim();
        var prefix = PostgresGuideRepository.TakePlainRunesPrefix(plain, MaxQuestionTitleRunes - 1);
        return string.IsNullOrWhiteSpace(prefix) ? DefaultQuestionFallbackTitle : string.Concat(prefix, "…");
    }

    private static int CountSpanRunes(ReadOnlySpan<char> span)
    {
        var count = 0;
        foreach (var _ in span.EnumerateRunes())
            count++;
        return count;
    }

    /// <summary>
    /// 统一换行符并剥离 NUL（\0）等非法控制字符与孤立代理项，保留多行排版所需的 \n 与 \t，
    /// 防止畸形输入在写入 PostgreSQL UTF-8 列时抛出 22021 编码异常。
    /// </summary>
    public static string SanitizeForumText(string? input)
        => Domain.Common.Utf8TextSanitizer.SanitizeMultiline(input);

    private static string NormalizeLineEndings(string? input) => SanitizeForumText(input);
}
