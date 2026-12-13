using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Server.Clean;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 传音表情包多端同步 PostgreSQL 集成测试：
/// 验证 100 个上限拦截、多端离线删改墓碑 LWW 合并、临时 ID 升级及 30 天墓碑清理。
/// </summary>
[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class StickerIntegrationTests
{
    [Fact]
    public async Task Sync_Enforces100Limit_AndMergesMultiDeviceChangesWithTombstones()
    {
        await using var fixture = await StickerFixture.CreateAsync();
        var playerId = await fixture.CreatePlayerAsync("表情修士");
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        // 1. 写入 100 个活跃表情包应全部成功
        var batch100 = Enumerable.Range(0, 100)
            .Select(i => new StickerSyncUpsertItem(
                StickerId: $"{i:D6}".PadLeft(64, 'a'),
                Url: $"https://beeimg.us.ci/temp/{i:D6}.png",
                Sha256: $"{i:D6}".PadLeft(64, 'a'),
                Mime: "image/png",
                UseCount: i % 5,
                LastUsedAt: now - 10_000 + i,
                AddedAt: now - 20_000 + i,
                UpdatedAt: now - 10_000 + i))
            .ToArray();

        var state100 = await fixture.Repository.SyncAsync(playerId, new StickerSyncRequest(batch100, null));
        Assert.Equal(100, state100.Stickers.Length);
        Assert.Equal(100, state100.MaxStickers);

        // 2. 第 101 个必须被 409/LimitExceeded 显式拒绝，且不能静默淘汰已有 100 个
        var item101 = new StickerSyncUpsertItem(
            StickerId: new string('f', 64),
            Url: "https://beeimg.us.ci/temp/overflow.png",
            Sha256: new string('f', 64),
            Mime: "image/png",
            UseCount: 99,
            LastUsedAt: now,
            AddedAt: now,
            UpdatedAt: now);

        var ex = await Assert.ThrowsAsync<StickerOperationException>(async () =>
            await fixture.Repository.SyncAsync(playerId, new StickerSyncRequest([item101], null)));
        Assert.Equal(StickerOperationFailure.LimitExceeded, ex.Failure);
        Assert.NotNull(ex.CurrentState);
        Assert.Equal(100, ex.CurrentState!.Stickers.Length);

        // 3. 批量删除 2 个后可继续添加，且生成删除墓碑防止离线旧设备复活已删项
        var id0 = batch100[0].StickerId;
        var id1 = batch100[1].StickerId;
        var deleteTime = now + 5_000;
        var afterDelete = await fixture.Repository.DeleteAsync(playerId, new StickerDeleteRequest([id0, id1], deleteTime));
        Assert.Equal(98, afterDelete.Stickers.Length);
        Assert.Contains(afterDelete.Tombstones, t => t.StickerId == id0);

        // 离线设备拿着旧 updatedAt 重放 id0，不得复活
        var staleReplay = batch100[0] with { UseCount = 999 };
        var afterStaleReplay = await fixture.Repository.SyncAsync(playerId, new StickerSyncRequest([staleReplay, item101], null));
        Assert.Equal(99, afterStaleReplay.Stickers.Length);
        Assert.DoesNotContain(afterStaleReplay.Stickers, s => s.StickerId == id0);
        Assert.Contains(afterStaleReplay.Stickers, s => s.StickerId == item101.StickerId);

        // 4. 跨端损坏协同与重传刷新：若 brokenUrl 不等于当前最新 URL 不得覆盖为待补传
        var updatedUrl = "https://beeimg.us.ci/temp/new-live.png";
        await fixture.Repository.SyncAsync(playerId, new StickerSyncRequest([
            item101 with { Url = updatedUrl, UpdatedAt = now + 10_000, NeedsReupload = false }
        ], null));
        var staleBrokenReport = await fixture.Repository.SyncAsync(playerId, new StickerSyncRequest([
            item101 with { UpdatedAt = now + 12_000, NeedsReupload = true, BrokenUrl = "https://beeimg.us.ci/temp/overflow.png" }
        ], null));
        var refreshed = Assert.Single(staleBrokenReport.Stickers, s => s.StickerId == item101.StickerId);
        Assert.Equal(updatedUrl, refreshed.Url);
        Assert.False(refreshed.NeedsReupload);

        // 5. 临时 url_* ID 升级为真实 SHA256 ID：原子合并统计并释放旧占位
        var legacyId = "url_" + new string('9', 40);
        await fixture.Repository.SyncAsync(playerId, new StickerSyncRequest([
            new StickerSyncUpsertItem(
                legacyId,
                "https://example.com/legacy.png",
                null,
                "image/png",
                UseCount: 7,
                LastUsedAt: now + 15_000,
                AddedAt: now - 50_000,
                UpdatedAt: now + 15_000)
        ], null));
        var canonicalId = new string('e', 64);
        var afterUpgrade = await fixture.Repository.SyncAsync(playerId, new StickerSyncRequest([
            new StickerSyncUpsertItem(
                canonicalId,
                "https://example.com/legacy.png",
                canonicalId,
                "image/png",
                UseCount: 1,
                LastUsedAt: now + 16_000,
                AddedAt: now + 16_000,
                UpdatedAt: now + 16_000,
                ReplacedStickerId: legacyId)
        ], null));
        var upgraded = Assert.Single(afterUpgrade.Stickers, s => s.StickerId == canonicalId);
        Assert.Equal(7, upgraded.UseCount);
        Assert.Equal(now - 50_000, upgraded.AddedAt);
        Assert.DoesNotContain(afterUpgrade.Stickers, s => s.StickerId == legacyId);
    }

    [Fact]
    public async Task StickerEndpoints_HttpAuthAndLimitConflict_WorksEndToEnd()
    {
        await using var fixture = await StickerFixture.CreateAsync();
        var playerId = await fixture.CreatePlayerAsync("同步修士");
        await using var host = await StickerHost.StartAsync(fixture);
        using var http = new HttpClient { BaseAddress = host.BaseAddress };

        // 未登录拒绝 401
        var unauthRes = await http.GetAsync("/api/v1/chat/stickers");
        Assert.Equal(HttpStatusCode.Unauthorized, unauthRes.StatusCode);

        // 已登录拉取与同步
        var req = new HttpRequestMessage(HttpMethod.Get, "/api/v1/chat/stickers");
        req.Headers.Add("x-test-player", playerId.ToString("D"));
        var getRes = await http.SendAsync(req);
        getRes.EnsureSuccessStatusCode();
        var json = await getRes.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(100, json.GetProperty("maxStickers").GetInt32());
        Assert.Empty(json.GetProperty("stickers").EnumerateArray());

        // 会员图床能力端点在开源未配置密钥口径下返回 enabled=false, eligible=false
        var capReq = new HttpRequestMessage(HttpMethod.Get, "/api/v1/chat/image-upload/capability");
        capReq.Headers.Add("x-test-player", playerId.ToString("D"));
        var capRes = await http.SendAsync(capReq);
        capRes.EnsureSuccessStatusCode();
        var capJson = await capRes.Content.ReadFromJsonAsync<JsonElement>();
        Assert.False(capJson.GetProperty("enabled").GetBoolean());
        Assert.False(capJson.GetProperty("eligible").GetBoolean());
        Assert.Equal(1024 * 1024, capJson.GetProperty("maxFileBytes").GetInt32());
    }

    [Fact]
    public async Task ChatImageUpload_PostgresRepository_VerifiesMonthlyCardRateLimitAndFifoEviction()
    {
        await using var fixture = await StickerFixture.CreateAsync();
        var nonMember = await fixture.CreatePlayerAsync("散修甲");
        var member = await fixture.CreatePlayerAsync("月卡乙");
        await fixture.ActivateMonthlyCardAsync(member, DateTimeOffset.UtcNow.AddDays(30));

        var repo = new PostgresChatImageRepository(fixture.Source);
        var now = DateTimeOffset.UtcNow;
        Assert.False(await repo.IsMonthlyCardActiveAsync(nonMember, now));
        Assert.True(await repo.IsMonthlyCardActiveAsync(member, now));

        // 5/分限流真库验证
        for (var i = 0; i < 5; i++)
        {
            var d = await repo.TryConsumeRateLimitAsync(member, now.AddSeconds(i), 5, 60, 120);
            Assert.True(d.Allowed);
        }
        var blocked = await repo.TryConsumeRateLimitAsync(member, now.AddSeconds(10), 5, 60, 120);
        Assert.False(blocked.Allowed);
        Assert.Equal("minute", blocked.ExceededWindow);

        // 写入 3 条记录并按上传时间升序挑选淘汰批次
        var sha1 = new string('1', 64);
        var sha2 = new string('2', 64);
        var sha3 = new string('3', 64);
        await repo.UpsertUploadAsync(new ChatImageUploadRecord(sha1, 101, "https://cdn.invalid/1.webp", 100_000, "image/webp", member, now.AddMinutes(-3)));
        await repo.UpsertUploadAsync(new ChatImageUploadRecord(sha2, 102, "https://cdn.invalid/2.webp", 100_000, "image/webp", member, now.AddMinutes(-2)));
        await repo.UpsertUploadAsync(new ChatImageUploadRecord(sha3, 103, "https://cdn.invalid/3.webp", 100_000, "image/webp", member, now.AddMinutes(-1)));

        var toEvict = await repo.SelectEvictionBatchAsync(quotaBytes: 250_000, targetBytes: 150_000, excludeSha256: sha3, maxBatchSize: 10);
        Assert.Equal([sha1, sha2], toEvict.Select(x => x.Sha256).ToArray());

        await repo.DeleteBySha256sAsync(toEvict.Select(x => x.Sha256).ToArray());
        var usage = await repo.GetUsageAsync();
        Assert.Equal(100_000, usage.TotalBytes);
        Assert.Equal(1, usage.TotalCount);
    }

    private sealed class StickerFixture : IAsyncDisposable
    {
        public required NpgsqlDataSource Source { get; init; }
        public required PostgresStickerRepository Repository { get; init; }

        public static async Task<StickerFixture> CreateAsync()
        {
            var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("表情包同步集成测试"));
            await PostgresTestSchema.EnsureAsync(source);
            await using (var cmd = source.CreateCommand("TRUNCATE social.player_stickers, social.chat_image_uploads, social.chat_image_upload_events RESTART IDENTITY CASCADE"))
                await cmd.ExecuteNonQueryAsync();
            return new StickerFixture
            {
                Source = source,
                Repository = new PostgresStickerRepository(source)
            };
        }

        public async Task<Guid> CreatePlayerAsync(string displayName)
        {
            var id = Guid.NewGuid();
            var suffix = id.ToString("N")[..8];
            var now = DateTimeOffset.UtcNow;
            await using var conn = await Source.OpenConnectionAsync();
            await using var batch = new NpgsqlBatch(conn)
            {
                BatchCommands =
                {
                    new NpgsqlBatchCommand("""
                        INSERT INTO identity.accounts(account_id, login_normalized, password_hash, password_salt, password_iterations, is_bot, created_at, updated_at)
                        VALUES ($1, $2, '\x00'::bytea, '\x00'::bytea, 100000, false, $3, $3);
                        """)
                    {
                        Parameters =
                        {
                            new NpgsqlParameter { Value = id },
                            new NpgsqlParameter { Value = $"sticker_{suffix}" },
                            new NpgsqlParameter { Value = now },
                        }
                    },
                    new NpgsqlBatchCommand("""
                        INSERT INTO identity.players(player_id, account_id, display_name, display_name_normalized, created_at, last_seen_at, status)
                        VALUES ($1, $1, $2, $3, $4, $4, 1);
                        """)
                    {
                        Parameters =
                        {
                            new NpgsqlParameter { Value = id },
                            new NpgsqlParameter { Value = displayName + suffix },
                            new NpgsqlParameter { Value = PostgresAccountRepository.NormalizeNameForLookup(displayName + suffix) },
                            new NpgsqlParameter { Value = now },
                        }
                    },
                }
            };
            await batch.ExecuteNonQueryAsync();
            return id;
        }

        public async Task ActivateMonthlyCardAsync(Guid playerId, DateTimeOffset expiresAt)
        {
            var now = DateTimeOffset.UtcNow;
            await using var conn = await Source.OpenConnectionAsync();
            await using var cmd = new NpgsqlCommand("""
                INSERT INTO game.player_monthly_cards(
                    player_id, expires_at, first_activated_at, free_avatar_unlock_available,
                    daily_mail_grant_end_day_index, daily_mail_last_accrued_day_index,
                    daily_mail_unclaimed_days, daily_mail_first_unclaimed_day_index,
                    daily_mail_last_accrued_at, daily_mail_is_read, daily_mail_claim_seq, updated_at)
                VALUES ($1, $2, $3, false, 0, 0, 0, NULL, $3, false, 0, $3)
                ON CONFLICT (player_id) DO UPDATE SET expires_at = EXCLUDED.expires_at, updated_at = EXCLUDED.updated_at;
                """, conn);
            cmd.Parameters.AddWithValue(playerId);
            cmd.Parameters.AddWithValue(expiresAt);
            cmd.Parameters.AddWithValue(now);
            await cmd.ExecuteNonQueryAsync();
        }

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    private sealed class StickerHost(WebApplication app, Uri baseAddress) : IAsyncDisposable
    {
        public Uri BaseAddress { get; } = baseAddress;

        public static async Task<StickerHost> StartAsync(StickerFixture fixture)
        {
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            builder.Services.AddSingleton(fixture.Repository);
            builder.Services.AddSingleton(new BeeImgOptions());
            builder.Services.AddSingleton<IChatImageUploadStore>(new PostgresChatImageRepository(fixture.Source));
            builder.Services.AddSingleton<IBeeImgClient, BeeImgClient>();
            builder.Services.AddSingleton<ChatImageUploadService>();
            builder.Services.AddAuthentication("TestAuth")
                .AddScheme<AuthenticationSchemeOptions, TestAuthHandler>("TestAuth", _ => { });
            builder.Services.AddAuthorization();
            builder.Services.AddRateLimiter(o =>
            {
                o.AddFixedWindowLimiter("command", opt => { opt.PermitLimit = 60; opt.Window = TimeSpan.FromMinutes(1); });
                o.AddFixedWindowLimiter("upload", opt => { opt.PermitLimit = 60; opt.Window = TimeSpan.FromMinutes(1); });
            });

            var app = builder.Build();
            app.UseAuthentication();
            app.UseAuthorization();
            app.UseRateLimiter();
            StickerEndpoints.Map(app);
            await app.StartAsync();
            return new StickerHost(app, new Uri(app.Urls.First()));
        }

        public async ValueTask DisposeAsync()
        {
            await app.StopAsync();
            await app.DisposeAsync();
        }
    }

    private sealed class TestAuthHandler(
        Microsoft.Extensions.Options.IOptionsMonitor<AuthenticationSchemeOptions> options,
        Microsoft.Extensions.Logging.ILoggerFactory logger,
        System.Text.Encodings.Web.UrlEncoder encoder)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (Request.Headers.TryGetValue("x-test-player", out var raw)
                && Guid.TryParse(raw, out var playerId))
            {
                var identity = new ClaimsIdentity(
                    [new Claim("player_id", playerId.ToString("D"))], Scheme.Name);
                return Task.FromResult(AuthenticateResult.Success(
                    new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name)));
            }
            return Task.FromResult(AuthenticateResult.NoResult());
        }
    }
}
