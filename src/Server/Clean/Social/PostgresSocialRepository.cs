using System.Text.Json;
using Domain.Social;

namespace Server.Clean.Social;

/// <summary>
/// 好友、队伍与队伍邀请的 PostgreSQL 持久化实现。
/// 关键约束：
/// 1. 好友为双向关系：接受申请时在同一事务内写入两行 friendships，解除时删除两行；
/// 2. 一名玩家最多属于一个队伍：social.party_members 以 player_id 为主键天然互斥；
/// 3. 每名玩家最多一条待处理队伍邀请：social.party_invitations 以 invitee_id 为主键；
/// 4. 所有写入都在显式事务内完成，避免出现「申请已接受但只有单向好友」的中间态。
/// </summary>
public sealed class PostgresSocialRepository(
    NpgsqlDataSource dataSource,
    IParticipationAssetBoundary? participationAssets = null) : ISocialRepository
{
    /// <summary>按道号归一化精确查找玩家。</summary>
    public async ValueTask<Guid?> FindPlayerByNameAsync(string displayName, CancellationToken cancellationToken = default)
    {
        var sanitized = Utf8TextSanitizer.SanitizeSingleLine(displayName);
        if (sanitized.Length == 0) return null;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT p.player_id
            FROM identity.players p
            JOIN identity.accounts a ON a.account_id = p.account_id
            WHERE p.display_name_normalized = $1 AND p.status = 1 AND a.status = 1 AND NOT a.is_bot
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = PostgresAccountRepository.NormalizeNameForLookup(sanitized) });
        var value = await command.ExecuteScalarAsync(cancellationToken);
        return value is Guid playerId ? playerId : null;
    }

    /// <inheritdoc />
    public async ValueTask<bool> IsActiveHumanPlayerAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        if (playerId == Guid.Empty) return false;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT 1
            FROM identity.players p
            JOIN identity.accounts a ON a.account_id = p.account_id
            WHERE p.player_id = $1 AND p.status = 1 AND a.status = 1 AND NOT a.is_bot
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        return await command.ExecuteScalarAsync(cancellationToken) is not null;
    }

    /// <summary>读取玩家道号。</summary>
    public async ValueTask<string?> GetDisplayNameAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        if (playerId == Guid.Empty) return null;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            "SELECT display_name FROM identity.players WHERE player_id = $1", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        return await command.ExecuteScalarAsync(cancellationToken) as string;
    }

    /// <summary>读取玩家身份视图（道号 + 角色序号）；玩家不存在返回 null。</summary>
    public async ValueTask<PlayerIdentityView?> GetPlayerIdentityAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        if (playerId == Guid.Empty) return null;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            "SELECT display_name, player_seq FROM identity.players WHERE player_id = $1", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken)
            ? new PlayerIdentityView(reader.GetString(0), reader.GetInt64(1))
            : null;
    }

    /// <summary>列出好友关系与对端道号（按道号排序）。</summary>
    public async ValueTask<IReadOnlyList<FriendRecord>> ListFriendsAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT f.friend_id, p.display_name
            FROM social.friendships f
            JOIN identity.players p ON p.player_id = f.friend_id
            WHERE f.player_id = $1
            ORDER BY p.display_name
            LIMIT 200
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        var result = new List<FriendRecord>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            result.Add(new FriendRecord(reader.GetGuid(0), reader.GetString(1)));
        return result;
    }

    /// <summary>列出待处理好友申请的对端视图；incoming 为 true 时返回收到的，否则返回发出的。</summary>
    public async ValueTask<IReadOnlyList<FriendRequestView>> ListPendingRequestsAsync(Guid playerId, bool incoming, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT r.request_id,
                   CASE WHEN $2 THEN r.requester_id ELSE r.target_id END,
                   p.display_name,
                   r.created_at
            FROM social.friend_requests r
            JOIN identity.players p
              ON p.player_id = CASE WHEN $2 THEN r.requester_id ELSE r.target_id END
            WHERE r.status = 'pending'
              AND (CASE WHEN $2 THEN r.target_id ELSE r.requester_id END) = $1
            ORDER BY r.created_at
            LIMIT 100
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        command.Parameters.Add(new NpgsqlParameter { Value = incoming });
        var result = new List<FriendRequestView>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            result.Add(new FriendRequestView(
                reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2),
                reader.GetFieldValue<DateTimeOffset>(3)));
        return result;
    }

    /// <summary>
    /// 一次往返读取社交状态快照：把好友、收/发申请、队伍 ID、队长、成员与邀请共 7 条查询
    /// 打包进同一连接上的 NpgsqlBatch，替代原先 6 次串行往返。
    /// 队伍头与成员通过「玩家当前队伍」子查询定位，免去先取 party_id 再查第二轮的依赖往返；
    /// 玩家未组队或 parties 行缺失时对应结果集为空，拼装语义与逐条查询完全一致。
    /// </summary>
    public async ValueTask<SocialStateSnapshot> LoadStateSnapshotAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var batch = new NpgsqlBatch(connection);

        static NpgsqlBatchCommand Command(string sql, Guid playerId)
        {
            var command = new NpgsqlBatchCommand(sql);
            command.Parameters.Add(new NpgsqlParameter { Value = playerId });
            return command;
        }

        batch.BatchCommands.Add(Command("""
            SELECT f.friend_id, p.display_name
            FROM social.friendships f
            JOIN identity.players p ON p.player_id = f.friend_id
            WHERE f.player_id = $1
            ORDER BY p.display_name
            LIMIT 200
            """, playerId));
        batch.BatchCommands.Add(Command("""
            SELECT r.request_id, r.requester_id, p.display_name, r.created_at
            FROM social.friend_requests r
            JOIN identity.players p ON p.player_id = r.requester_id
            WHERE r.status = 'pending' AND r.target_id = $1
            ORDER BY r.created_at
            LIMIT 100
            """, playerId));
        batch.BatchCommands.Add(Command("""
            SELECT r.request_id, r.target_id, p.display_name, r.created_at
            FROM social.friend_requests r
            JOIN identity.players p ON p.player_id = r.target_id
            WHERE r.status = 'pending' AND r.requester_id = $1
            ORDER BY r.created_at
            LIMIT 100
            """, playerId));
        batch.BatchCommands.Add(Command(
            "SELECT party_id FROM social.party_members WHERE player_id = $1", playerId));
        batch.BatchCommands.Add(Command("""
            SELECT leader_id, name, activity_kind, node_id, min_valuation, is_public, pvp_enabled, created_at, open_slots, difficulty, dungeon_id, dungeon_repeat_count
            FROM social.parties
            WHERE party_id = (SELECT party_id FROM social.party_members WHERE player_id = $1)
            """, playerId));
        batch.BatchCommands.Add(Command("""
            SELECT m.player_id, p.display_name, m.ready, m.assist_mode,
                   CASE WHEN m.player_id = $1 THEN m.preparation_generation END, m.bring_yuanshen
            FROM social.party_members m
            JOIN identity.players p ON p.player_id = m.player_id
            WHERE m.party_id = (SELECT party_id FROM social.party_members WHERE player_id = $1)
            ORDER BY m.joined_at, m.player_id
            """, playerId));
        batch.BatchCommands.Add(Command("""
            SELECT i.party_id, i.inviter_id, p.display_name, COALESCE(pt.name, '')
            FROM social.party_invitations i
            JOIN identity.players p ON p.player_id = i.inviter_id
            LEFT JOIN social.parties pt ON pt.party_id = i.party_id
            WHERE i.invitee_id = $1
            """, playerId));
        batch.BatchCommands.Add(Command("""
            SELECT s.activity_kind, s.node_id, s.min_valuation, s.created_at
            FROM social.party_seekers s
            WHERE s.player_id = $1
            """, playerId));
        batch.BatchCommands.Add(Command("""
            SELECT s.session_id, s.party_id, s.spec::text, s.started_at, s.ended_at, s.end_reason
            FROM social.party_sessions s
            WHERE s.party_id = (SELECT party_id FROM social.party_members WHERE player_id = $1)
              AND s.ended_at IS NULL
            """, playerId));
        batch.BatchCommands.Add(Command("""
            SELECT g.state::text
            FROM social.doudizhu_games g
            WHERE g.status IN (0, 1)
              AND g.player_ids @> ARRAY[$1]::uuid[]
              AND NOT (g.status = 1 AND g.dismissed_by @> ARRAY[$1]::uuid[])
            ORDER BY g.status ASC, g.updated_at DESC
            LIMIT 1
            """, playerId));

        DouDiZhuGameState? doudizhuGame = null;
        var friends = new List<FriendRecord>();
        var incoming = new List<FriendRequestView>();
        var outgoing = new List<FriendRequestView>();
        Guid? partyId;
        PartyProfileRecord? profile = null;
        Guid? leaderId = null;
        DateTimeOffset partyCreatedAt = default;
        var openSlots = 0;
        var members = new List<PartyMemberRecord>();
        PartyInvitationRecord? invitation;
        PartySeekerRecord? seeker = null;
        PartySessionRecord? partySession = null;

        await using (var reader = await batch.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
                friends.Add(new FriendRecord(reader.GetGuid(0), reader.GetString(1)));

            await reader.NextResultAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                incoming.Add(new FriendRequestView(
                    reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2),
                    reader.GetFieldValue<DateTimeOffset>(3)));

            await reader.NextResultAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                outgoing.Add(new FriendRequestView(
                    reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2),
                    reader.GetFieldValue<DateTimeOffset>(3)));

            await reader.NextResultAsync(cancellationToken);
            partyId = await reader.ReadAsync(cancellationToken) ? reader.GetGuid(0) : null;

            await reader.NextResultAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
            {
                leaderId = reader.GetGuid(0);
                profile = new PartyProfileRecord(
                    reader.GetString(1), reader.GetString(2), reader.GetString(3),
                    reader.GetDouble(4), reader.GetBoolean(5), reader.GetBoolean(6), reader.GetInt16(9),
                    reader.GetString(10), reader.GetInt32(11));
                partyCreatedAt = reader.GetFieldValue<DateTimeOffset>(7);
                openSlots = reader.GetInt16(8);
            }

            await reader.NextResultAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                members.Add(new PartyMemberRecord(reader.GetGuid(0), reader.GetString(1), reader.GetBoolean(2),
                    reader.GetBoolean(3), reader.IsDBNull(4) ? Guid.Empty : reader.GetGuid(4), BringYuanshen: reader.GetBoolean(5)));

            await reader.NextResultAsync(cancellationToken);
            invitation = await reader.ReadAsync(cancellationToken)
                ? new PartyInvitationRecord(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3))
                : null;

            await reader.NextResultAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
            {
                // 本人登记无需道号：快照已含本人身份，DisplayName 占位空串。
                seeker = new PartySeekerRecord(
                    playerId, string.Empty, reader.GetString(0), reader.GetString(1),
                    reader.GetDouble(2), reader.GetFieldValue<DateTimeOffset>(3));
            }

            await reader.NextResultAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
                partySession = ReadPartySession(reader);

            await reader.NextResultAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
                doudizhuGame = JsonSerializer.Deserialize<DouDiZhuGameState>(reader.GetString(0), PersistenceJson.Options);
        }

        IReadOnlyList<DouDiZhuSeatRecord>? doudizhuSeats = null;
        if (doudizhuGame is { PlayerIds.Length: 3 })
        {
            var seatLookup = new Dictionary<Guid, DouDiZhuSeatRecord>(3);
            await using var seatCmd = new NpgsqlCommand("""
                SELECT p.player_id, p.display_name, COALESCE(j.avatar, 'player'), COALESCE(b.quantity, 0)
                FROM identity.players p
                LEFT JOIN game.player_projection j ON j.player_id = p.player_id
                LEFT JOIN economy.player_asset_balances b ON b.player_id = p.player_id
                    AND b.asset_id = 'currency.spirit-stone' AND b.variant = ''
                WHERE p.player_id = ANY($1)
                """, connection);
            seatCmd.Parameters.AddWithValue(doudizhuGame.PlayerIds);
            await using var seatReader = await seatCmd.ExecuteReaderAsync(cancellationToken);
            while (await seatReader.ReadAsync(cancellationToken))
            {
                var pid = seatReader.GetGuid(0);
                seatLookup[pid] = new DouDiZhuSeatRecord(pid, seatReader.GetString(1), seatReader.GetString(2), seatReader.GetDouble(3));
            }
            doudizhuSeats = [.. doudizhuGame.PlayerIds.Select((pid, idx) =>
                seatLookup.TryGetValue(pid, out var seat)
                    ? seat
                    : new DouDiZhuSeatRecord(pid, $"座位{idx + 1}", "player", 0))];
        }

        // 成员行存在但 parties 行缺失时视为未组队，与 GetPartyAsync 的判定一致。
        var party = partyId is { } id && leaderId is { } leader && profile is { } found
            ? new PartyRecord(id, leader, found, partyCreatedAt, members, openSlots)
            : null;
        return new SocialStateSnapshot(friends, incoming, outgoing, party, invitation, seeker, partySession, doudizhuGame, doudizhuSeats);
    }

    /// <inheritdoc />
    public async ValueTask<IReadOnlyDictionary<Guid, DateTimeOffset?>> GetPlayerOfflineSinceMapAsync(IReadOnlyCollection<Guid> playerIds, CancellationToken cancellationToken = default)
    {
        if (playerIds.Count == 0) return new Dictionary<Guid, DateTimeOffset?>();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT player_id, offline_since
            FROM game.player_projection
            WHERE player_id = ANY($1)
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerIds.ToArray() });
        var result = new Dictionary<Guid, DateTimeOffset?>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            result[reader.GetGuid(0)] = reader.IsDBNull(1) ? null : reader.GetFieldValue<DateTimeOffset>(1);
        }
        return result;
    }

    /// <inheritdoc />
    public async ValueTask<IReadOnlyDictionary<Guid, DateTimeOffset?>> GetPlayerMonthlyCardExpiryMapAsync(IReadOnlyCollection<Guid> playerIds, CancellationToken cancellationToken = default)
    {
        if (playerIds.Count == 0) return new Dictionary<Guid, DateTimeOffset?>();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT player_id, monthly_card_expires_at
            FROM game.player_projection
            WHERE player_id = ANY($1)
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerIds.ToArray() });
        var result = new Dictionary<Guid, DateTimeOffset?>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            result[reader.GetGuid(0)] = reader.IsDBNull(1) ? null : reader.GetFieldValue<DateTimeOffset>(1);
        }
        return result;
    }

    /// <summary>判断双方是否已是好友。</summary>
    public async ValueTask<bool> AreFriendsAsync(Guid left, Guid right, CancellationToken cancellationToken = default)
    {
        if (left == Guid.Empty || right == Guid.Empty || left == right) return false;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            "SELECT EXISTS(SELECT 1 FROM social.friendships WHERE player_id = $1 AND friend_id = $2)", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = left });
        command.Parameters.Add(new NpgsqlParameter { Value = right });
        return await command.ExecuteScalarAsync(cancellationToken) is true;
    }

    /// <summary>创建待处理好友申请；同向 pending 已存在时由部分唯一索引拒绝并返回 false。</summary>
    public async ValueTask<bool> TryCreateFriendRequestAsync(Guid requestId, Guid requesterId, Guid targetId, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            INSERT INTO social.friend_requests(request_id, requester_id, target_id, status, created_at, updated_at)
            VALUES ($1, $2, $3, 'pending', $4, $4)
            ON CONFLICT DO NOTHING
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = requestId });
        command.Parameters.Add(new NpgsqlParameter { Value = requesterId });
        command.Parameters.Add(new NpgsqlParameter { Value = targetId });
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        try
        {
            return await command.ExecuteNonQueryAsync(cancellationToken) > 0;
        }
        catch (PostgresException exception) when (exception.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            // 并发下同一对玩家的重复申请由部分唯一索引兜底。
            return false;
        }
    }

    /// <summary>接受申请：置 accepted 并同事务写入双向好友关系。</summary>
    public async ValueTask<bool> TryAcceptFriendRequestAsync(Guid requesterId, Guid targetId, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using (var activeCheck = new NpgsqlCommand("""
            SELECT COUNT(*)
            FROM identity.players p
            JOIN identity.accounts a ON a.account_id = p.account_id
            WHERE p.player_id IN ($1, $2) AND p.status = 1 AND a.status = 1 AND NOT a.is_bot
            """, connection, transaction))
        {
            activeCheck.Parameters.Add(new NpgsqlParameter { Value = requesterId });
            activeCheck.Parameters.Add(new NpgsqlParameter { Value = targetId });
            if (await activeCheck.ExecuteScalarAsync(cancellationToken) is not 2L)
            {
                await transaction.RollbackAsync(cancellationToken);
                return false;
            }
        }
        if (!await TryClosePendingRequestAsync(connection, transaction, requesterId, targetId, "accepted", now, cancellationToken))
        {
            await transaction.RollbackAsync(cancellationToken);
            return false;
        }
        // 若双方曾互发待处理好友申请，接受其中一条时同步将反向挂起申请归档为 accepted，避免成为好友后收件箱仍残留幽灵申请。
        _ = await TryClosePendingRequestAsync(connection, transaction, targetId, requesterId, "accepted", now, cancellationToken);
        await using (var friendship = new NpgsqlCommand("""
            INSERT INTO social.friendships(player_id, friend_id, created_at)
            VALUES ($1, $2, $3), ($2, $1, $3)
            ON CONFLICT DO NOTHING
            """, connection, transaction))
        {
            friendship.Parameters.Add(new NpgsqlParameter { Value = requesterId });
            friendship.Parameters.Add(new NpgsqlParameter { Value = targetId });
            friendship.Parameters.Add(new NpgsqlParameter { Value = now });
            await friendship.ExecuteNonQueryAsync(cancellationToken);
        }
        await transaction.CommitAsync(cancellationToken);
        return true;
    }

    /// <summary>拒绝申请：置 rejected。</summary>
    public async ValueTask<bool> TryRejectFriendRequestAsync(Guid requesterId, Guid targetId, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var closed = await TryClosePendingRequestAsync(connection, transaction, requesterId, targetId, "rejected", now, cancellationToken);
        if (!closed)
        {
            await transaction.RollbackAsync(cancellationToken);
            return false;
        }
        await transaction.CommitAsync(cancellationToken);
        return true;
    }

    /// <summary>解除双向好友关系。</summary>
    public async ValueTask<bool> TryRemoveFriendAsync(Guid playerId, Guid friendId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            DELETE FROM social.friendships
            WHERE (player_id = $1 AND friend_id = $2) OR (player_id = $2 AND friend_id = $1)
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        command.Parameters.Add(new NpgsqlParameter { Value = friendId });
        return await command.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    /// <summary>读取玩家当前队伍 ID。</summary>
    public async ValueTask<Guid?> GetPartyIdAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            "SELECT party_id FROM social.party_members WHERE player_id = $1", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        var value = await command.ExecuteScalarAsync(cancellationToken);
        return value is Guid partyId ? partyId : null;
    }

    /// <summary>读取队伍档案与成员（含道号，按加入时间排序）。</summary>
    public async ValueTask<PartyRecord?> GetPartyAsync(Guid partyId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        Guid leaderId;
        PartyProfileRecord? profile = null;
        DateTimeOffset createdAt = default;
        var openSlots = 0;
        await using (var partyCommand = new NpgsqlCommand("""
            SELECT leader_id, name, activity_kind, node_id, min_valuation, is_public, pvp_enabled, created_at, open_slots, difficulty, dungeon_id, dungeon_repeat_count
            FROM social.parties WHERE party_id = $1
            """, connection))
        {
            partyCommand.Parameters.Add(new NpgsqlParameter { Value = partyId });
            await using var partyReader = await partyCommand.ExecuteReaderAsync(cancellationToken);
            if (!await partyReader.ReadAsync(cancellationToken)) return null;
            leaderId = partyReader.GetGuid(0);
            profile = new PartyProfileRecord(
                partyReader.GetString(1), partyReader.GetString(2), partyReader.GetString(3),
                partyReader.GetDouble(4), partyReader.GetBoolean(5), partyReader.GetBoolean(6), partyReader.GetInt16(9),
                partyReader.GetString(10), partyReader.GetInt32(11));
            createdAt = partyReader.GetFieldValue<DateTimeOffset>(7);
            openSlots = partyReader.GetInt16(8);
        }
        await using var membersCommand = new NpgsqlCommand("""
            SELECT m.player_id, p.display_name, m.ready, m.assist_mode, m.preparation_generation, m.ready_preset::text, m.bring_yuanshen
            FROM social.party_members m
            JOIN identity.players p ON p.player_id = m.player_id
            WHERE m.party_id = $1
            ORDER BY m.joined_at, m.player_id
            """, connection);
        membersCommand.Parameters.Add(new NpgsqlParameter { Value = partyId });
        var members = new List<PartyMemberRecord>();
        await using var reader = await membersCommand.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            members.Add(new PartyMemberRecord(reader.GetGuid(0), reader.GetString(1), reader.GetBoolean(2),
                reader.GetBoolean(3), reader.GetGuid(4), reader.IsDBNull(5) ? null
                    : JsonSerializer.Deserialize<PlayerLoadoutPresetConfig>(reader.GetString(5), PersistenceJson.Options)
                        ?? throw new InvalidDataException("已就绪成员的私有配装为空。"), reader.GetBoolean(6)));
        return new PartyRecord(partyId, leaderId, profile, createdAt, members, openSlots);
    }

    /// <summary>创建队伍并写入队长成员行（同一事务）；档案为招募标签。</summary>
    public ValueTask<Guid> CreatePartyAsync(Guid leaderId, PartyProfileRecord profile, DateTimeOffset now, CancellationToken cancellationToken = default)
        => CreatePartyAsync(leaderId, profile, SocialRuntime.DefaultOpenSlots, now, cancellationToken);

    /// <summary>按指定人数上限创建队伍并写入队长成员行（同一事务）；档案为招募标签。</summary>
    public async ValueTask<Guid> CreatePartyAsync(Guid leaderId, PartyProfileRecord profile, int openSlots, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        var partyId = Guid.NewGuid();
        var safeName = Utf8TextSanitizer.SanitizeSingleLine(profile.Name);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using (var party = new NpgsqlCommand("""
            INSERT INTO social.parties(party_id, leader_id, name, activity_kind, node_id, min_valuation, is_public, pvp_enabled, difficulty, open_slots, dungeon_id, dungeon_repeat_count, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13)
            """, connection, transaction))
        {
            party.Parameters.Add(new NpgsqlParameter { Value = partyId });
            party.Parameters.Add(new NpgsqlParameter { Value = leaderId });
            party.Parameters.Add(new NpgsqlParameter { Value = safeName });
            party.Parameters.Add(new NpgsqlParameter { Value = profile.ActivityKind });
            party.Parameters.Add(new NpgsqlParameter { Value = profile.NodeId });
            party.Parameters.Add(new NpgsqlParameter { Value = profile.MinValuation });
            party.Parameters.Add(new NpgsqlParameter { Value = profile.IsPublic });
            party.Parameters.Add(new NpgsqlParameter { Value = profile.PvpEnabled });
            party.Parameters.Add(new NpgsqlParameter { Value = (short)profile.Difficulty });
            party.Parameters.Add(new NpgsqlParameter { Value = (short)openSlots });
            party.Parameters.Add(new NpgsqlParameter { Value = profile.DungeonId });
            party.Parameters.Add(new NpgsqlParameter { Value = profile.DungeonRepeatCount });
            party.Parameters.Add(new NpgsqlParameter { Value = now });
            await party.ExecuteNonQueryAsync(cancellationToken);
        }
        int insertedMember;
        await using (var member = new NpgsqlCommand(
            "INSERT INTO social.party_members(player_id, party_id, joined_at) VALUES ($1, $2, $3) ON CONFLICT (player_id) DO NOTHING", connection, transaction))
        {
            member.Parameters.Add(new NpgsqlParameter { Value = leaderId });
            member.Parameters.Add(new NpgsqlParameter { Value = partyId });
            member.Parameters.Add(new NpgsqlParameter { Value = now });
            insertedMember = await member.ExecuteNonQueryAsync(cancellationToken);
        }
        if (insertedMember == 0)
        {
            await transaction.RollbackAsync(cancellationToken);
            if (await GetPartyIdAsync(leaderId, cancellationToken) is { } existingPartyId)
                return existingPartyId;
            throw new InvalidOperationException($"并发建队冲突且未查到既有队伍：playerId={leaderId:D}");
        }
        await using (var clearSeeker = new NpgsqlCommand(
            "DELETE FROM social.party_seekers WHERE player_id = $1", connection, transaction))
        {
            clearSeeker.Parameters.Add(new NpgsqlParameter { Value = leaderId });
            await clearSeeker.ExecuteNonQueryAsync(cancellationToken);
        }
        await using (var clearInvitation = new NpgsqlCommand(
            "DELETE FROM social.party_invitations WHERE invitee_id = $1", connection, transaction))
        {
            clearInvitation.Parameters.Add(new NpgsqlParameter { Value = leaderId });
            await clearInvitation.ExecuteNonQueryAsync(cancellationToken);
        }
        await transaction.CommitAsync(cancellationToken);
        return partyId;
    }

    /// <summary>整体覆盖队伍档案；队伍不存在返回 false。</summary>
    public async ValueTask<bool> TryUpdatePartyProfileAsync(Guid partyId, PartyProfileRecord profile, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        var safeName = Utf8TextSanitizer.SanitizeSingleLine(profile.Name);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            UPDATE social.parties
            SET name = $2, activity_kind = $3, node_id = $4, min_valuation = $5, is_public = $6,
                pvp_enabled = $7, difficulty = $8, dungeon_id = $9, dungeon_repeat_count = $10, updated_at = $11
            WHERE party_id = $1
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = partyId });
        command.Parameters.Add(new NpgsqlParameter { Value = safeName });
        command.Parameters.Add(new NpgsqlParameter { Value = profile.ActivityKind });
        command.Parameters.Add(new NpgsqlParameter { Value = profile.NodeId });
        command.Parameters.Add(new NpgsqlParameter { Value = profile.MinValuation });
        command.Parameters.Add(new NpgsqlParameter { Value = profile.IsPublic });
        command.Parameters.Add(new NpgsqlParameter { Value = profile.PvpEnabled });
        command.Parameters.Add(new NpgsqlParameter { Value = (short)profile.Difficulty });
        command.Parameters.Add(new NpgsqlParameter { Value = profile.DungeonId });
        command.Parameters.Add(new NpgsqlParameter { Value = profile.DungeonRepeatCount });
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        return await command.ExecuteNonQueryAsync(cancellationToken) == 1;
    }

    private const int DouDiZhuSerializableRetryAttempts = 6;
    private static readonly TimeSpan[] DouDiZhuSerializableRetryBackoff =
    [
        TimeSpan.FromMilliseconds(25),
        TimeSpan.FromMilliseconds(75),
        TimeSpan.FromMilliseconds(150),
        TimeSpan.FromMilliseconds(250),
        TimeSpan.FromMilliseconds(400)
    ];

    /// <summary>原子创建全局匹配斗地主牌局：复核三名玩家无活跃牌局且灵石满足十倍底注，同事务预扣担保金并写入检查点。</summary>
    public async ValueTask<DouDiZhuCreateGameResult> TryCreateDouDiZhuGameAsync(DouDiZhuGameState state, CancellationToken cancellationToken = default)
    {
        var requiredEscrow = DouDiZhuRules.GetRequiredStones(state.Tier);
        var assetKeys = state.PlayerIds
            .Distinct()
            .Order()
            .Select(pid => new ParticipationAssetKey(pid, "currency.spirit-stone", string.Empty))
            .ToArray();
        using var assetScope = participationAssets is not null
            ? await participationAssets.AcquireAsync(assetKeys, cancellationToken).ConfigureAwait(false)
            : null;
        var stripes = PlayerCommitGates.StripesFor(state.PlayerIds);
        await PlayerCommitGates.AcquireAllAsync(stripes, cancellationToken);
        try
        {
            EconomyCommitOutcomeUnknownException? unknown = null;
            var escrowIdempotencyKey = $"doudizhu-escrow:{state.GameId:D}";
            var escrowTxId = DeterministicTransactionId(escrowIdempotencyKey);
            for (var attempt = 1; ; attempt++)
            {
                using var confirmation = unknown is null ? null : new CancellationTokenSource(TimeSpan.FromSeconds(10));
                var token = confirmation?.Token ?? cancellationToken;
                try
                {
                    await using var connection = await dataSource.OpenConnectionAsync(token);
                    await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.Serializable, token);
                    var balances = state.PlayerIds.ToDictionary(pid => pid, _ => 0d);
                    await using (var balCmd = new NpgsqlCommand("""
                        SELECT player_id, quantity
                        FROM economy.player_asset_balances
                        WHERE player_id = ANY($1) AND asset_id = 'currency.spirit-stone' AND variant = ''
                        ORDER BY player_id FOR UPDATE
                        """, connection, transaction))
                    {
                        balCmd.Parameters.AddWithValue(state.PlayerIds.Order().ToArray());
                        await using var reader = await balCmd.ExecuteReaderAsync(token);
                        while (await reader.ReadAsync(token)) balances[reader.GetGuid(0)] = reader.GetDouble(1);
                    }

                    if (unknown is not null)
                    {
                        var committedEscrow = await PostgresEconomyRepository.TryLoadCommittedAsync(
                            connection, transaction, escrowIdempotencyKey, token, lockRow: true);
                        if (committedEscrow is not null)
                        {
                            await transaction.RollbackAsync(token);
                            return DouDiZhuCreateGameResult.Ok;
                        }
                        await using var checkCreated = new NpgsqlCommand(
                            "SELECT 1 FROM social.doudizhu_games WHERE game_id = $1 FOR SHARE",
                            connection, transaction);
                        checkCreated.Parameters.AddWithValue(state.GameId);
                        if (await checkCreated.ExecuteScalarAsync(token) is not null)
                        {
                            await transaction.RollbackAsync(token);
                            return DouDiZhuCreateGameResult.Ok;
                        }
                        unknown = null;
                        escrowTxId = Guid.NewGuid();
                    }

                    var busyPlayers = new List<Guid>();
                    await using (var busyCmd = new NpgsqlCommand("""
                        SELECT DISTINCT u.pid
                        FROM social.doudizhu_games g
                        CROSS JOIN LATERAL unnest(g.player_ids) AS u(pid)
                        WHERE g.status = 0
                          AND g.player_ids && $1::uuid[]
                          AND u.pid = ANY($1::uuid[])
                        """, connection, transaction))
                    {
                        busyCmd.Parameters.AddWithValue(state.PlayerIds);
                        await using var reader = await busyCmd.ExecuteReaderAsync(token);
                        while (await reader.ReadAsync(token)) busyPlayers.Add(reader.GetGuid(0));
                    }
                    if (busyPlayers.Count > 0)
                    {
                        await transaction.RollbackAsync(token);
                        return new DouDiZhuCreateGameResult(false, BusyPlayerIds: busyPlayers);
                    }

                    var insufficient = state.PlayerIds.Where(pid => balances[pid] < requiredEscrow).ToArray();
                    if (insufficient.Length > 0)
                    {
                        await transaction.RollbackAsync(token);
                        return new DouDiZhuCreateGameResult(false, InsufficientPlayerIds: insufficient);
                    }

                    var escrowDeltas = state.PlayerIds
                        .Select(pid => new AssetDelta(pid, "currency.spirit-stone", string.Empty, -requiredEscrow))
                        .ToArray();
                    try
                    {
                        await PostgresEconomyRepository.CommitCoreAsync(connection, transaction,
                            new EconomyTransactionRequest(
                                escrowTxId,
                                escrowIdempotencyKey,
                                "doudizhu.escrow",
                                state.PlayerIds[0],
                                escrowDeltas,
                                state.UpdatedAt,
                                JsonSerializer.SerializeToUtf8Bytes(new { state.GameId, state.Tier, state.BaseStake, EscrowedStake = requiredEscrow }, PersistenceJson.Options)),
                            token);
                    }
                    catch (EconomyInsufficientBalanceException)
                    {
                        await transaction.RollbackAsync(token);
                        return new DouDiZhuCreateGameResult(false, InsufficientPlayerIds: state.PlayerIds);
                    }

                    var persistedState = state with { EscrowedStake = requiredEscrow };
                    var json = JsonSerializer.Serialize(persistedState, PersistenceJson.Options);
                    await using (var insertCmd = new NpgsqlCommand("""
                        INSERT INTO social.doudizhu_games(game_id, tier, player_ids, dismissed_by, state, state_version, status, updated_at)
                        VALUES ($1, $2, $3, '{}'::uuid[], $4::jsonb, $5, 0, $6)
                        """, connection, transaction))
                    {
                        insertCmd.Parameters.AddWithValue(persistedState.GameId);
                        insertCmd.Parameters.AddWithValue((short)persistedState.Tier);
                        insertCmd.Parameters.AddWithValue(persistedState.PlayerIds);
                        insertCmd.Parameters.AddWithValue(json);
                        insertCmd.Parameters.AddWithValue(persistedState.Version);
                        insertCmd.Parameters.AddWithValue(persistedState.UpdatedAt);
                        await insertCmd.ExecuteNonQueryAsync(token);
                    }

                    // 清理三名玩家此前残留但尚未点离开的旧终态视图，确保新牌局独占呈现。
                    await using (var dismissOld = new NpgsqlCommand("""
                        DELETE FROM social.doudizhu_games
                        WHERE status = 1 AND player_ids && $1::uuid[]
                          AND (dismissed_by || $1::uuid[]) @> player_ids;
                        """, connection, transaction))
                    {
                        dismissOld.Parameters.AddWithValue(persistedState.PlayerIds);
                        await dismissOld.ExecuteNonQueryAsync(token);
                    }
                    await using (var markOld = new NpgsqlCommand("""
                        UPDATE social.doudizhu_games
                        SET dismissed_by = ARRAY(SELECT DISTINCT unnest(dismissed_by || $1::uuid[]))
                        WHERE status = 1 AND player_ids && $1::uuid[]
                        """, connection, transaction))
                    {
                        markOld.Parameters.AddWithValue(persistedState.PlayerIds);
                        await markOld.ExecuteNonQueryAsync(token);
                    }

                    await PostgresEconomyRepository.CommitTransactionAsync(transaction, escrowTxId, token);
                    return DouDiZhuCreateGameResult.Ok;
                }
                catch (PostgresException ex) when (ex.SqlState is "40001" or "40P01" && attempt < DouDiZhuSerializableRetryAttempts && !cancellationToken.IsCancellationRequested)
                {
                    var jitter = TimeSpan.FromMilliseconds(Random.Shared.Next(0, 25));
                    await Task.Delay(DouDiZhuSerializableRetryBackoff[attempt - 1] + jitter,
                        unknown is null ? cancellationToken : CancellationToken.None);
                }
                catch (EconomyCommitOutcomeUnknownException ex) when (unknown is null)
                {
                    unknown = ex;
                }
                catch (Exception ex) when (unknown is not null)
                {
                    unknown.Data["ConfirmationError"] = ex;
                    throw unknown;
                }
            }
        }
        finally
        {
            PlayerCommitGates.ReleaseAll(stripes);
        }
    }

    /// <summary>读取玩家当前活跃或尚未关闭结算视图的斗地主牌局检查点。</summary>
    public async ValueTask<DouDiZhuGameState?> GetVisibleDouDiZhuGameAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT state::text
            FROM social.doudizhu_games
            WHERE status IN (0, 1)
              AND player_ids @> ARRAY[$1]::uuid[]
              AND NOT (status = 1 AND dismissed_by @> ARRAY[$1]::uuid[])
            ORDER BY status ASC, updated_at DESC
            LIMIT 1
            """, connection);
        command.Parameters.AddWithValue(playerId);
        return await command.ExecuteScalarAsync(cancellationToken) is string json
            ? JsonSerializer.Deserialize<DouDiZhuGameState>(json, PersistenceJson.Options)
            : null;
    }

    /// <summary>判断玩家当前是否处于未结束的活跃斗地主牌局中。</summary>
    public async ValueTask<bool> HasActiveDouDiZhuGameAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT EXISTS(
                SELECT 1 FROM social.doudizhu_games
                WHERE status = 0 AND player_ids @> ARRAY[$1]::uuid[]
            )
            """, connection);
        command.Parameters.AddWithValue(playerId);
        return await command.ExecuteScalarAsync(cancellationToken) is true;
    }

    /// <summary>关闭玩家本人已结束的斗地主赛后结算视图；全员关闭后自动删除终态行。</summary>
    public async ValueTask<bool> TryDismissFinishedDouDiZhuGameAsync(Guid playerId, Guid? gameId = null, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        int affected;
        if (gameId is { } id && id != Guid.Empty)
        {
            await using var update = new NpgsqlCommand("""
                UPDATE social.doudizhu_games
                SET dismissed_by = CASE WHEN dismissed_by @> ARRAY[$1]::uuid[] THEN dismissed_by ELSE array_append(dismissed_by, $1) END
                WHERE game_id = $2 AND status = 1 AND player_ids @> ARRAY[$1]::uuid[]
                """, connection, transaction);
            update.Parameters.AddWithValue(playerId);
            update.Parameters.AddWithValue(id);
            affected = await update.ExecuteNonQueryAsync(cancellationToken);
        }
        else
        {
            await using var update = new NpgsqlCommand("""
                UPDATE social.doudizhu_games
                SET dismissed_by = array_append(dismissed_by, $1)
                WHERE status = 1 AND player_ids @> ARRAY[$1]::uuid[]
                  AND NOT (dismissed_by @> ARRAY[$1]::uuid[])
                """, connection, transaction);
            update.Parameters.AddWithValue(playerId);
            affected = await update.ExecuteNonQueryAsync(cancellationToken);
        }

        if (affected > 0)
        {
            await using var clean = new NpgsqlCommand("""
                DELETE FROM social.doudizhu_games
                WHERE status = 1 AND player_ids @> ARRAY[$1]::uuid[]
                  AND dismissed_by @> player_ids
                """, connection, transaction);
            clean.Parameters.AddWithValue(playerId);
            await clean.ExecuteNonQueryAsync(cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
        return affected > 0;
    }

    /// <summary>列出活跃斗地主牌局，供回合截止看门狗恢复推进。</summary>
    public async ValueTask<IReadOnlyList<DouDiZhuGameState>> ListActiveDouDiZhuGamesAsync(CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("SELECT state::text FROM social.doudizhu_games WHERE status = 0 ORDER BY updated_at ASC LIMIT 500", connection);
        var games = new List<DouDiZhuGameState>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            try
            {
                if (JsonSerializer.Deserialize<DouDiZhuGameState>(reader.GetString(0), PersistenceJson.Options) is { } game)
                    games.Add(game);
            }
            catch (JsonException)
            {
                // 单局状态损坏跳过加载，避免一只坏牌局让 DouDiZhuTurnWatchdog 对全部正常牌局失明。
            }
        }
        return games;
    }

    /// <summary>CAS 保存非终局检查点，操作序号冲突时不覆盖新状态。</summary>
    public async ValueTask<bool> TrySaveDouDiZhuGameAsync(DouDiZhuGameState state, long expectedVersion, CancellationToken cancellationToken = default)
    {
        var json = JsonSerializer.Serialize(state, PersistenceJson.Options);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            UPDATE social.doudizhu_games SET state = $2::jsonb, state_version = $3, updated_at = $4
            WHERE game_id = $1 AND state_version = $5 AND status = 0
            """, connection);
        command.Parameters.AddWithValue(state.GameId);
        command.Parameters.AddWithValue(json);
        command.Parameters.AddWithValue(state.Version);
        command.Parameters.AddWithValue(state.UpdatedAt);
        command.Parameters.AddWithValue(expectedVersion);
        return await command.ExecuteNonQueryAsync(cancellationToken) == 1;
    }

    /// <summary>在同一 Serializable 事务内确认牌局版本、退还十倍托管担保并按有效余额计算零和净输赢，写经济流水与终局检查点。</summary>
    public async ValueTask<bool> TryCommitDouDiZhuGameAsync(DouDiZhuGameState state, long expectedVersion, CancellationToken cancellationToken = default)
    {
        var assetKeys = state.PlayerIds
            .Distinct()
            .Order()
            .Select(pid => new ParticipationAssetKey(pid, "currency.spirit-stone", string.Empty))
            .ToArray();
        using var assetScope = participationAssets is not null
            ? await participationAssets.AcquireAsync(assetKeys, cancellationToken).ConfigureAwait(false)
            : null;
        var stripes = PlayerCommitGates.StripesFor(state.PlayerIds);
        await PlayerCommitGates.AcquireAllAsync(stripes, cancellationToken);
        try
        {
            EconomyCommitOutcomeUnknownException? unknown = null;
            var settleIdempotencyKey = $"doudizhu:{state.GameId:D}";
            var settleTxId = DeterministicTransactionId(settleIdempotencyKey);
            for (var attempt = 1; ; attempt++)
            {
                using var confirmation = unknown is null ? null : new CancellationTokenSource(TimeSpan.FromSeconds(10));
                var token = confirmation?.Token ?? cancellationToken;
                try
                {
                    await using var connection = await dataSource.OpenConnectionAsync(token);
                    await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.Serializable, token);
                    double escrowedStake;
                    await using (var gate = new NpgsqlCommand("SELECT status, state_version, state::text FROM social.doudizhu_games WHERE game_id = $1 FOR UPDATE", connection, transaction))
                    {
                        gate.Parameters.AddWithValue(state.GameId);
                        await using var gateReader = await gate.ExecuteReaderAsync(token);
                        if (!await gateReader.ReadAsync(token))
                        {
                            await gateReader.CloseAsync();
                            await transaction.RollbackAsync(token);
                            return false;
                        }
                        var rowStatus = gateReader.GetInt16(0);
                        var storedVersion = gateReader.GetInt64(1);
                        var storedJson = gateReader.GetString(2);
                        await gateReader.CloseAsync();
                        if (rowStatus == 1)
                        {
                            var confirmedReplay = unknown is not null;
                            await transaction.RollbackAsync(token);
                            return confirmedReplay;
                        }
                        if (unknown is not null)
                        {
                            var committedSettle = await PostgresEconomyRepository.TryLoadCommittedAsync(
                                connection, transaction, settleIdempotencyKey, token, lockRow: true);
                            if (committedSettle is not null)
                            {
                                await transaction.RollbackAsync(token);
                                return true;
                            }
                            unknown = null;
                            settleTxId = Guid.NewGuid();
                        }
                        if (storedVersion != expectedVersion)
                        {
                            await transaction.RollbackAsync(token);
                            return false;
                        }
                        var stored = JsonSerializer.Deserialize<DouDiZhuGameState>(storedJson, PersistenceJson.Options);
                        escrowedStake = stored?.EscrowedStake ?? state.EscrowedStake;
                    }

                    var balances = state.PlayerIds.ToDictionary(playerId => playerId, _ => 0d);
                    await using (var balance = new NpgsqlCommand("""
                        SELECT player_id, quantity FROM economy.player_asset_balances
                        WHERE player_id = ANY($1) AND asset_id = 'currency.spirit-stone' AND variant = ''
                        ORDER BY player_id FOR UPDATE
                        """, connection, transaction))
                    {
                        balance.Parameters.AddWithValue(state.PlayerIds.Order().ToArray());
                        await using var reader = await balance.ExecuteReaderAsync(token);
                        while (await reader.ReadAsync(token)) balances[reader.GetGuid(0)] = reader.GetDouble(1);
                    }
                    var escrowCredit = Math.Max(0d, escrowedStake);
                    var effectiveBalances = state.PlayerIds.Select(playerId => balances[playerId] + escrowCredit).ToArray();
                    var deltas = DouDiZhuGame.CalculateSettlementDeltas(state, effectiveBalances);
                    var settled = state with { SettlementDeltas = deltas, EscrowedStake = escrowCredit };
                    var assetDeltas = state.PlayerIds.Select((playerId, seat) => new AssetDelta(
                            playerId, "currency.spirit-stone", string.Empty, deltas[seat] + escrowCredit))
                        .Where(delta => delta.Delta != 0).ToArray();
                    if (assetDeltas.Length > 0)
                    {
                        var actor = state.PlayerIds[state.WinnerSeat!.Value];
                        await PostgresEconomyRepository.CommitCoreAsync(connection, transaction,
                            new EconomyTransactionRequest(settleTxId, settleIdempotencyKey, "doudizhu.settlement", actor,
                                assetDeltas, state.UpdatedAt, JsonSerializer.SerializeToUtf8Bytes(settled, PersistenceJson.Options)), token);
                    }
                    var json = JsonSerializer.Serialize(settled, PersistenceJson.Options);
                    await using (var update = new NpgsqlCommand("""
                        UPDATE social.doudizhu_games SET state = $2::jsonb, state_version = $3, status = 1, updated_at = $4
                        WHERE game_id = $1 AND state_version = $5 AND status = 0
                        """, connection, transaction))
                    {
                        update.Parameters.AddWithValue(state.GameId);
                        update.Parameters.AddWithValue(json);
                        update.Parameters.AddWithValue(settled.Version);
                        update.Parameters.AddWithValue(settled.UpdatedAt);
                        update.Parameters.AddWithValue(expectedVersion);
                        if (await update.ExecuteNonQueryAsync(token) != 1)
                        {
                            await transaction.RollbackAsync(token);
                            return false;
                        }
                    }
                    await PostgresEconomyRepository.CommitTransactionAsync(transaction, settleTxId, token);
                    return true;
                }
                catch (PostgresException ex) when (ex.SqlState is "40001" or "40P01" && attempt < DouDiZhuSerializableRetryAttempts && !cancellationToken.IsCancellationRequested)
                {
                    var jitter = TimeSpan.FromMilliseconds(Random.Shared.Next(0, 25));
                    await Task.Delay(DouDiZhuSerializableRetryBackoff[attempt - 1] + jitter,
                        unknown is null ? cancellationToken : CancellationToken.None);
                }
                catch (EconomyCommitOutcomeUnknownException ex) when (unknown is null)
                {
                    unknown = ex;
                }
                catch (Exception ex) when (unknown is not null)
                {
                    unknown.Data["ConfirmationError"] = ex;
                    throw unknown;
                }
            }
        }
        finally
        {
            PlayerCommitGates.ReleaseAll(stripes);
        }
    }

    /// <summary>
    /// 原子加队：parties 行 FOR UPDATE 串行化并发加入，事务内以 open_slots 复核满员与互斥；
    /// 成功时同事务清除该玩家的匹配登记与待处理邀请。
    /// </summary>
    public async ValueTask<PartyJoinResult> TryJoinPartyAsync(Guid partyId, Guid playerId, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        int openSlots;
        await using (var gate = new NpgsqlCommand(
            "SELECT open_slots FROM social.parties WHERE party_id = $1 FOR UPDATE", connection, transaction))
        {
            gate.Parameters.Add(new NpgsqlParameter { Value = partyId });
            if (await gate.ExecuteScalarAsync(cancellationToken) is not short slots)
            {
                await transaction.RollbackAsync(cancellationToken);
                return PartyJoinResult.NotFound;
            }
            openSlots = slots;
        }
        int memberCount;
        await using (var count = new NpgsqlCommand(
            "SELECT count(*) + count(*) FILTER (WHERE bring_yuanshen) FROM social.party_members WHERE party_id = $1", connection, transaction))
        {
            count.Parameters.Add(new NpgsqlParameter { Value = partyId });
            memberCount = Convert.ToInt32(await count.ExecuteScalarAsync(cancellationToken));
        }
        if (memberCount >= openSlots)
        {
            await transaction.RollbackAsync(cancellationToken);
            return PartyJoinResult.Full;
        }
        int inserted;
        await using (var insert = new NpgsqlCommand("""
            INSERT INTO social.party_members(player_id, party_id, joined_at)
            VALUES ($1, $2, $3)
            ON CONFLICT (player_id) DO NOTHING
            """, connection, transaction))
        {
            insert.Parameters.Add(new NpgsqlParameter { Value = playerId });
            insert.Parameters.Add(new NpgsqlParameter { Value = partyId });
            insert.Parameters.Add(new NpgsqlParameter { Value = now });
            inserted = await insert.ExecuteNonQueryAsync(cancellationToken);
        }
        if (inserted == 0)
        {
            await transaction.RollbackAsync(cancellationToken);
            return PartyJoinResult.AlreadyInParty;
        }
        // 入队副作用清理拆成两条独立命令：Npgsql 自动 prepare 不接受多语句命令。
        await using (var clearSeeker = new NpgsqlCommand(
            "DELETE FROM social.party_seekers WHERE player_id = $1", connection, transaction))
        {
            clearSeeker.Parameters.Add(new NpgsqlParameter { Value = playerId });
            await clearSeeker.ExecuteNonQueryAsync(cancellationToken);
        }
        await using (var clearInvitation = new NpgsqlCommand(
            "DELETE FROM social.party_invitations WHERE invitee_id = $1", connection, transaction))
        {
            clearInvitation.Parameters.Add(new NpgsqlParameter { Value = playerId });
            await clearInvitation.ExecuteNonQueryAsync(cancellationToken);
        }
        await transaction.CommitAsync(cancellationToken);
        return PartyJoinResult.Joined;
    }

    /// <summary>解散队伍：删除 parties 行（成员/邀请级联、聊天链接置空），返回解散前成员列表。</summary>
    public async ValueTask<IReadOnlyList<PartyMemberRecord>?> DisbandPartyAsync(Guid partyId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using (var gate = new NpgsqlCommand("SELECT party_id FROM social.parties WHERE party_id = $1 FOR UPDATE", connection, transaction))
        {
            gate.Parameters.AddWithValue(partyId);
            if (await gate.ExecuteScalarAsync(cancellationToken) is null)
            {
                await transaction.RollbackAsync(cancellationToken);
                return null;
            }
        }
        var members = new List<PartyMemberRecord>();
        await using (var collect = new NpgsqlCommand("""
            SELECT m.player_id, p.display_name, m.ready
            FROM social.party_members m JOIN identity.players p ON p.player_id = m.player_id
            WHERE m.party_id = $1
            """, connection, transaction))
        {
            collect.Parameters.Add(new NpgsqlParameter { Value = partyId });
            await using var reader = await collect.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                members.Add(new PartyMemberRecord(reader.GetGuid(0), reader.GetString(1), reader.GetBoolean(2)));
        }
        int deleted;
        await using (var remove = new NpgsqlCommand(
            "DELETE FROM social.parties WHERE party_id = $1", connection, transaction))
        {
            remove.Parameters.Add(new NpgsqlParameter { Value = partyId });
            deleted = await remove.ExecuteNonQueryAsync(cancellationToken);
        }
        if (deleted == 0)
        {
            await transaction.RollbackAsync(cancellationToken);
            return null;
        }
        await transaction.CommitAsync(cancellationToken);
        return members;
    }

    /// <summary>移除指定队伍中的成员行；该成员不在此队伍返回 false。</summary>
    public async ValueTask<bool> TryKickPartyMemberAsync(Guid partyId, Guid playerId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using (var gate = new NpgsqlCommand("SELECT party_id FROM social.parties WHERE party_id = $1 FOR UPDATE", connection, transaction))
        {
            gate.Parameters.AddWithValue(partyId);
            if (await gate.ExecuteScalarAsync(cancellationToken) is null)
            {
                await transaction.RollbackAsync(cancellationToken);
                return false;
            }
        }
        await using var command = new NpgsqlCommand("""
            DELETE FROM social.party_members
            WHERE player_id = $1 AND party_id = $2
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        command.Parameters.Add(new NpgsqlParameter { Value = partyId });
        var deleted = await command.ExecuteNonQueryAsync(cancellationToken) > 0;
        await transaction.CommitAsync(cancellationToken);
        return deleted;
    }

    /// <summary>移除玩家队伍成员行。</summary>
    public async ValueTask<bool> TryRemovePartyMemberAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        var outcome = await LeaveOrRemovePartyMemberAtomicAsync(playerId, cancellationToken);
        return outcome.Removed;
    }

    /// <inheritdoc />
    public async ValueTask<PartyMemberRemovalResult> LeaveOrRemovePartyMemberAtomicAsync(
        Guid playerId, CancellationToken cancellationToken = default, DateTimeOffset? offlineCutoff = null)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        Guid partyId;
        await using (var member = new NpgsqlCommand("SELECT party_id FROM social.party_members WHERE player_id = $1", connection, transaction))
        {
            member.Parameters.AddWithValue(playerId);
            if (await member.ExecuteScalarAsync(cancellationToken) is not Guid id)
            {
                await transaction.RollbackAsync(cancellationToken);
                return new PartyMemberRemovalResult(false, Guid.Empty, [], false, null);
            }
            partyId = id;
        }
        Guid leaderId;
        await using (var gate = new NpgsqlCommand("SELECT leader_id FROM social.parties WHERE party_id = $1 FOR UPDATE", connection, transaction))
        {
            gate.Parameters.AddWithValue(partyId);
            if (await gate.ExecuteScalarAsync(cancellationToken) is not Guid currentLeader)
            {
                await transaction.RollbackAsync(cancellationToken);
                return new PartyMemberRemovalResult(false, Guid.Empty, [], false, null);
            }
            leaderId = currentLeader;
        }
        int deleted;
        if (offlineCutoff is { } cutoff)
        {
            await using var command = new NpgsqlCommand("""
                DELETE FROM social.party_members m
                USING game.player_projection p
                WHERE m.player_id = $1
                  AND m.party_id = $2
                  AND p.player_id = m.player_id
                  AND p.offline_since < CASE
                        WHEN p.monthly_card_expires_at IS NOT NULL AND p.monthly_card_expires_at > p.offline_since
                            THEN $3 - interval '24 hours'
                        ELSE $3
                      END
                  AND p.presence <> 'online'
                """, connection, transaction);
            command.Parameters.AddWithValue(playerId);
            command.Parameters.AddWithValue(partyId);
            command.Parameters.AddWithValue(cutoff);
            deleted = await command.ExecuteNonQueryAsync(cancellationToken);
        }
        else
        {
            await using var command = new NpgsqlCommand(
                "DELETE FROM social.party_members WHERE player_id = $1 AND party_id = $2", connection, transaction);
            command.Parameters.AddWithValue(playerId);
            command.Parameters.AddWithValue(partyId);
            deleted = await command.ExecuteNonQueryAsync(cancellationToken);
        }
        if (deleted == 0)
        {
            await transaction.RollbackAsync(cancellationToken);
            return new PartyMemberRemovalResult(false, partyId, [], false, null);
        }

        var remaining = new List<Guid>();
        await using (var remCmd = new NpgsqlCommand("""
            SELECT player_id
            FROM social.party_members
            WHERE party_id = $1
            ORDER BY joined_at ASC, player_id ASC
            FOR UPDATE
            """, connection, transaction))
        {
            remCmd.Parameters.AddWithValue(partyId);
            await using var reader = await remCmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                remaining.Add(reader.GetGuid(0));
        }

        if (remaining.Count == 0)
        {
            await using var deleteParty = new NpgsqlCommand(
                "DELETE FROM social.parties WHERE party_id = $1", connection, transaction);
            deleteParty.Parameters.AddWithValue(partyId);
            await deleteParty.ExecuteNonQueryAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return new PartyMemberRemovalResult(true, partyId, [], true, null);
        }

        var nextLeaderId = leaderId;
        if (!remaining.Contains(leaderId))
        {
            nextLeaderId = remaining[0];
            await using var transfer = new NpgsqlCommand(
                "UPDATE social.parties SET leader_id = $2, updated_at = now() WHERE party_id = $1", connection, transaction);
            transfer.Parameters.AddWithValue(partyId);
            transfer.Parameters.AddWithValue(nextLeaderId);
            await transfer.ExecuteNonQueryAsync(cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
        return new PartyMemberRemovalResult(true, partyId, remaining, false, nextLeaderId);
    }

    /// <summary>列出公开队伍（含成员与道号）；目标类型/地图为空串表示不限；按创建时间倒序。</summary>
    public async ValueTask<IReadOnlyList<PartyRecord>> ListPublicPartiesAsync(string activityKind, string nodeId, int limit, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var parties = new List<(PartyRecord Seed, List<PartyMemberRecord> Members)>();
        await using (var command = new NpgsqlCommand("""
            SELECT p.party_id, p.leader_id, p.name, p.activity_kind, p.node_id, p.min_valuation, p.is_public, p.pvp_enabled, p.created_at, p.open_slots, p.difficulty, p.dungeon_id, p.dungeon_repeat_count
            FROM social.parties p
            WHERE p.is_public
              AND ($1 = '' OR $1 = 'any' OR p.activity_kind = 'any' OR p.activity_kind = $1)
              AND ($2 = '' OR p.node_id = $2)
              AND EXISTS (SELECT 1 FROM social.party_members m WHERE m.party_id = p.party_id)
            ORDER BY p.created_at DESC
            LIMIT $3
            """, connection))
        {
            command.Parameters.Add(new NpgsqlParameter { Value = activityKind });
            command.Parameters.Add(new NpgsqlParameter { Value = nodeId });
            command.Parameters.Add(new NpgsqlParameter { Value = limit });
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var profile = new PartyProfileRecord(
                    reader.GetString(2), reader.GetString(3), reader.GetString(4),
                    reader.GetDouble(5), reader.GetBoolean(6), reader.GetBoolean(7), reader.GetInt16(10),
                    reader.GetString(11), reader.GetInt32(12));
                parties.Add((new PartyRecord(
                    reader.GetGuid(0), reader.GetGuid(1), profile,
                    reader.GetFieldValue<DateTimeOffset>(8), [], reader.GetInt16(9)), []));
            }
        }
        if (parties.Count == 0) return [];
        var ids = parties.Select(p => p.Seed.PartyId).ToArray();
        var membersByParty = parties.ToDictionary(p => p.Seed.PartyId, p => p.Members);
        await using (var command = new NpgsqlCommand("""
            SELECT m.party_id, m.player_id, p.display_name, m.ready, m.assist_mode, m.bring_yuanshen
            FROM social.party_members m
            JOIN identity.players p ON p.player_id = m.player_id
            WHERE m.party_id = ANY($1)
            ORDER BY m.party_id, m.joined_at, m.player_id
            """, connection))
        {
            command.Parameters.Add(new NpgsqlParameter { Value = ids });
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                membersByParty[reader.GetGuid(0)].Add(new PartyMemberRecord(reader.GetGuid(1), reader.GetString(2), reader.GetBoolean(3), reader.GetBoolean(4), BringYuanshen: reader.GetBoolean(5)));
        }
        return parties
            .Select(p => p.Seed with { Members = p.Members })
            .ToArray();
    }

    /// <summary>写入或覆盖玩家的匹配登记。</summary>
    public async ValueTask UpsertPartySeekerAsync(Guid playerId, string activityKind, string nodeId, double minValuation, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            INSERT INTO social.party_seekers(player_id, activity_kind, node_id, min_valuation, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $5)
            ON CONFLICT (player_id) DO UPDATE
            SET activity_kind = EXCLUDED.activity_kind,
                node_id = EXCLUDED.node_id,
                min_valuation = EXCLUDED.min_valuation,
                updated_at = EXCLUDED.updated_at
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        command.Parameters.Add(new NpgsqlParameter { Value = activityKind });
        command.Parameters.Add(new NpgsqlParameter { Value = nodeId });
        command.Parameters.Add(new NpgsqlParameter { Value = minValuation });
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>撤下玩家的匹配登记。</summary>
    public async ValueTask<bool> TryClearPartySeekerAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            "DELETE FROM social.party_seekers WHERE player_id = $1", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        return await command.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    /// <summary>读取玩家的匹配登记；未登记返回 null。</summary>
    public async ValueTask<PartySeekerRecord?> GetPartySeekerAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT s.activity_kind, s.node_id, s.min_valuation, s.created_at
            FROM social.party_seekers s WHERE s.player_id = $1
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken)) return null;
        return new PartySeekerRecord(
            playerId, string.Empty, reader.GetString(0), reader.GetString(1),
            reader.GetDouble(2), reader.GetFieldValue<DateTimeOffset>(3));
    }

    /// <summary>列出匹配中散人（排除已在队伍中的滞留登记）；目标类型/地图为空串表示不限。</summary>
    public async ValueTask<IReadOnlyList<PartySeekerRecord>> ListPartySeekersAsync(string activityKind, string nodeId, int limit, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var seekers = new List<PartySeekerRecord>();
        await using var command = new NpgsqlCommand("""
            SELECT s.player_id, p.display_name, s.activity_kind, s.node_id, s.min_valuation, s.created_at
            FROM social.party_seekers s
            JOIN identity.players p ON p.player_id = s.player_id
            WHERE ($1 = '' OR $1 = 'any' OR s.activity_kind = 'any' OR s.activity_kind = $1)
              AND ($2 = '' OR s.node_id = $2)
              AND NOT EXISTS (SELECT 1 FROM social.party_members m WHERE m.player_id = s.player_id)
            ORDER BY s.created_at DESC
            LIMIT $3
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = activityKind });
        command.Parameters.Add(new NpgsqlParameter { Value = nodeId });
        command.Parameters.Add(new NpgsqlParameter { Value = limit });
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            seekers.Add(new PartySeekerRecord(
                reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetString(3),
                reader.GetDouble(4), reader.GetFieldValue<DateTimeOffset>(5)));
        }
        return seekers;
    }

    /// <summary>成员全部离开后删除空队伍记录。</summary>
    public async ValueTask DeletePartyIfEmptyAsync(Guid partyId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            DELETE FROM social.parties
            WHERE party_id = $1 AND NOT EXISTS (SELECT 1 FROM social.party_members WHERE party_id = $1)
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = partyId });
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>写入或覆盖玩家的待处理队伍邀请（每名玩家最多一条）。</summary>
    public async ValueTask UpsertPartyInvitationAsync(Guid partyId, Guid inviteeId, Guid inviterId, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            INSERT INTO social.party_invitations(invitee_id, party_id, inviter_id, created_at)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (invitee_id) DO UPDATE
                SET party_id = EXCLUDED.party_id, inviter_id = EXCLUDED.inviter_id, created_at = EXCLUDED.created_at
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = inviteeId });
        command.Parameters.Add(new NpgsqlParameter { Value = partyId });
        command.Parameters.Add(new NpgsqlParameter { Value = inviterId });
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>读取玩家待处理队伍邀请（含邀请人道号与队伍名）。</summary>
    public async ValueTask<PartyInvitationRecord?> GetPartyInvitationAsync(Guid inviteeId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT i.party_id, i.inviter_id, p.display_name, COALESCE(pt.name, '')
            FROM social.party_invitations i
            JOIN identity.players p ON p.player_id = i.inviter_id
            LEFT JOIN social.parties pt ON pt.party_id = i.party_id
            WHERE i.invitee_id = $1
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = inviteeId });
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken)
            ? new PartyInvitationRecord(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3))
            : null;
    }

    /// <summary>清除玩家的待处理队伍邀请。</summary>
    public async ValueTask<bool> TryClearPartyInvitationAsync(Guid inviteeId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            "DELETE FROM social.party_invitations WHERE invitee_id = $1", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = inviteeId });
        return await command.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    /// <summary>把队伍队长位移交给指定成员（队长离开时调用）。</summary>
    public async ValueTask TryTransferPartyLeaderAsync(Guid partyId, Guid leaderId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            "UPDATE social.parties SET leader_id = $2 WHERE party_id = $1", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = partyId });
        command.Parameters.Add(new NpgsqlParameter { Value = leaderId });
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <inheritdoc />
    public async ValueTask<bool> TrySetPartyMemberReadyAsync(Guid playerId, Guid partyId, Guid preparationGeneration,
        bool ready, PlayerLoadoutPresetConfig? preset, bool bringYuanshen = false, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        // 与加队、缩槽共用同一队伍行锁；拿锁后再读取占用，避免同一空位被重复认领。
        await using var gate = new NpgsqlCommand("SELECT open_slots FROM social.parties WHERE party_id = $1 FOR UPDATE", connection, transaction);
        gate.Parameters.AddWithValue(partyId);
        if (await gate.ExecuteScalarAsync(cancellationToken) is not short slots) return false;
        await using var command = new NpgsqlCommand("""
            UPDATE social.party_members
            SET ready = $4,
                bring_yuanshen = CASE WHEN NOT $4 THEN false WHEN ready THEN bring_yuanshen ELSE $6 END,
                preparation_generation = CASE WHEN $4 THEN preparation_generation ELSE gen_random_uuid() END,
                ready_preset = CASE WHEN NOT $4 THEN NULL WHEN ready THEN ready_preset ELSE $5 END
            WHERE player_id = $1 AND party_id = $2 AND preparation_generation = $3
              AND (ready OR NOT $6 OR (SELECT count(*) + count(*) FILTER (WHERE bring_yuanshen)
                   FROM social.party_members WHERE party_id = $2) < $7)
            """, connection, transaction);
        command.Parameters.AddWithValue(playerId);
        command.Parameters.AddWithValue(partyId);
        command.Parameters.AddWithValue(preparationGeneration);
        command.Parameters.AddWithValue(ready);
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Jsonb,
            Value = preset is null ? DBNull.Value : JsonSerializer.Serialize(preset, PersistenceJson.Options) });
        command.Parameters.AddWithValue(bringYuanshen);
        command.Parameters.AddWithValue(slots);
        var updated = await command.ExecuteNonQueryAsync(cancellationToken) > 0;
        await transaction.CommitAsync(cancellationToken);
        return updated;
    }

    /// <summary>宿主测试装配可按当前名册提交无配装就绪；网络请求必须携带客户端观察到的代次。</summary>
    public async ValueTask<bool> TrySetPartyMemberReadyAsync(Guid playerId, bool ready, CancellationToken cancellationToken = default)
    {
        await using var command = dataSource.CreateCommand(
            "SELECT party_id, preparation_generation FROM social.party_members WHERE player_id = $1");
        command.Parameters.AddWithValue(playerId);
        Guid partyId, generation;
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
        {
            if (!await reader.ReadAsync(cancellationToken)) return false;
            partyId = reader.GetGuid(0);
            generation = reader.GetGuid(1);
        }
        return await TrySetPartyMemberReadyAsync(playerId, partyId, generation, ready, null, false, cancellationToken);
    }

    /// <summary>切换本人秘境助战模式开关（party.assist）。</summary>
    public async ValueTask<bool> TrySetPartyMemberAssistAsync(Guid playerId, bool assistMode, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            "UPDATE social.party_members SET assist_mode = $2 WHERE player_id = $1", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        command.Parameters.Add(new NpgsqlParameter { Value = assistMode });
        return await command.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    /// <summary>
    /// 调整开启槽位：parties 行 FOR UPDATE 串行化与加入/退出并发，
    /// 锁内复核 2~5 区间与「不得低于当前队员数」不变量。
    /// </summary>
    public async ValueTask<bool> TryUpdatePartyOpenSlotsAsync(Guid partyId, int openSlots, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        if (openSlots < 2 || openSlots > 5) return false;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using (var gate = new NpgsqlCommand(
            "SELECT 1 FROM social.parties WHERE party_id = $1 FOR UPDATE", connection, transaction))
        {
            gate.Parameters.Add(new NpgsqlParameter { Value = partyId });
            if (await gate.ExecuteScalarAsync(cancellationToken) is null)
            {
                await transaction.RollbackAsync(cancellationToken);
                return false;
            }
        }
        int memberCount;
        await using (var count = new NpgsqlCommand(
            "SELECT count(*) + count(*) FILTER (WHERE bring_yuanshen) FROM social.party_members WHERE party_id = $1", connection, transaction))
        {
            count.Parameters.Add(new NpgsqlParameter { Value = partyId });
            memberCount = Convert.ToInt32(await count.ExecuteScalarAsync(cancellationToken));
        }
        // 收窄不得低于当前人数：这是领域不变量而非裁剪——拒绝而非逐出。
        if (openSlots < memberCount)
        {
            await transaction.RollbackAsync(cancellationToken);
            return false;
        }
        await using (var update = new NpgsqlCommand(
            "UPDATE social.parties SET open_slots = $2, updated_at = $3 WHERE party_id = $1", connection, transaction))
        {
            update.Parameters.Add(new NpgsqlParameter { Value = partyId });
            update.Parameters.Add(new NpgsqlParameter { Value = (short)openSlots });
            update.Parameters.Add(new NpgsqlParameter { Value = now });
            await update.ExecuteNonQueryAsync(cancellationToken);
        }
        await transaction.CommitAsync(cancellationToken);
        return true;
    }

    /// <summary>按会话 ID 读取讨伐会话行（含已散场行）。</summary>
    public async ValueTask<PartySessionRecord?> GetPartySessionAsync(string sessionId, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(sessionId)) return null;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT session_id, party_id, spec::text, started_at, ended_at, end_reason
            FROM social.party_sessions WHERE session_id = $1
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = sessionId });
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? ReadPartySession(reader) : null;
    }

    /// <summary>读取队伍当前活跃讨伐会话。</summary>
    public async ValueTask<PartySessionRecord?> GetActivePartySessionAsync(Guid partyId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT session_id, party_id, spec::text, started_at, ended_at, end_reason
            FROM social.party_sessions WHERE party_id = $1 AND ended_at IS NULL
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = partyId });
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? ReadPartySession(reader) : null;
    }

    /// <summary>列出全部未散场的讨伐会话；复用 <see cref="ReadPartySession"/> 浅层解析。
    /// 浅层必需键缺失的行（异构/损坏 spec）不进入讨伐对账，由会话宿主自身的读路径裁决。</summary>
    public async ValueTask<IReadOnlyList<PartySessionRecord>> ListActivePartySessionsAsync(CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT session_id, party_id, spec::text, started_at, ended_at, end_reason
            FROM social.party_sessions
            WHERE ended_at IS NULL
              AND spec ? 'members' AND spec ? 'encounterId' AND spec ? 'nodeId'
            ORDER BY started_at ASC
            LIMIT 500
            """, connection);
        var result = new List<PartySessionRecord>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            result.Add(ReadPartySession(reader));
        return result;
    }

    /// <summary>批量读取玩家投影节点；无投影行或正在迁地（current_node_id 为 NULL）的玩家缺席。</summary>
    public async ValueTask<IReadOnlyDictionary<Guid, string>> GetPlayerNodeMapAsync(IReadOnlyCollection<Guid> playerIds, CancellationToken cancellationToken = default)
    {
        var map = new Dictionary<Guid, string>();
        if (playerIds.Count == 0) return map;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT player_id, current_node_id
            FROM game.player_projection
            WHERE player_id = ANY($1) AND current_node_id IS NOT NULL
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerIds.ToArray() });
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            map[reader.GetGuid(0)] = reader.GetString(1);
        return map;
    }

    /// <summary>
    /// 48h 离线逐出：offline_since 口径=「真实断线锚点」（冷挂机补算与强拉改写不影响该列），
    /// presence='online' 兜底防删——投影在线标记与实际连接脱节的窗口期不误逐。
    /// </summary>
    public async ValueTask<IReadOnlyList<PartyMemberEviction>> DeleteInactivePartyMembersAsync(DateTimeOffset cutoff, CancellationToken cancellationToken = default)
    {
        var candidates = new List<PartyMemberEviction>();
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        await using (var command = new NpgsqlCommand("""
            SELECT m.player_id, m.party_id
            FROM social.party_members m
            JOIN game.player_projection p ON m.player_id = p.player_id
            WHERE p.offline_since < CASE
                    WHEN p.monthly_card_expires_at IS NOT NULL AND p.monthly_card_expires_at > p.offline_since
                        THEN $1 - interval '24 hours'
                    ELSE $1
                  END
              AND p.presence <> 'online'
            ORDER BY m.party_id, m.joined_at ASC, m.player_id ASC
            """, connection))
        {
            command.Parameters.Add(new NpgsqlParameter { Value = cutoff });
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                candidates.Add(new PartyMemberEviction(reader.GetGuid(0), reader.GetGuid(1)));
        }
        if (candidates.Count == 0) return [];

        var evicted = new List<PartyMemberEviction>();
        foreach (var candidate in candidates)
        {
            var removal = await LeaveOrRemovePartyMemberAtomicAsync(candidate.PlayerId, cancellationToken, offlineCutoff: cutoff);
            if (removal.Removed)
                evicted.Add(new PartyMemberEviction(candidate.PlayerId, removal.PartyId));
        }
        return evicted;
    }

    /// <inheritdoc />
    public async ValueTask<int> CountOfflineIdlePlayersAsync(DateTimeOffset cutoff, IReadOnlyCollection<Guid> onlinePlayerIds, CancellationToken cancellationToken = default)
    {
        var counts = await CountOfflinePlayersAsync(cutoff, onlinePlayerIds, cancellationToken);
        return counts.IdleOffline;
    }

    /// <inheritdoc />
    public async ValueTask<OfflinePlayerCounts> CountOfflinePlayersAsync(DateTimeOffset cutoff, IReadOnlyCollection<Guid> onlinePlayerIds, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var hasOnline = onlinePlayerIds.Count > 0;
        var sql = hasOnline
            ? """
              SELECT
                  count(*) FILTER (WHERE NOT (p.player_id = ANY($2))),
                  count(*) FILTER (WHERE j.offline_since IS NOT NULL AND j.offline_since >= CASE
                        WHEN j.monthly_card_expires_at IS NOT NULL AND j.monthly_card_expires_at > j.offline_since
                            THEN $1 - interval '24 hours'
                        ELSE $1
                      END AND NOT (p.player_id = ANY($2)))
              FROM identity.players p
              LEFT JOIN game.player_projection j ON j.player_id = p.player_id AND j.presence <> 'suspended'
              WHERE p.status = 1
              """
            : """
              SELECT
                  count(*),
                  count(*) FILTER (WHERE j.offline_since IS NOT NULL AND j.offline_since >= CASE
                        WHEN j.monthly_card_expires_at IS NOT NULL AND j.monthly_card_expires_at > j.offline_since
                            THEN $1 - interval '24 hours'
                        ELSE $1
                      END)
              FROM identity.players p
              LEFT JOIN game.player_projection j ON j.player_id = p.player_id AND j.presence <> 'suspended'
              WHERE p.status = 1
              """;
        await using var command = new NpgsqlCommand(sql, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = cutoff });
        if (hasOnline)
            command.Parameters.Add(new NpgsqlParameter { Value = onlinePlayerIds.ToArray() });
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        if (await reader.ReadAsync(cancellationToken))
        {
            var total = reader.GetInt64(0);
            var idle = reader.GetInt64(1);
            return new OfflinePlayerCounts((int)total, (int)idle);
        }
        return new OfflinePlayerCounts(0, 0);
    }

    /// <summary>
    /// 会话行 → 领域可读记录：spec jsonb 只解析浅层字段（encounterId/nodeId/members[].playerId），
    /// 成员冻结面板整体不还原——规格真源在行动队列绑定内，本表是裁决/对账镜像。
    /// 载荷缺字段属于数据损坏，抛 InvalidDataException 快速失败。
    /// </summary>
    private static PartySessionRecord ReadPartySession(NpgsqlDataReader reader)
    {
        var spec = reader.GetString(2);
        using var document = JsonDocument.Parse(spec);
        var root = document.RootElement;
        var members = new List<Guid>();
        foreach (var member in root.GetProperty("members").EnumerateArray())
        {
            if (!member.TryGetProperty("playerId", out var id) || !Guid.TryParse(id.GetString(), out var memberId))
                throw new InvalidDataException("组队会话规格 members[].playerId 缺失或非法。");
            if (!members.Contains(memberId)) members.Add(memberId);
        }
        var encounterId = root.GetProperty("encounterId").GetString();
        var nodeId = root.GetProperty("nodeId").GetString();
        if (string.IsNullOrEmpty(encounterId) || string.IsNullOrEmpty(nodeId))
            throw new InvalidDataException("组队会话规格缺 encounterId/nodeId。");
        return new PartySessionRecord(
            reader.GetString(0),
            reader.GetGuid(1),
            encounterId,
            nodeId,
            reader.GetFieldValue<DateTimeOffset>(3),
            members,
            spec,
            reader.IsDBNull(4) ? null : reader.GetFieldValue<DateTimeOffset>(4),
            reader.IsDBNull(5) ? null : reader.GetString(5),
            root.TryGetProperty("pvpEnabled", out var pvp) && pvp.ValueKind == JsonValueKind.True,
            root.TryGetProperty("difficulty", out var diff) && diff.TryGetInt32(out var d) ? d : 0,
            root.TryGetProperty("dungeonId", out var did) && did.ValueKind == JsonValueKind.String ? did.GetString() : null,
            root.TryGetProperty("dungeonRepeatCount", out var drc) && drc.TryGetInt32(out var rc) ? rc : 1);
    }

    /// <summary>
    /// 在事务内把一条待处理申请流转到目标状态：必须命中 (requester, target, pending)，
    /// 否则返回 false 由调用方回滚，杜绝重复接受/越权处理。
    /// </summary>
    private static async ValueTask<bool> TryClosePendingRequestAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid requesterId,
        Guid targetId,
        string status,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand("""
            UPDATE social.friend_requests
            SET status = $3, updated_at = $4
            WHERE requester_id = $1 AND target_id = $2 AND status = 'pending'
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = requesterId });
        command.Parameters.Add(new NpgsqlParameter { Value = targetId });
        command.Parameters.Add(new NpgsqlParameter { Value = status });
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        return await command.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    private static Guid DeterministicTransactionId(string key)
    {
        Span<byte> hash = stackalloc byte[32];
        System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(key), hash);
        return new Guid(hash[..16]);
    }
}
