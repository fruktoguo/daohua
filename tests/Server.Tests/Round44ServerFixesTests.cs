using System.Net;
using System.Net.Http.Headers;
using System.Security.Claims;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Threading.RateLimiting;
using Domain.Combat;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Npgsql;
using Server.Clean;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 第 44 轮服务端非 PG 纯内存回归单测（<c>GA-FIX-20261213-51</c>、<c>GA-FIX-20261213-52</c>）：
/// 1. 真实 Kestrel <c>MaxRequestBodySize = 1_048_576</c> 下，<c>/api/v1/chat/image-upload</c> 动态放宽 multipart 信封余量使 <c>1_048_576</c> 字节裸图成功返回 200，超限图片与超限请求体统一返回 413 <c>IMAGE_TOO_LARGE</c>，且小于 1 MB 配置精确格式化为 KB/B 而非 <c>0 MB</c>；
/// 2. <c>forceReupload</c> 在上游上传失败时保留既有去重账本不丢失，成功覆盖替换时经 <c>UpsertUploadAsync</c> 原子返回旧 <c>PhotoId</c> 并调用 <c>DeletePhotosAsync</c> 回收远端孤儿旧图；
/// 3. 配额 FIFO 淘汰与紧急空间淘汰在远端 <c>DeletePhotosAsync</c> 成功后即便遭遇请求 <see cref="CancellationToken"/> 取消，仍以 <see cref="CancellationToken.None"/> 完成本地账本删除，杜绝永久 404 去重死链。
/// </summary>
public sealed class Round44ServerFixesTests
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

    /// <summary>
    /// <c>GA-FIX-20261213-51</c>：在真实 Kestrel <c>Limits.MaxRequestBodySize = 1_048_576</c> 下，上传恰好 <c>1_048_576</c> 字节 PNG（连同 multipart 头总请求体 &gt; 1 MB）
    /// 正常返回 200；上传 <c>1_048_577</c> 字节或超出 <c>1 MB + 64 KB</c> 信封上限的载荷均返回 413 <c>IMAGE_TOO_LARGE</c> JSON；小于 1 MB 限额显示 <c>512 KB</c> 而非 <c>0 MB</c>。
    /// </summary>
    [Fact]
    public async Task ImageUploadEndpoint_UnderKestrel1MbBodyLimit_Accepts1MbImageWithMultipartEnvelope_AndReturns413OnOversize()
    {
        Assert.Equal("1 MB", ChatImageUploadService.FormatMaxSizeLabel(1024 * 1024));
        Assert.Equal("512 KB", ChatImageUploadService.FormatMaxSizeLabel(512 * 1024));
        Assert.Equal("600 B", ChatImageUploadService.FormatMaxSizeLabel(600));

        var memberId = Guid.NewGuid();
        var store = new StrictInMemoryChatImageStore();
        store.SetMonthlyCard(memberId, true);
        var beeClient = new ControllableBeeImgClient();
        var beeOptions = new BeeImgOptions
        {
            ApiToken = "kestrel-unit-token",
            MaxSingleFileBytes = 1_048_576,
            MaxUploadsPerMinute = 30,
        };

        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(options =>
        {
            options.Limits.MaxRequestBodySize = 1_048_576;
        });
        builder.WebHost.UseUrls("http://127.0.0.1:0");

        await using var unusedDataSource = NpgsqlDataSource.Create("Host=127.0.0.1;Database=unused_round44;Pooling=false");
        builder.Services.AddSingleton(unusedDataSource);
        builder.Services.AddSingleton<PostgresStickerRepository>();
        builder.Services.AddSingleton(beeOptions);
        builder.Services.AddSingleton<IChatImageUploadStore>(store);
        builder.Services.AddSingleton<IBeeImgClient>(beeClient);
        builder.Services.AddSingleton(sp => new ChatImageUploadService(
            sp.GetRequiredService<BeeImgOptions>(),
            sp.GetRequiredService<IChatImageUploadStore>(),
            sp.GetRequiredService<IBeeImgClient>(),
            NullLogger<ChatImageUploadService>.Instance));

        builder.Services
            .AddAuthentication(TestPlayerAuthHandler.SchemeName)
            .AddScheme<AuthenticationSchemeOptions, TestPlayerAuthHandler>(TestPlayerAuthHandler.SchemeName, _ => { });
        builder.Services.AddAuthorization();
        builder.Services.AddRateLimiter(limiter =>
        {
            limiter.AddPolicy("command", _ => RateLimitPartition.GetNoLimiter("cmd"));
            limiter.AddPolicy("upload", _ => RateLimitPartition.GetNoLimiter("up"));
        });

        await using var app = builder.Build();
        app.UseAuthentication();
        app.UseAuthorization();
        app.UseRateLimiter();
        StickerEndpoints.Map(app);

        await app.StartAsync();
        try
        {
            var address = app.Services.GetRequiredService<IServer>()
                .Features.Get<IServerAddressesFeature>()!
                .Addresses.Single();

            using var http = new HttpClient { BaseAddress = new Uri(address) };
            http.DefaultRequestHeaders.Add(TestPlayerAuthHandler.PlayerIdHeader, memberId.ToString("D"));

            // 1) 恰好 1_048_576 字节裸图 + multipart 边界与字段头（HTTP 总包体 > 1_048_576）：必须 200 OK
            using (var exactForm = BuildMultipartForm(MakePngBytes(1_048_576, salt: 11), "exact1mb.png"))
            {
                using var resp = await http.PostAsync("/api/v1/chat/image-upload", exactForm);
                var bodyText = await resp.Content.ReadAsStringAsync();
                Assert.True(resp.StatusCode == HttpStatusCode.OK, $"Expected 200 OK, got {(int)resp.StatusCode}: {bodyText}");
                using var doc = JsonDocument.Parse(bodyText);
                Assert.Equal(1_048_576, doc.RootElement.GetProperty("sizeBytes").GetInt32());
            }

            // 2) 1_048_577 字节图片（超单文件上限 1 B）：必须返回 413 IMAGE_TOO_LARGE
            using (var oneByteOverForm = BuildMultipartForm(MakePngBytes(1_048_577, salt: 22), "over1b.png"))
            {
                using var resp = await http.PostAsync("/api/v1/chat/image-upload", oneByteOverForm);
                var bodyText = await resp.Content.ReadAsStringAsync();
                Assert.Equal(HttpStatusCode.RequestEntityTooLarge, resp.StatusCode);
                using var doc = JsonDocument.Parse(bodyText);
                Assert.Equal("IMAGE_TOO_LARGE", doc.RootElement.GetProperty("code").GetString());
                Assert.Contains("1 MB", doc.RootElement.GetProperty("detail").GetString());
            }

            // 3) 1_200_000 字节图片（超过 1 MB + 64 KB 请求体/Multipart 上限，触发 Kestrel BadHttpRequestException / InvalidDataException）：同样返回结构化 413 IMAGE_TOO_LARGE
            using (var envelopeOverForm = BuildMultipartForm(MakePngBytes(1_200_000, salt: 33), "huge.png"))
            using (var envelopeReq = new HttpRequestMessage(HttpMethod.Post, "/api/v1/chat/image-upload") { Content = envelopeOverForm })
            {
                envelopeReq.Headers.ExpectContinue = true;
                using var resp = await http.SendAsync(envelopeReq);
                var bodyText = await resp.Content.ReadAsStringAsync();
                Assert.Equal(HttpStatusCode.RequestEntityTooLarge, resp.StatusCode);
                using var doc = JsonDocument.Parse(bodyText);
                Assert.Equal("IMAGE_TOO_LARGE", doc.RootElement.GetProperty("code").GetString());
            }

            // 4) 小于 1 MB 的配置提示文案必须精确显示 KB（绝不退化为 0 MB）
            using var subMbService = new ChatImageUploadService(
                new BeeImgOptions { ApiToken = "sub-mb", MaxSingleFileBytes = 512 * 1024 },
                store,
                beeClient,
                NullLogger<ChatImageUploadService>.Instance);
            var subMbTooLarge = await subMbService.UploadAsync(memberId, MakePngBytes(600 * 1024, salt: 44), "600k.png", forceReupload: false);
            Assert.Equal(ChatImageUploadOutcomeKind.TooLarge, subMbTooLarge.Kind);
            Assert.Equal("单张图片压缩后不得超过 512 KB。", subMbTooLarge.ErrorDetail);
        }
        finally
        {
            await app.StopAsync();
        }
    }

    /// <summary>
    /// <c>GA-FIX-20261213-52</c>（部分 1）：<c>forceReupload=true</c> 在上游上传失败时不得提前删库丢失旧账本；
    /// 上游重传成功后经 <c>UpsertUploadAsync</c> 原子覆盖并自动调用 <c>DeletePhotosAsync</c> 清理被替换的旧 <c>PhotoId</c>。
    /// </summary>
    [Fact]
    public async Task ForceReupload_PreservesLedgerOnUpstreamFailure_AndDeletesPreviousRemotePhotoOnSuccess()
    {
        var memberId = Guid.NewGuid();
        var store = new StrictInMemoryChatImageStore();
        store.SetMonthlyCard(memberId, true);
        var client = new ControllableBeeImgClient();
        var options = new BeeImgOptions { ApiToken = "test-token", MaxUploadsPerMinute = 20 };
        using var service = new ChatImageUploadService(options, store, client, NullLogger<ChatImageUploadService>.Instance);

        var imageBytes = MakePngBytes(4096, salt: 7);
        var initial = await service.UploadAsync(memberId, imageBytes, "cat.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, initial.Kind);
        var initialRecord = await store.FindBySha256Async(initial.Sha256!);
        Assert.NotNull(initialRecord);
        Assert.Equal(1001L, initialRecord!.BeeImgPhotoId);

        // forceReupload 遇到上游临时故障：旧账本记录必须完好保留，且未误删远端旧图
        client.FailNextUpload = true;
        var failedReupload = await service.UploadAsync(memberId, imageBytes, "cat.png", forceReupload: true);
        Assert.Equal(ChatImageUploadOutcomeKind.UpstreamFailed, failedReupload.Kind);
        var preservedRecord = await store.FindBySha256Async(initial.Sha256!);
        Assert.NotNull(preservedRecord);
        Assert.Equal(1001L, preservedRecord!.BeeImgPhotoId);
        Assert.Equal(initial.Url, preservedRecord.PublicUrl);
        Assert.Empty(client.DeletedPhotoIds);

        // forceReupload 上游恢复成功：账本更新为新 PhotoId (1002)，且旧 PhotoId (1001) 被自动远端删除
        var succeededReupload = await service.UploadAsync(memberId, imageBytes, "cat.png", forceReupload: true);
        Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, succeededReupload.Kind);
        Assert.False(succeededReupload.Deduplicated);
        var replacedRecord = await store.FindBySha256Async(initial.Sha256!);
        Assert.NotNull(replacedRecord);
        Assert.Equal(1002L, replacedRecord!.BeeImgPhotoId);
        Assert.Equal([1001L], client.DeletedPhotoIds);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-52</c>（部分 2）：在配额 FIFO 淘汰与紧急淘汰中，一旦远端 <c>DeletePhotosAsync</c> 成功，
    /// 即便请求 <see cref="CancellationToken"/> 在同刻被客户端取消，本地 <c>DeleteBySha256sAsync</c> 仍收到 <see cref="CancellationToken.None"/> 完成删库，不留 404 去重死链。
    /// </summary>
    [Fact]
    public async Task QuotaAndEmergencyEviction_WhenCancelledRightAfterRemoteDelete_StillCompletesLocalLedgerDelete()
    {
        var memberId = Guid.NewGuid();
        var store = new StrictInMemoryChatImageStore();
        store.SetMonthlyCard(memberId, true);
        var client = new ControllableBeeImgClient();
        var options = new BeeImgOptions
        {
            ApiToken = "test-token",
            ChatQuotaBytes = 180 * 1024,
            ChatQuotaTargetBytes = 120 * 1024,
            MaxUploadsPerMinute = 20,
        };
        using var service = new ChatImageUploadService(options, store, client, NullLogger<ChatImageUploadService>.Instance);

        // 1) 配额 FIFO 淘汰：远端删除成功回调中立即取消请求 cts，验证本地账本仍用 CancellationToken.None 完成清理
        var first = await service.UploadAsync(memberId, MakePngBytes(100 * 1024, salt: 1), "old1.png", forceReupload: false);
        Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, first.Kind);

        using var quotaCts = new CancellationTokenSource();
        client.OnAfterDeleteSuccess = () => quotaCts.Cancel();
        var second = await service.UploadAsync(memberId, MakePngBytes(110 * 1024, salt: 2), "new1.png", forceReupload: false, quotaCts.Token);
        client.OnAfterDeleteSuccess = null;

        Assert.Equal(ChatImageUploadOutcomeKind.Succeeded, second.Kind);
        Assert.Contains(1001L, client.DeletedPhotoIds);
        Assert.Null(await store.FindBySha256Async(first.Sha256!));
        Assert.NotNull(await store.FindBySha256Async(second.Sha256!));
        Assert.All(store.DeleteTokensObserved, token => Assert.False(token.CanBeCanceled));

        // 2) 紧急淘汰路径：上游首次返回储存空间不足触发紧急淘汰，远端删除成功后立即取消请求 cts，本地旧账本同样必须已被删除
        using var emergencyCts = new CancellationTokenSource();
        client.FailNextUploadWithInsufficientStorage = true;
        client.OnAfterDeleteSuccess = () => emergencyCts.Cancel();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            service.UploadAsync(memberId, MakePngBytes(50 * 1024, salt: 3), "after-emergency.png", forceReupload: false, emergencyCts.Token));

        Assert.Contains(1002L, client.DeletedPhotoIds);
        Assert.Null(await store.FindBySha256Async(second.Sha256!));
        Assert.All(store.DeleteTokensObserved, token => Assert.False(token.CanBeCanceled));
    }

    /// <summary>
    /// <c>GA-FIX-20261213-48</c>（协议投影侧）：单人讨伐 <c>Search</c> 相位正常展示 <c>SoloConversionCarry</c> 中的 <c>buff.shengjizhanfang</c>，
    /// 切入 <c>DuelPending</c> 或 <c>Duel</c> 相位后 <see cref="ProtocolSnapshotMapper.ProjectExpeditionCarry"/> 与 <see cref="ProtocolSnapshotMapper.ToExpeditionPlayerBuffsDto"/> 绝不将其混入斗法自身 Buff 栏。
    /// </summary>
    [Fact]
    public void ProtocolSnapshotMapper_DuelAndDuelPendingPhases_ExcludePveShengjiZhanfangCarry()
    {
        var shengjiCarry = new PlayerCombatBuffState(
        [
            new CombatBuffCarry(
                CombatTraitRules.ShengjiZhanfangBuffId,
                CombatTraitRules.BattleLifetimeSeconds,
                1200,
                "生机绽放")
        ]);
        var searchExp = new CombatExpeditionState(
            EncounterId: "encounter.test",
            Phase: CombatExpeditionPhase.Search,
            PhaseElapsedSeconds: 1,
            PhaseDurationSeconds: 5,
            Seed: 1L,
            BattleElapsedSeconds: 4,
            PlayerHitpoints: 100,
            PlayerManapoints: 50,
            PlayerNextAttackAtSeconds: 0,
            PlayerAttackCount: 0,
            PlayerThreat: 0,
            Outcome: CombatOutcome.Running,
            WaveNumber: 2,
            Enemies: null)
        {
            SoloConversionCarry = shengjiCarry,
        };

        var pveProjected = ProtocolSnapshotMapper.ProjectExpeditionCarry(searchExp, PlayerCombatBuffState.Empty, currentParty: false);
        Assert.NotNull(pveProjected);
        Assert.Contains(pveProjected!.Buffs, b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);

        var duelPendingExp = searchExp with { Phase = CombatExpeditionPhase.DuelPending };
        var pendingProjected = ProtocolSnapshotMapper.ProjectExpeditionCarry(duelPendingExp, shengjiCarry, currentParty: false);
        Assert.Empty(pendingProjected!.Buffs);
        Assert.Null(ProtocolSnapshotMapper.ToExpeditionPlayerBuffsDto(duelPendingExp, pendingProjected, autoUseSlots: null, gameData: null));
    }

    private static MultipartFormDataContent BuildMultipartForm(byte[] imageBytes, string fileName)
    {
        var form = new MultipartFormDataContent("round44-boundary-token");
        var fileContent = new ByteArrayContent(imageBytes);
        fileContent.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        form.Add(fileContent, "file", fileName);
        return form;
    }

    private sealed class TestPlayerAuthHandler(
        IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger,
        UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        public const string SchemeName = "Round44TestAuth";
        public const string PlayerIdHeader = "X-Test-Player-Id";

        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            var rawId = Request.Headers[PlayerIdHeader].ToString();
            if (!Guid.TryParse(rawId, out var playerId))
                return Task.FromResult(AuthenticateResult.NoResult());

            var claims = new[] { new Claim("player_id", playerId.ToString("D")) };
            var identity = new ClaimsIdentity(claims, SchemeName);
            var ticket = new AuthenticationTicket(new ClaimsPrincipal(identity), SchemeName);
            return Task.FromResult(AuthenticateResult.Success(ticket));
        }
    }

    private sealed class ControllableBeeImgClient : IBeeImgClient
    {
        private long _nextId = 1000;
        public List<long> DeletedPhotoIds { get; } = [];
        public bool FailNextUpload { get; set; }
        public bool FailNextUploadWithInsufficientStorage { get; set; }
        public Action? OnAfterDeleteSuccess { get; set; }

        public Task<BeeImgUploadResult> UploadAsync(ReadOnlyMemory<byte> bytes, string fileName, string contentType, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();
            if (FailNextUpload)
            {
                FailNextUpload = false;
                return Task.FromResult(new BeeImgUploadResult(false, ErrorMessage: "上游网关超时"));
            }
            if (FailNextUploadWithInsufficientStorage)
            {
                FailNextUploadWithInsufficientStorage = false;
                return Task.FromResult(new BeeImgUploadResult(false, ErrorMessage: "储存空间不足", InsufficientStorage: true));
            }
            var id = Interlocked.Increment(ref _nextId);
            return Task.FromResult(new BeeImgUploadResult(true, id, $"https://member-cdn.example.invalid/{id}.png"));
        }

        public Task<BeeImgDeleteResult> DeletePhotosAsync(IReadOnlyList<long> photoIds, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();
            DeletedPhotoIds.AddRange(photoIds);
            OnAfterDeleteSuccess?.Invoke();
            return Task.FromResult(new BeeImgDeleteResult(true));
        }
    }

    private sealed class StrictInMemoryChatImageStore : IChatImageUploadStore
    {
        private readonly HashSet<Guid> _monthlyCardPlayers = [];
        private readonly Dictionary<string, ChatImageUploadRecord> _uploads = new(StringComparer.Ordinal);
        private readonly Dictionary<Guid, List<DateTimeOffset>> _events = [];

        public List<CancellationToken> DeleteTokensObserved { get; } = [];

        public void SetMonthlyCard(Guid playerId, bool active)
        {
            if (active) _monthlyCardPlayers.Add(playerId);
            else _monthlyCardPlayers.Remove(playerId);
        }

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
            ct.ThrowIfCancellationRequested();
            long? prev = _uploads.TryGetValue(record.Sha256, out var existing) ? existing.BeeImgPhotoId : null;
            _uploads[record.Sha256] = record;
            return Task.FromResult(prev);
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
            DeleteTokensObserved.Add(ct);
            ct.ThrowIfCancellationRequested();
            foreach (var key in sha256s) _uploads.Remove(key);
            return Task.CompletedTask;
        }

        public Task<(long TotalBytes, int TotalCount)> GetUsageAsync(CancellationToken ct = default)
            => Task.FromResult((_uploads.Values.Sum(v => (long)v.SizeBytes), _uploads.Count));
    }
}
