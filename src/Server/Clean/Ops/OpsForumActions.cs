using Microsoft.AspNetCore.Routing;
using Protocol;
using Server.Clean.Social;

namespace Server.Clean.Ops;

/// <summary>
/// 运维面板论坛反馈内部管理 API（挂载于 `{Ops:Path}/api/forum/bugs*`，受 `X-Ops-Token` 鉴权与 `Ops.Audit` 审计保护）：
/// - GET `/api/forum/bugs`：按状态（open/adopted/resolved/fixed/all）查询玩家提交的反馈列表；
/// - POST `/api/forum/bugs/{postId}/status`：将指定反馈更新为 open/adopted/resolved/fixed（可选附带处理备注）；
/// - POST `/api/forum/bugs/{postId}/adopt`：将优化反馈标记为「已采纳」（adopted）；
/// - POST `/api/forum/bugs/{postId}/resolve`：将机制疑问标记为「已解决」（resolved，或通过 request.Status 指定目标状态）；
/// - POST `/api/forum/bugs/{postId}/fix`：将缺陷反馈标记为「已修复」（fixed）；
/// - POST `/api/forum/bugs/{postId}/reopen`：将已处理反馈重新打开为「待解决」（open）。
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
            try
            {
                var result = await runtime.OpsListBugsAsync(
                    status,
                    limit ?? 100,
                    offset ?? 0,
                    includeComments ?? true,
                    ct).ConfigureAwait(false);
                return Results.Ok(result);
            }
            catch (GuideOperationException ex)
            {
                return Results.BadRequest(new { code = "BUG_INVALID_ARGUMENT", message = ex.Message });
            }
        });

        group.MapPost("/api/forum/bugs/{postId:guid}/status", async (
            Guid postId,
            OpsSetBugStatusRequest? request,
            HttpContext context,
            OpsOptions opts,
            GuideRuntime runtime,
            ILoggerFactory loggerFactory,
            CancellationToken ct) =>
        {
            if (OpsPanel.RejectWriteRequest(context, opts) is { } rejected) return rejected;
            return await ExecuteSetStatusAsync(
                postId,
                request?.Status ?? string.Empty,
                request?.ResolutionNote,
                auditAction: null,
                context,
                runtime,
                loggerFactory,
                ct).ConfigureAwait(false);
        });

        group.MapPost("/api/forum/bugs/{postId:guid}/adopt", async (
            Guid postId,
            OpsResolveBugRequest? request,
            HttpContext context,
            OpsOptions opts,
            GuideRuntime runtime,
            ILoggerFactory loggerFactory,
            CancellationToken ct) =>
        {
            if (OpsPanel.RejectWriteRequest(context, opts) is { } rejected) return rejected;
            return await ExecuteSetStatusAsync(
                postId,
                ForumPostStatuses.Adopted,
                request?.ResolutionNote,
                auditAction: "forum.bug.adopt",
                context,
                runtime,
                loggerFactory,
                ct).ConfigureAwait(false);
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
            var targetStatus = string.IsNullOrWhiteSpace(request?.Status)
                ? ForumPostStatuses.Resolved
                : request.Status!;
            return await ExecuteSetStatusAsync(
                postId,
                targetStatus,
                request?.ResolutionNote,
                auditAction: targetStatus == ForumPostStatuses.Resolved ? "forum.bug.resolve" : null,
                context,
                runtime,
                loggerFactory,
                ct).ConfigureAwait(false);
        });

        group.MapPost("/api/forum/bugs/{postId:guid}/fix", async (
            Guid postId,
            OpsResolveBugRequest? request,
            HttpContext context,
            OpsOptions opts,
            GuideRuntime runtime,
            ILoggerFactory loggerFactory,
            CancellationToken ct) =>
        {
            if (OpsPanel.RejectWriteRequest(context, opts) is { } rejected) return rejected;
            return await ExecuteSetStatusAsync(
                postId,
                ForumPostStatuses.Fixed,
                request?.ResolutionNote,
                auditAction: "forum.bug.fix",
                context,
                runtime,
                loggerFactory,
                ct).ConfigureAwait(false);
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
            return await ExecuteSetStatusAsync(
                postId,
                ForumPostStatuses.Open,
                resolutionNote: null,
                auditAction: "forum.bug.reopen",
                context,
                runtime,
                loggerFactory,
                ct).ConfigureAwait(false);
        });
    }

    private static async Task<IResult> ExecuteSetStatusAsync(
        Guid postId,
        string targetStatus,
        string? resolutionNote,
        string? auditAction,
        HttpContext context,
        GuideRuntime runtime,
        ILoggerFactory loggerFactory,
        CancellationToken ct)
    {
        try
        {
            var updated = await runtime.OpsSetBugStatusAsync(postId, targetStatus, resolutionNote, ct).ConfigureAwait(false);
            OpsPanel.Audit(loggerFactory, context, auditAction ?? $"forum.bug.status.{updated.Status}", postId);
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
    }
}
