using System.Security.Claims;
using Domain.Common;
using Protocol;

namespace Server;

internal static class ArenaEndpoints
{
    private static Guid Caller(ClaimsPrincipal user) => Guid.Parse(user.FindFirstValue("player_id")!);

    internal static void Map(WebApplication app)
    {
        var group = app.MapGroup("/api/v1/arena").RequireAuthorization().RequireRateLimiting("command");
        group.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            http.Response.Headers.CacheControl = "private, no-store";
            if (!Guid.TryParse(http.User.FindFirstValue("player_id"), out _)) return Results.Forbid();
            try { return await next(context); }
            catch (Exception ex) when (ex is ArenaError or DomainException) { return Results.BadRequest(new { message = ex.Message }); }
        });
        group.MapGet("", (ClaimsPrincipal user, ArenaRuntime arena, CancellationToken ct) => arena.HomeAsync(Caller(user), ct));
        group.MapGet("/titles", (ArenaRuntime arena) => arena.Titles());
        group.MapGet("/preview", async (string presetId, bool realm, ClaimsPrincipal user, ArenaRuntime arena, CancellationToken ct) =>
            (await arena.PreviewAsync(Caller(user), realm, presetId, ct)).Fighter);
        group.MapGet("/profile", (bool? realm, string? presetId, string? cup, string? match, ClaimsPrincipal user, ArenaRuntime arena, CancellationToken ct) =>
            arena.ProfileAsync(Caller(user), realm, presetId, cup, match, ct));
        group.MapPost("/entry", async (ArenaRegistrationDto entry, ClaimsPrincipal user, ArenaRuntime arena, CancellationToken ct) =>
        {
            await arena.RegisterAsync(Caller(user), entry, ct);
            return await arena.HomeAsync(Caller(user), ct);
        });
        group.MapPost("/backup", async (ArenaBackupDto entry, ClaimsPrincipal user, ArenaRuntime arena, CancellationToken ct) =>
        {
            await arena.SaveBackupAsync(Caller(user), entry, ct);
            return await arena.HomeAsync(Caller(user), ct);
        });
        group.MapGet("/watch", (string cup, string match, int? seen, ArenaRuntime arena, CancellationToken ct) => arena.WatchAsync(cup, match, ct, seen ?? 0));
        group.MapGet("/access", async (Guid targetId, ClaimsPrincipal user, ArenaBattles battles, ArenaRuntime arena, CancellationToken ct) => new
        {
            allowed = targetId != Caller(user) && await battles.AllowedAsync(targetId, ct),
            titles = arena.Titles().GetValueOrDefault(targetId.ToString("D"), [])
        });
        group.MapPost("/simulate", (ArenaSimulationDto request, ClaimsPrincipal user, ArenaBattles battles, CancellationToken ct) =>
            battles.SimulateAsync(Caller(user), request, ct)).RequireRateLimiting("arena-simulation");
    }
}
