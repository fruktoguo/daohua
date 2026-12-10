using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.HttpOverrides;

namespace Server.Clean;

/// <summary>
/// 反向代理转发头信任边界与内部端点物理回环判定：
/// 1. 仅信任本机回环与内网/容器网桥段（及 <c>Server:TrustedProxyCidrs</c> 显式白名单）发来的 <c>X-Forwarded-*</c>，拒绝公网直连伪造来源 IP；
/// 2. 在 <c>UseForwardedHeaders</c> 改写 <see cref="ConnectionInfo.RemoteIpAddress"/> 前快照物理对端地址，使 <c>/internal</c> 免限流严格绑定真实回环直连（兼容 <c>TestServer</c> 内存管道）。
/// </summary>
public static class ForwardedHeadersSecurity
{
    /// <summary>存放在 <see cref="HttpContext.Items"/> 中的物理 TCP 对端 IP 键名。</summary>
    public const string PhysicalRemoteIpItemKey = "DaoHua.PhysicalRemoteIp";

    /// <summary>记录是否有真实物理对端快照（用于区分无连接地址的内存 <c>TestServer</c> 与已记录地址）。</summary>
    public const string PhysicalRemoteIpCapturedItemKey = "DaoHua.PhysicalRemoteIpCaptured";

    private static readonly System.Net.IPNetwork[] DefaultTrustedNetworks =
    [
        System.Net.IPNetwork.Parse("127.0.0.0/8"),
        System.Net.IPNetwork.Parse("10.0.0.0/8"),
        System.Net.IPNetwork.Parse("172.16.0.0/12"),
        System.Net.IPNetwork.Parse("192.168.0.0/16"),
        System.Net.IPNetwork.Parse("::1/128"),
        System.Net.IPNetwork.Parse("fc00::/7"),
        System.Net.IPNetwork.Parse("fe80::/10"),
    ];

    /// <summary>
    /// 配置 <see cref="ForwardedHeadersOptions"/>：装载回环与私网/Docker 网桥默认信任网段，并合并 <c>Server:TrustedProxyCidrs</c> 附加代理网段或单机 IP。
    /// </summary>
    public static void ConfigureTrustedProxies(ForwardedHeadersOptions options, IConfiguration? configuration = null)
    {
        ArgumentNullException.ThrowIfNull(options);
        options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
        options.KnownIPNetworks.Clear();
        options.KnownProxies.Clear();
        foreach (var network in DefaultTrustedNetworks)
            options.KnownIPNetworks.Add(network);

        if (configuration is null) return;
        var section = configuration.GetSection("Server:TrustedProxyCidrs");
        foreach (var child in section.GetChildren())
            AddTrustedCidrOrIp(options, child.Value);
        if (!section.GetChildren().Any() && !string.IsNullOrWhiteSpace(section.Value))
            AddTrustedCidrsFromDelimitedString(options, section.Value);
    }

    /// <summary>在 <c>UseForwardedHeaders</c> 之前快照原始物理对端 IP 的轻量中间件委托。</summary>
    public static Task CapturePhysicalRemoteIpAsync(HttpContext context, Func<Task> next)
    {
        RecordPhysicalRemoteIp(context);
        return next();
    }

    /// <summary>把当前 <see cref="ConnectionInfo.RemoteIpAddress"/> 作为物理对端地址定格写入 <see cref="HttpContext.Items"/>。</summary>
    public static void RecordPhysicalRemoteIp(HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        context.Items[PhysicalRemoteIpCapturedItemKey] = true;
        if (context.Connection.RemoteIpAddress is { } remoteIp)
            context.Items[PhysicalRemoteIpItemKey] = remoteIp;
    }

    /// <summary>
    /// 判定请求是否为无代理转发伪造的真实本机回环请求（或无代理头的 <c>WebApplicationFactory</c> 内存 <c>TestServer</c> 请求）。
    /// 凡物理源非回环、生效源非回环，或携带任何 <c>X-Forwarded-For</c> / <c>X-Original-For</c> / <c>Forwarded</c> 代理头，一律拒绝免限流豁免。
    /// </summary>
    public static bool IsPhysicalLoopbackRequest(HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (context.Request.Headers.ContainsKey("X-Forwarded-For")
            || context.Request.Headers.ContainsKey("X-Original-For")
            || context.Request.Headers.ContainsKey("Forwarded"))
            return false;

        var effectiveIp = context.Connection.RemoteIpAddress;
        var physicalIp = context.Items.TryGetValue(PhysicalRemoteIpCapturedItemKey, out var capturedFlag) && capturedFlag is true
            ? context.Items.TryGetValue(PhysicalRemoteIpItemKey, out var raw) ? raw as IPAddress : null
            : effectiveIp;

        if (physicalIp is null && effectiveIp is null)
            return true;

        return IsLoopbackAddress(physicalIp) && IsLoopbackAddress(effectiveIp);
    }

    private static bool IsLoopbackAddress(IPAddress? address)
    {
        if (address is null) return false;
        var normalized = address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address;
        return IPAddress.IsLoopback(normalized);
    }

    private static void AddTrustedCidrsFromDelimitedString(ForwardedHeadersOptions options, string raw)
    {
        foreach (var segment in raw.Split([',', ';'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            AddTrustedCidrOrIp(options, segment);
    }

    private static void AddTrustedCidrOrIp(ForwardedHeadersOptions options, string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return;
        if (raw.Contains(',', StringComparison.Ordinal) || raw.Contains(';', StringComparison.Ordinal))
        {
            AddTrustedCidrsFromDelimitedString(options, raw);
            return;
        }
        var trimmed = raw.Trim();
        if (System.Net.IPNetwork.TryParse(trimmed, out var network))
        {
            options.KnownIPNetworks.Add(network);
            return;
        }
        if (IPAddress.TryParse(trimmed, out var proxyIp))
        {
            options.KnownProxies.Add(proxyIp);
            return;
        }
        throw new InvalidOperationException($"Server:TrustedProxyCidrs 包含无效 CIDR 或 IP 配置：{trimmed}。");
    }
}
