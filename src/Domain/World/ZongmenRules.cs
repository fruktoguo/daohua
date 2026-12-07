using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Domain.World;

/// <summary>宗门组织的纯规则；驻地使用普通节点身份，建筑仍由节点建筑规则结算。</summary>
public static class ZongmenRules
{
    /// <summary>创建宗门消耗的宗门令牌物品 ID。</summary>
    public const string TokenItemId = "item.zongmen-lingpai";
    /// <summary>决定成员容量上限的宗门大殿建筑 ID。</summary>
    public const string HallBuildingId = "building.zongmen-dadian";
    /// <summary>宗门动态驻地节点 ID 前缀（后接无连字符 32 位宗门 GUID）。</summary>
    public const string ResidencePrefix = "node.zongmen.";
    /// <summary>1 级宗门大殿时的初始成员人数上限。</summary>
    public const double InitialCapacity = 20;
    /// <summary>宗门大殿每提升 1 级增加的成员容量。</summary>
    public const double CapacityPerLevel = 5;
    /// <summary>宗门职阶中文名表（下标 0=宗主 至 6=杂役，数值越小权限越高）。</summary>
    public static readonly string[] RoleNames = ["宗主", "副宗主", "太上长老", "长老", "内门弟子", "外门弟子", "杂役"];

    /// <summary>名称按统一规范化口径裁决唯一性，避免宽窄字符和首尾空白绕过重名约束。</summary>
    public static string NormalizeName(string name)
    {
        if (name is null || Utf8TextSanitizer.ContainsControlOrLoneSurrogate(name))
            throw new DomainException(DomainErrorCode.InvalidArgument, "宗门名称须为2至16字。");
        var normalized = name.Trim().Normalize(NormalizationForm.FormKC);
        var count = new StringInfo(normalized).LengthInTextElements;
        if (count is < 2 or > 16 || normalized.Any(char.IsControl))
            throw new DomainException(DomainErrorCode.InvalidArgument, "宗门名称须为2至16字。");
        return normalized;
    }

    /// <summary>所属前缀必须为单个汉字，不承担宗门全名的唯一标识职责。</summary>
    public static string NormalizePrefix(string prefix)
    {
        if (prefix is null || Utf8TextSanitizer.ContainsControlOrLoneSurrogate(prefix))
            throw new DomainException(DomainErrorCode.InvalidArgument, "宗门前缀须为一个汉字。");
        var value = prefix.Trim().Normalize(NormalizationForm.FormKC);
        if (!Regex.IsMatch(value, @"\A[\p{IsCJKUnifiedIdeographs}]\z", RegexOptions.CultureInvariant))
            throw new DomainException(DomainErrorCode.InvalidArgument, "宗门前缀须为一个汉字。");
        return value;
    }

    /// <summary>个人地图与角色位置采用同一驻地偏移，避免驻地标记覆盖公共入口。</summary>
    public static (double X, double Y) ResidenceCoordinates(double anchorX, double anchorY)
        => (anchorX + 6, anchorY + 6);

    /// <summary>将宗门 ID 编码为对应的动态驻地节点 ID。</summary>
    public static string ResidenceNodeId(Guid id) => ResidencePrefix + id.ToString("N");
    /// <summary>尝试从节点 ID 解析宗门驻地 GUID；非宗门驻地节点返回 false。</summary>
    public static bool TryResidenceId(string? nodeId, out Guid id)
    {
        id = default;
        return nodeId is not null && nodeId.StartsWith(ResidencePrefix, StringComparison.Ordinal)
            && Guid.TryParseExact(nodeId[ResidencePrefix.Length..], "N", out id);
    }

    /// <summary>按宗门大殿等级计算当前可容纳的最大成员数（20 + 5 × (level - 1)）。</summary>
    public static double MemberCapacity(int hallLevel) => InitialCapacity + CapacityPerLevel * Math.Max(0, hallLevel - 1);
    /// <summary>判定给定职阶是否具备宗门管理权限（0=宗主 至 3=长老）。</summary>
    public static bool CanManage(int role) => role is >= 0 and <= 3;
    /// <summary>判定操作者职阶是否可管理目标成员（具备管理权限且职阶严格高于目标）。</summary>
    public static bool CanManageMember(int actorRole, int targetRole) => CanManage(actorRole) && actorRole < targetRole;
    /// <summary>拼接带宗门单字前缀的角色展示名（无前缀时原样返回）。</summary>
    public static string DisplayName(string name, string? prefix) => string.IsNullOrEmpty(prefix) ? name : $"[{prefix}] {name}";
}
