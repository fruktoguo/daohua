using System.Text.Json.Serialization;

namespace Protocol;

/// <summary>道友论坛板块常量。</summary>
public static class ForumBoards
{
    /// <summary>攻略心得板块。</summary>
    public const string Guide = "guide";
    /// <summary>道友提问板块。</summary>
    public const string Question = "question";
    /// <summary>缺陷反馈板块。</summary>
    public const string Bug = "bug";
    /// <summary>坊市求购与出售板块。</summary>
    public const string Trade = "trade";

    /// <summary>判断给定字符串是否为受支持的道友论坛板块标识。</summary>
    public static bool IsValid(string? board)
        => board is Guide or Question or Bug or Trade;

    /// <summary>将输入板块名裁剪并小写归一化；无法识别时默认回落为攻略板块（<see cref="Guide"/>）。</summary>
    public static string Normalize(string? board)
        => (board ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            Question => Question,
            Bug => Bug,
            Trade => Trade,
            _ => Guide
        };
}

/// <summary>道友论坛帖子状态常量。</summary>
public static class ForumPostStatuses
{
    /// <summary>待解决/开放中（可正常讨论与回复）。</summary>
    public const string Open = "open";
    /// <summary>已采纳（反馈板块纯正向优化/建议已采纳）。</summary>
    public const string Adopted = "adopted";
    /// <summary>已解决（提问板块已采纳结帖，或反馈板块机制疑问已解答）。</summary>
    public const string Resolved = "resolved";
    /// <summary>已修复（反馈板块缺陷已完成修复）。</summary>
    public const string Fixed = "fixed";
    /// <summary>已关闭（交易完结或由发帖人/管理员关闭）。</summary>
    public const string Closed = "closed";

    /// <summary>将输入状态词条裁剪并转为全小写，供查询筛选与状态校验复用。</summary>
    public static string NormalizeToken(string? status)
        => (status ?? string.Empty).Trim().ToLowerInvariant();

    /// <summary>判断是否为受支持的论坛列表状态筛选项。</summary>
    public static bool IsValidFilter(string? status)
        => status is Open or Adopted or Resolved or Fixed or Closed;

    /// <summary>判断是否为反馈板块（<see cref="ForumBoards.Bug"/>）合法状态值。</summary>
    public static bool IsBugStatus(string? status)
        => status is Open or Adopted or Resolved or Fixed;

    /// <summary>判断反馈板块帖子是否处于已处理归类状态（已采纳 / 已解决 / 已修复）。</summary>
    public static bool IsBugHandled(string? status)
        => status is Adopted or Resolved or Fixed;
}

/// <summary>道友论坛交易板块方向常量。</summary>
public static class ForumTradeSides
{
    /// <summary>求购方向。</summary>
    public const string Buy = "buy";
    /// <summary>出售方向。</summary>
    public const string Sell = "sell";
}

/// <summary>道友论坛未读提问回复红点摘要（WS ForumSummary 帧与 HTTP summary 共用）。</summary>
/// <param name="UnreadQuestionCount">当前存在他人新回复且尚未结帖的本人提问帖数量。</param>
public sealed record ForumSummaryDto(int UnreadQuestionCount);

/// <summary>修士在个人排行榜（除宗门榜外）的上榜荣誉头衔投影。</summary>
/// <param name="BoardId">榜单唯一标识（如 realm、technique.alchemy、valuation、spirit-stone、duel）。</param>
/// <param name="Kind">榜别大类（realm / technique / valuation / spirit-stone / duel）。</param>
/// <param name="TechniqueId">技艺榜对应的生活技艺 ID；非技艺榜为 null。</param>
/// <param name="Rank">当前整点快照名次（1..50）。</param>
public sealed record GuideRankBadgeDto(
    string BoardId,
    string Kind,
    string? TechniqueId,
    int Rank);

/// <summary>当前认证修士在道友论坛的发帖资格、分板块配额与未读提问摘要。</summary>
/// <param name="CanCreate">当前是否允许立即发布新攻略（上榜且非机器人且今日攻略额度未满）。</param>
/// <param name="IsRanked">当前是否在至少一张个人排行榜位列 Top 50。</param>
/// <param name="IsBot">当前账号是否为机器人账号。</param>
/// <param name="DailyLimit">攻略自然日新发帖上限（固定 1）。</param>
/// <param name="TodayPublishedCount">今日（UTC+8）已发布新攻略次数（删帖不退额度）。</param>
/// <param name="TopRank">发帖栏展示的最佳个人榜名次徽标。</param>
/// <param name="CanCreateGeneral">当前是否允许在提问/Bug/交易板块发布新帖（非机器人且日/周共享额度均未满）。</param>
/// <param name="GeneralDailyLimit">非攻略板块共享自然日发帖上限（固定 10）。</param>
/// <param name="GeneralTodayPublishedCount">今日（UTC+8）非攻略板块累计已发帖次数。</param>
/// <param name="GeneralWeeklyLimit">非攻略板块共享自然周（周一 00:00 清零）发帖上限（固定 30）。</param>
/// <param name="GeneralWeekPublishedCount">本自然周非攻略板块累计已发帖次数。</param>
/// <param name="UnreadQuestionCount">本人未结帖提问中有他人新回复的帖子数（红点计数）。</param>
public sealed record GuidePermissionsDto(
    bool CanCreate,
    bool IsRanked,
    bool IsBot,
    int DailyLimit,
    int TodayPublishedCount,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] GuideRankBadgeDto? TopRank,
    bool CanCreateGeneral = false,
    int GeneralDailyLimit = 10,
    int GeneralTodayPublishedCount = 0,
    int GeneralWeeklyLimit = 30,
    int GeneralWeekPublishedCount = 0,
    int UnreadQuestionCount = 0);

/// <summary>评论所属帖子由详情或发评论的请求确定。未采纳且未打赏的普通回复省略对应标记和金额。</summary>
public sealed record ForumCommentDto(
    string CommentId,
    string AuthorId,
    string AuthorName,
    string AuthorAvatar,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AuthorZongmenPrefix,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] GuideRankBadgeDto? AuthorTopRank,
    string Body,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool IsAccepted,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] double MeritTippedTotal,
    DateTimeOffset CreatedAt);

/// <summary>道友论坛帖子列表条目摘要 DTO（攻略付费未解锁态不含完整正文）。</summary>
public sealed record GuidePostSummaryDto(
    string PostId,
    string AuthorId,
    string AuthorName,
    string AuthorAvatar,
    int AuthorRealmLevel,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AuthorZongmenPrefix,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] GuideRankBadgeDto? AuthorTopRank,
    string Title,
    string Excerpt,
    double UnlockPrice,
    bool IsUnlocked,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool LikedByMe,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] int ViewCount,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] int LikeCount,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] double TotalRewardStones,
    DateTimeOffset CreatedAt,
    string Status = ForumPostStatuses.Open,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TradeSide = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] int CommentCount = 0,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool HasUnreadReplies = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AcceptedResponderName = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] double SystemMeritGranted = 0,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] double TotalMeritTipped = 0);

/// <summary>道友论坛列表查询响应 DTO。</summary>
public sealed record GuideListResponseDto(
    int TotalCount,
    GuidePermissionsDto Permissions,
    IReadOnlyList<GuidePostSummaryDto> Items,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? StatusFilter = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TradeSideFilter = null);

/// <summary>道友论坛完整详情 DTO；攻略 Locked 为 true 时 Body 严格为 null 且 Comments 为空。</summary>
public sealed record GuidePostDetailDto(
    string PostId,
    string AuthorId,
    string AuthorName,
    string AuthorAvatar,
    int AuthorRealmLevel,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AuthorZongmenPrefix,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] GuideRankBadgeDto? AuthorTopRank,
    string Title,
    string Summary,
    string? Body,
    double UnlockPrice,
    bool Locked,
    bool LikedByMe,
    double MyTippedStones,
    int ViewCount,
    int LikeCount,
    int TipperCount,
    double TotalRewardStones,
    DateTimeOffset CreatedAt,
    string Board = ForumBoards.Guide,
    string Status = ForumPostStatuses.Open,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TradeSide = null,
    int CommentCount = 0,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] double SystemMeritGranted = 0,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] double TotalMeritTipped = 0,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ResolutionNote = null,
    IReadOnlyList<ForumCommentDto>? Comments = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ForumSummaryDto? ForumSummary = null);

/// <summary>发布新帖请求载荷（支持四板块；默认 Board="guide" 兼容既有攻略请求）。</summary>
public sealed record CreateGuidePostRequest(
    string Title,
    string? Summary,
    string Body,
    double UnlockPrice,
    string? Board = null,
    string? TradeSide = null);

/// <summary>编辑已有帖子请求载荷。</summary>
public sealed record UpdateGuidePostRequest(
    string Title,
    string? Summary,
    string Body,
    double UnlockPrice,
    string? TradeSide = null);

/// <summary>帖子点赞/取消赞请求载荷。</summary>
public sealed record SetGuideLikeRequest(bool Liked);

/// <summary>帖子点赞响应载荷。</summary>
public sealed record SetGuideLikeResponse(
    string PostId,
    bool Liked,
    int LikeCount);

/// <summary>付费解锁攻略请求载荷。</summary>
/// <param name="RequestId">客户端请求标识。</param>
/// <param name="ExpectedPrice">客户端展示的预期解锁价格（防作者刚涨价滑点）。</param>
public sealed record UnlockGuidePostRequest(
    string RequestId,
    double ExpectedPrice);

/// <summary>自由打赏攻略请求载荷（灵石）。</summary>
/// <param name="RequestId">客户端幂等请求标识。</param>
/// <param name="Amount">打赏整数灵石数额（1..100,000）。</param>
public sealed record TipGuidePostRequest(
    string RequestId,
    double Amount);

/// <summary>打赏攻略成功响应载荷。</summary>
public sealed record TipGuidePostResponse(
    string PostId,
    double PaidStones,
    double AuthorReceivedStones,
    double MyTippedStones,
    int TipperCount,
    double TotalRewardStones);

/// <summary>发表论坛评论请求载荷（单条 1..300 字）。</summary>
public sealed record CreateForumCommentRequest(string Body);

/// <summary>提问帖采纳回答并结帖请求载荷。</summary>
/// <param name="CommentId">被采纳的非本人回答 ID。</param>
/// <param name="RequestId">客户端幂等请求标识。</param>
/// <param name="TipMeritAmount">可选附带打赏的流通功德数额（0 或 1..10,000 整数，严禁使用绑定功德）。</param>
public sealed record AcceptQuestionCommentRequest(
    string CommentId,
    string RequestId,
    double TipMeritAmount = 0);

/// <summary>提问帖采纳回答并结帖响应载荷。</summary>
public sealed record AcceptQuestionCommentResponse(
    GuidePostDetailDto Detail,
    double SystemMeritGranted,
    bool PairCooldownHit,
    double TipPaidMerit,
    double TipReceivedMerit);

/// <summary>向提问回答手动打赏流通功德请求载荷。</summary>
/// <param name="RequestId">客户端幂等请求标识。</param>
/// <param name="Amount">打赏整数流通功德数额（1..10,000，不可使用绑定功德）。</param>
public sealed record TipForumCommentMeritRequest(
    string RequestId,
    double Amount);

/// <summary>向提问回答手动打赏流通功德响应载荷。</summary>
public sealed record TipForumCommentMeritResponse(
    string PostId,
    string CommentId,
    double PaidMerit,
    double RecipientReceivedMerit,
    double CommentMeritTippedTotal,
    double PostTotalMeritTipped);

/// <summary>交易帖开关状态请求载荷。</summary>
public sealed record SetTradePostStatusRequest(bool Closed);

/// <summary>公开/运维 Bug 反馈评论条目（脱敏，不含账号隐私）。</summary>
public sealed record PublicBugCommentDto(
    string CommentId,
    string AuthorName,
    string Body,
    DateTimeOffset CreatedAt);

/// <summary>公开只读未解决 Bug API 单个条目（免登录公网可读，仅含脱敏展示字段）。</summary>
public sealed record PublicBugItemDto(
    string PostId,
    string Title,
    string Body,
    string Status,
    string AuthorName,
    int AuthorRealmLevel,
    int CommentCount,
    string ResolutionNote,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    DateTimeOffset? ResolvedAt,
    IReadOnlyList<PublicBugCommentDto> Comments);

/// <summary>公开/运维 Bug 列表响应 DTO。</summary>
public sealed record PublicBugListResponseDto(
    string Status,
    int TotalCount,
    IReadOnlyList<PublicBugItemDto> Items);

/// <summary>运维内部 API 标记 Bug 已解决请求载荷。</summary>
public sealed record OpsResolveBugRequest(string? ResolutionNote = null, string? Status = null);

/// <summary>运维内部 API 更新反馈帖归类状态（open / adopted / resolved / fixed）请求载荷。</summary>
public sealed record OpsSetBugStatusRequest(string Status, string? ResolutionNote = null);

/// <summary>付费查阅他人角色名片配装请求载荷。</summary>
/// <param name="RequestId">客户端请求标识。</param>
/// <param name="ExpectedPrice">客户端名片上展示的查阅价格（防目标刚涨价滑点）。</param>
public sealed record UnlockPlayerLoadoutRequest(
    string RequestId,
    double ExpectedPrice);

/// <summary>付费查阅他人角色名片配装响应载荷。</summary>
public sealed record UnlockPlayerLoadoutResponse(
    string TargetPlayerId,
    double PaidStones,
    double TargetReceivedStones,
    double UnlockedUntilUnixSeconds);
