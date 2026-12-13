using System.Security.Cryptography;
using Microsoft.Extensions.Logging;

namespace Server.Clean.Social;

/// <summary>传音会员图床能力探测响应 DTO。</summary>
public sealed record ChatImageUploadCapabilityDto(
    bool Enabled,
    bool Eligible,
    bool MonthlyCardActive,
    int MaxFileBytes,
    ChatImageRateLimitsDto Limits);

/// <summary>传音会员上传三层频控参数 DTO。</summary>
public sealed record ChatImageRateLimitsDto(
    int PerMinute,
    int PerHour,
    int PerDay);

/// <summary>传音会员图床上传结果分类。</summary>
public enum ChatImageUploadOutcomeKind
{
    Succeeded = 0,
    HostDisabled = 1,
    MonthlyCardRequired = 2,
    EmptyImage = 3,
    TooLarge = 4,
    UnsupportedFormat = 5,
    RateLimited = 6,
    UpstreamFailed = 7
}

/// <summary>传音会员图床上传裁决结果。</summary>
public sealed record ChatImageUploadOutcome(
    ChatImageUploadOutcomeKind Kind,
    string? Url = null,
    string? Sha256 = null,
    string? Mime = null,
    int SizeBytes = 0,
    bool Deduplicated = false,
    string? ErrorCode = null,
    string? ErrorDetail = null,
    string? RateLimitWindow = null,
    int RateLimitLimit = 0,
    int RetryAfterSeconds = 0);

/// <summary>
/// 月卡会员传音表情包托管编排服务：
/// 1. 强校验服务端开关、有效月卡身份、单张 ≤ 1 MB 体积与光栅图二进制魔数；
/// 2. 执行单玩家 5/分、60/时、120/天 三层持久化频控；
/// 3. 按二进制 SHA-256 全服去重（支持过期自愈 <c>forceReupload</c> 穿透旧记录）；
/// 4. 上传落账后，在串行互斥锁内检查传音相册总占用：超过 200 MB 即按上传时间顺序 FIFO 删除最早图片并释放远端空间。
/// </summary>
public sealed class ChatImageUploadService : IDisposable
{
    private const int EvictionBatchSize = 50;
    private const int MaxEvictionRounds = 16;

    private readonly BeeImgOptions _options;
    private readonly IChatImageUploadStore _store;
    private readonly IBeeImgClient _beeImgClient;
    private readonly ILogger<ChatImageUploadService> _logger;
    private readonly TimeProvider _timeProvider;
    private readonly SemaphoreSlim _evictionLock = new(1, 1);

    /// <summary>构造月卡会员传音图床编排服务。</summary>
    public ChatImageUploadService(
        BeeImgOptions options,
        IChatImageUploadStore store,
        IBeeImgClient beeImgClient,
        ILogger<ChatImageUploadService> logger,
        TimeProvider? timeProvider = null)
    {
        _options = options;
        _store = store;
        _beeImgClient = beeImgClient;
        _logger = logger;
        _timeProvider = timeProvider ?? TimeProvider.System;
    }

    /// <summary>查询当前角色是否具备走会员图床托管表情包的资格与限流参数。</summary>
    public async Task<ChatImageUploadCapabilityDto> GetCapabilityAsync(Guid playerId, CancellationToken ct = default)
    {
        var now = _timeProvider.GetUtcNow();
        var monthlyCardActive = await _store.IsMonthlyCardActiveAsync(playerId, now, ct).ConfigureAwait(false);
        return new ChatImageUploadCapabilityDto(
            Enabled: _options.IsEnabled,
            Eligible: _options.IsEnabled && monthlyCardActive,
            MonthlyCardActive: monthlyCardActive,
            MaxFileBytes: _options.MaxSingleFileBytes,
            Limits: new ChatImageRateLimitsDto(
                _options.MaxUploadsPerMinute,
                _options.MaxUploadsPerHour,
                _options.MaxUploadsPerDay));
    }

    /// <summary>执行月卡会员表情包代传、全服去重与 200 MB FIFO 淘汰。</summary>
    public async Task<ChatImageUploadOutcome> UploadAsync(
        Guid playerId,
        ReadOnlyMemory<byte> rawBytes,
        string? originalFileName,
        bool forceReupload,
        CancellationToken ct = default)
    {
        if (!_options.IsEnabled)
        {
            return new ChatImageUploadOutcome(
                ChatImageUploadOutcomeKind.HostDisabled,
                ErrorCode: "CHAT_IMAGE_HOST_DISABLED",
                ErrorDetail: "服务端未启用会员表情包图床，请使用临时图床。");
        }

        if (rawBytes.IsEmpty)
        {
            return new ChatImageUploadOutcome(
                ChatImageUploadOutcomeKind.EmptyImage,
                ErrorCode: "EMPTY_IMAGE",
                ErrorDetail: "上传图片内容为空。");
        }

        if (rawBytes.Length > _options.MaxSingleFileBytes)
        {
            return new ChatImageUploadOutcome(
                ChatImageUploadOutcomeKind.TooLarge,
                ErrorCode: "IMAGE_TOO_LARGE",
                ErrorDetail: $"单张图片压缩后不得超过 {FormatMaxSizeLabel(_options.MaxSingleFileBytes)}。");
        }

        var detectedMime = StickerEndpoints.DetectSafeRasterMime(rawBytes.Span);
        if (detectedMime is null)
        {
            return new ChatImageUploadOutcome(
                ChatImageUploadOutcomeKind.UnsupportedFormat,
                ErrorCode: "UNSUPPORTED_IMAGE_FORMAT",
                ErrorDetail: "仅支持 PNG、JPEG、GIF 或 WebP 格式图片。");
        }

        var now = _timeProvider.GetUtcNow();
        var monthlyCardActive = await _store.IsMonthlyCardActiveAsync(playerId, now, ct).ConfigureAwait(false);
        if (!monthlyCardActive)
        {
            return new ChatImageUploadOutcome(
                ChatImageUploadOutcomeKind.MonthlyCardRequired,
                ErrorCode: "MONTHLY_CARD_REQUIRED",
                ErrorDetail: "开通太初月令（月卡）后可使用长期表情包存储，当前将使用 1 小时临时图床。");
        }

        var rateDecision = await _store.TryConsumeRateLimitAsync(
            playerId,
            now,
            _options.MaxUploadsPerMinute,
            _options.MaxUploadsPerHour,
            _options.MaxUploadsPerDay,
            ct).ConfigureAwait(false);
        if (!rateDecision.Allowed)
        {
            var windowText = rateDecision.ExceededWindow switch
            {
                "minute" => $"每分钟最多上传 {rateDecision.Limit} 次",
                "hour" => $"每小时最多上传 {rateDecision.Limit} 次",
                "day" => $"每天最多上传 {rateDecision.Limit} 次",
                _ => "上传过于频繁"
            };
            return new ChatImageUploadOutcome(
                ChatImageUploadOutcomeKind.RateLimited,
                ErrorCode: "CHAT_IMAGE_RATE_LIMITED",
                ErrorDetail: $"表情包上传过于频繁（{windowText}），请 {rateDecision.RetryAfterSeconds} 秒后再试。",
                RateLimitWindow: rateDecision.ExceededWindow,
                RateLimitLimit: rateDecision.Limit,
                RetryAfterSeconds: rateDecision.RetryAfterSeconds);
        }

        var sha256 = Convert.ToHexString(SHA256.HashData(rawBytes.Span)).ToLowerInvariant();
        var existing = await _store.FindBySha256Async(sha256, ct).ConfigureAwait(false);
        if (existing is not null && !forceReupload)
        {
            return new ChatImageUploadOutcome(
                ChatImageUploadOutcomeKind.Succeeded,
                Url: existing.PublicUrl,
                Sha256: existing.Sha256,
                Mime: string.IsNullOrWhiteSpace(existing.Mime) ? detectedMime : existing.Mime,
                SizeBytes: existing.SizeBytes,
                Deduplicated: true);
        }

        var ext = ExtensionFromMime(detectedMime);
        var safeFileName = BuildSafeFileName(originalFileName, sha256, ext);

        var uploadResult = await _beeImgClient.UploadAsync(rawBytes, safeFileName, detectedMime, ct).ConfigureAwait(false);
        if (!uploadResult.Succeeded && uploadResult.InsufficientStorage)
        {
            _logger.LogWarning("蜜蜂图床回报储存空间不足，尝试紧急按上传时间淘汰最早传音图片后重试。");
            var emergencyBytes = Math.Max((long)rawBytes.Length * 4, 10L * 1024 * 1024);
            var freedAny = await TryEmergencyEvictAsync(emergencyBytes, keepSha256: sha256, ct).ConfigureAwait(false);
            if (freedAny)
            {
                uploadResult = await _beeImgClient.UploadAsync(rawBytes, safeFileName, detectedMime, ct).ConfigureAwait(false);
            }
        }

        if (!uploadResult.Succeeded)
        {
            _logger.LogWarning("蜜蜂图床上传失败 playerId={PlayerId} sha256={Sha256}: {Error}", playerId, sha256, uploadResult.ErrorMessage);
            return new ChatImageUploadOutcome(
                ChatImageUploadOutcomeKind.UpstreamFailed,
                ErrorCode: "UPLOAD_HOST_ERROR",
                ErrorDetail: string.IsNullOrWhiteSpace(uploadResult.ErrorMessage) ? "图床服务暂不可用，请稍后重试。" : uploadResult.ErrorMessage);
        }

        var record = new ChatImageUploadRecord(
            Sha256: sha256,
            BeeImgPhotoId: uploadResult.PhotoId,
            PublicUrl: uploadResult.PublicUrl,
            SizeBytes: rawBytes.Length,
            Mime: detectedMime,
            UploaderPlayerId: playerId,
            UploadedAt: now);
        var previousPhotoId = await _store.UpsertUploadAsync(record, CancellationToken.None).ConfigureAwait(false);
        if (previousPhotoId is > 0 && previousPhotoId.Value != uploadResult.PhotoId)
        {
            try
            {
                var replaceDelete = await _beeImgClient.DeletePhotosAsync([previousPhotoId.Value], CancellationToken.None).ConfigureAwait(false);
                if (!replaceDelete.Succeeded)
                {
                    _logger.LogWarning(
                        "覆盖重传后回收蜜蜂图床旧图失败 oldPhotoId={OldPhotoId} sha256={Sha256}: {Error}",
                        previousPhotoId.Value,
                        sha256,
                        replaceDelete.ErrorMessage);
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(
                    ex,
                    "覆盖重传后回收蜜蜂图床旧图发生异常 oldPhotoId={OldPhotoId} sha256={Sha256}",
                    previousPhotoId.Value,
                    sha256);
            }
        }

        await EnforceQuotaBestEffortAsync(keepSha256: sha256, ct).ConfigureAwait(false);

        return new ChatImageUploadOutcome(
            ChatImageUploadOutcomeKind.Succeeded,
            Url: record.PublicUrl,
            Sha256: record.Sha256,
            Mime: record.Mime,
            SizeBytes: record.SizeBytes,
            Deduplicated: false);
    }

    private async Task EnforceQuotaBestEffortAsync(string keepSha256, CancellationToken ct)
    {
        var lockAcquired = false;
        try
        {
            await _evictionLock.WaitAsync(ct).ConfigureAwait(false);
            lockAcquired = true;
            for (var round = 0; round < MaxEvictionRounds; round++)
            {
                var candidates = await _store.SelectEvictionBatchAsync(
                    _options.ChatQuotaBytes,
                    _options.ChatQuotaTargetBytes,
                    excludeSha256: keepSha256,
                    maxBatchSize: EvictionBatchSize,
                    ct).ConfigureAwait(false);

                if (candidates.Count == 0)
                    return;

                var photoIds = candidates.Select(c => c.BeeImgPhotoId).ToArray();
                var deleteResult = await _beeImgClient.DeletePhotosAsync(photoIds, ct).ConfigureAwait(false);
                if (!deleteResult.Succeeded)
                {
                    if (deleteResult.PermissionDenied)
                    {
                        _logger.LogError(
                            "传音表情包已超过 {QuotaMb} MB 配额，但蜜蜂图床删除被拒绝（401/403）：{Error}。请为 Token 开通 user:photo:write 权限以启用 FIFO 自动淘汰。",
                            _options.ChatQuotaBytes / (1024 * 1024),
                            deleteResult.ErrorMessage);
                    }
                    else
                    {
                        _logger.LogWarning("传音表情包超额 FIFO 淘汰远端删除失败：{Error}", deleteResult.ErrorMessage);
                    }
                    return;
                }

                var evictedSha256s = candidates.Select(c => c.Sha256).ToArray();
                await _store.DeleteBySha256sAsync(evictedSha256s, CancellationToken.None).ConfigureAwait(false);
                var freedBytes = candidates.Sum(c => (long)c.SizeBytes);
                _logger.LogInformation(
                    "传音表情包超过 {QuotaMb} MB，已按上传时间顺序淘汰 {Count} 张旧图（释放 {FreedKb} KB）。",
                    _options.ChatQuotaBytes / (1024 * 1024),
                    candidates.Count,
                    freedBytes / 1024);
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // 本次新图已完成远端上传与本地落库；淘汰阶段若客户端提前断开，下一轮上传会继续按配额收敛。
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "传音表情包配额 FIFO 淘汰发生异常，已保留本次上传结果，等待下轮继续清理。");
        }
        finally
        {
            if (lockAcquired)
                _evictionLock.Release();
        }
    }

    private async Task<bool> TryEmergencyEvictAsync(long minBytesToFree, string? keepSha256, CancellationToken ct)
    {
        await _evictionLock.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            var candidates = await _store.SelectOldestBatchAsync(
                minBytesToFree,
                excludeSha256: keepSha256,
                maxBatchSize: EvictionBatchSize,
                ct).ConfigureAwait(false);
            if (candidates.Count == 0) return false;

            var deleteResult = await _beeImgClient.DeletePhotosAsync(candidates.Select(c => c.BeeImgPhotoId).ToArray(), ct).ConfigureAwait(false);
            if (!deleteResult.Succeeded)
            {
                _logger.LogWarning("紧急淘汰最早传音图片失败：{Error}", deleteResult.ErrorMessage);
                return false;
            }

            await _store.DeleteBySha256sAsync(candidates.Select(c => c.Sha256).ToArray(), CancellationToken.None).ConfigureAwait(false);
            return true;
        }
        finally
        {
            _evictionLock.Release();
        }
    }

    /// <summary>格式化单张图片大小上限提示文案（兼容小于 1 MB 的配置，避免整除退化为 0 MB）。</summary>
    public static string FormatMaxSizeLabel(long maxBytes)
    {
        const long OneMb = 1024L * 1024L;
        const long OneKb = 1024L;
        if (maxBytes >= OneMb)
        {
            return maxBytes % OneMb == 0
                ? $"{maxBytes / OneMb} MB"
                : $"{(maxBytes / (double)OneMb).ToString("0.##", System.Globalization.CultureInfo.InvariantCulture)} MB";
        }
        if (maxBytes >= OneKb)
        {
            return maxBytes % OneKb == 0
                ? $"{maxBytes / OneKb} KB"
                : $"{(maxBytes / (double)OneKb).ToString("0.#", System.Globalization.CultureInfo.InvariantCulture)} KB";
        }
        return $"{Math.Max(0, maxBytes)} B";
    }

    private static string ExtensionFromMime(string mime) => mime switch
    {
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/jpeg" => "jpg",
        _ => "png"
    };

    private static string BuildSafeFileName(string? originalFileName, string sha256, string ext)
    {
        var prefix = sha256.Length >= 12 ? sha256[..12] : sha256;
        if (string.IsNullOrWhiteSpace(originalFileName))
            return $"sticker_{prefix}.{ext}";
        return $"sticker_{prefix}.{ext}";
    }

    /// <inheritdoc />
    public void Dispose()
    {
        _evictionLock.Dispose();
    }
}
