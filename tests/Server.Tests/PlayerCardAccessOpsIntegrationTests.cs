using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Server.Clean;
using Server.Clean.Ops;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>角色名片访问例外 Ops 动态配置端点的真实 PostgreSQL 与 HTTP 集成测试。</summary>
[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class PlayerCardAccessOpsIntegrationTests
{
    private const string OpsToken = "test-player-card-access-ops-token";

    /// <summary>未授权拒绝；按道号添加、按序号更新备注、列表展示与移除均立即落库。</summary>
    [Fact]
    public async Task OpsEndpoints_ManageDynamicPlayerCardAccessList()
    {
        var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("角色名片访问 Ops 集成测试"));
        await PostgresTestSchema.EnsureAsync(source);
        var accountId = Guid.NewGuid();
        var playerId = Guid.NewGuid();
        var login = $"pca-{Guid.NewGuid():N}"[..24];
        var displayName = $"巡查AbC{Guid.NewGuid():N}"[..12];
        var now = DateTimeOffset.UtcNow;
        await ExecuteAsync(source, """
            INSERT INTO identity.accounts(account_id, login_normalized, password_hash, password_salt, password_iterations, status, created_at, updated_at)
            VALUES ($1, $2, $4, $5, 100000, 1, $3, $3)
            """, accountId, login, now, new byte[] { 0 }, new byte[] { 0 });
        await ExecuteAsync(source, """
            INSERT INTO identity.players(player_id, account_id, display_name, display_name_normalized, created_at, last_seen_at, status)
            VALUES ($1, $2, $3, $4, $5, $5, 1)
            """, playerId, accountId, displayName, PostgresAccountRepository.NormalizeNameForLookup(displayName), now);

        var playerSeq = await ScalarAsync<long>(source, "SELECT player_seq FROM identity.players WHERE player_id = $1", playerId);
        var numericAccountId = Guid.NewGuid();
        var numericPlayerId = Guid.NewGuid();
        var numericLogin = playerSeq.ToString(CultureInfo.InvariantCulture);
        var numericDisplayName = $"数号{Guid.NewGuid():N}"[..10];
        await ExecuteAsync(source, """
            INSERT INTO identity.accounts(account_id, login_normalized, password_hash, password_salt, password_iterations, status, created_at, updated_at)
            VALUES ($1, $2, $4, $5, 100000, 1, $3, $3)
            """, numericAccountId, numericLogin, now, new byte[] { 0 }, new byte[] { 0 });
        await ExecuteAsync(source, """
            INSERT INTO identity.players(player_id, account_id, display_name, display_name_normalized, created_at, last_seen_at, status)
            VALUES ($1, $2, $3, $4, $5, $5, 1)
            """, numericPlayerId, numericAccountId, numericDisplayName, PostgresAccountRepository.NormalizeNameForLookup(numericDisplayName), now);

        var repository = new PostgresPlayerCardAccessRepository(source);
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddSingleton(repository);
        builder.Services.AddSingleton(new OpsOptions(true, "/ops", 500, OpsToken));
        var app = builder.Build();
        var opsGroup = app.MapGroup("/ops");
        opsGroup.AddEndpointFilter(async (ctx, next) =>
        {
            if (OpsPanel.RejectUnauthorized(ctx.HttpContext, new OpsOptions(true, "/ops", 500, OpsToken)) is { } rejected)
                return rejected;
            return await next(ctx);
        });
        opsGroup.MapOpsPlayerCardAccessActions();
        await app.StartAsync();

        try
        {
            using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
            Assert.Equal(HttpStatusCode.Unauthorized,
                (await client.PostAsJsonAsync("/ops/api/actions/player-card-access-upsert", new { target = displayName })).StatusCode);

            client.DefaultRequestHeaders.Add(OpsPanel.TokenHeader, OpsToken);
            var missing = await client.PostAsJsonAsync("/ops/api/actions/player-card-access-upsert", new { target = "不存在的道号" });
            Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);

            var createdResponse = await client.PostAsJsonAsync("/ops/api/actions/player-card-access-upsert", new
            {
                target = displayName,
                note = "初次配置"
            });
            Assert.Equal(HttpStatusCode.OK, createdResponse.StatusCode);
            using (var createdJson = JsonDocument.Parse(await createdResponse.Content.ReadAsStringAsync()))
            {
                Assert.True(createdJson.RootElement.GetProperty("created").GetBoolean());
                Assert.Equal(accountId.ToString("D"), createdJson.RootElement.GetProperty("item").GetProperty("accountId").GetString());
                Assert.Equal(displayName, createdJson.RootElement.GetProperty("item").GetProperty("displayName").GetString());
            }

            var updatedResponse = await client.PostAsJsonAsync("/ops/api/actions/player-card-access-upsert", new
            {
                target = $"#{playerSeq}",
                note = "更新备注"
            });
            Assert.Equal(HttpStatusCode.OK, updatedResponse.StatusCode);
            using (var updatedJson = JsonDocument.Parse(await updatedResponse.Content.ReadAsStringAsync()))
            {
                Assert.False(updatedJson.RootElement.GetProperty("created").GetBoolean());
                Assert.Equal(accountId.ToString("D"), updatedJson.RootElement.GetProperty("item").GetProperty("accountId").GetString());
                Assert.Equal("更新备注", updatedJson.RootElement.GetProperty("item").GetProperty("note").GetString());
            }

            // 不带 # 的纯数字目标必须按登录名/道号匹配，不得误解析为 player_seq 串号劫持其他账号。
            var numericResolved = await repository.ResolveAccountAsync(numericLogin);
            Assert.NotNull(numericResolved);
            Assert.Equal(numericAccountId, numericResolved!.AccountId);
            var seqResolved = await repository.ResolveAccountAsync($"#{playerSeq}");
            Assert.NotNull(seqResolved);
            Assert.Equal(accountId, seqResolved!.AccountId);

            var listResponse = await client.GetAsync("/ops/api/player-card-access");
            Assert.Equal(HttpStatusCode.OK, listResponse.StatusCode);
            using (var listJson = JsonDocument.Parse(await listResponse.Content.ReadAsStringAsync()))
            {
                var row = Assert.Single(listJson.RootElement.GetProperty("items").EnumerateArray());
                Assert.Equal(accountId.ToString("D"), row.GetProperty("accountId").GetString());
                Assert.Equal(login, row.GetProperty("loginName").GetString());
                Assert.Equal("更新备注", row.GetProperty("note").GetString());
            }
            Assert.True(await repository.HasAccessAsync(accountId));

            var removed = await client.PostAsJsonAsync("/ops/api/actions/player-card-access-remove", new { accountId });
            Assert.Equal(HttpStatusCode.OK, removed.StatusCode);
            Assert.False(await repository.HasAccessAsync(accountId));
            var removedAgain = await client.PostAsJsonAsync("/ops/api/actions/player-card-access-remove", new { accountId });
            Assert.Equal(HttpStatusCode.NotFound, removedAgain.StatusCode);
        }
        finally
        {
            await app.StopAsync();
            await app.DisposeAsync();
        }
    }

    private static async Task ExecuteAsync(NpgsqlDataSource source, string sql, params object[] parameters)
    {
        await using var connection = await source.OpenConnectionAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters)
            command.Parameters.Add(new NpgsqlParameter { Value = parameter });
        await command.ExecuteNonQueryAsync();
    }

    private static async Task<T> ScalarAsync<T>(NpgsqlDataSource source, string sql, params object[] parameters)
    {
        await using var connection = await source.OpenConnectionAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters)
            command.Parameters.Add(new NpgsqlParameter { Value = parameter });
        return (T)(await command.ExecuteScalarAsync())!;
    }
}
