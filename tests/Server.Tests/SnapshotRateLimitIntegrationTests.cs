using System.Globalization;
using System.Net;
using System.Security.Claims;
using System.Text.Json;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 端到端验证 player-snapshot 策略的自定义限流器在真实中间件管道中的行为。
/// 进程内 Kestrel + 真实 UseAuthentication/UseAuthorization/UseRateLimiter 顺序。
/// </summary>
public sealed class SnapshotRateLimitIntegrationTests
{
    [Fact]
    public async Task SnapshotEndpoint_AdaptiveLimiter_RejectsAfterBucketDrained()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddAuthentication("test")
            .AddScheme<Microsoft.AspNetCore.Authentication.AuthenticationSchemeOptions, TestAuthHandler>("test", null);
        builder.Services.AddAuthorization();
        builder.Services.AddRateLimiter(o =>
        {
            o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            o.OnRejected = async (rejectedContext, token) =>
            {
                rejectedContext.HttpContext.Response.StatusCode = StatusCodes.Status429TooManyRequests;
                if (rejectedContext.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter)
                    && retryAfter > TimeSpan.Zero)
                {
                    var retrySeconds = Math.Max(1, (int)Math.Ceiling(retryAfter.TotalSeconds));
                    rejectedContext.HttpContext.Response.Headers.RetryAfter =
                        retrySeconds.ToString(CultureInfo.InvariantCulture);
                }
                await rejectedContext.HttpContext.Response.WriteAsJsonAsync(
                    new ProblemDetails
                    {
                        Status = StatusCodes.Status429TooManyRequests,
                        Title = "TOO_MANY_REQUESTS",
                        Detail = "请求过于频繁，请稍后再试。"
                    },
                    cancellationToken: token);
            };
            o.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(context =>
                RateLimitPartition.GetTokenBucketLimiter(
                    context.User.FindFirstValue("player_id") ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                    _ => new TokenBucketRateLimiterOptions
                    {
                        TokenLimit = 300, TokensPerPeriod = 150, ReplenishmentPeriod = TimeSpan.FromSeconds(1),
                        QueueLimit = 0, AutoReplenishment = true
                    }));
            o.AddPolicy("player-snapshot", context => RateLimitPartition.Get(
                context.User.FindFirstValue("player_id") ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                _ => (RateLimiter)new AdaptiveTokenBucketRateLimiter(tokenCap: 3)));
        });
        await using var app = builder.Build();
        app.UseAuthentication();
        app.UseAuthorization();
        app.UseRateLimiter();
        var players = app.MapGroup("/api/v1/players").RequireAuthorization();
        players.MapGet("/{playerId:guid}", (Guid playerId) => Results.Ok(new { playerId }))
            .RequireRateLimiting("player-snapshot");
        await app.StartAsync();

        var baseUri = new Uri(app.Urls.Single());
        using var clientA = new HttpClient { BaseAddress = baseUri };
        clientA.DefaultRequestHeaders.Add("Cookie", "pid=player-a");
        var statuses = new List<HttpStatusCode>();
        string? observedRetryAfter = null;
        string? observedTitle = null;
        for (var i = 0; i < 6; i++)
        {
            using var resp = await clientA.GetAsync("/api/v1/players/45aaadb8-7def-422a-853c-2c5b88e29847");
            statuses.Add(resp.StatusCode);
            if (resp.StatusCode == HttpStatusCode.TooManyRequests && observedRetryAfter is null)
            {
                if (resp.Headers.TryGetValues("Retry-After", out var values))
                    observedRetryAfter = values.FirstOrDefault();
                using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
                observedTitle = doc.RootElement.TryGetProperty("title", out var t) ? t.GetString() : null;
            }
        }
        Assert.Equal(3, statuses.Count(s => s == HttpStatusCode.OK));
        Assert.Equal(3, statuses.Count(s => s == HttpStatusCode.TooManyRequests));
        Assert.False(string.IsNullOrWhiteSpace(observedRetryAfter));
        Assert.True(int.TryParse(observedRetryAfter, NumberStyles.None, CultureInfo.InvariantCulture, out var retrySec) && retrySec >= 20);
        Assert.Equal("TOO_MANY_REQUESTS", observedTitle);

        // 跨 player_id 分区隔离：player-a 触发限流与惩罚不影响 player-b 正常放行。
        using var clientB = new HttpClient { BaseAddress = baseUri };
        clientB.DefaultRequestHeaders.Add("Cookie", "pid=player-b");
        using (var respB = await clientB.GetAsync("/api/v1/players/9b171b68-9f0c-4a34-9c4b-1b21f5c2d901"))
        {
            Assert.Equal(HttpStatusCode.OK, respB.StatusCode);
        }

        // 跨越 DefaultPartitionedRateLimiter 10 秒心跳清理窗口（等待 11 秒）：
        // player-a 已处于 3 级惩罚（40s/个），11 秒尚不足回补 1 个令牌，且受罚空桶绝不能被心跳误驱逐重置。
        await Task.Delay(TimeSpan.FromSeconds(11));
        using (var afterHeartbeat = await clientA.GetAsync("/api/v1/players/45aaadb8-7def-422a-853c-2c5b88e29847"))
        {
            Assert.Equal(HttpStatusCode.TooManyRequests, afterHeartbeat.StatusCode);
            Assert.True(afterHeartbeat.Headers.Contains("Retry-After"));
        }
    }

    private sealed class TestAuthHandler : Microsoft.AspNetCore.Authentication.AuthenticationHandler<Microsoft.AspNetCore.Authentication.AuthenticationSchemeOptions>
    {
        public TestAuthHandler(Microsoft.Extensions.Options.IOptionsMonitor<Microsoft.AspNetCore.Authentication.AuthenticationSchemeOptions> o, Microsoft.Extensions.Logging.ILoggerFactory l, System.Text.Encodings.Web.UrlEncoder e) : base(o, l, e) { }
        protected override Task<Microsoft.AspNetCore.Authentication.AuthenticateResult> HandleAuthenticateAsync()
        {
            var pid = Request.Cookies["pid"];
            if (string.IsNullOrEmpty(pid)) return Task.FromResult(Microsoft.AspNetCore.Authentication.AuthenticateResult.NoResult());
            var identity = new ClaimsIdentity([new Claim("player_id", pid), new Claim(ClaimTypes.NameIdentifier, pid)], "test");
            return Task.FromResult(Microsoft.AspNetCore.Authentication.AuthenticateResult.Success(new Microsoft.AspNetCore.Authentication.AuthenticationTicket(new ClaimsPrincipal(identity), "test")));
        }
    }
}
