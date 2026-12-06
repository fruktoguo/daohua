using Microsoft.AspNetCore.Routing;
using Server.Clean.MonthlyCard;

namespace Server.Clean.Ops;

/// <summary>Ops 面板月卡直发/续期请求。</summary>
public sealed record OpsGrantMonthlyCardRequest(string? TargetPlayerId, string? TargetDisplayName, int Days = 30);

/// <summary>
/// 运维面板月卡运营端点（/ops/api/monthly-card、/ops/api/actions/monthly-card-grant）。
/// </summary>
public static class OpsMonthlyCardActions
{
    internal static void MapOpsMonthlyCardActions(this IEndpointRouteBuilder group)
    {
        group.MapGet("/api/monthly-card", async (
            HttpContext context,
            string? playerId,
            string? displayName,
            CancellationToken ct) =>
        {
            var runtime = context.RequestServices.GetService<MonthlyCardRuntime>();
            if (runtime is null)
                return Results.NotFound(new { code = "MONTHLY_CARD_UNAVAILABLE", message = "当前进程角色未启用月卡服务。" });
            Guid? parsedId = null;
            if (!string.IsNullOrWhiteSpace(playerId))
            {
                if (!Guid.TryParse(playerId.Trim(), out var gid) || gid == Guid.Empty)
                    return Results.BadRequest(new { code = "MONTHLY_CARD_INVALID_ARGUMENT", message = "玩家 UUID 格式无效。" });
                parsedId = gid;
            }
            try
            {
                var info = await runtime.GetOpsInfoAsync(parsedId, displayName, ct).ConfigureAwait(false);
                return Results.Ok(info);
            }
            catch (MonthlyCardOperationException ex)
            {
                return MapFailure(ex);
            }
        });

        group.MapPost("/api/actions/monthly-card-grant", async (
            HttpContext context,
            OpsGrantMonthlyCardRequest request,
            OpsOptions opts,
            ILoggerFactory loggerFactory,
            CancellationToken ct) =>
        {
            if (OpsPanel.RejectWriteRequest(context, opts) is { } rejected) return rejected;
            var runtime = context.RequestServices.GetService<MonthlyCardRuntime>();
            if (runtime is null)
                return Results.NotFound(new { code = "MONTHLY_CARD_UNAVAILABLE", message = "当前进程角色未启用月卡服务。" });
            Guid? parsedId = null;
            if (!string.IsNullOrWhiteSpace(request.TargetPlayerId))
            {
                if (!Guid.TryParse(request.TargetPlayerId.Trim(), out var gid) || gid == Guid.Empty)
                    return Results.BadRequest(new { code = "MONTHLY_CARD_INVALID_ARGUMENT", message = "玩家 UUID 格式无效。" });
                parsedId = gid;
            }
            try
            {
                var (info, outcome) = await runtime.GrantDaysByOpsAsync(parsedId, request.TargetDisplayName, request.Days, CancellationToken.None).ConfigureAwait(false);
                OpsPanel.Audit(loggerFactory, context, "monthly-card.grant", info.PlayerId);
                return Results.Ok(new
                {
                    action = "monthly-card-grant",
                    days = request.Days,
                    grantedFreeAvatar = outcome.GrantedFreeAvatar,
                    newlyAccruedDays = outcome.NewlyAccruedDays,
                    info
                });
            }
            catch (MonthlyCardOperationException ex)
            {
                return MapFailure(ex);
            }
        });
    }

    private static IResult MapFailure(MonthlyCardOperationException ex)
    {
        var (status, code) = ex.Failure switch
        {
            MonthlyCardOperationFailure.NotFound => (StatusCodes.Status404NotFound, "MONTHLY_CARD_TARGET_NOT_FOUND"),
            MonthlyCardOperationFailure.BotRestricted => (StatusCodes.Status403Forbidden, "MONTHLY_CARD_BOT_RESTRICTED"),
            _ => (StatusCodes.Status400BadRequest, "MONTHLY_CARD_INVALID_ARGUMENT")
        };
        return Results.Json(new { code, message = ex.Message }, statusCode: status);
    }
}
