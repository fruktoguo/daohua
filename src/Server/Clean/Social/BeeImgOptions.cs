using Microsoft.Extensions.Configuration;

namespace Server.Clean.Social;

/// <summary>
/// 蜜蜂图床（BeeImg v2）服务端托管配置：
/// 仅在宿主通过环境变量配置 <see cref="ApiToken"/> 时启用；开源部署默认留空，自动退回前端临时游客图床，不暴露任何私有密钥或账号外链。
/// </summary>
public sealed record BeeImgOptions
{
    /// <summary>默认单张传音图片上限：1 MB。</summary>
    public const int DefaultMaxSingleFileBytes = 1 * 1024 * 1024;
    /// <summary>默认传音相册总容量上限：200 MB。</summary>
    public const long DefaultChatQuotaBytes = 200L * 1024 * 1024;
    /// <summary>默认超限淘汰目标低水位：190 MB（避免每次临界上传都触发删除抖动）。</summary>
    public const long DefaultChatQuotaTargetBytes = 190L * 1024 * 1024;
    /// <summary>默认每分钟单玩家上传次数上限。</summary>
    public const int DefaultMaxUploadsPerMinute = 5;
    /// <summary>默认每小时单玩家上传次数上限。</summary>
    public const int DefaultMaxUploadsPerHour = 60;
    /// <summary>默认每日单玩家上传次数上限。</summary>
    public const int DefaultMaxUploadsPerDay = 120;

    /// <summary>蜜蜂图床 API v2 根地址。</summary>
    public string ApiBaseUrl { get; init; } = "https://www.beeimg.cn/api/v2";

    /// <summary>蜜蜂图床 Bearer Token（来自服务端环境变量，禁止进入仓库或前端包）。</summary>
    public string ApiToken { get; init; } = string.Empty;

    /// <summary>指定储存驱动 ID；为 0 时启动后通过 <c>GET /group</c> 自动探测当前会员组默认驱动。</summary>
    public int StorageId { get; init; }

    /// <summary>指定传音专用相册 ID；为空时按 <see cref="ChatAlbumName"/> 自动查找或创建。</summary>
    public int? ChatAlbumId { get; init; }

    /// <summary>自动查找/创建的传音专用相册名称（用于与游戏资源 CDN 相册和个人备用相册物理隔离）。</summary>
    public string ChatAlbumName { get; init; } = "daohua-chat";

    /// <summary>传音表情包总容量上限（字节，默认 200 MB）。</summary>
    public long ChatQuotaBytes { get; init; } = DefaultChatQuotaBytes;

    /// <summary>触发淘汰后的目标占用水位（字节，默认 190 MB）。</summary>
    public long ChatQuotaTargetBytes { get; init; } = DefaultChatQuotaTargetBytes;

    /// <summary>单张图片硬性上限（字节，默认 1 MB）。</summary>
    public int MaxSingleFileBytes { get; init; } = DefaultMaxSingleFileBytes;

    /// <summary>单玩家每分钟最多上传次数（默认 5）。</summary>
    public int MaxUploadsPerMinute { get; init; } = DefaultMaxUploadsPerMinute;

    /// <summary>单玩家每小时最多上传次数（默认 60）。</summary>
    public int MaxUploadsPerHour { get; init; } = DefaultMaxUploadsPerHour;

    /// <summary>单玩家每日（滚动 24 小时）最多上传次数（默认 120）。</summary>
    public int MaxUploadsPerDay { get; init; } = DefaultMaxUploadsPerDay;

    /// <summary>是否已配置有效令牌并启用会员传音图床托管。</summary>
    public bool IsEnabled => !string.IsNullOrWhiteSpace(ApiToken);

    /// <summary>从配置根构建蜜蜂图床选项（同时兼容 <c>BeeImg:*</c> 与扁平环境变量 <c>BEEIMG_*</c>）。</summary>
    public static BeeImgOptions From(IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        var section = configuration.GetSection("BeeImg");

        string ReadString(string key, string flatEnvKey, string fallback)
        {
            var value = section[key];
            if (!string.IsNullOrWhiteSpace(value)) return value.Trim();
            var flat = configuration[flatEnvKey];
            if (!string.IsNullOrWhiteSpace(flat)) return flat.Trim();
            return fallback;
        }

        int ReadInt(string key, string flatEnvKey, int fallback, int min, int max)
        {
            var raw = ReadString(key, flatEnvKey, string.Empty);
            if (int.TryParse(raw, out var parsed))
                return Math.Clamp(parsed, min, max);
            return fallback;
        }

        long ReadLong(string key, string flatEnvKey, long fallback, long min, long max)
        {
            var raw = ReadString(key, flatEnvKey, string.Empty);
            if (long.TryParse(raw, out var parsed))
                return Math.Clamp(parsed, min, max);
            return fallback;
        }

        int? ReadNullablePositiveInt(string key, string flatEnvKey)
        {
            var raw = ReadString(key, flatEnvKey, string.Empty);
            return int.TryParse(raw, out var parsed) && parsed > 0 ? parsed : null;
        }

        var quotaBytes = ReadLong("ChatQuotaBytes", "BEEIMG_CHAT_QUOTA_BYTES", DefaultChatQuotaBytes, 1024 * 1024, 1024L * 1024 * 1024);
        var defaultTarget = Math.Min(DefaultChatQuotaTargetBytes, (long)(quotaBytes * 0.95));
        var targetBytes = ReadLong("ChatQuotaTargetBytes", "BEEIMG_CHAT_QUOTA_TARGET_BYTES", defaultTarget, 0, quotaBytes);
        var apiBaseUrl = ReadString("ApiBaseUrl", "BEEIMG_API_BASE_URL", "https://www.beeimg.cn/api/v2").TrimEnd('/');

        return new BeeImgOptions
        {
            ApiBaseUrl = string.IsNullOrWhiteSpace(apiBaseUrl) ? "https://www.beeimg.cn/api/v2" : apiBaseUrl,
            ApiToken = ReadString("ApiToken", "BEEIMG_API_TOKEN", string.Empty),
            StorageId = ReadInt("StorageId", "BEEIMG_STORAGE_ID", 0, 0, int.MaxValue),
            ChatAlbumId = ReadNullablePositiveInt("ChatAlbumId", "BEEIMG_CHAT_ALBUM_ID"),
            ChatAlbumName = ReadString("ChatAlbumName", "BEEIMG_CHAT_ALBUM_NAME", "daohua-chat"),
            ChatQuotaBytes = quotaBytes,
            ChatQuotaTargetBytes = Math.Min(targetBytes, quotaBytes),
            MaxSingleFileBytes = ReadInt("MaxSingleFileBytes", "BEEIMG_MAX_SINGLE_FILE_BYTES", DefaultMaxSingleFileBytes, 64 * 1024, DefaultMaxSingleFileBytes),
            MaxUploadsPerMinute = ReadInt("MaxUploadsPerMinute", "BEEIMG_MAX_UPLOADS_PER_MINUTE", DefaultMaxUploadsPerMinute, 1, 1000),
            MaxUploadsPerHour = ReadInt("MaxUploadsPerHour", "BEEIMG_MAX_UPLOADS_PER_HOUR", DefaultMaxUploadsPerHour, 1, 10000),
            MaxUploadsPerDay = ReadInt("MaxUploadsPerDay", "BEEIMG_MAX_UPLOADS_PER_DAY", DefaultMaxUploadsPerDay, 1, 100000),
        };
    }
}
