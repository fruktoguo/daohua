using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Domain.Common;
using Domain.Player;
using Server.Clean;

namespace Server;

// 在转 double 之前按整数词法读取，避免高位小数舍入后绕过数量检查。
internal sealed class WalletQuantityConverter : JsonConverter<double>
{
    public override double Read(ref Utf8JsonReader reader, Type type, JsonSerializerOptions options)
        => reader.TokenType == JsonTokenType.Number && reader.TryGetInt64(out var value) && value is >= 0 and <= 1_000_000_000_000_000
            ? value : throw new JsonException();
    public override void Write(Utf8JsonWriter writer, double value, JsonSerializerOptions options) => writer.WriteNumberValue(value);
}

internal sealed record WalletChange(string AssetId,
    [property: JsonRequired, JsonConverter(typeof(WalletQuantityConverter))] double Before,
    [property: JsonRequired, JsonConverter(typeof(WalletQuantityConverter))] double After);
internal sealed record WalletEdit(Guid RequestId, DateTimeOffset PreviewAt, string Reason, WalletChange[] Changes);

internal static class WalletEditEndpoints
{
    internal static bool Authorized(HttpContext context, string token)
    {
        var supplied = context.Request.Headers["X-Wallet-Token"];
        return context.Connection.RemoteIpAddress is not null && ForwardedHeadersSecurity.IsPhysicalLoopbackRequest(context)
            && !context.Request.Headers.ContainsKey("Origin") && supplied.Count == 1 && supplied[0]?.Length == 64
            && CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(token), Encoding.UTF8.GetBytes(supplied[0]!));
    }

    internal static void Map(WebApplication app, string? token, string opsToken)
    {
        if (string.IsNullOrEmpty(token)) return;
        if (token.Length != 64 || !token.All(char.IsAsciiHexDigit) || token == opsToken)
            throw new InvalidOperationException("钱包写入密钥必须为独立的 64 位十六进制随机串。");

        app.MapPost("/internal/wallet/{playerId:guid}/{action}", async (HttpContext context, Guid playerId,
            string action, EcsPlayerRuntimeAdapter runtime, ILoggerFactory logs) =>
        {
            if (!Authorized(context, token) || action is not ("preview" or "apply")) return Results.NotFound();
            context.Response.Headers.CacheControl = "no-store";
            var log = logs.CreateLogger("Ops.Audit");
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted);
            timeout.CancelAfter(TimeSpan.FromSeconds(15));
            WalletEdit? edit = null;
            try
            {
                if (action == "apply")
                {
                    if (!context.Request.HasJsonContentType() || context.Request.ContentLength is not (> 0 and <= 65536))
                        return Results.BadRequest();
                    edit = await context.Request.ReadFromJsonAsync<WalletEdit>(timeout.Token);
                    if (edit is null) return Results.BadRequest();
                }
                log.LogWarning("在线钱包操作 action={Action} player={Player} request={Request}", action, playerId, edit?.RequestId);
                return Results.Ok(await runtime.EditWalletAsync(playerId, edit, timeout.Token));
            }
            catch (JsonException) { return Results.BadRequest(); }
            catch (InvalidDataException) { return Results.BadRequest(new { code = "INVALID_EDIT" }); }
            catch (Exception ex) when (ex is DomainException or EconomyInsufficientBalanceException or
                EconomyIdempotencyConflictException or PlayerOwnershipLostException)
            {
                log.LogWarning(ex, "在线钱包操作冲突 player={Player} request={Request}", playerId, edit?.RequestId);
                return Results.Conflict(new { code = "WALLET_CONFLICT" });
            }
            catch (Exception ex)
            {
                log.LogError(ex, "在线钱包操作未确认 player={Player} request={Request}", playerId, edit?.RequestId);
                return Results.Json(new { code = "CHECK_LEDGER", edit?.RequestId }, statusCode: 503);
            }
        });
    }
}

public sealed partial class EcsPlayerRuntimeAdapter
{
    // 同版本资产推送须按修正提交顺序发出；通知等待不占用游戏玩家门。
    private readonly RefCountedGateMap<Guid> _walletEditGates = new();

    private EconomyTransactionRequest BuildWalletEdit(Guid playerId, WalletEdit edit)
    {
        var age = DateTimeOffset.UtcNow - edit.PreviewAt;
        if (edit.RequestId == Guid.Empty || age < TimeSpan.Zero || age > TimeSpan.FromMinutes(10)
            || string.IsNullOrWhiteSpace(edit.Reason) || edit.Reason.Length > 120 || edit.Reason.Any(char.IsControl)
            || edit.Changes is not { Length: > 0 and <= 512 }) throw new InvalidDataException();
        var expected = new Dictionary<string, double>(StringComparer.Ordinal);
        var deltas = new List<Server.Clean.AssetDelta>();
        foreach (var row in edit.Changes)
        {
            if (row is null || string.IsNullOrWhiteSpace(row.AssetId) || !gameData.RawItems.TryGetValue(row.AssetId, out var item)
                || item.GetProperty("kind").GetString() is not ("material" or "consumable" or "currency")
                || !double.IsInteger(row.Before) || !double.IsInteger(row.After) || row.Before is < 0 or > 1e15
                || row.After is < 0 or > 1e15 || row.Before == row.After || !expected.TryAdd(row.AssetId, row.Before))
                throw new InvalidDataException();
            deltas.Add(new(playerId, row.AssetId, "", row.After - row.Before));
        }
        var audit = JsonSerializer.SerializeToUtf8Bytes(edit);
        if (audit.Length > 65536) throw new InvalidDataException();
        return new EconomyTransactionRequest(Guid.NewGuid(), $"ops.wallet:{edit.RequestId:N}", "ops.wallet", playerId,
            deltas, ResultPayload: audit) { WalletExpected = expected };
    }

    // 预览与提交分别短暂持门，绝不跨网络请求保留玩家门。客户端通知只在释放门后发送。
    internal async ValueTask<object> EditWalletAsync(Guid playerId, WalletEdit? edit, CancellationToken ct)
    {
        var request = edit is null ? null : BuildWalletEdit(playerId, edit);
        using var editGate = await _walletEditGates.AcquireAsync(playerId, ct);
        var notifications = new List<RuntimeNotification>();
        try
        {
            using var gate = await _playerGates.AcquireAsync(playerId, ct);
            ThrowIfCommitFenced(playerId);
            if (!_loaded.TryGetValue(playerId, out var current) || current.State.Presence != PresenceState.Online)
                throw new DomainException(DomainErrorCode.Conflict, "角色未在线。");
            await FlushOwnedAsync(playerId, true, ct, notifications: notifications);
            if (HasPendingSimulationDeltas(playerId)) throw new DomainException(DomainErrorCode.Conflict, "钱包尚未同步。");
            if (request is null)
                return new
                {
                    playerId, previewAt = DateTimeOffset.UtcNow, balances = await assets.LoadBalancesAsync(playerId, ct),
                    items = gameData.RawItems.ToDictionary(pair => pair.Key, pair => pair.Value.GetProperty("kind").GetString())
                };

            var result = await CommitWithConfirmationAsync(playerId, request, ct);
            if (!result.Applied) throw new InvalidOperationException("钱包事务未提交。");
            _logger.LogWarning("在线钱包已提交 player={Player} transaction={Transaction} replay={Replay}",
                playerId, result.TransactionId, result.AlreadyCommitted);
            try
            {
                using var refresh = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                await ReloadWalletAsync(playerId, refresh.Token);
                var snapshot = ToSnapshot(ecs.ExportSnapshot(playerId)) with
                {
                    TouchedSections = new HashSet<PlayerSectionKind>(), WireAttributesChanged = false
                };
                _loaded[playerId] = snapshot;
                notifications.Add(new(playerId, null, snapshot));
                return new { result.TransactionId, result.AlreadyCommitted, refreshed = true };
            }
            catch (Exception ex)
            {
                _walletReloadRequired[playerId] = 0;
                _logger.LogError(ex, "在线钱包已提交，热刷新待补偿 transaction={Transaction}", result.TransactionId);
                return new { result.TransactionId, result.AlreadyCommitted, refreshed = false };
            }
        }
        finally { if (notifications.Count > 0) await EmitNotificationsAsync(notifications); }
    }
}
