using Npgsql;
using NpgsqlTypes;
using Protocol;
using Server.Clean.Social;

namespace Server.Clean;

/// <summary>竞技场由宿主串行推进；启动仅加载赛事状态，战斗事件按局读取。</summary>
public sealed class PostgresArenaRepository(NpgsqlDataSource dataSource)
{
    public async Task<Dictionary<string, string>> LoadAsync(CancellationToken ct)
    {
        await using var command = dataSource.CreateCommand("SELECT state_key, payload FROM game.arena_states");
        await using var reader = await command.ExecuteReaderAsync(ct);
        var states = new Dictionary<string, string>(StringComparer.Ordinal);
        while (await reader.ReadAsync(ct))
            states.Add(reader.GetString(0), reader.GetString(1));
        return states;
    }

    public async Task SaveAsync(string key, string json, CancellationToken ct)
    {
        await using var command = dataSource.CreateCommand("""
            INSERT INTO game.arena_states(state_key, payload) VALUES ($1, $2)
            ON CONFLICT (state_key) DO UPDATE SET payload = EXCLUDED.payload
            """);
        command.Parameters.Add(new NpgsqlParameter { Value = key });
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Json, Value = json });
        await command.ExecuteNonQueryAsync(ct);
    }

    /// <summary>所有组的名单与截止标记一次提交，重启时不能只恢复部分组再按新境界重复报名。</summary>
    public async Task<bool> SaveBatchAsync(Dictionary<string, string> states, CancellationToken ct, long? deadline = null)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var transaction = await connection.BeginTransactionAsync(ct);
        await using var command = new NpgsqlCommand("""
            INSERT INTO game.arena_states(state_key, payload)
            SELECT k, v::json FROM unnest($1::text[], $2::text[]) AS t(k,v)
            ON CONFLICT (state_key) DO UPDATE SET payload = EXCLUDED.payload
            """, connection, transaction);
        command.Parameters.AddWithValue(states.Keys.ToArray());
        command.Parameters.AddWithValue(states.Values.ToArray());
        await command.ExecuteNonQueryAsync(ct);
        if (deadline.HasValue)
        {
            // 等待连接、行锁和写入都可能跨过首场。提交前以库时钟把关，越界整批回滚。
            await using var check = new NpgsqlCommand("SELECT clock_timestamp() < $1", connection, transaction);
            check.Parameters.AddWithValue(DateTimeOffset.FromUnixTimeMilliseconds(deadline.Value));
            if (await check.ExecuteScalarAsync(ct) is not true) return false;
        }
        await transaction.CommitAsync(ct);
        return true;
    }

    /// <summary>同一局以首次落库为准，重试不覆盖事件或延长保留期。</summary>
    public async Task SaveReplayAsync(string key, string json, CancellationToken ct, string profiles = "{}")
    {
        await using var command = dataSource.CreateCommand("""
            INSERT INTO game.arena_replays(replay_key, payload, profiles) VALUES ($1, $2, $3)
            ON CONFLICT (replay_key) DO NOTHING
            """);
        command.Parameters.Add(new NpgsqlParameter { Value = key });
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Json, Value = json });
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Json, Value = profiles });
        await command.ExecuteNonQueryAsync(ct);
    }

    public async Task<string?> ProfileAsync(string key, Guid owner, CancellationToken ct)
    {
        await using var command = dataSource.CreateCommand("""
            SELECT profiles ->> $2::text FROM game.arena_replays
            WHERE replay_key = $1 AND created_at > now() - interval '30 days'
            """);
        command.Parameters.Add(new NpgsqlParameter { Value = key });
        command.Parameters.Add(new NpgsqlParameter { Value = owner.ToString("D") });
        return await command.ExecuteScalarAsync(ct) as string;
    }

    public async Task<string?> ReplayAsync(string key, CancellationToken ct)
    {
        await using var command = dataSource.CreateCommand("""
            SELECT payload FROM game.arena_replays
            WHERE replay_key = $1 AND created_at > now() - interval '30 days'
            """);
        command.Parameters.Add(new NpgsqlParameter { Value = key });
        return (string?)await command.ExecuteScalarAsync(ct);
    }

    /// <summary>发奖键独立于邮件永久保留，避免领奖删信或邮件过期后重发。</summary>
    public async Task RewardAsync(string key, string playerId, string subject, double merit, double stones, double pills, CancellationToken ct)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var tx = await connection.BeginTransactionAsync(ct);
        await using var command = new NpgsqlCommand("""
            INSERT INTO game.arena_rewards(reward_key) VALUES ($1) ON CONFLICT (reward_key) DO NOTHING
            """, connection, tx);
        command.Parameters.Add(new NpgsqlParameter { Value = key });
        if (await command.ExecuteNonQueryAsync(ct) == 0) return;

        var attachments = new List<MailAttachmentDto>(3);
        if (merit > 0) attachments.Add(new("item.gongde-bound", merit));
        if (stones > 0) attachments.Add(new("item.awakening-stone", stones));
        if (pills > 0) attachments.Add(new("item.zhuji-pill", pills));
        await PostgresMailRepository.SendRewardInTransactionAsync(connection, tx, Guid.Parse(playerId), subject, attachments, ct);
        await tx.CommitAsync(ct);
    }
}
