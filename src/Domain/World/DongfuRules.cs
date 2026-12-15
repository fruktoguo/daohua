using System.Globalization;
using System.Text;

namespace Domain.World;

/// <summary>
/// 个人洞府纯领域规则：开辟/搬迁成本、冷却、名称规范化、动态节点 ID 与三域驻地判定。
/// 洞府为玩家个人私有驻地（一人一座），与宗门驻地共享「挂靠锚点 + 1/4 轻量化叠加 + 灵田」体系。
/// </summary>
public static class DongfuRules
{
    /// <summary>个人洞府动态节点 ID 前缀（后接无连字符 32 位玩家 GUID）。</summary>
    public const string ResidencePrefix = "node.dongfu.";
    /// <summary>开辟洞府所需灵石数量。</summary>
    public const double CreateSpiritStoneCost = 10_000;
    /// <summary>开辟洞府所需百炼铁数量。</summary>
    public const double CreateRefinedIronCost = 1_000;
    /// <summary>开辟洞府消耗的百炼铁物品 ID。</summary>
    public const string RefinedIronItemId = "item.refined-iron";
    /// <summary>开辟/搬迁洞府消耗的灵石货币 ID。</summary>
    public const string SpiritStoneItemId = "currency.spirit-stone";
    /// <summary>搬迁洞府所需灵石数量。</summary>
    public const double RelocateSpiritStoneCost = 5_000;
    /// <summary>搬迁洞府冷却时长（秒，固定 24 小时）。</summary>
    public const double RelocateCooldownSeconds = 86_400;
    /// <summary>洞府名称允许的最短字数（文本元素数）。</summary>
    public const int MinNameLength = 2;
    /// <summary>洞府名称允许的最长字数（文本元素数）。</summary>
    public const int MaxNameLength = 12;

    /// <summary>按角色道号生成默认洞府名，超出长度上限时安全截断并保留「的洞府」后缀。</summary>
    public static string DefaultName(string displayName)
    {
        var clean = Utf8TextSanitizer.SanitizeSingleLine(displayName);
        if (string.IsNullOrWhiteSpace(clean))
            return "无名洞府";
        var suffix = "的洞府";
        var maxBase = MaxNameLength - suffix.Length;
        var enumerator = StringInfo.GetTextElementEnumerator(clean);
        var sb = new StringBuilder(clean.Length + suffix.Length);
        var taken = 0;
        while (enumerator.MoveNext() && taken < maxBase)
        {
            sb.Append(enumerator.GetTextElement());
            taken++;
        }
        sb.Append(suffix);
        return sb.ToString();
    }

    /// <summary>规范化洞府自定义名称（2~12 字，去首尾空白与控制字符，不要求全服唯一）。</summary>
    public static string NormalizeName(string name)
    {
        if (name is null || Utf8TextSanitizer.ContainsControlOrLoneSurrogate(name))
            throw new DomainException(DomainErrorCode.InvalidArgument, "洞府名称须为2至12字。");
        var normalized = name.Trim().Normalize(NormalizationForm.FormKC);
        var count = new StringInfo(normalized).LengthInTextElements;
        if (count is < MinNameLength or > MaxNameLength || normalized.Any(char.IsControl))
            throw new DomainException(DomainErrorCode.InvalidArgument, "洞府名称须为2至12字。");
        return normalized;
    }

    /// <summary>个人地图上洞府相对于挂靠节点的默认逻辑偏移（位于宗门 (+6,+6) 异侧避免重叠）。</summary>
    public static (double X, double Y) ResidenceCoordinates(double anchorX, double anchorY)
        => (anchorX - 6, anchorY + 6);

    /// <summary>将玩家 ID 编码为对应的动态洞府节点 ID。</summary>
    public static string ResidenceNodeId(Guid playerId) => ResidencePrefix + playerId.ToString("N");

    /// <summary>尝试从节点 ID 解析个人洞府归属玩家 GUID；非洞府节点返回 false。</summary>
    public static bool TryResidenceId(string? nodeId, out Guid playerId)
    {
        playerId = default;
        return nodeId is not null && nodeId.StartsWith(ResidencePrefix, StringComparison.Ordinal)
            && Guid.TryParseExact(nodeId[ResidencePrefix.Length..], "N", out playerId);
    }

    /// <summary>判定给定节点 ID 是否为任意专属驻地（宗门驻地或个人洞府）。</summary>
    public static bool IsResidenceNodeId(string? nodeId)
        => ZongmenRules.TryResidenceId(nodeId, out _) || TryResidenceId(nodeId, out _);

    /// <summary>计算距离下次允许搬迁洞府的剩余冷却秒数（无冷却或已过冷却返回 0）。</summary>
    public static long RelocateCooldownRemainingSeconds(DateTimeOffset? lastRelocatedAt, DateTimeOffset now)
    {
        if (lastRelocatedAt is null) return 0;
        var elapsed = (now - lastRelocatedAt.Value).TotalSeconds;
        var remaining = RelocateCooldownSeconds - elapsed;
        return remaining > 0 ? (long)Math.Ceiling(remaining) : 0;
    }
}
