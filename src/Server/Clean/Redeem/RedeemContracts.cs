using Protocol;

namespace Server.Clean.Redeem;

/// <summary>兑换码业务异常分类（映射为明确的 HTTP 状态码与契约错误码）。</summary>
public enum RedeemOperationFailure
{
    /// <summary>兑换码格式非法或为空。</summary>
    InvalidCode = 0,
    /// <summary>运营建码或查询参数非法。</summary>
    InvalidArgument = 1,
    /// <summary>玩家角色不存在或已停用。</summary>
    PlayerNotFound = 2,
    /// <summary>系统机器人账号禁止使用兑换码。</summary>
    BotRestricted = 3,
    /// <summary>目标兑换码或批次不存在。</summary>
    NotFound = 4,
    /// <summary>兑换码批次已被停用。</summary>
    Disabled = 5,
    /// <summary>兑换码已超过有效截止时间。</summary>
    Expired = 6,
    /// <summary>通用口令码全服领取次数已耗尽。</summary>
    Exhausted = 7,
    /// <summary>单次专属兑换码已被使用。</summary>
    CodeAlreadyUsed = 8,
    /// <summary>当前玩家已领取过同一批次兑换码。</summary>
    AlreadyClaimedBatch = 9,
    /// <summary>拟创建的口令码与既有兑换码冲突。</summary>
    CodeConflict = 10
}

/// <summary>兑换码业务异常。</summary>
public sealed class RedeemOperationException(RedeemOperationFailure failure, string message) : Exception(message)
{
    /// <summary>业务失败分类，供端点层映射对应的 HTTP 状态码与错误码。</summary>
    public RedeemOperationFailure Failure { get; } = failure;
}

/// <summary>运营后台创建通用口令码请求。</summary>
public sealed record OpsCreateUniversalRedeemRequest(
    string Code,
    string Title,
    IReadOnlyList<RedeemRewardDto>? Rewards,
    int? MaxClaims,
    int? ExpireDays,
    bool NeverExpire = false);

/// <summary>运营后台批量生成单次兑换码请求。</summary>
public sealed record OpsCreateSingleUseRedeemRequest(
    int Count,
    string? Prefix,
    string Title,
    IReadOnlyList<RedeemRewardDto>? Rewards,
    int? ExpireDays,
    bool NeverExpire = false,
    bool AllowMultiplePerPlayer = false);

/// <summary>运营后台停用或恢复兑换码批次请求。</summary>
public sealed record OpsSetRedeemBatchDisabledRequest(
    long BatchId,
    bool Disabled);

/// <summary>运营后台查看的兑换码批次摘要记录。</summary>
public sealed record OpsRedeemBatchDto(
    long BatchId,
    string Title,
    string Mode,
    string? UniversalCode,
    IReadOnlyList<RedeemRewardDto> Rewards,
    int? MaxClaims,
    int ClaimedCount,
    DateTimeOffset CreatedAt,
    DateTimeOffset? ExpiresAt,
    DateTimeOffset? DisabledAt,
    bool IsActive,
    bool AllowMultiplePerPlayer = false);

/// <summary>运营后台查看/导出的单条兑换码明细。</summary>
public sealed record OpsRedeemCodeItemDto(
    string Code,
    Guid? RedeemedBy,
    string? RedeemedByName,
    DateTimeOffset? RedeemedAt);

/// <summary>运营后台创建兑换码批次响应（单次码模式下返回全部新生成的兑换码供复制/导出）。</summary>
public sealed record OpsCreateRedeemBatchResponse(
    OpsRedeemBatchDto Batch,
    IReadOnlyList<string> Codes);
