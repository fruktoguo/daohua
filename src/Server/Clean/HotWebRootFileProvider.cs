using System.Text.Json;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.FileProviders.Physical;
using Microsoft.Extensions.Primitives;

namespace Server.Clean;

/// <summary>
/// 支持宿主机静态热更覆盖层的 WebRoot 文件提供程序。
/// <para>
/// 生产容器将宿主机 <c>/opt/daohua/static</c> 只读挂载至 <c>/app/host-static</c>，
/// 热更发布时通过 POSIX 符号链接原子切换 <c>/opt/daohua/static/web -&gt; web.releases/&lt;rev&gt;</c>。
/// 当热更根目录下存在 <c>index.html</c> 时优先直出热更产物（未命中的 <c>/assets/*</c> 哈希分块平滑回退内置镜像目录，消除切换瞬间的分块 404）；
/// 每次完整容器镜像发版移除 <c>web</c> 软链后，自动零停机回退至镜像内置 <c>wwwroot</c>。
/// </para>
/// </summary>
public sealed class HotWebRootFileProvider : IFileProvider, IDisposable
{
    private const string RevisionMetadataFileName = ".daohua-web-revision";
    private readonly string? _hotRootPath;
    private readonly PhysicalFileProvider? _builtInProvider;
    private readonly Lock _versionCacheLock = new();
    private CachedHotVersion? _cachedHotVersion;

    private sealed record CachedHotVersion(string IdentityKey, long LastWriteUtcTicks, long FileLength, string? Version);

    /// <summary>
    /// 初始化热更覆盖层与内置静态目录提供程序。
    /// </summary>
    /// <param name="hotRootPath">可选宿主机热更静态根目录（保留软链路径本身，每次按内核实时解析目标）。</param>
    /// <param name="builtInRootPath">镜像内置静态根目录（如 <c>/app/wwwroot</c>）。</param>
    public HotWebRootFileProvider(string? hotRootPath, string? builtInRootPath)
    {
        _hotRootPath = string.IsNullOrWhiteSpace(hotRootPath) ? null : hotRootPath.Trim();
        _builtInProvider = !string.IsNullOrWhiteSpace(builtInRootPath) && Directory.Exists(builtInRootPath)
            ? new PhysicalFileProvider(Path.GetFullPath(builtInRootPath))
            : null;
    }

    /// <summary>是否至少配置了热更路径或存在内置静态目录。</summary>
    public bool HasAnySource => _hotRootPath is not null || _builtInProvider is not null;

    /// <summary>当前热更静态覆盖层是否已激活（存在热更 <c>index.html</c>）。</summary>
    public bool IsHotOverlayActive =>
        _hotRootPath is not null && File.Exists(Path.Combine(_hotRootPath, "index.html"));

    /// <summary>
    /// 解析当前对外生效的前端版本标识：
    /// 当宿主机 L0 静态热更层激活且携带有效的 <c>.daohua-web-revision</c> 元数据时，实时返回热更版本
    /// （优先 <c>appVersion</c>，否则按 <c>releaseTag+mainRevision[..8]</c> 拼装），确保线上旧页签无需重启容器即可自动触发更新刷新；
    /// 未激活或元数据缺失/异常时安全回退至容器自身的 <paramref name="fallbackVersion"/>。
    /// </summary>
    public string ResolveEffectiveVersion(string fallbackVersion)
    {
        if (!IsHotOverlayActive)
            return fallbackVersion;

        try
        {
            var metadataPath = Path.Combine(_hotRootPath!, RevisionMetadataFileName);
            var info = new FileInfo(metadataPath);
            if (!info.Exists || info.Length <= 0 || info.Length > 16_384)
                return fallbackVersion;

            var identityKey = ResolveIdentityKey(_hotRootPath!, metadataPath);
            var lastWriteTicks = info.LastWriteTimeUtc.Ticks;
            var length = info.Length;

            lock (_versionCacheLock)
            {
                if (_cachedHotVersion is { } cached
                    && cached.LastWriteUtcTicks == lastWriteTicks
                    && cached.FileLength == length
                    && string.Equals(cached.IdentityKey, identityKey, StringComparison.Ordinal))
                {
                    return string.IsNullOrWhiteSpace(cached.Version) ? fallbackVersion : cached.Version;
                }
            }

            var parsed = ReadHotVersionMetadata(metadataPath);
            lock (_versionCacheLock)
            {
                _cachedHotVersion = new CachedHotVersion(identityKey, lastWriteTicks, length, parsed);
            }
            return string.IsNullOrWhiteSpace(parsed) ? fallbackVersion : parsed;
        }
        catch
        {
            return fallbackVersion;
        }
    }

    private static string ResolveIdentityKey(string hotRootPath, string metadataPath)
    {
        try
        {
            var resolvedDir = new DirectoryInfo(hotRootPath).ResolveLinkTarget(returnFinalTarget: true);
            if (resolvedDir is not null)
                return resolvedDir.FullName;
        }
        catch
        {
            // 非符号链接或平台不支持软链解析时直接回退路径本身。
        }
        return metadataPath;
    }

    private static string? ReadHotVersionMetadata(string metadataPath)
    {
        using var stream = File.OpenRead(metadataPath);
        using var doc = JsonDocument.Parse(stream);
        if (doc.RootElement.ValueKind != JsonValueKind.Object)
            return null;

        if (doc.RootElement.TryGetProperty("appVersion", out var appVersionProp)
            && appVersionProp.ValueKind == JsonValueKind.String)
        {
            var explicitVersion = appVersionProp.GetString()?.Trim();
            if (!string.IsNullOrWhiteSpace(explicitVersion))
                return explicitVersion;
        }

        var releaseTag = doc.RootElement.TryGetProperty("releaseTag", out var tagProp)
            && tagProp.ValueKind == JsonValueKind.String
            ? tagProp.GetString()?.Trim()
            : null;
        if (string.IsNullOrWhiteSpace(releaseTag))
            return null;

        if (doc.RootElement.TryGetProperty("mainRevision", out var revProp)
            && revProp.ValueKind == JsonValueKind.String)
        {
            var rev = revProp.GetString()?.Trim();
            if (!string.IsNullOrWhiteSpace(rev) && !releaseTag.Contains('+', StringComparison.Ordinal))
            {
                var shortRev = rev.Length > 8 ? rev[..8] : rev;
                return $"{releaseTag}+{shortRev}";
            }
        }

        return releaseTag;
    }

    /// <inheritdoc />
    public IFileInfo GetFileInfo(string subpath)
    {
        if (!TryNormalizeRelativeSubpath(subpath, out var relativePath, out var normalizedSubpath, out var isAssetChunk))
            return new NotFoundFileInfo(subpath ?? string.Empty);

        if (IsHotOverlayActive)
        {
            var candidate = new FileInfo(Path.Combine(_hotRootPath!, relativePath));
            if (candidate.Exists)
                return new PhysicalFileInfo(candidate);

            // 热更切换瞬间：若浏览器仍在懒加载上一版带内容哈希的 /assets/* 分块，允许回退内置镜像目录兜底。
            if (isAssetChunk && _builtInProvider is not null)
                return _builtInProvider.GetFileInfo(normalizedSubpath);

            return new NotFoundFileInfo(normalizedSubpath);
        }

        return _builtInProvider is not null
            ? _builtInProvider.GetFileInfo(normalizedSubpath)
            : new NotFoundFileInfo(normalizedSubpath);
    }

    /// <inheritdoc />
    public IDirectoryContents GetDirectoryContents(string subpath) => NotFoundDirectoryContents.Singleton;

    /// <inheritdoc />
    public IChangeToken Watch(string filter) => NullChangeToken.Singleton;

    /// <inheritdoc />
    public void Dispose() => _builtInProvider?.Dispose();

    /// <summary>
    /// 规范化请求子路径，拦截空字符、相对路径逃逸（<c>.</c>/<c>..</c>）、盘符冒号与点前缀内部文件（如 <c>.daohua-web-revision</c>）。
    /// </summary>
    private static bool TryNormalizeRelativeSubpath(
        string? subpath,
        out string relativePath,
        out string normalizedSubpath,
        out bool isAssetChunk)
    {
        relativePath = string.Empty;
        normalizedSubpath = string.Empty;
        isAssetChunk = false;

        if (string.IsNullOrWhiteSpace(subpath) || subpath.Contains('\0', StringComparison.Ordinal))
            return false;

        var rawSegments = subpath.Split(['/', '\\'], StringSplitOptions.RemoveEmptyEntries);
        if (rawSegments.Length == 0)
            return false;

        foreach (var segment in rawSegments)
        {
            // 严禁路径穿越、Windows 盘符注入以及访问任何隐藏元数据文件（如 .daohua-web-revision）。
            if (segment is "." or ".."
                || segment.StartsWith('.')
                || segment.Contains(':', StringComparison.Ordinal))
            {
                return false;
            }
        }

        isAssetChunk = rawSegments.Length >= 2
            && string.Equals(rawSegments[0], "assets", StringComparison.OrdinalIgnoreCase);
        relativePath = Path.Combine(rawSegments);
        normalizedSubpath = "/" + string.Join('/', rawSegments);
        return true;
    }
}
