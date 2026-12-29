using System.Security.Claims;
using Microsoft.AspNetCore.Routing;
using Protocol;

namespace Server.Clean.Social;

/// <summary>
/// 道友论坛（攻略/提问/Bug/交易）与角色名片配装付费查阅 REST API 路由映射：
/// - 玩家端接口统一挂载于 /api/v1/guides/*（已鉴权 Cookie 会话），兼容既有攻略路径并扩展四板块评论/采纳/功德打赏/交易开关/红点摘要；
/// - 公开只读未解决 Bug 接口挂载于 GET /api/v1/forum/bugs/open（免登录 + 独立 IP 限流 + 脱敏投影）。
/// </summary>
public static class GuideEndpoints
{
    public static void Map(IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var group = endpoints.MapGroup("/api/v1/guides")
            .RequireAuthorization()
            .RequireRateLimiting("command");

        group.MapGet("/summary", async (
            HttpContext context,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                context.Response.Headers.CacheControl = "private, no-store";
                return Results.Ok(await runtime.GetForumSummaryAsync(playerId, null, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapGet("/", async (
            HttpContext context,
            string? board,
            string? sort,
            string? status,
            string? tradeSide,
            bool? mine,
            int? limit,
            int? offset,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                var result = await runtime.ListAsync(
                    playerId,
                    sort,
                    mine == true,
                    limit ?? 50,
                    offset ?? 0,
                    ct,
                    board,
                    status,
                    tradeSide).ConfigureAwait(false);
                // 客户端只保留首屏，翻页结果直接追加，不为它重复编码和计算验证器。
                if (offset is not > 0) return CatalogHttpCache.WritePrivatePollingJson(context, result);
                context.Response.Headers.CacheControl = "private, no-store";
                return Results.Ok(result);
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapGet("/{postId:guid}", async (
            HttpContext context,
            Guid postId,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                // 阅读、权限和红点均由本次请求重新裁决，只省略完全相同的响应正文。
                var detail = await runtime.GetDetailAsync(playerId, postId, ct).ConfigureAwait(false);
                return CatalogHttpCache.WritePrivatePollingJson(context, detail);
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapPost("/", async (
            CreateGuidePostRequest request,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                return Results.Ok(await runtime.CreateAsync(playerId, request, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapPut("/{postId:guid}", async (
            Guid postId,
            UpdateGuidePostRequest request,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                return Results.Ok(await runtime.UpdateAsync(playerId, postId, request, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapDelete("/{postId:guid}", async (
            Guid postId,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                await runtime.DeleteAsync(playerId, postId, ct).ConfigureAwait(false);
                return Results.Ok(new { deleted = true, postId = postId.ToString("D") });
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapPost("/{postId:guid}/like", async (
            Guid postId,
            SetGuideLikeRequest request,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                return Results.Ok(await runtime.SetLikeAsync(playerId, postId, request.Liked, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapPost("/{postId:guid}/unlock", async (
            Guid postId,
            UnlockGuidePostRequest request,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                return Results.Ok(await runtime.UnlockAsync(playerId, postId, request, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapPost("/{postId:guid}/tip", async (
            Guid postId,
            TipGuidePostRequest request,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                return Results.Ok(await runtime.TipAsync(playerId, postId, request, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapPost("/{postId:guid}/comments", async (
            Guid postId,
            CreateForumCommentRequest request,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                return Results.Ok(await runtime.CreateCommentAsync(playerId, postId, request, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapDelete("/{postId:guid}/comments/{commentId:guid}", async (
            Guid postId,
            Guid commentId,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                await runtime.DeleteCommentAsync(playerId, postId, commentId, ct).ConfigureAwait(false);
                return Results.Ok(new { deleted = true, postId = postId.ToString("D"), commentId = commentId.ToString("D") });
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapPost("/{postId:guid}/accept", async (
            Guid postId,
            AcceptQuestionCommentRequest request,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                return Results.Ok(await runtime.AcceptQuestionCommentAsync(playerId, postId, request, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapPost("/{postId:guid}/comments/{commentId:guid}/tip-merit", async (
            Guid postId,
            Guid commentId,
            TipForumCommentMeritRequest request,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                return Results.Ok(await runtime.TipCommentMeritAsync(playerId, postId, commentId, request, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapPost("/{postId:guid}/close", async (
            Guid postId,
            SetTradePostStatusRequest request,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var playerId)) return Results.Unauthorized();
            try
            {
                return Results.Ok(await runtime.SetTradePostStatusAsync(playerId, postId, request.Closed, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        // 公开只读未解决 Bug API（免登录可直连，受独立 IP 限流保护，只输出脱敏展示字段）。
        endpoints.MapGet("/api/v1/forum/bugs/open", async (
            int? limit,
            int? offset,
            bool? includeComments,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            try
            {
                var result = await runtime.ListPublicOpenBugsAsync(
                    limit ?? 100,
                    offset ?? 0,
                    includeComments ?? true,
                    ct).ConfigureAwait(false);
                return Results.Ok(result);
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        }).AllowAnonymous().RequireRateLimiting("public-forum");

        endpoints.MapPost("/api/v1/players/{targetPlayerId:guid}/unlock-loadout", async (
            Guid targetPlayerId,
            UnlockPlayerLoadoutRequest request,
            ClaimsPrincipal user,
            GuideRuntime runtime,
            CancellationToken ct) =>
        {
            if (!TryGetPlayerId(user, out var viewerId)) return Results.Unauthorized();
            try
            {
                return Results.Ok(await runtime.UnlockPlayerLoadoutAsync(viewerId, targetPlayerId, request, ct).ConfigureAwait(false));
            }
            catch (GuideOperationException ex)
            {
                return MapFailure(ex);
            }
        }).RequireAuthorization().RequireRateLimiting("command");
    }

    private static bool TryGetPlayerId(ClaimsPrincipal user, out Guid playerId)
        => Guid.TryParse(user.FindFirstValue("player_id"), out playerId) && playerId != Guid.Empty;

    private static IResult MapFailure(GuideOperationException ex)
    {
        var (status, code) = ex.Failure switch
        {
            GuideOperationFailure.NotFound => (StatusCodes.Status404NotFound, "GUIDE_NOT_FOUND"),
            GuideOperationFailure.Forbidden => (StatusCodes.Status403Forbidden, "GUIDE_FORBIDDEN"),
            GuideOperationFailure.BotRestricted => (StatusCodes.Status403Forbidden, "GUIDE_BOT_RESTRICTED"),
            GuideOperationFailure.NotRanked => (StatusCodes.Status403Forbidden, "GUIDE_NOT_RANKED"),
            GuideOperationFailure.DailyQuotaExceeded => (StatusCodes.Status429TooManyRequests, "GUIDE_DAILY_QUOTA_EXCEEDED"),
            GuideOperationFailure.WeeklyQuotaExceeded => (StatusCodes.Status429TooManyRequests, "FORUM_WEEKLY_QUOTA_EXCEEDED"),
            GuideOperationFailure.InsufficientSpiritStones => (StatusCodes.Status409Conflict, "INSUFFICIENT_SPIRIT_STONES"),
            GuideOperationFailure.InsufficientMerit => (StatusCodes.Status409Conflict, "INSUFFICIENT_TRADABLE_MERIT"),
            GuideOperationFailure.PriceChanged => (StatusCodes.Status409Conflict, "PRICE_CHANGED"),
            GuideOperationFailure.PostLocked => (StatusCodes.Status409Conflict, "FORUM_POST_LOCKED"),
            GuideOperationFailure.Conflict => (StatusCodes.Status409Conflict, "IDEMPOTENCY_CONFLICT"),
            _ => (StatusCodes.Status400BadRequest, "GUIDE_INVALID_ARGUMENT")
        };
        return Results.Json(new { code, message = ex.Message }, statusCode: status);
    }
}
