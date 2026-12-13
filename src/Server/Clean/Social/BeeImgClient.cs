using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace Server.Clean.Social;

/// <summary>蜜蜂图床上传结果。</summary>
public sealed record BeeImgUploadResult(
    bool Succeeded,
    long PhotoId = 0,
    string PublicUrl = "",
    string ErrorMessage = "",
    bool InsufficientStorage = false);

/// <summary>蜜蜂图床批量删除结果。</summary>
public sealed record BeeImgDeleteResult(
    bool Succeeded,
    bool PermissionDenied = false,
    string ErrorMessage = "");

/// <summary>蜜蜂图床 API v2 抽象，便于单元测试注入模拟传输层。</summary>
public interface IBeeImgClient
{
    /// <summary>以会员令牌上传图片至专用储存驱动与传音相册。</summary>
    Task<BeeImgUploadResult> UploadAsync(
        ReadOnlyMemory<byte> bytes,
        string fileName,
        string contentType,
        CancellationToken ct = default);

    /// <summary>批量删除传音相册中最早被淘汰的照片 ID 列表。</summary>
    Task<BeeImgDeleteResult> DeletePhotosAsync(IReadOnlyList<long> photoIds, CancellationToken ct = default);
}

/// <summary>
/// 蜜蜂图床（www.beeimg.cn）v2 HTTP 客户端：
/// - 使用 <c>Authorization: Bearer</c> 鉴权；
/// - 自动缓存并按需重探 <c>storage_id</c> 与传音专用 <c>album_id</c>（缺相册权限时优雅降级不阻断上传）；
/// - 删除接口严格遵循实测契约 <c>DELETE /user/photos</c> + JSON ID 数组载荷。
/// </summary>
public sealed class BeeImgClient : IBeeImgClient, IDisposable
{
    private readonly BeeImgOptions _options;
    private readonly ILogger<BeeImgClient> _logger;
    private readonly HttpClient _http;
    private readonly bool _ownsHttpClient;
    private readonly SemaphoreSlim _resolveLock = new(1, 1);

    private int? _cachedStorageId;
    private int? _cachedAlbumId;
    private bool _albumResolutionAttempted;

    /// <summary>构造生产用蜜蜂图床客户端。</summary>
    public BeeImgClient(BeeImgOptions options, ILogger<BeeImgClient> logger)
        : this(options, logger, CreateDefaultHttpClient(), ownsHttpClient: true)
    {
    }

    /// <summary>构造可注入自定义 <see cref="HttpClient"/> 的蜜蜂图床客户端（用于单元测试）。</summary>
    internal BeeImgClient(BeeImgOptions options, ILogger<BeeImgClient> logger, HttpClient httpClient, bool ownsHttpClient = false)
    {
        _options = options;
        _logger = logger;
        _http = httpClient;
        _ownsHttpClient = ownsHttpClient;
    }

    private static HttpClient CreateDefaultHttpClient() => new()
    {
        Timeout = TimeSpan.FromSeconds(30)
    };

    /// <inheritdoc />
    public async Task<BeeImgUploadResult> UploadAsync(
        ReadOnlyMemory<byte> bytes,
        string fileName,
        string contentType,
        CancellationToken ct = default)
    {
        if (!_options.IsEnabled)
            return new BeeImgUploadResult(false, ErrorMessage: "蜜蜂图床未配置令牌。");

        var (storageId, albumId) = await ResolveStorageAndAlbumAsync(forceRefreshStorage: false, ct).ConfigureAwait(false);
        if (storageId <= 0)
            return new BeeImgUploadResult(false, ErrorMessage: "无法获取蜜蜂图床可用储存驱动。");

        var result = await PostUploadOnceAsync(bytes, fileName, contentType, storageId, albumId, ct).ConfigureAwait(false);
        // WebDAV 储存驱动在跨日首次并发建目录（MKCOL）时偶发 405，短退避重试一次即可成功
        if (!result.Succeeded && result.ErrorMessage.Contains("405", StringComparison.Ordinal))
        {
            await Task.Delay(250, ct).ConfigureAwait(false);
            result = await PostUploadOnceAsync(bytes, fileName, contentType, storageId, albumId, ct).ConfigureAwait(false);
        }

        // 若图床临时变更驱动 ID，强制刷新一次驱动后自动重试
        if (!result.Succeeded && result.ErrorMessage.Contains("储存驱动", StringComparison.Ordinal))
        {
            var (refreshedStorageId, refreshedAlbumId) = await ResolveStorageAndAlbumAsync(forceRefreshStorage: true, ct).ConfigureAwait(false);
            if (refreshedStorageId > 0 && refreshedStorageId != storageId)
            {
                result = await PostUploadOnceAsync(bytes, fileName, contentType, refreshedStorageId, refreshedAlbumId, ct).ConfigureAwait(false);
            }
        }

        // 若相册被手动删除导致「相册不存在」，刷新相册后重试一次
        if (!result.Succeeded && albumId is > 0 && result.ErrorMessage.Contains("相册不存在", StringComparison.Ordinal))
        {
            await ResetAlbumCacheAsync(ct).ConfigureAwait(false);
            var (retryStorageId, retryAlbumId) = await ResolveStorageAndAlbumAsync(forceRefreshStorage: false, ct).ConfigureAwait(false);
            if (retryStorageId > 0)
            {
                result = await PostUploadOnceAsync(bytes, fileName, contentType, retryStorageId, retryAlbumId, ct).ConfigureAwait(false);
            }
        }

        return result;
    }

    /// <inheritdoc />
    public async Task<BeeImgDeleteResult> DeletePhotosAsync(IReadOnlyList<long> photoIds, CancellationToken ct = default)
    {
        if (!_options.IsEnabled)
            return new BeeImgDeleteResult(false, ErrorMessage: "蜜蜂图床未配置令牌。");
        if (photoIds.Count == 0)
            return new BeeImgDeleteResult(true);

        var distinctIds = photoIds.Where(id => id > 0).Distinct().ToArray();
        if (distinctIds.Length == 0)
            return new BeeImgDeleteResult(true);

        using var req = CreateAuthorizedRequest(HttpMethod.Delete, "/user/photos");
        req.Content = new StringContent(JsonSerializer.Serialize(distinctIds), Encoding.UTF8, "application/json");

        try
        {
            using var resp = await _http.SendAsync(req, ct).ConfigureAwait(false);
            var body = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            if (resp.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.Unauthorized)
            {
                return new BeeImgDeleteResult(
                    Succeeded: false,
                    PermissionDenied: true,
                    ErrorMessage: $"删除照片被拒绝（HTTP {(int)resp.StatusCode}），请确认蜜蜂图床 Token 已授予 user:photo:write 权限。");
            }

            if (!resp.IsSuccessStatusCode)
            {
                return new BeeImgDeleteResult(
                    Succeeded: false,
                    ErrorMessage: $"删除照片失败（HTTP {(int)resp.StatusCode}）：{Truncate(body, 200)}");
            }

            if (!string.IsNullOrWhiteSpace(body))
            {
                try
                {
                    using var doc = JsonDocument.Parse(body);
                    if (doc.RootElement.ValueKind == JsonValueKind.Object
                        && doc.RootElement.TryGetProperty("status", out var statusEl)
                        && string.Equals(statusEl.GetString(), "error", StringComparison.OrdinalIgnoreCase))
                    {
                        var msg = doc.RootElement.TryGetProperty("message", out var msgEl) ? msgEl.GetString() ?? "delete error" : "delete error";
                        return new BeeImgDeleteResult(false, ErrorMessage: msg);
                    }
                }
                catch (JsonException)
                {
                    // BeeImg 删除接口声明 responseType: text，空体或纯文本 2xx 均视为成功
                }
            }

            return new BeeImgDeleteResult(true);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or IOException)
        {
            return new BeeImgDeleteResult(false, ErrorMessage: $"删除请求异常：{ex.Message}");
        }
    }

    private async Task<BeeImgUploadResult> PostUploadOnceAsync(
        ReadOnlyMemory<byte> bytes,
        string fileName,
        string contentType,
        int storageId,
        int? albumId,
        CancellationToken ct)
    {
        using var req = CreateAuthorizedRequest(HttpMethod.Post, "/upload");
        using var form = new MultipartFormDataContent();

        var fileContent = new ByteArrayContent(bytes.ToArray());
        fileContent.Headers.ContentType = new MediaTypeHeaderValue(contentType);
        form.Add(fileContent, "file", fileName);
        form.Add(new StringContent(storageId.ToString()), "storage_id");
        form.Add(new StringContent("0"), "is_public");
        if (albumId is > 0)
            form.Add(new StringContent(albumId.Value.ToString()), "album_id");

        req.Content = form;

        try
        {
            using var resp = await _http.SendAsync(req, ct).ConfigureAwait(false);
            var raw = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                var insufficient = raw.Contains("空间不足", StringComparison.Ordinal);
                return new BeeImgUploadResult(
                    Succeeded: false,
                    ErrorMessage: $"HTTP {(int)resp.StatusCode}: {Truncate(raw, 200)}",
                    InsufficientStorage: insufficient);
            }

            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            var status = root.TryGetProperty("status", out var s) ? s.GetString() : null;
            var message = root.TryGetProperty("message", out var m) ? m.GetString() ?? string.Empty : string.Empty;

            if (!string.Equals(status, "success", StringComparison.OrdinalIgnoreCase))
            {
                var insufficient = message.Contains("空间不足", StringComparison.Ordinal);
                return new BeeImgUploadResult(
                    Succeeded: false,
                    ErrorMessage: string.IsNullOrWhiteSpace(message) ? "图床返回上传失败。" : message,
                    InsufficientStorage: insufficient);
            }

            if (!root.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Object)
                return new BeeImgUploadResult(false, ErrorMessage: "图床响应缺少 data 字段。");

            var photoId = data.TryGetProperty("id", out var idEl) && idEl.TryGetInt64(out var parsedId) ? parsedId : 0L;
            var publicUrl = data.TryGetProperty("public_url", out var urlEl) ? (urlEl.GetString() ?? string.Empty).Trim() : string.Empty;
            if (photoId <= 0 || (!publicUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase) && !publicUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase)))
                return new BeeImgUploadResult(false, ErrorMessage: "图床返回的图片 ID 或外链无效。");

            return new BeeImgUploadResult(true, photoId, publicUrl);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or IOException or JsonException)
        {
            return new BeeImgUploadResult(false, ErrorMessage: $"蜜蜂图床上传异常：{ex.Message}");
        }
    }

    private async Task<(int StorageId, int? AlbumId)> ResolveStorageAndAlbumAsync(bool forceRefreshStorage, CancellationToken ct)
    {
        if (!forceRefreshStorage && _cachedStorageId is > 0 && (_cachedAlbumId is > 0 || _albumResolutionAttempted))
            return (_cachedStorageId.Value, _cachedAlbumId);

        await _resolveLock.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (forceRefreshStorage || _cachedStorageId is not > 0)
            {
                if (_options.StorageId > 0 && !forceRefreshStorage)
                {
                    _cachedStorageId = _options.StorageId;
                }
                else
                {
                    var probed = await ProbeStorageIdAsync(ct).ConfigureAwait(false);
                    if (probed > 0)
                        _cachedStorageId = probed;
                    else if (_options.StorageId > 0)
                        _cachedStorageId = _options.StorageId;
                }
            }

            if (_cachedAlbumId is not > 0 && !_albumResolutionAttempted)
            {
                if (_options.ChatAlbumId is > 0)
                {
                    _cachedAlbumId = _options.ChatAlbumId;
                    _albumResolutionAttempted = true;
                }
                else if (!string.IsNullOrWhiteSpace(_options.ChatAlbumName))
                {
                    _cachedAlbumId = await EnsureAlbumAsync(_options.ChatAlbumName, ct).ConfigureAwait(false);
                    _albumResolutionAttempted = true;
                }
                else
                {
                    _albumResolutionAttempted = true;
                }
            }

            return (_cachedStorageId ?? 0, _cachedAlbumId);
        }
        finally
        {
            _resolveLock.Release();
        }
    }

    private async Task ResetAlbumCacheAsync(CancellationToken ct)
    {
        await _resolveLock.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            _cachedAlbumId = null;
            _albumResolutionAttempted = false;
        }
        finally
        {
            _resolveLock.Release();
        }
    }

    private async Task<int> ProbeStorageIdAsync(CancellationToken ct)
    {
        try
        {
            using var req = CreateAuthorizedRequest(HttpMethod.Get, "/group");
            using var resp = await _http.SendAsync(req, ct).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode) return 0;
            var raw = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            using var doc = JsonDocument.Parse(raw);
            if (!doc.RootElement.TryGetProperty("data", out var data)
                || !data.TryGetProperty("storages", out var storages)
                || storages.ValueKind != JsonValueKind.Array)
                return 0;

            foreach (var item in storages.EnumerateArray())
            {
                if (item.TryGetProperty("id", out var idEl) && idEl.TryGetInt32(out var id) && id > 0)
                    return id;
            }
            return 0;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or IOException or JsonException)
        {
            _logger.LogWarning(ex, "探测蜜蜂图床储存驱动失败。");
            return 0;
        }
    }

    private async Task<int?> EnsureAlbumAsync(string albumName, CancellationToken ct)
    {
        try
        {
            using (var listReq = CreateAuthorizedRequest(HttpMethod.Get, $"/user/albums?q={Uri.EscapeDataString(albumName)}"))
            using (var listResp = await _http.SendAsync(listReq, ct).ConfigureAwait(false))
            {
                if (listResp.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.Unauthorized)
                {
                    _logger.LogWarning(
                        "蜜蜂图床 Token 缺少 user:album:read/write 权限（HTTP {StatusCode}），传音图片将上传至默认根相册；建议补齐相册权限或显式配置 BEEIMG_CHAT_ALBUM_ID。",
                        (int)listResp.StatusCode);
                    return null;
                }

                if (listResp.IsSuccessStatusCode)
                {
                    var raw = await listResp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
                    using var doc = JsonDocument.Parse(raw);
                    if (doc.RootElement.TryGetProperty("data", out var data)
                        && data.TryGetProperty("data", out var items)
                        && items.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var item in items.EnumerateArray())
                        {
                            var name = item.TryGetProperty("name", out var n) ? n.GetString() : null;
                            if (string.Equals(name?.Trim(), albumName, StringComparison.OrdinalIgnoreCase)
                                && item.TryGetProperty("id", out var idEl)
                                && idEl.TryGetInt32(out var existingId)
                                && existingId > 0)
                            {
                                return existingId;
                            }
                        }
                    }
                }
            }

            using var createReq = CreateAuthorizedRequest(HttpMethod.Post, "/user/albums");
            createReq.Content = new StringContent(
                JsonSerializer.Serialize(new { name = albumName, intro = "道化太初月卡传音表情包托管相册（200 MB FIFO）" }),
                Encoding.UTF8,
                "application/json");
            using var createResp = await _http.SendAsync(createReq, ct).ConfigureAwait(false);
            if (!createResp.IsSuccessStatusCode)
            {
                _logger.LogWarning("自动创建蜜蜂图床传音相册 {AlbumName} 失败（HTTP {StatusCode}），将退回默认位置。", albumName, (int)createResp.StatusCode);
                return null;
            }

            var createRaw = await createResp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            using var createDoc = JsonDocument.Parse(createRaw);
            if (createDoc.RootElement.TryGetProperty("data", out var created)
                && created.TryGetProperty("id", out var createdIdEl)
                && createdIdEl.TryGetInt32(out var createdId)
                && createdId > 0)
            {
                _logger.LogInformation("已自动创建蜜蜂图床传音相册 {AlbumName}（album_id={AlbumId}）。", albumName, createdId);
                return createdId;
            }
            return null;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or IOException or JsonException)
        {
            _logger.LogWarning(ex, "解析蜜蜂图床传音相册 {AlbumName} 失败，将退回默认位置。", albumName);
            return null;
        }
    }

    private HttpRequestMessage CreateAuthorizedRequest(HttpMethod method, string relativePath)
    {
        var req = new HttpRequestMessage(method, $"{_options.ApiBaseUrl}{relativePath}");
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _options.ApiToken);
        return req;
    }

    private static string Truncate(string? value, int maxLength)
    {
        if (string.IsNullOrEmpty(value)) return string.Empty;
        return value.Length <= maxLength ? value : value[..maxLength];
    }

    /// <inheritdoc />
    public void Dispose()
    {
        _resolveLock.Dispose();
        if (_ownsHttpClient)
            _http.Dispose();
    }
}
