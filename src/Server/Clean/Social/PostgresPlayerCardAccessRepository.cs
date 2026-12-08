using Npgsql;

namespace Server.Clean.Social;

/// <summary>角色名片访问例外账号的 Ops 展示行。</summary>
public sealed record PlayerCardAccessAccountRow(
    Guid AccountId,
    Guid PlayerId,
    string LoginName,
    string DisplayName,
    long PlayerSeq,
    string Note,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt);

/// <summary>角色名片访问例外写入结果。</summary>
public sealed record PlayerCardAccessUpsertResult(bool Created, PlayerCardAccessAccountRow Row);

/// <summary>
/// 角色名片「完全隐藏」查看例外的数据库动态配置仓储。
/// 真实账号名单只存 PostgreSQL；名片查询按需直读当前值，Ops 调整后无需重启。
/// </summary>
public sealed class PostgresPlayerCardAccessRepository(NpgsqlDataSource dataSource)
{
    /// <summary>判定会话账号当前是否拥有完全隐藏查看例外。</summary>
    public async ValueTask<bool> HasAccessAsync(Guid accountId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var command = new NpgsqlCommand(
            "SELECT EXISTS (SELECT 1 FROM social.player_card_access_accounts WHERE account_id = $1)", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = accountId });
        return await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is true;
    }

    /// <summary>列出当前全部例外账号及身份展示信息。</summary>
    public async ValueTask<IReadOnlyList<PlayerCardAccessAccountRow>> ListAsync(CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var command = new NpgsqlCommand("""
            SELECT access.account_id,
                   p.player_id,
                   a.login_normalized,
                   p.display_name,
                   p.player_seq,
                   access.note,
                   access.created_at,
                   access.updated_at
            FROM social.player_card_access_accounts access
            JOIN identity.accounts a ON a.account_id = access.account_id
            JOIN identity.players p ON p.account_id = a.account_id
            ORDER BY p.player_seq
            """, connection);
        var rows = new List<PlayerCardAccessAccountRow>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            rows.Add(ReadRow(reader));
        return rows;
    }

    /// <summary>按账号/玩家 UUID、角色序号、登录名或道号解析有效账号。</summary>
    public async ValueTask<PlayerCardAccessAccountRow?> ResolveAccountAsync(string target, CancellationToken cancellationToken = default)
    {
        var trimmed = target.Trim();
        if (trimmed.Length == 0) return null;

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var command = new NpgsqlCommand { Connection = connection };
        string sql;
        if (Guid.TryParse(trimmed, out var guid))
        {
            sql = "a.account_id = $1 OR p.player_id = $1";
            command.Parameters.Add(new NpgsqlParameter { Value = guid });
        }
        else if (trimmed.StartsWith('#') && long.TryParse(trimmed.AsSpan(1), out var seq) && seq > 0)
        {
            sql = "p.player_seq = $1";
            command.Parameters.Add(new NpgsqlParameter { Value = seq });
        }
        else
        {
            sql = "a.login_normalized = $1 OR p.display_name_normalized = $2";
            command.Parameters.Add(new NpgsqlParameter { Value = trimmed.ToLowerInvariant() });
            command.Parameters.Add(new NpgsqlParameter { Value = PostgresAccountRepository.NormalizeNameForLookup(trimmed) });
        }

        command.CommandText = $"""
            SELECT a.account_id,
                   p.player_id,
                   a.login_normalized,
                   p.display_name,
                   p.player_seq,
                   '' AS note,
                   a.created_at,
                   a.updated_at
            FROM identity.accounts a
            JOIN identity.players p ON p.account_id = a.account_id
            WHERE a.status = 1 AND p.status = 1 AND ({sql})
            ORDER BY p.player_seq
            LIMIT 1
            """;
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false) ? ReadRow(reader) : null;
    }

    /// <summary>新增或更新例外账号备注；目标必须能解析为有效账号。</summary>
    public async ValueTask<PlayerCardAccessUpsertResult?> UpsertAsync(string target, string? note, CancellationToken cancellationToken = default)
    {
        var sanitizedTarget = Domain.Common.Utf8TextSanitizer.SanitizeSingleLine(target);
        var resolved = await ResolveAccountAsync(sanitizedTarget, cancellationToken).ConfigureAwait(false);
        if (resolved is null) return null;
        var normalizedNote = Domain.Common.Utf8TextSanitizer.SanitizeSingleLine(note);
        if (normalizedNote.Length > 120)
            throw new InvalidOperationException("备注不能超过 120 个字符。");

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        bool exists;
        await using (var existsCommand = new NpgsqlCommand(
            "SELECT EXISTS (SELECT 1 FROM social.player_card_access_accounts WHERE account_id = $1)", connection))
        {
            existsCommand.Parameters.Add(new NpgsqlParameter { Value = resolved.AccountId });
            exists = await existsCommand.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is true;
        }

        var now = DateTimeOffset.UtcNow;
        await using (var write = new NpgsqlCommand("""
            INSERT INTO social.player_card_access_accounts(account_id, note, created_at, updated_at)
            VALUES ($1, $2, $3, $3)
            ON CONFLICT (account_id) DO UPDATE
            SET note = EXCLUDED.note, updated_at = EXCLUDED.updated_at
            """, connection))
        {
            write.Parameters.Add(new NpgsqlParameter { Value = resolved.AccountId });
            write.Parameters.Add(new NpgsqlParameter { Value = normalizedNote });
            write.Parameters.Add(new NpgsqlParameter { Value = now });
            await write.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }

        await using (var read = new NpgsqlCommand("""
            SELECT access.account_id,
                   p.player_id,
                   a.login_normalized,
                   p.display_name,
                   p.player_seq,
                   access.note,
                   access.created_at,
                   access.updated_at
            FROM social.player_card_access_accounts access
            JOIN identity.accounts a ON a.account_id = access.account_id
            JOIN identity.players p ON p.account_id = a.account_id
            WHERE access.account_id = $1
            """, connection))
        {
            read.Parameters.Add(new NpgsqlParameter { Value = resolved.AccountId });
            await using var reader = await read.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
                return new PlayerCardAccessUpsertResult(!exists, ReadRow(reader));
        }
        throw new InvalidOperationException("写入角色名片访问配置后未能回读。");
    }

    /// <summary>移除例外账号；返回是否实际删除。</summary>
    public async ValueTask<bool> RemoveAsync(Guid accountId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var command = new NpgsqlCommand(
            "DELETE FROM social.player_card_access_accounts WHERE account_id = $1", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = accountId });
        return await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false) > 0;
    }

    private static PlayerCardAccessAccountRow ReadRow(NpgsqlDataReader reader) => new(
        reader.GetGuid(0),
        reader.GetGuid(1),
        reader.GetString(2),
        reader.GetString(3),
        reader.GetInt64(4),
        reader.GetString(5),
        reader.GetFieldValue<DateTimeOffset>(6),
        reader.GetFieldValue<DateTimeOffset>(7));
}
