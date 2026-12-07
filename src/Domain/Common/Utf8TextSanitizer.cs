using System.Text;

namespace Domain.Common;

/// <summary>
/// PostgreSQL UTF-8 文本输入净化与校验工具：
/// 剥离或检测 NUL（<c>\0</c>）、非法控制字符与孤立 UTF-16 代理项（保留合法 Emoji/扩展汉字代理对），
/// 阻断畸形字符串进入数据库参数触发 <c>22021</c> 编码异常或 <see cref="string.Normalize()"/> 崩溃。
/// </summary>
public static class Utf8TextSanitizer
{
    /// <summary>
    /// 检测字符串是否包含 NUL、非法控制字符或孤立 UTF-16 代理项。
    /// </summary>
    /// <param name="input">待检测文本。</param>
    /// <param name="allowNewlinesAndTabs">是否放行 <c>\n</c>、<c>\r</c> 与 <c>\t</c>。</param>
    public static bool ContainsControlOrLoneSurrogate(string? input, bool allowNewlinesAndTabs = false)
    {
        if (string.IsNullOrEmpty(input)) return false;
        for (var i = 0; i < input.Length; i++)
        {
            var ch = input[i];
            if (char.IsHighSurrogate(ch))
            {
                if (i + 1 < input.Length && char.IsLowSurrogate(input[i + 1]))
                {
                    i++;
                    continue;
                }
                return true;
            }
            if (char.IsLowSurrogate(ch)) return true;
            if (char.IsControl(ch))
            {
                if (allowNewlinesAndTabs && ch is '\n' or '\r' or '\t') continue;
                return true;
            }
        }
        return false;
    }

    /// <summary>
    /// 多行文本净化：统一换行为 <c>\n</c>，保留 <c>\n</c>、<c>\t</c> 与合法代理对，剥离 <c>\0</c>、其余控制字符及孤立代理项。
    /// </summary>
    public static string SanitizeMultiline(string? input)
    {
        if (string.IsNullOrEmpty(input)) return string.Empty;
        var normalized = input.Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');
        if (!ContainsControlOrLoneSurrogate(normalized, allowNewlinesAndTabs: true))
            return normalized;

        var sb = new StringBuilder(normalized.Length);
        for (var i = 0; i < normalized.Length; i++)
        {
            var ch = normalized[i];
            if (char.IsHighSurrogate(ch) && i + 1 < normalized.Length && char.IsLowSurrogate(normalized[i + 1]))
            {
                sb.Append(ch);
                sb.Append(normalized[++i]);
                continue;
            }
            if (char.IsSurrogate(ch)) continue;
            if (char.IsControl(ch) && ch is not ('\n' or '\t')) continue;
            sb.Append(ch);
        }
        return sb.ToString();
    }

    /// <summary>
    /// 单行文本净化：剥离 <c>\0</c>、全部控制字符（含换行/制表）与孤立代理项，保留合法代理对并裁剪首尾空白。
    /// </summary>
    public static string SanitizeSingleLine(string? input)
    {
        if (string.IsNullOrEmpty(input)) return string.Empty;
        if (!ContainsControlOrLoneSurrogate(input, allowNewlinesAndTabs: false))
            return input.Trim();

        var sb = new StringBuilder(input.Length);
        for (var i = 0; i < input.Length; i++)
        {
            var ch = input[i];
            if (char.IsHighSurrogate(ch) && i + 1 < input.Length && char.IsLowSurrogate(input[i + 1]))
            {
                sb.Append(ch);
                sb.Append(input[++i]);
                continue;
            }
            if (char.IsSurrogate(ch) || char.IsControl(ch)) continue;
            sb.Append(ch);
        }
        return sb.ToString().Trim();
    }

    /// <summary>
    /// 按 UTF-16 码元上限安全截断字符串，若切点恰好劈开代理对则回退 1 个码元避免产生孤立高代理项。
    /// </summary>
    public static string TruncateSafe(string? input, int maxChars)
    {
        if (string.IsNullOrEmpty(input) || maxChars <= 0) return string.Empty;
        if (input.Length <= maxChars) return input;
        var len = maxChars;
        if (char.IsHighSurrogate(input[len - 1])) len--;
        return len <= 0 ? string.Empty : input[..len];
    }
}
