using Microsoft.AspNetCore.Routing;
using Server.Clean.Social;

namespace Server.Clean.Ops;

/// <summary>角色名片访问例外新增/更新请求。</summary>
public sealed record OpsPlayerCardAccessUpsertRequest(string Target, string? Note);

/// <summary>角色名片访问例外移除请求。</summary>
public sealed record OpsPlayerCardAccessRemoveRequest(string AccountId);

/// <summary>
/// 运维面板角色名片访问例外端点。
/// 名单完全来自数据库动态配置，写操作沿用 Ops 二次确认与审计边界。
/// </summary>
public static class OpsPlayerCardAccessActions
{
    internal static void MapOpsPlayerCardAccessActions(this IEndpointRouteBuilder group)
    {
        group.MapGet("/api/player-card-access", async (HttpContext context, CancellationToken ct) =>
        {
            var repository = context.RequestServices.GetService<PostgresPlayerCardAccessRepository>();
            if (repository is null)
                return Results.NotFound(new { code = "PLAYER_CARD_ACCESS_UNAVAILABLE", message = "当前进程角色未启用社交持久化服务。" });
            var items = await repository.ListAsync(ct).ConfigureAwait(false);
            return Results.Ok(new { items });
        });

        group.MapPost("/api/actions/player-card-access-upsert", async (
            HttpContext context,
            OpsPlayerCardAccessUpsertRequest request,
            OpsOptions opts,
            ILoggerFactory loggerFactory,
            CancellationToken ct) =>
        {
            if (OpsPanel.RejectWriteRequest(context, opts) is { } rejected) return rejected;
            var repository = context.RequestServices.GetService<PostgresPlayerCardAccessRepository>();
            if (repository is null)
                return Results.NotFound(new { code = "PLAYER_CARD_ACCESS_UNAVAILABLE", message = "当前进程角色未启用社交持久化服务。" });
            var sanitizedTarget = Domain.Common.Utf8TextSanitizer.SanitizeSingleLine(request.Target);
            if (sanitizedTarget.Length == 0)
                return Results.BadRequest(new { code = "INVALID_TARGET", message = "请输入账号/玩家 UUID、角色序号、登录名或道号。" });
            try
            {
                var sanitizedNote = Domain.Common.Utf8TextSanitizer.SanitizeSingleLine(request.Note);
                var result = await repository.UpsertAsync(sanitizedTarget, sanitizedNote, CancellationToken.None).ConfigureAwait(false);
                if (result is null)
                    return Results.NotFound(new { code = "ACCOUNT_NOT_FOUND", message = "未找到有效账号；支持账号/玩家 UUID、角色序号、登录名或道号。" });
                OpsPanel.Audit(loggerFactory, context, "player-card-access.upsert", result.Row.AccountId);
                return Results.Ok(new
                {
                    action = "player-card-access-upsert",
                    created = result.Created,
                    item = result.Row
                });
            }
            catch (InvalidOperationException ex)
            {
                return Results.BadRequest(new { code = "INVALID_PLAYER_CARD_ACCESS", message = ex.Message });
            }
        });

        group.MapPost("/api/actions/player-card-access-remove", async (
            HttpContext context,
            OpsPlayerCardAccessRemoveRequest request,
            OpsOptions opts,
            ILoggerFactory loggerFactory,
            CancellationToken ct) =>
        {
            if (OpsPanel.RejectWriteRequest(context, opts) is { } rejected) return rejected;
            var repository = context.RequestServices.GetService<PostgresPlayerCardAccessRepository>();
            if (repository is null)
                return Results.NotFound(new { code = "PLAYER_CARD_ACCESS_UNAVAILABLE", message = "当前进程角色未启用社交持久化服务。" });
            if (!Guid.TryParse(request.AccountId, out var accountId) || accountId == Guid.Empty)
                return Results.BadRequest(new { code = "INVALID_ACCOUNT_ID", message = "账号 ID 非法。" });
            var removed = await repository.RemoveAsync(accountId, CancellationToken.None).ConfigureAwait(false);
            if (!removed)
                return Results.NotFound(new { code = "ACCESS_NOT_FOUND", message = "该账号不在角色名片访问配置中。" });
            OpsPanel.Audit(loggerFactory, context, "player-card-access.remove", accountId);
            return Results.Ok(new { action = "player-card-access-remove", accountId, removed = true });
        });
    }
}
