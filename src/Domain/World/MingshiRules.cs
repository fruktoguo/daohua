namespace Domain.World;

/// <summary>
/// 命石刻印与瞬息传送纯领域规则（总纲 §8.3.1c）：
/// - 底层持久化与协议均按多槽位列表建模，当前默认开放 1 个传送点槽位（槽位 0），
///   后续扩展多槽位只需提升已开放槽位上限而无需重构存档结构或协议；
/// - 刻印当前地点不消耗命石且不触发冷却（仅校验持有至少 1 块）；
/// - 瞬息传送每次消耗 1 块命石并触发独立冷却。
/// </summary>
public static class MingshiRules
{
    /// <summary>命石配表物品 ID。</summary>
    public const string ItemId = "item.mingshi";

    /// <summary>当前版本默认开放的命石传送点槽位数量（兼容多槽位扩展）。</summary>
    public const int DefaultUnlockedSlots = 1;

    /// <summary>持久化与协议允许承载的最大传送点槽位上限（防畸形存档越界注入）。</summary>
    public const int MaxSupportedSlots = 16;

    /// <summary>命石瞬息传送独立冷却时间（秒）。</summary>
    public const double TeleportCooldownSeconds = 300d;

    /// <summary>自定义锚点备注名最大长度（为未来多槽位命名预留）。</summary>
    public const int MaxLabelLength = 32;

    /// <summary>
    /// 计算角色当前已开放的命石传送点槽位数。
    /// 当前阶段恒返回 <see cref="DefaultUnlockedSlots"/>（1 槽），后续开放额外槽位时统一从此单点扩展。
    /// </summary>
    public static int ResolveUnlockedSlots() => DefaultUnlockedSlots;

    /// <summary>计算距离命石传送冷却结束还剩多少秒；未冷却时返回 0。</summary>
    public static double ResolveCooldownRemainingSeconds(double cooldownUntilUnixSeconds, DateTimeOffset now)
    {
        if (!double.IsFinite(cooldownUntilUnixSeconds) || cooldownUntilUnixSeconds <= 0d) return 0d;
        var nowUnixSeconds = now.ToUnixTimeMilliseconds() / 1000d;
        var remaining = cooldownUntilUnixSeconds - nowUnixSeconds;
        return remaining > 0d ? remaining : 0d;
    }

    /// <summary>校验节点是否允许被命石刻印（须为非空且非宗门动态驻地的静态大地图节点 ID）。</summary>
    public static bool IsInscribableNodeId(string? nodeId)
        => !string.IsNullOrWhiteSpace(nodeId)
           && nodeId.Trim().Length <= 128
           && !ZongmenRules.TryResidenceId(nodeId.Trim(), out _);
}

/// <summary>
/// 命石刻印的单个传送点槽位快照。
/// 按 <see cref="SlotIndex"/>（从 0 起）唯一标识，支持多槽位并存与未来自定义备注名扩展。
/// </summary>
/// <param name="SlotIndex">传送点槽位索引（0 起，当前开放 0）。</param>
/// <param name="NodeId">刻印的世界地图静态节点 ID。</param>
/// <param name="InscribedAtUnixSeconds">刻印时刻（Unix 秒）。</param>
/// <param name="Label">可选自定义槽位备注名（预留，最大 32 字）。</param>
public sealed record TeleportAnchorState(
    int SlotIndex,
    string NodeId,
    double InscribedAtUnixSeconds = 0,
    string? Label = null)
{
    /// <summary>校验单条传送点记录的持久化不变量。</summary>
    public bool IsValid =>
        SlotIndex >= 0
        && SlotIndex < MingshiRules.MaxSupportedSlots
        && MingshiRules.IsInscribableNodeId(NodeId)
        && double.IsFinite(InscribedAtUnixSeconds)
        && InscribedAtUnixSeconds >= 0
        && (Label is null || Label.Length <= MingshiRules.MaxLabelLength);
}
