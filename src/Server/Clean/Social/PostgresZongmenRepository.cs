using System.Collections.Concurrent;
using System.Data;
using System.Diagnostics;
using System.Text.Json;
using Domain.Player;
using Domain.World;
using Domain.GameData;
using Protocol;

namespace Server.Clean.Social;

/// <summary>宗门权威行；已解散行保留挂靠点供离线成员安全退出旧驻地。</summary>
public sealed record ZongmenRecord(Guid Id, string Name, string Prefix, Guid LeaderId, string AnchorNodeId,
    bool Disbanded, int HallLevel, double MemberCount)
{
    /// <summary>该宗门对应的动态驻地节点 ID（<c>node.zongmen.{id}</c>）。</summary>
    public string NodeId => ZongmenRules.ResidenceNodeId(Id);
    /// <summary>按当前宗门大殿等级折算的最大成员人数上限。</summary>
    public double Capacity => ZongmenRules.MemberCapacity(HallLevel);
}

/// <summary>资格撤销的确定时刻，用于在离线补算前截断旧驻地活动。</summary>
public sealed record ZongmenDeparture(DateTimeOffset At, string AnchorNodeId);

/// <summary>驻地准入在同一条查询中读取，避免推进时重复加载名册与大殿资料。</summary>
public sealed record ZongmenResidenceAccess(string AnchorNodeId, bool Disbanded, bool IsMember, ZongmenDeparture? Departure);

/// <summary>宗门持久化与命令事务；组织变更、令牌扣除和幂等回执同生同灭。</summary>
public sealed class PostgresZongmenRepository(NpgsqlDataSource dataSource, GameDataCatalog catalog)
{
    private static readonly long ResidenceAccessTtlTicks = (long)(5.0 * Stopwatch.Frequency);
    private readonly ConcurrentDictionary<(Guid PlayerId, Guid ZongmenId), CachedResidenceAccess> _residenceAccessCache = new();

    private readonly record struct CachedResidenceAccess(
        ZongmenResidenceAccess Access,
        DateTimeOffset QueriedAfter,
        long ExpiresAtTimestamp);

    /// <summary>主动失效指定宗门或成员的驻地准入短缓存；无参调用时清空全表。</summary>
    public void InvalidateResidenceAccess(Guid? zongmenId = null, params ReadOnlySpan<Guid> playerIds)
    {
        if (zongmenId is null && playerIds.Length == 0)
        {
            _residenceAccessCache.Clear();
            return;
        }
        foreach (var key in _residenceAccessCache.Keys)
        {
            if (zongmenId.HasValue && key.ZongmenId == zongmenId.Value)
            {
                _residenceAccessCache.TryRemove(key, out _);
                continue;
            }
            for (var i = 0; i < playerIds.Length; i++)
            {
                if (key.PlayerId == playerIds[i])
                {
                    _residenceAccessCache.TryRemove(key, out _);
                    break;
                }
            }
        }
    }

    /// <summary>按宗门 ID 查询宗门权威行（含已解散宗门）；不存在返回 null。</summary>
    public async ValueTask<ZongmenRecord?> FindAsync(Guid id, CancellationToken ct = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        return await ReadAsync(connection, null, id, false, ct);
    }

    /// <summary>查询玩家当前所属宗门权威行；未加入宗门返回 null。</summary>
    public async ValueTask<ZongmenRecord?> FindForPlayerAsync(Guid playerId, CancellationToken ct = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        var id = await ScalarAsync(connection, null, "SELECT zongmen_id FROM social.zongmen_members WHERE player_id=$1", ct, playerId);
        return id is Guid value ? await ReadAsync(connection, null, value, false, ct) : null;
    }

    /// <summary>查询玩家对指定宗门驻地的准入资格与 <paramref name="after"/> 之后的离宗截断记录（内置 5s 短缓存）。</summary>
    public async ValueTask<ZongmenResidenceAccess> ResidenceAccessAsync(Guid playerId, Guid id, DateTimeOffset after, CancellationToken ct)
    {
        var cacheKey = (playerId, id);
        var nowTs = Stopwatch.GetTimestamp();
        if (_residenceAccessCache.TryGetValue(cacheKey, out var cached))
        {
            if (nowTs < cached.ExpiresAtTimestamp && after >= cached.QueriedAfter)
                return cached.Access;
            _residenceAccessCache.TryRemove(cacheKey, out _);
        }

        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = Command(connection, null, """
            SELECT z.anchor_node_id,z.disbanded_at IS NOT NULL,
                EXISTS(SELECT 1 FROM social.zongmen_members m WHERE m.player_id=$1 AND m.zongmen_id=$2),
                d.left_at,d.anchor_node_id
            FROM social.zongmen z LEFT JOIN LATERAL (
                SELECT left_at,anchor_node_id FROM social.zongmen_departures
                WHERE player_id=$1 AND zongmen_id=$2 AND left_at >= $3 ORDER BY left_at LIMIT 1
            ) d ON true WHERE z.zongmen_id=$2
            """, playerId, id, after);
        await using var reader = await command.ExecuteReaderAsync(ct);
        if (!await reader.ReadAsync(ct)) throw new InvalidOperationException("驻地缺少宗门权威行。");
        var departure = reader.IsDBNull(3) ? null : new ZongmenDeparture(reader.GetFieldValue<DateTimeOffset>(3), reader.GetString(4));
        var access = new ZongmenResidenceAccess(reader.GetString(0), reader.GetBoolean(1), reader.GetBoolean(2), departure);
        if (access is { IsMember: true, Disbanded: false, Departure: null })
        {
            if (_residenceAccessCache.Count > 8192)
            {
                foreach (var (k, v) in _residenceAccessCache)
                    if (nowTs >= v.ExpiresAtTimestamp)
                        _residenceAccessCache.TryRemove(k, out _);
            }
            _residenceAccessCache[cacheKey] = new CachedResidenceAccess(access, after, nowTs + ResidenceAccessTtlTicks);
        }
        else
        {
            _residenceAccessCache.TryRemove(cacheKey, out _);
        }
        return access;
    }

    /// <summary>全局轮询按角色主键合并两处驻地，不读取大殿建材、成员名册或可加入宗门名录。</summary>
    public async ValueTask<PlayerResidencesDto> ResidencesAsync(Guid playerId, DateTimeOffset now, CancellationToken ct,
        bool includeInvitations = false)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = Command(connection, null, """
            SELECT z.zongmen_id,z.name,z.prefix,z.anchor_node_id,
                   d.name,d.anchor_node_id,d.created_at,d.last_relocated_at,
                   i.zongmen_id,i.name,p.display_name
            FROM identity.players p
            LEFT JOIN social.zongmen_members m ON m.player_id=p.player_id
            LEFT JOIN social.zongmen z ON z.zongmen_id=m.zongmen_id AND z.disbanded_at IS NULL
            LEFT JOIN game.dongfu d ON d.player_id=p.player_id
            LEFT JOIN (
                SELECT r.zongmen_id,s.name,r.created_at FROM social.zongmen_requests r
                JOIN social.zongmen s USING(zongmen_id)
                WHERE $2 AND r.player_id=$1 AND r.kind='invitation' AND s.disbanded_at IS NULL
                ORDER BY r.created_at LIMIT 100
            ) i ON true
            WHERE p.player_id=$1 ORDER BY i.created_at
            """, playerId, includeInvitations);
        await using var reader = await command.ExecuteReaderAsync(ct);
        if (!await reader.ReadAsync(ct)) throw new InvalidOperationException("驻地查询缺少当前角色。");
        ZongmenResidenceDto? own = reader.IsDBNull(0) ? null : new(reader.GetGuid(0).ToString("D"),
            reader.GetString(1), reader.GetString(2), reader.GetString(3), ZongmenRules.ResidenceNodeId(reader.GetGuid(0)));
        DongfuRecord? dongfu = reader.IsDBNull(4) ? null : new(playerId, reader.GetString(4), reader.GetString(5),
            reader.GetFieldValue<DateTimeOffset>(6), reader.IsDBNull(7) ? null : reader.GetFieldValue<DateTimeOffset>(7));
        List<ZongmenRequestDto>? invitations = null;
        if (!reader.IsDBNull(8))
        {
            var id = playerId.ToString("D");
            do
            {
                (invitations ??= []).Add(new(reader.GetGuid(8).ToString("D"), reader.GetString(9), id, reader.GetString(10), "invitation"));
            } while (await reader.ReadAsync(ct));
        }
        return new(own, PostgresDongfuRepository.ToDto(dongfu, now), invitations ?? []);
    }

    /// <summary>自身驻地与组织名录分开投影，他宗门的私有节点和成员不进入名录。</summary>
    public async ValueTask<ZongmenStateDto> StateAsync(
        Guid playerId,
        OnlinePresenceRegistry presence,
        string search,
        CancellationToken ct,
        DateTimeOffset? now = null)
    {
        var currentTime = now ?? DateTimeOffset.UtcNow;
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var readTransaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
        var ownId = await ScalarAsync(connection, readTransaction, "SELECT zongmen_id FROM social.zongmen_members WHERE player_id=$1", ct, playerId);
        if (ownId is Guid id && await ReadAsync(connection, readTransaction, id, false, ct, currentTime) is { } record)
        {
            var members = new List<ZongmenMemberDto>();
            await using (var command = Command(connection, readTransaction, """
                SELECT m.player_id,p.display_name,m.role,j.offline_since,j.monthly_card_expires_at,m.can_manage_lingtian
                FROM social.zongmen_members m
                JOIN identity.players p ON p.player_id=m.player_id
                LEFT JOIN game.player_projection j ON j.player_id=m.player_id
                WHERE m.zongmen_id=$1 ORDER BY m.role,m.joined_at,m.player_id
                """, id))
            await using (var reader = await command.ExecuteReaderAsync(ct))
                while (await reader.ReadAsync(ct))
                {
                    var memberId = reader.GetGuid(0);
                    var isOnline = presence.IsOnline(memberId);
                    var memberRole = reader.GetInt32(2);
                    var offlineSince = reader.IsDBNull(3) ? (DateTimeOffset?)null : reader.GetFieldValue<DateTimeOffset>(3);
                    var cardExpiresAt = reader.IsDBNull(4) ? (DateTimeOffset?)null : reader.GetFieldValue<DateTimeOffset>(4);
                    var canManageLingtian = memberRole == 0 || reader.GetBoolean(5);
                    var (presenceStatus, offlineDurationSeconds) = ResolveMemberPresence(isOnline, offlineSince, currentTime, cardExpiresAt);
                    members.Add(new(
                        memberId.ToString("D"),
                        reader.GetString(1),
                        memberRole,
                        isOnline,
                        presenceStatus,
                        offlineDurationSeconds,
                        canManageLingtian));
                }
            var selfId = playerId.ToString("D");
            var selfMember = members.FirstOrDefault(member => member.PlayerId == selfId)
                ?? throw new InvalidOperationException("宗门成员名册缺少自身行。");
            var role = selfMember.Role;
            var requests = ZongmenRules.CanManage(role)
                ? await RequestsAsync(connection, readTransaction, "r.zongmen_id=$1", id, ct) : [];
            var own = new ZongmenDto(id.ToString("D"), record.Name, record.Prefix, record.LeaderId.ToString("D"), role,
                record.AnchorNodeId, record.NodeId, record.HallLevel, record.Capacity, members, requests,
                selfMember.CanManageLingtian);
            // 在籍角色只能查看本宗门，名录与本人的入宗表单仅在散修界面展示。
            await readTransaction.CommitAsync(ct);
            return new(own, [], [], []);
        }
        var directory = new List<ZongmenSummaryDto>();
        var safeSearch = Utf8TextSanitizer.TruncateSafe(Utf8TextSanitizer.SanitizeSingleLine(search), 64);
        await using (var command = Command(connection, readTransaction, """
            SELECT z.zongmen_id,z.name,z.prefix,
                (SELECT count(*) FROM social.zongmen_members m WHERE m.zongmen_id=z.zongmen_id),
                b.level,b.target_level,b.started_at_unix_seconds,b.contributed_materials,
                z.anchor_node_id
            FROM social.zongmen z JOIN game.node_buildings b
                ON b.node_id='node.zongmen.' || replace(z.zongmen_id::text,'-','') AND b.building_id=$2
            WHERE z.disbanded_at IS NULL AND strpos(lower(z.name),lower($1)) > 0 ORDER BY z.name LIMIT 50
            """, safeSearch, ZongmenRules.HallBuildingId))
        await using (var reader = await command.ExecuteReaderAsync(ct))
            while (await reader.ReadAsync(ct))
            {
                var building = new NodeBuildingState(ZongmenRules.HallBuildingId, reader.GetInt32(4), reader.GetInt32(5), reader.GetDouble(6),
                    JsonSerializer.Deserialize<Dictionary<string, double>>(reader.GetString(7))!);
                var level = NodeBuildingRules.EffectiveLevel(building, catalog.Buildings[ZongmenRules.HallBuildingId],
                    currentTime.ToUnixTimeMilliseconds() / 1000d, ZongmenRules.ResidenceNodeId(reader.GetGuid(0)));
                directory.Add(new(reader.GetGuid(0).ToString("D"), reader.GetString(1), reader.GetString(2), reader.GetInt64(3), ZongmenRules.MemberCapacity(level), reader.GetString(8)));
            }
        var invitations = await RequestsAsync(connection, readTransaction, "r.player_id=$1 AND r.kind='invitation'", playerId, ct);
        var applications = await RequestsAsync(connection, readTransaction, "r.player_id=$1 AND r.kind='application'", playerId, ct);
        await readTransaction.CommitAsync(ct);
        return new(null, directory, invitations, applications);
    }

    /// <summary>宗门成员三态存在感：实时在线优先；非在线只按 offline_since 与统一挂机上限裁定，锚点缺失保守判离线。</summary>
    internal static (string PresenceStatus, long? OfflineDurationSeconds) ResolveMemberPresence(
        bool online,
        DateTimeOffset? offlineSince,
        DateTimeOffset now,
        DateTimeOffset? monthlyCardExpiresAt = null)
    {
        var resolution = PlayerPresenceResolver.Resolve(online, offlineSince, now, monthlyCardExpiresAt);
        return (resolution.Status, resolution.OfflineDurationSeconds);
    }

    /// <summary>查询玩家在指定宗门是否拥有独立的灵田开垦/铲除管理权限（宗主恒为 true，其余按 can_manage_lingtian 列裁决）。</summary>
    public async ValueTask<bool> CanManageLingtianAsync(Guid playerId, Guid zongmenId, CancellationToken ct = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = Command(connection, null, """
            SELECT (m.role = 0 OR m.can_manage_lingtian)
            FROM social.zongmen_members m
            JOIN social.zongmen z ON z.zongmen_id = m.zongmen_id
            WHERE m.player_id = $1 AND m.zongmen_id = $2 AND z.disbanded_at IS NULL
            """, playerId, zongmenId);
        return await command.ExecuteScalarAsync(ct) is true;
    }

    /// <summary>查询指定宗门当前全部在籍成员的玩家 ID 列表。</summary>
    public async ValueTask<IReadOnlyList<Guid>> MemberIdsAsync(Guid id, CancellationToken ct = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = Command(connection, null, "SELECT player_id FROM social.zongmen_members WHERE zongmen_id=$1", id);
        await using var reader = await command.ExecuteReaderAsync(ct);
        var result = new List<Guid>();
        while (await reader.ReadAsync(ct)) result.Add(reader.GetGuid(0));
        return result;
    }

    /// <summary>批量查询一组玩家所属存续宗门的单字前缀（未入宗或宗门已解散者不出现在结果中）。</summary>
    public async ValueTask<IReadOnlyDictionary<Guid, string>> PrefixesAsync(IEnumerable<Guid> playerIds, CancellationToken ct)
    {
        var ids = playerIds.Distinct().ToArray();
        var result = new Dictionary<Guid, string>();
        if (ids.Length == 0) return result;
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = Command(connection, null, """
            SELECT m.player_id,z.prefix FROM social.zongmen_members m JOIN social.zongmen z USING(zongmen_id)
            WHERE m.player_id=ANY($1) AND z.disbanded_at IS NULL
            """, (object)ids);
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct)) result.Add(reader.GetGuid(0), reader.GetString(1));
        return result;
    }

    /// <summary>查询单个玩家所属存续宗门的单字前缀；未入宗或宗门已解散时返回 null。</summary>
    public async ValueTask<string?> PrefixAsync(Guid playerId, CancellationToken ct = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        return await ScalarAsync(connection, null, """
            SELECT z.prefix FROM social.zongmen z JOIN social.zongmen_members m USING(zongmen_id)
            WHERE m.player_id=$1 AND z.disbanded_at IS NULL
            """, ct, playerId) as string;
    }

    /// <summary>确定的事务冲突可重试；未知提交只查既有结果，不能重做宗门变更。</summary>
    public async ValueTask<EconomyTransactionResult> ExecuteAsync(Guid playerId, Guid requestId, string action,
        JsonElement payload, string currentNodeId, bool travelling, CommandReceipt receipt, CancellationToken ct,
        Guid? requiredRuntimeOwner = null, DateTimeOffset? now = null)
    {
        Require(payload.ValueKind == JsonValueKind.Object, "宗门操作参数无效。");
        var effectiveNow = now ?? DateTimeOffset.UtcNow;
        var txId = Guid.NewGuid();
        var request = new EconomyTransactionRequest(txId, $"zongmen:{playerId:D}:{requestId:D}", action, playerId,
            action is "zongmen.create" or "zongmen.move" ? [new AssetDelta(playerId, ZongmenRules.TokenItemId, "", -1)] : [],
            effectiveNow, JsonSerializer.SerializeToUtf8Bytes(new { action, payload }, ProtocolJson.Options), Receipts: [receipt]);
        var stripes = PlayerCommitGates.StripesFor([playerId]);
        await PlayerCommitGates.AcquireAllAsync(stripes, ct);
        EconomyCommitOutcomeUnknownException? unknown = null;
        Guid? touchedZongmenId = Guid.TryParse(Text(payload, "zongmenId"), out var initialZongmenId) && initialZongmenId != Guid.Empty
            ? initialZongmenId
            : null;
        Guid touchedTargetId = Guid.TryParse(Text(payload, "targetPlayerId"), out var initialTargetId) && initialTargetId != Guid.Empty
            ? initialTargetId
            : playerId;
        try
        {
            for (var attempt = 0; ; attempt++)
            {
                using var confirmation = unknown is null ? null : new CancellationTokenSource(TimeSpan.FromSeconds(10));
                var token = confirmation?.Token ?? ct;
                try
                {
                    await using var connection = await dataSource.OpenConnectionAsync(token);
                    await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.Serializable, token);
                    var previous = await PostgresEconomyRepository.TryLoadCommittedAsync(connection, transaction,
                        request.IdempotencyKey, token, lockRow: unknown is null);
                    if (previous is not null)
                    {
                        var replay = PostgresEconomyRepository.ValidateReplay(request, previous);
                        InvalidateResidenceAccess(touchedZongmenId, [playerId, touchedTargetId]);
                        return replay;
                    }
                    if (unknown is not null)
                    {
                        unknown = null;
                        request = request with { TransactionId = Guid.NewGuid() };
                    }
                    await PostgresEconomyRepository.CheckRuntimeOwnerAsync(connection, transaction, playerId, requiredRuntimeOwner, token);
                    (touchedZongmenId, touchedTargetId) = await MutateAsync(
                        connection, transaction, playerId, requestId, action, payload, currentNodeId, travelling, effectiveNow, token);
                    var result = await PostgresEconomyRepository.CommitCoreAsync(connection, transaction, request, token);
                    await PostgresEconomyRepository.CommitTransactionAsync(transaction, request.TransactionId, token);
                    InvalidateResidenceAccess(touchedZongmenId, [playerId, touchedTargetId]);
                    return result;
                }
                catch (PostgresException error) when (error.SqlState is "40001" or "40P01" && attempt < 5 && unknown is null)
                { await Task.Delay(25 * (attempt + 1), ct); }
                catch (PostgresException error) when (error.SqlState == "23505" && unknown is null)
                { throw new DomainException(DomainErrorCode.Duplicate, error.ConstraintName == "zongmen_name_normalized_key" ? "宗门名称已存在。" : "角色已加入宗门或请求已处理。"); }
                catch (EconomyInsufficientBalanceException) when (unknown is null)
                { throw new DomainException(DomainErrorCode.InvalidArgument, "宗门令牌不足，请先炼制。"); }
                catch (EconomyCommitOutcomeUnknownException error) when (unknown is null) { unknown = error; }
                catch (Exception error) when (unknown is not null)
                { unknown.Data["ConfirmationError"] = error; throw unknown; }
            }
        }
        finally
        {
            if (unknown is not null)
                InvalidateResidenceAccess(touchedZongmenId, [playerId, touchedTargetId]);
            PlayerCommitGates.ReleaseAll(stripes);
        }
    }

    private async ValueTask<(Guid? ZongmenId, Guid TargetId)> MutateAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid playerId,
        Guid requestId, string action, JsonElement payload, string currentNodeId, bool travelling, DateTimeOffset now, CancellationToken ct)
    {
        var target = Guid.TryParse(Text(payload, "targetPlayerId"), out var parsedTarget) ? parsedTarget : playerId;
        if (action == "zongmen.invite" && target == playerId && Text(payload, "targetName") is { Length: > 0 } targetName)
        {
            var sanitizedTargetName = Utf8TextSanitizer.SanitizeSingleLine(targetName);
            Require(sanitizedTargetName.Length > 0, "角色不存在。");
            var found = await ScalarAsync(connection, transaction,
                """
                SELECT p.player_id
                FROM identity.players p
                JOIN identity.accounts a ON a.account_id = p.account_id
                WHERE p.display_name_normalized=$1 AND p.status=1 AND a.status=1 AND NOT a.is_bot
                """, ct,
                PostgresAccountRepository.NormalizeNameForLookup(sanitizedTargetName));
            Require(found is Guid, "角色不存在。");
            target = (Guid)found!;
        }
        // 所有涉及的角色先按稳定顺序取事务锁，再锁宗门行，避免并发批准把一个角色加入两个组织。
        foreach (var id in new[] { playerId, target }.Distinct().Order())
            await ScalarAsync(connection, transaction, "SELECT pg_advisory_xact_lock(hashtextextended($1, 25))", ct, id.ToString("D"));
        var own = await ScalarAsync(connection, transaction, "SELECT zongmen_id FROM social.zongmen_members WHERE player_id=$1", ct, playerId);
        if (action == "zongmen.create")
        {
            Require(own is null, "你已加入宗门。");
            var anchor = PublicAnchor(currentNodeId, travelling);
            Require(Text(payload, "anchorNodeId") == anchor, "驻留地点已变化，请重新确认宗门位置。");
            var name = ZongmenRules.NormalizeName(Text(payload, "name"));
            var prefix = ZongmenRules.NormalizePrefix(Text(payload, "prefix"));
            var id = new Guid(SHA256.HashData(Encoding.UTF8.GetBytes($"{playerId:D}:{requestId:D}"))[..16]);
            await RunAsync(connection, transaction, """
                INSERT INTO social.zongmen(zongmen_id,name,name_normalized,prefix,leader_id,anchor_node_id,created_at)
                VALUES($1,$2,$3,$4,$5,$6,$7)
                """, ct, id, name, name.ToUpperInvariant(), prefix, playerId, anchor, now);
            await RunAsync(connection, transaction, "INSERT INTO social.zongmen_members(player_id,zongmen_id,role,joined_at) VALUES($1,$2,0,$3)", ct, playerId, id, now);
            await RunAsync(connection, transaction, "DELETE FROM social.zongmen_requests WHERE player_id=$1", ct, playerId);
            await RunAsync(connection, transaction, """
                INSERT INTO game.node_buildings(node_id,building_id,level,target_level,started_at_unix_seconds,contributed_materials,updated_at)
                VALUES($1,$2,1,0,0,'{}'::jsonb,$3)
                """, ct, ZongmenRules.ResidenceNodeId(id), ZongmenRules.HallBuildingId, now);
            return (id, target);
        }
        var selectedId = Guid.TryParse(Text(payload, "zongmenId"), out var selected) ? selected : own as Guid?;
        Require(selectedId.HasValue, "请先选择宗门。");
        var record = await ReadAsync(connection, transaction, selectedId!.Value, true, ct, now);
        Require(record is { Disbanded: false }, "宗门不存在或已解散。");
        var zongmen = record!;
        var actorRoleRaw = await ScalarAsync(connection, transaction,
            "SELECT role FROM social.zongmen_members WHERE player_id=$1 AND zongmen_id=$2", ct, playerId, zongmen.Id);
        var role = actorRoleRaw is int actorRole ? actorRole : 99;
        if (action == "zongmen.apply")
        {
            Require(own is null, "你已加入宗门。");
            var existingKind = await ScalarAsync(connection, transaction,
                "SELECT kind FROM social.zongmen_requests WHERE zongmen_id=$1 AND player_id=$2", ct, zongmen.Id, playerId) as string;
            Require(existingKind != "invitation", "该宗门已向你发出邀请，请直接接受邀请。");
            await RunAsync(connection, transaction, """
                INSERT INTO social.zongmen_requests(zongmen_id,player_id,kind,created_at) VALUES($1,$2,'application',$3)
                ON CONFLICT(zongmen_id,player_id) DO UPDATE SET kind='application',created_at=EXCLUDED.created_at
                """, ct, zongmen.Id, playerId, now);
            return (zongmen.Id, target);
        }
        if (action == "zongmen.accept")
        {
            Require(own is null, "你已加入宗门。");
            Require(await ScalarAsync(connection, transaction, "SELECT 1 FROM social.zongmen_requests WHERE zongmen_id=$1 AND player_id=$2 AND kind='invitation'", ct, zongmen.Id, playerId) is not null, "邀请已失效。");
            await JoinAsync(connection, transaction, zongmen, playerId, now, ct);
            return (zongmen.Id, target);
        }
        if (action == "zongmen.decline")
        {
            await RunAsync(connection, transaction, "DELETE FROM social.zongmen_requests WHERE zongmen_id=$1 AND player_id=$2", ct, zongmen.Id, playerId);
            return (zongmen.Id, target);
        }
        Require(role < 7, "你不是该宗门成员。");
        if (action == "zongmen.leave")
        {
            Require(role != 0, "宗主须先移交或解散宗门。");
            await RemoveMemberAsync(connection, transaction, zongmen, playerId, now, ct);
            return (zongmen.Id, target);
        }
        if (action is "zongmen.move" or "zongmen.disband")
        {
            Require(role == 0, "仅宗主可执行此操作。");
            if (action == "zongmen.move")
            {
                var anchor = PublicAnchor(currentNodeId, travelling);
                Require(Text(payload, "anchorNodeId") == anchor && anchor != zongmen.AnchorNodeId, "请选择并重新确认新的宗门位置。");
                await RunAsync(connection, transaction, "UPDATE social.zongmen SET anchor_node_id=$2 WHERE zongmen_id=$1", ct, zongmen.Id, anchor);
            }
            else
            {
                await RunAsync(connection, transaction, """
                    INSERT INTO social.zongmen_departures(zongmen_id,player_id,left_at,anchor_node_id)
                    SELECT zongmen_id,player_id,$2,$3 FROM social.zongmen_members WHERE zongmen_id=$1
                    """, ct, zongmen.Id, now, zongmen.AnchorNodeId);
                await RunAsync(connection, transaction, "DELETE FROM social.zongmen_requests WHERE zongmen_id=$1", ct, zongmen.Id);
                await RunAsync(connection, transaction, "DELETE FROM social.zongmen_members WHERE zongmen_id=$1", ct, zongmen.Id);
                await RunAsync(connection, transaction, "DELETE FROM game.node_buildings WHERE node_id=$1", ct, zongmen.NodeId);
                await RunAsync(connection, transaction, "DELETE FROM game.lingtian_slots WHERE node_id=$1", ct, zongmen.NodeId);
                await RunAsync(connection, transaction, "UPDATE social.zongmen SET disbanded_at=$2 WHERE zongmen_id=$1", ct, zongmen.Id, now);
            }
            return (zongmen.Id, target);
        }
        Require(ZongmenRules.CanManage(role), "当前职位没有此管理权限。");
        if (action == "zongmen.invite")
        {
            Require(target != playerId, "不能邀请自己。");
            Require(await ScalarAsync(connection, transaction, """
                SELECT 1
                FROM identity.players p
                JOIN identity.accounts a ON a.account_id = p.account_id
                WHERE p.player_id=$1 AND p.status=1 AND a.status=1 AND NOT a.is_bot
                """, ct, target) is not null, "角色不存在。");
            Require(await ScalarAsync(connection, transaction, "SELECT 1 FROM social.zongmen_members WHERE player_id=$1", ct, target) is null, "对方已加入宗门。");
            var existingKind = await ScalarAsync(connection, transaction,
                "SELECT kind FROM social.zongmen_requests WHERE zongmen_id=$1 AND player_id=$2", ct, zongmen.Id, target) as string;
            Require(existingKind != "application", "对方已递交拜帖，请直接在申请列表中批准。");
            await RunAsync(connection, transaction, """
                INSERT INTO social.zongmen_requests(zongmen_id,player_id,kind,created_at) VALUES($1,$2,'invitation',$3)
                ON CONFLICT(zongmen_id,player_id) DO UPDATE SET kind='invitation',created_at=EXCLUDED.created_at
                """, ct, zongmen.Id, target, now);
            return (zongmen.Id, target);
        }
        if (action is "zongmen.approve" or "zongmen.reject")
        {
            Require(await ScalarAsync(connection, transaction, "SELECT 1 FROM social.zongmen_requests WHERE zongmen_id=$1 AND player_id=$2 AND kind='application'", ct, zongmen.Id, target) is not null, "申请已失效。");
            if (action == "zongmen.approve") await JoinAsync(connection, transaction, zongmen, target, now, ct);
            else await RunAsync(connection, transaction, "DELETE FROM social.zongmen_requests WHERE zongmen_id=$1 AND player_id=$2", ct, zongmen.Id, target);
            return (zongmen.Id, target);
        }
        var targetRaw = await ScalarAsync(connection, transaction, "SELECT role FROM social.zongmen_members WHERE player_id=$1 AND zongmen_id=$2", ct, target, zongmen.Id);
        Require(targetRaw is int, "目标不是本宗成员。");
        var targetRole = (int)targetRaw!;
        Require(ZongmenRules.CanManageMember(role, targetRole), "只能管理低于自身职位的成员。");
        if (action == "zongmen.kick") await RemoveMemberAsync(connection, transaction, zongmen, target, now, ct);
        else if (action == "zongmen.role")
        {
            var next = payload.TryGetProperty("role", out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number) ? number : -1;
            Require(next is >= 1 and <= 6 && next > role && (next >= 4 || role == 0), "不能授予该职位。");
            await RunAsync(connection, transaction, "UPDATE social.zongmen_members SET role=$2 WHERE player_id=$1", ct, target, next);
        }
        else if (action == "zongmen.set_lingtian_permission")
        {
            Require(role == 0, "仅宗主可调整成员灵田管理权限。");
            var allowed = payload.TryGetProperty("allowed", out var allowedEl)
                && allowedEl.ValueKind is JsonValueKind.True or JsonValueKind.False
                ? allowedEl.GetBoolean()
                : throw new DomainException(DomainErrorCode.InvalidArgument, "灵田权限开关参数无效。");
            await RunAsync(connection, transaction, "UPDATE social.zongmen_members SET can_manage_lingtian=$2 WHERE player_id=$1", ct, target, allowed);
        }
        else if (action == "zongmen.transfer")
        {
            Require(role == 0, "仅宗主可移交宗门。");
            await RunAsync(connection, transaction, "UPDATE social.zongmen_members SET role=1 WHERE player_id=$1", ct, playerId);
            await RunAsync(connection, transaction, "UPDATE social.zongmen_members SET role=0, can_manage_lingtian=true WHERE player_id=$1", ct, target);
            await RunAsync(connection, transaction, "UPDATE social.zongmen SET leader_id=$2 WHERE zongmen_id=$1", ct, zongmen.Id, target);
        }
        else throw new DomainException(DomainErrorCode.InvalidArgument, "宗门操作无效。");
        return (zongmen.Id, target);
    }

    private static async ValueTask JoinAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, ZongmenRecord row, Guid playerId, DateTimeOffset now, CancellationToken ct)
    {
        Require(row.MemberCount < row.Capacity, "宗门人数已满，请先升级大殿。");
        Require(await ScalarAsync(connection, transaction, """
            SELECT 1
            FROM identity.players p
            JOIN identity.accounts a ON a.account_id = p.account_id
            WHERE p.player_id=$1 AND p.status=1 AND a.status=1 AND NOT a.is_bot
            """, ct, playerId) is not null, "目标角色状态异常，无法加入宗门。");
        Require(await ScalarAsync(connection, transaction, "SELECT 1 FROM social.zongmen_members WHERE player_id=$1", ct, playerId) is null, "角色已加入宗门。");
        await RunAsync(connection, transaction, "INSERT INTO social.zongmen_members(player_id,zongmen_id,role,joined_at) VALUES($1,$2,6,$3)", ct, playerId, row.Id, now);
        await RunAsync(connection, transaction, "DELETE FROM social.zongmen_requests WHERE player_id=$1", ct, playerId);
    }

    private static async ValueTask RemoveMemberAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, ZongmenRecord row, Guid playerId, DateTimeOffset now, CancellationToken ct)
    {
        await RunAsync(connection, transaction, "INSERT INTO social.zongmen_departures(zongmen_id,player_id,left_at,anchor_node_id) VALUES($1,$2,$3,$4)", ct, row.Id, playerId, now, row.AnchorNodeId);
        await RunAsync(connection, transaction, "DELETE FROM social.zongmen_members WHERE player_id=$1 AND zongmen_id=$2", ct, playerId, row.Id);
    }

    private string PublicAnchor(string nodeId, bool travelling)
    {
        Require(!travelling && catalog.WorldGraph.TryGetNode(nodeId, out var node) && !node.Hidden, "请先驻留普通公共地点。");
        return nodeId;
    }

    private async ValueTask<ZongmenRecord?> ReadAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, Guid id, bool locked, CancellationToken ct, DateTimeOffset? now = null)
    {
        ZongmenRecord result;
        await using (var command = Command(connection, transaction, """
            SELECT zongmen_id,name,prefix,leader_id,anchor_node_id,disbanded_at IS NOT NULL
            FROM social.zongmen WHERE zongmen_id=$1
            """ + (locked ? " FOR UPDATE" : ""), id))
        await using (var reader = await command.ExecuteReaderAsync(ct))
        {
            if (!await reader.ReadAsync(ct)) return null;
            result = new(reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetGuid(3), reader.GetString(4), reader.GetBoolean(5), 1, 0);
        }
        var level = 1;
        await using (var command = Command(connection, transaction, """
            SELECT level,target_level,started_at_unix_seconds,contributed_materials FROM game.node_buildings
            WHERE node_id=$1 AND building_id=$2
            """, result.NodeId, ZongmenRules.HallBuildingId))
        await using (var reader = await command.ExecuteReaderAsync(ct))
            if (await reader.ReadAsync(ct))
            {
                var materials = JsonSerializer.Deserialize<Dictionary<string, double>>(reader.GetString(3))!;
                var state = new NodeBuildingState(ZongmenRules.HallBuildingId, reader.GetInt32(0), reader.GetInt32(1), reader.GetDouble(2), materials);
                level = NodeBuildingRules.EffectiveLevel(state, catalog.Buildings[ZongmenRules.HallBuildingId],
                    (now ?? DateTimeOffset.UtcNow).ToUnixTimeMilliseconds() / 1000d, result.NodeId);
            }
        var count = await ScalarAsync(connection, transaction, "SELECT count(*) FROM social.zongmen_members WHERE zongmen_id=$1", ct, id);
        return result with { HallLevel = level, MemberCount = Convert.ToDouble(count) };
    }

    private static async ValueTask<List<ZongmenRequestDto>> RequestsAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, string condition, Guid id, CancellationToken ct)
    {
        var result = new List<ZongmenRequestDto>();
        await using var command = Command(connection, transaction, """
            SELECT r.zongmen_id,z.name,r.player_id,p.display_name,r.kind
            FROM social.zongmen_requests r JOIN social.zongmen z USING(zongmen_id)
            JOIN identity.players p USING(player_id) WHERE z.disbanded_at IS NULL AND
            """ + " " + condition + " ORDER BY r.created_at LIMIT 100", id);
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct)) result.Add(new(reader.GetGuid(0).ToString("D"), reader.GetString(1), reader.GetGuid(2).ToString("D"), reader.GetString(3), reader.GetString(4)));
        return result;
    }

    private static NpgsqlCommand Command(NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql, params object[] values)
    {
        var command = new NpgsqlCommand(sql, connection, transaction);
        foreach (var value in values) command.Parameters.Add(new NpgsqlParameter { Value = value });
        return command;
    }
    private static async ValueTask<object?> ScalarAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql, CancellationToken ct, params object[] values)
    {
        await using var command = Command(connection, transaction, sql, values);
        var result = await command.ExecuteScalarAsync(ct);
        return result is DBNull ? null : result;
    }
    private static async ValueTask RunAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, string sql, CancellationToken ct, params object[] values)
    {
        await using var command = Command(connection, transaction, sql, values);
        await command.ExecuteNonQueryAsync(ct);
    }
    private static string Text(JsonElement payload, string key) => payload.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString()! : "";
    private static void Require(bool condition, string message)
    { if (!condition) throw new DomainException(DomainErrorCode.InvalidArgument, message); }
}
