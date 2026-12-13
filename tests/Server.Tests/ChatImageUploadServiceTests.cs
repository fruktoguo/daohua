using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 月卡会员传音表情包托管服务与蜜蜂图床 HTTP 客户端单元测试：
/// 覆盖开源无密钥降级、月卡门槛、1 MB 硬上限、魔数安全校验、5/分 60/时 120/天 三层限流、
/// SHA-256 全服去重与 forceReupload 穿透、超出配额按上传时间 FIFO 淘汰以及 BeeImg 删除接口契约。
/// </summary>
public sealed class ChatImageUploadServiceTests
{
    private static byte[] MakePngBytes(int totalLength, byte salt = 1)
    {
        var bytes = new byte[Math.Max(16, totalLength)];
        bytes[0] = 0x89; bytes[1] = 0x50; bytes[2] = 0x4e; bytes[3] = 0x47;
        bytes[4] = 0x0d; bytes[5] = 0x0a; bytes[6] = 0x1a; bytes[7] = 0x0a;
        bytes[8] = salt;
        bytes[^1] = (byte)(salt ^ 0x5a);
        return bytes;
    }

    private static byte[] MakeGifBytes(int totalLength, byte salt = 1)
    {
        var bytes = new byte[Math.Max(16, totalLength)];
        bytes[0] = 0x47; bytes[1] = 0x49; bytes[2] = 0x46; bytes[3] = 0x38; bytes[4] = 0x39; bytes[5] = 0x61;
        bytes[6] = salt;
        return bytes;
    }

    [Fact]
    public async Task Upload_ReturnsHostDisabled_WhenApiTokenNotConfigured()
    {
        var playerId = Guid.NewGuid();
        var store = new InMemoryChatImageStore();
        store.SetMonthlyCard(playerId, true);
        var client = new FakeBeeImgClient();
        var options = new BeeImgOptions { ApiToken = string.Empty };
        using var service = new ChatImageUploadService(options, store, client, NullLogger<ChatImageUploadService>.Instance);

        var cap = await service.GetCapabilityAsync(playerId);
        Assert.False(cap.Enabled);
        Assert.False(cap.Eligible);
        Assert.True(cap.MonthlyCardActive);

        var outcome = await service.UploadAsync(playerId, MakePngBytes(64), "a.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.HostDisabled, outcome.Kind);
        Assert.Equal(0, client.UploadCallCount);
    }

    [Fact]
    public async Task Upload_RequiresActiveMonthlyCard_AndEnforces1MbAndMagicBytes()
    {
        var nonMember = Guid.NewGuid();
        var member = Guid.NewGuid();
        var store = new InMemoryChatImageStore();
        store.SetMonthlyCard(member, true);
        var client = new FakeBeeImgClient();
        var options = new BeeImgOptions { ApiToken = "test-token" };
        using var service = new ChatImageUploadService(options, store, client, NullLogger<ChatImageUploadService>.Instance);

        // 非月卡拒绝 403
        var denied = await service.UploadAsync(nonMember, MakePngBytes(128), "a.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.MonthlyCardRequired, denied.Kind);
        Assert.Equal("MONTHLY_CARD_REQUIRED", denied.ErrorCode);

        // 超过 1 MB 拒绝 413，且不消耗限流配额
        var oversize = await service.UploadAsync(member, MakePngBytes(1024 * 1024 + 1), "big.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.TooLarge, oversize.Kind);
        Assert.Equal(0, store.GetEventCount(member));

        // 伪造文本拒绝 415，且不消耗限流配额
        var fakeImg = await service.UploadAsync(member, Encoding.UTF8.GetBytes("<html>not image</html>"), "fake.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.UnsupportedFormat, fakeImg.Kind);
        Assert.Equal(0, store.GetEventCount(member));

        // 合法 GIF 动图放行
        var gifOk = await service.UploadAsync(member, MakeGifBytes(512, 7), "dance.gif", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, gifOk.Kind);
        Assert.Equal("image/gif", gifOk.Mime);
        Assert.Equal(1, client.UploadCallCount);
    }

    [Fact]
    public async Task Upload_DeduplicatesBySha256_AndForceReuploadBypassesStaleCache()
    {
        var member = Guid.NewGuid();
        var store = new InMemoryChatImageStore();
        store.SetMonthlyCard(member, true);
        var client = new FakeBeeImgClient();
        var options = new BeeImgOptions { ApiToken = "test-token" };
        using var service = new ChatImageUploadService(options, store, client, NullLogger<ChatImageUploadService>.Instance);

        var bytes = MakePngBytes(2048, 3);
        var first = await service.UploadAsync(member, bytes, "cat.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, first.Kind);
        Assert.False(first.Deduplicated);

        var second = await service.UploadAsync(member, bytes, "cat.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, second.Kind);
        Assert.True(second.Deduplicated);
        Assert.Equal(first.Url, second.Url);
        Assert.Equal(1, client.UploadCallCount);

        // forceReupload=true 用于云端失效自愈重传：穿透旧缓存换新链
        var healed = await service.UploadAsync(member, bytes, "cat.png", forceReupload: true);
        Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, healed.Kind);
        Assert.False(healed.Deduplicated);
        Assert.NotEqual(first.Url, healed.Url);
        Assert.Equal(2, client.UploadCallCount);
    }

    [Fact]
    public async Task Upload_EnforcesRateLimits_5PerMin_60PerHour_120PerDay()
    {
        var member = Guid.NewGuid();
        var store = new InMemoryChatImageStore();
        store.SetMonthlyCard(member, true);
        var client = new FakeBeeImgClient();
        var clock = new ManualTimeProvider(new DateTimeOffset(2026, 12, 13, 0, 0, 0, TimeSpan.Zero));
        var options = new BeeImgOptions
        {
            ApiToken = "test-token",
            MaxUploadsPerMinute = 5,
            MaxUploadsPerHour = 60,
            MaxUploadsPerDay = 120,
        };
        using var service = new ChatImageUploadService(options, store, client, NullLogger<ChatImageUploadService>.Instance, clock);

        // 1. 同一分钟内前 5 次通过，第 6 次触发 minute 限流
        for (var i = 0; i < 5; i++)
        {
            var ok = await service.UploadAsync(member, MakePngBytes(64, (byte)(i + 1)), "m.png", forceReupload: false);
            Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, ok.Kind);
        }
        var sixth = await service.UploadAsync(member, MakePngBytes(64, 99), "m.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.RateLimited, sixth.Kind);
        Assert.Equal("minute", sixth.RateLimitWindow);
        Assert.Equal(5, sixth.RateLimitLimit);
        Assert.True(sixth.RetryAfterSeconds > 0);

        // 2. 跨分钟继续上传直到 1 小时累计 60 次，第 61 次触发 hour 限流
        for (var batch = 1; batch < 12; batch++)
        {
            clock.Advance(TimeSpan.FromMinutes(2));
            for (var i = 0; i < 5; i++)
            {
                var ok = await service.UploadAsync(member, MakePngBytes(64, (byte)((batch * 10 + i) % 250 + 1)), "h.png", forceReupload: false);
                Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, ok.Kind);
            }
        }
        clock.Advance(TimeSpan.FromMinutes(2));
        var sixtyFirst = await service.UploadAsync(member, MakePngBytes(64, 251), "h.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.RateLimited, sixtyFirst.Kind);
        Assert.Equal("hour", sixtyFirst.RateLimitWindow);
        Assert.Equal(60, sixtyFirst.RateLimitLimit);

        // 3. 推进超过 1 小时后再传 60 次达到单日 120 次，第 121 次触发 day 限流
        clock.Advance(TimeSpan.FromHours(2));
        for (var batch = 0; batch < 12; batch++)
        {
            if (batch > 0) clock.Advance(TimeSpan.FromMinutes(2));
            for (var i = 0; i < 5; i++)
            {
                var ok = await service.UploadAsync(member, MakePngBytes(64, (byte)((batch * 7 + i) % 250 + 1)), "d.png", forceReupload: false);
                Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, ok.Kind);
            }
        }
        clock.Advance(TimeSpan.FromHours(2));
        var dailyExceeded = await service.UploadAsync(member, MakePngBytes(64, 252), "d.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.RateLimited, dailyExceeded.Kind);
        Assert.Equal("day", dailyExceeded.RateLimitWindow);
        Assert.Equal(120, dailyExceeded.RateLimitLimit);
    }

    [Fact]
    public async Task Upload_EvictsOldestUploadsInFifoOrder_WhenQuotaExceeded()
    {
        var member = Guid.NewGuid();
        var store = new InMemoryChatImageStore();
        store.SetMonthlyCard(member, true);
        var client = new FakeBeeImgClient();
        var clock = new ManualTimeProvider(new DateTimeOffset(2026, 12, 13, 1, 0, 0, TimeSpan.Zero));

        // 模拟配额 250 KB、低水位 150 KB；每张 100 KB，第 3 张（总 300 KB）应按上传时间先淘汰第 1、2 张
        var options = new BeeImgOptions
        {
            ApiToken = "test-token",
            ChatQuotaBytes = 250 * 1024,
            ChatQuotaTargetBytes = 150 * 1024,
            MaxUploadsPerMinute = 20,
        };
        using var service = new ChatImageUploadService(options, store, client, NullLogger<ChatImageUploadService>.Instance, clock);

        var r1 = await service.UploadAsync(member, MakePngBytes(100 * 1024, 1), "1.png", forceReupload: false);
        clock.Advance(TimeSpan.FromSeconds(10));
        var r2 = await service.UploadAsync(member, MakePngBytes(100 * 1024, 2), "2.png", forceReupload: false);
        clock.Advance(TimeSpan.FromSeconds(10));
        var r3 = await service.UploadAsync(member, MakePngBytes(100 * 1024, 3), "3.png", forceReupload: false);

        Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, r3.Kind);
        // 第 1、2 张（photoId 1001, 1002）必须按时间先后被删除，只保留最新的第 3 张
        Assert.Equal(new long[] { 1001, 1002 }, client.DeletedPhotoIds);
        Assert.Null(await store.FindBySha256Async(r1.Sha256!));
        Assert.Null(await store.FindBySha256Async(r2.Sha256!));
        Assert.NotNull(await store.FindBySha256Async(r3.Sha256!));
        var usage = await store.GetUsageAsync();
        Assert.Equal(100 * 1024, usage.TotalBytes);
        Assert.Equal(1, usage.TotalCount);
    }

    [Fact]
    public async Task Upload_EmergencyEvictsAndRetries_WhenUpstreamReportsInsufficientStorage()
    {
        var member = Guid.NewGuid();
        var store = new InMemoryChatImageStore();
        store.SetMonthlyCard(member, true);
        var client = new FakeBeeImgClient();
        var clock = new ManualTimeProvider(new DateTimeOffset(2026, 12, 13, 2, 0, 0, TimeSpan.Zero));
        var options = new BeeImgOptions { ApiToken = "test-token", MaxUploadsPerMinute = 20 };
        using var service = new ChatImageUploadService(options, store, client, NullLogger<ChatImageUploadService>.Instance, clock);

        var oldRes = await service.UploadAsync(member, MakePngBytes(50 * 1024, 1), "old.png", forceReupload: false);
        clock.Advance(TimeSpan.FromSeconds(5));
        client.FailNextUploadWithInsufficientStorage = true;

        var newRes = await service.UploadAsync(member, MakePngBytes(50 * 1024, 2), "new.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, newRes.Kind);
        Assert.Contains(1001L, client.DeletedPhotoIds);
        Assert.Null(await store.FindBySha256Async(oldRes.Sha256!));
        Assert.NotNull(await store.FindBySha256Async(newRes.Sha256!));
    }

    [Fact]
    public async Task BeeImgClient_SendsBearerAuth_AndDeletesWithJsonIdArray()
    {
        string? capturedDeleteBody = null;
        string? capturedAuth = null;
        using var handler = new StubHttpMessageHandler(async req =>
        {
            capturedAuth = req.Headers.Authorization?.ToString();
            if (req.Method == HttpMethod.Get && req.RequestUri!.AbsolutePath.EndsWith("/group", StringComparison.Ordinal))
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"status":"success","data":{"storages":[{"id":18}]}}""", Encoding.UTF8, "application/json")
                };
            }
            if (req.Method == HttpMethod.Get && req.RequestUri!.AbsolutePath.EndsWith("/user/albums", StringComparison.Ordinal))
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"status":"success","data":{"data":[{"id":77,"name":"daohua-chat"}]}}""", Encoding.UTF8, "application/json")
                };
            }
            if (req.Method == HttpMethod.Post && req.RequestUri!.AbsolutePath.EndsWith("/upload", StringComparison.Ordinal))
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"status":"success","data":{"id":9001,"public_url":"https://cdn.example.invalid/a.webp"}}""", Encoding.UTF8, "application/json")
                };
            }
            if (req.Method == HttpMethod.Delete && req.RequestUri!.AbsolutePath.EndsWith("/user/photos", StringComparison.Ordinal))
            {
                capturedDeleteBody = await req.Content!.ReadAsStringAsync();
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("") };
            }
            return new HttpResponseMessage(HttpStatusCode.NotFound);
        });

        using var http = new HttpClient(handler);
        var options = new BeeImgOptions { ApiToken = "unit-secret-token", StorageId = 0, ChatAlbumName = "daohua-chat" };
        using var client = new BeeImgClient(options, NullLogger<BeeImgClient>.Instance, http);

        var upload = await client.UploadAsync(MakePngBytes(64), "a.png", "image/png");
        Assert.True(upload.Succeeded);
        Assert.Equal(9001L, upload.PhotoId);
        Assert.Equal("https://cdn.example.invalid/a.webp", upload.PublicUrl);
        Assert.Equal("Bearer unit-secret-token", capturedAuth);

        var del = await client.DeletePhotosAsync([9001, 9002, 9001]);
        Assert.True(del.Succeeded);
        Assert.Equal("[9001,9002]", capturedDeleteBody);
    }

    private sealed class ManualTimeProvider(DateTimeOffset start) : TimeProvider
    {
        private DateTimeOffset _now = start;
        public override DateTimeOffset GetUtcNow() => _now;
        public void Advance(TimeSpan delta) => _now += delta;
    }

    private sealed class FakeBeeImgClient : IBeeImgClient
    {
        private long _nextId = 1000;
        public int UploadCallCount { get; private set; }
        public List<long> DeletedPhotoIds { get; } = [];
        public bool FailNextUploadWithInsufficientStorage { get; set; }

        public Task<BeeImgUploadResult> UploadAsync(ReadOnlyMemory<byte> bytes, string fileName, string contentType, CancellationToken ct = default)
        {
            UploadCallCount++;
            if (FailNextUploadWithInsufficientStorage)
            {
                FailNextUploadWithInsufficientStorage = false;
                return Task.FromResult(new BeeImgUploadResult(false, ErrorMessage: "储存空间不足", InsufficientStorage: true));
            }
            var id = Interlocked.Increment(ref _nextId);
            return Task.FromResult(new BeeImgUploadResult(true, id, $"https://member-cdn.example.invalid/{id}.webp"));
        }

        public Task<BeeImgDeleteResult> DeletePhotosAsync(IReadOnlyList<long> photoIds, CancellationToken ct = default)
        {
            DeletedPhotoIds.AddRange(photoIds);
            return Task.FromResult(new BeeImgDeleteResult(true));
        }
    }

    private sealed class InMemoryChatImageStore : IChatImageUploadStore
    {
        private readonly HashSet<Guid> _monthlyCardPlayers = [];
        private readonly Dictionary<string, ChatImageUploadRecord> _uploads = new(StringComparer.Ordinal);
        private readonly Dictionary<Guid, List<DateTimeOffset>> _events = [];

        public void SetMonthlyCard(Guid playerId, bool active)
        {
            if (active) _monthlyCardPlayers.Add(playerId);
            else _monthlyCardPlayers.Remove(playerId);
        }

        public int GetEventCount(Guid playerId) => _events.TryGetValue(playerId, out var list) ? list.Count : 0;

        public Task<bool> IsMonthlyCardActiveAsync(Guid playerId, DateTimeOffset now, CancellationToken ct = default)
            => Task.FromResult(_monthlyCardPlayers.Contains(playerId));

        public Task<ChatImageRateLimitDecision> TryConsumeRateLimitAsync(
            Guid playerId, DateTimeOffset now, int maxPerMinute, int maxPerHour, int maxPerDay, CancellationToken ct = default)
        {
            if (!_events.TryGetValue(playerId, out var list))
            {
                list = [];
                _events[playerId] = list;
            }
            var dayCutoff = now - TimeSpan.FromDays(1);
            list.RemoveAll(ts => ts < dayCutoff);
            list.Sort();
            var decision = PostgresChatImageRepository.EvaluateRateLimit(list, now, maxPerMinute, maxPerHour, maxPerDay);
            if (decision.Allowed) list.Add(now);
            return Task.FromResult(decision);
        }

        public Task<ChatImageUploadRecord?> FindBySha256Async(string sha256, CancellationToken ct = default)
            => Task.FromResult(_uploads.TryGetValue(sha256, out var rec) ? rec : null);

        public Task<long?> UpsertUploadAsync(ChatImageUploadRecord record, CancellationToken ct = default)
        {
            long? prevId = _uploads.TryGetValue(record.Sha256, out var existing) ? existing.BeeImgPhotoId : null;
            _uploads[record.Sha256] = record;
            return Task.FromResult(prevId);
        }

        public Task<IReadOnlyList<ChatImageUploadRecord>> SelectEvictionBatchAsync(
            long quotaBytes, long targetBytes, string? excludeSha256, int maxBatchSize, CancellationToken ct = default)
        {
            var total = _uploads.Values.Sum(v => (long)v.SizeBytes);
            if (total <= quotaBytes) return Task.FromResult<IReadOnlyList<ChatImageUploadRecord>>([]);
            return SelectOldestBatchAsync(Math.Max(1, total - Math.Min(targetBytes, quotaBytes)), excludeSha256, maxBatchSize, ct);
        }

        public Task<IReadOnlyList<ChatImageUploadRecord>> SelectOldestBatchAsync(
            long minBytesToFree, string? excludeSha256, int maxBatchSize, CancellationToken ct = default)
        {
            var ordered = _uploads.Values
                .Where(v => excludeSha256 is null || !string.Equals(v.Sha256, excludeSha256, StringComparison.Ordinal))
                .OrderBy(v => v.UploadedAt)
                .ThenBy(v => v.Sha256, StringComparer.Ordinal)
                .Take(maxBatchSize);
            var selected = new List<ChatImageUploadRecord>();
            long freed = 0;
            foreach (var row in ordered)
            {
                selected.Add(row);
                freed += row.SizeBytes;
                if (freed >= minBytesToFree) break;
            }
            return Task.FromResult<IReadOnlyList<ChatImageUploadRecord>>(selected);
        }

        public Task DeleteBySha256sAsync(IReadOnlyCollection<string> sha256s, CancellationToken ct = default)
        {
            foreach (var key in sha256s) _uploads.Remove(key);
            return Task.CompletedTask;
        }

        public Task<(long TotalBytes, int TotalCount)> GetUsageAsync(CancellationToken ct = default)
            => Task.FromResult((_uploads.Values.Sum(v => (long)v.SizeBytes), _uploads.Count));
    }

    private sealed class StubHttpMessageHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> responder) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => responder(request);
    }
}
