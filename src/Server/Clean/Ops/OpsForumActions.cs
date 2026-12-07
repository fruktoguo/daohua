using Microsoft.AspNetCore.Routing;
using Protocol;
using Server.Clean.Social;

namespace Server.Clean.Ops;

/// <summary>
/// 运维面板论坛 Bug 内部管理 API（挂载于 `{Ops:Path}/api/forum/bugs*`，受 `X-Ops-Token` 鉴权与 `Ops.Audit` 审计保护）：
/// - GET `/api/forum/bugs`：按状态（open/resolved/all）查询玩家提交的 Bug 列表；
/// - POST `/api/forum/bugs/{postId}/resolve`：将指定 Bug 标记为「已解决」（可选附带修复备注）；
/// - POST `/api/forum/bugs/{postId}/reopen`：将已解决 Bug 重新打开为「未解决」。
/// </summary>
internal static class OpsForumActions
{
    public static void MapOpsForumActions(this RouteGroupBuilder group)
    {
        group.MapGet("/api/forum/bugs", async (
            string? status,
            int? limit,
            int? offset,
            bool? includeComments,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            var result = await runtime.OpsListBugsAsync(
                status,
                limit ?? 100,
                offset ?? 0,
                includeComments ?? true,
                ct).ConfigureAwait(false);
            return Results.Ok(result);
        });

        group.MapPost("/api/forum/bugs/{postId:guid}/resolve", async (
            Guid postId,
            OpsResolveBugRequest? request,
            HttpContext context,
            OpsOptions opts,
            GuideRuntime runtime,
            ILoggerFactory loggerFactory,
            CancellationToken ct) =>
        {
            if (OpsPanel.RejectWriteRequest(context, opts) is { } rejected) return rejected;
            try
            {
                var updated = await runtime.OpsSetBugStatusAsync(postId, resolved: true, request?.ResolutionNote, ct).ConfigureAwait(false);
                OpsPanel.Audit(loggerFactory, context, "forum.bug.resolve", postId);
                return Results.Ok(updated);
            }
            catch (GuideOperationException ex) when (ex.Failure == GuideOperationFailure.NotFound)
            {
                return Results.NotFound(new { code = "BUG_NOT_FOUND", message = ex.Message });
            }
            catch (GuideOperationException ex)
            {
                return Results.BadRequest(new { code = "BUG_INVALID_ARGUMENT", message = ex.Message });
            }
        });

        group.MapPost("/api/forum/bugs/{postId:guid}/reopen", async (
            Guid postId,
            HttpContext context,
            OpsOptions opts,
            GuideRuntime runtime,
            ILoggerFactory loggerFactory,
            CancellationToken ct) =>
        {
            if (OpsPanel.RejectWriteRequest(context, opts) is { } rejected) return rejected;
            try
            {
                var updated = await runtime.OpsSetBugStatusAsync(postId, resolved: false, null, ct).ConfigureAwait(false);
                OpsPanel.Audit(loggerFactory, context, "forum.bug.reopen", postId);
                return Results.Ok(updated);
            }
            catch (GuideOperationException ex) when (ex.Failure == GuideOperationFailure.NotFound)
            {
                return Results.NotFound(new { code = "BUG_NOT_FOUND", message = ex.Message });
            }
        });
    }
}
