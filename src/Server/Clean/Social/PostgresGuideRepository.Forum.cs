using System.Text;
using Domain.Economy;
using Npgsql;
using NpgsqlTypes;
using Protocol;

namespace Server.Clean.Social;

/// <summary>
/// 道友论坛多板块扩展持久化仓储（提问 / Bug / 交易 / 评论 / 红点 / 功德激励 / 公开与运维 Bug 查询）：
/// - 提问/Bug/交易三板块共享每日 10 篇、自然周 30 篇发帖额度；
/// - 提问采纳结帖由系统发放 10 绑定功德（item.gongde-bound），并经 social.forum_question_reward_pairs 强约束同两人每日至多触发 1 次；
/// - 帖主手动打赏严格仅扣除流通功德（item.gongde），严禁动用绑定功德，按 10% 扣税实时入账并写入第⑤类白名单流水。
/// </summary>
public sealed partial class PostgresGuideRepository
{
    public const int DefaultCommentListLimit = 500;
    public const int MaxCommentListLimit = 1000;
    public const int MaxPublicBugCommentsPerPost = 50;

    /// <summary>读取玩家在非攻略板块（提问/Bug/交易）当前北京时间自然日与自然周累计发帖次数。</summary>
    public async ValueTask<(int TodayCount, int WeekCount)> GetGeneralQuotaUsageAsync(
        Guid playerId,
        DateOnly cstDate,
        DateOnly cstWeekStart,
        CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT COALESCE((SELECT post_count FROM social.forum_general_daily_quotas WHERE player_id = $1 AND post_date = $2), 0),
                   COALESCE((SELECT post_count FROM social.forum_general_weekly_quotas WHERE player_id = $1 AND week_start_date = $3), 0)
            """, conn);
        cmd.Parameters.Add(new NpgsqlParameter { Value = playerId });
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Date, Value = cstDate });
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Date, Value = cstWeekStart });
        await using var reader = await cmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
        if (!await reader.ReadAsync(ct).ConfigureAwait(false))
            return (0, 0);
        return (reader.GetInt32(0), reader.GetInt32(1));
    }

    /// <summary>统计当前玩家存在他人新回复且尚未结帖的提问帖数（用于红点提示）。</summary>
    public async ValueTask<int> GetUnreadQuestionCountAsync(Guid playerId, CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT count(*)::integer
            FROM social.guide_posts
            WHERE author_id = $1
              AND deleted_at IS NULL
              AND board = 'question'
              AND status = 'open'
              AND last_other_comment_at IS NOT NULL
              AND (author_last_read_comment_at IS NULL OR last_other_comment_at > author_last_read_comment_at)
            """, conn);
        cmd.Parameters.Add(new NpgsqlParameter { Value = playerId });
        return (int)(await cmd.ExecuteScalarAsync(ct).ConfigureAwait(false) ?? 0);
    }

    /// <summary>原子占用非攻略板块共享日/周额度（每日 10 / 每周 30）并创建提问、Bug 或交易帖。</summary>
    public async ValueTask<GuidePostRow> CreateGeneralForumPostAsync(
        Guid authorId,
        string board,
        string? tradeSide,
        string title,
        string body,
        DateTimeOffset nowUtc,
        CancellationToken ct = default)
    {
        var (cstDate, _) = ResolveCstDayWindow(nowUtc);
        var cstWeekStart = ResolveCstWeekStart(nowUtc);
        var postId = Guid.NewGuid();

        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var tx = await conn.BeginTransactionAsync(ct).ConfigureAwait(false);

        await using (var dailyCmd = new NpgsqlCommand("""
            INSERT INTO social.forum_general_daily_quotas (player_id, post_date, post_count, updated_at)
            VALUES ($1, $2, 1, $3)
            ON CONFLICT (player_id, post_date) DO UPDATE
                SET post_count = social.forum_general_daily_quotas.post_count + 1,
                    updated_at = EXCLUDED.updated_at
                WHERE social.forum_general_daily_quotas.post_count < $4
            RETURNING post_count
            """, conn, tx))
        {
            dailyCmd.Parameters.Add(new NpgsqlParameter { Value = authorId });
            dailyCmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Date, Value = cstDate });
            dailyCmd.Parameters.Add(new NpgsqlParameter { Value = nowUtc });
            dailyCmd.Parameters.Add(new NpgsqlParameter { Value = GeneralDailyPublishLimit });
            if (await dailyCmd.ExecuteScalarAsync(ct).ConfigureAwait(false) is null)
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.DailyQuotaExceeded, $"今日发帖已达上限（每日最多 {GeneralDailyPublishLimit} 篇）。");
            }
        }

        await using (var weeklyCmd = new NpgsqlCommand("""
            INSERT INTO social.forum_general_weekly_quotas (player_id, week_start_date, post_count, updated_at)
            VALUES ($1, $2, 1, $3)
            ON CONFLICT (player_id, week_start_date) DO UPDATE
                SET post_count = social.forum_general_weekly_quotas.post_count + 1,
                    updated_at = EXCLUDED.updated_at
                WHERE social.forum_general_weekly_quotas.post_count < $4
            RETURNING post_count
            """, conn, tx))
        {
            weeklyCmd.Parameters.Add(new NpgsqlParameter { Value = authorId });
            weeklyCmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Date, Value = cstWeekStart });
            weeklyCmd.Parameters.Add(new NpgsqlParameter { Value = nowUtc });
            weeklyCmd.Parameters.Add(new NpgsqlParameter { Value = GeneralWeeklyPublishLimit });
            if (await weeklyCmd.ExecuteScalarAsync(ct).ConfigureAwait(false) is null)
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.WeeklyQuotaExceeded, $"本周发帖已达上限（每周最多 {GeneralWeeklyPublishLimit} 篇，周一零点重置）。");
            }
        }

        await using (var insertCmd = new NpgsqlCommand("""
            INSERT INTO social.guide_posts
                (post_id, author_id, board, status, trade_side, title, summary, body, unlock_price,
                 view_count, like_count, tipper_count, total_reward_stones, author_last_read_comment_at, created_at, updated_at)
            VALUES ($1, $2, $3, 'open', $4, $5, '', $6, 0, 1, 0, 0, 0, NULL, $7, $7)
            """, conn, tx))
        {
            insertCmd.Parameters.Add(new NpgsqlParameter { Value = postId });
            insertCmd.Parameters.Add(new NpgsqlParameter { Value = authorId });
            insertCmd.Parameters.Add(new NpgsqlParameter { Value = board });
            insertCmd.Parameters.Add(new NpgsqlParameter { Value = (object?)tradeSide ?? DBNull.Value });
            insertCmd.Parameters.Add(new NpgsqlParameter { Value = title });
            insertCmd.Parameters.Add(new NpgsqlParameter { Value = body });
            insertCmd.Parameters.Add(new NpgsqlParameter { Value = nowUtc });
            await insertCmd.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        await using (var selfViewCmd = new NpgsqlCommand("""
            INSERT INTO social.guide_post_views (post_id, player_id, viewed_at)
            VALUES ($1, $2, $3)
            ON CONFLICT (post_id, player_id) DO NOTHING
            """, conn, tx))
        {
            selfViewCmd.Parameters.Add(new NpgsqlParameter { Value = postId });
            selfViewCmd.Parameters.Add(new NpgsqlParameter { Value = authorId });
            selfViewCmd.Parameters.Add(new NpgsqlParameter { Value = nowUtc });
            await selfViewCmd.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        var row = await LoadSinglePostCoreAsync(conn, tx, postId, authorId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "帖子创建后读取失败。");
        await tx.CommitAsync(ct).ConfigureAwait(false);
        return row;
    }

    /// <summary>查询帖子基本信息（板块、状态、作者），用于编辑前校验。</summary>
    public async ValueTask<(Guid AuthorId, string Board, string Status)?> GetPostMetaAsync(
        Guid postId,
        CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT author_id, board, status
            FROM social.guide_posts
            WHERE post_id = $1 AND deleted_at IS NULL
            LIMIT 1
            """, conn);
        cmd.Parameters.Add(new NpgsqlParameter { Value = postId });
        await using var reader = await cmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
        if (!await reader.ReadAsync(ct).ConfigureAwait(false))
            return null;
        return (reader.GetGuid(0), reader.GetString(1), reader.GetString(2));
    }

    /// <summary>更新任意板块帖子（提问结帖后不可修改，非攻略不可设置解锁价）。</summary>
    public async ValueTask<GuidePostRow> UpdateForumPostAsync(
        Guid postId,
        Guid authorId,
        string title,
        string summary,
        string body,
        double unlockPrice,
        string? tradeSide,
        DateTimeOffset nowUtc,
        CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var tx = await conn.BeginTransactionAsync(ct).ConfigureAwait(false);

        string board;
        string status;
        await using (var checkCmd = new NpgsqlCommand("""
            SELECT author_id, board, status
            FROM social.guide_posts
            WHERE post_id = $1 AND deleted_at IS NULL
            FOR UPDATE
            """, conn, tx))
        {
            checkCmd.Parameters.Add(new NpgsqlParameter { Value = postId });
            await using var reader = await checkCmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
            if (!await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.NotFound, "该帖子不存在或已删除。");
            }
            var existingAuthor = reader.GetGuid(0);
            board = reader.GetString(1);
            status = reader.GetString(2);
            if (existingAuthor != authorId)
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.Forbidden, "只能编辑自己发布的帖子。");
            }
            if (board == ForumBoards.Question && status == ForumPostStatuses.Resolved)
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.PostLocked, "该提问已结帖，不可再修改内容。");
            }
        }

        await using (var updateCmd = new NpgsqlCommand("""
            UPDATE social.guide_posts
            SET title = $2,
                summary = $3,
                body = $4,
                unlock_price = $5,
                trade_side = $6,
                updated_at = $7
            WHERE post_id = $1 AND deleted_at IS NULL
            """, conn, tx))
        {
            updateCmd.Parameters.Add(new NpgsqlParameter { Value = postId });
            updateCmd.Parameters.Add(new NpgsqlParameter { Value = title });
            updateCmd.Parameters.Add(new NpgsqlParameter { Value = board == ForumBoards.Guide ? summary : string.Empty });
            updateCmd.Parameters.Add(new NpgsqlParameter { Value = body });
            updateCmd.Parameters.Add(new NpgsqlParameter { Value = board == ForumBoards.Guide ? unlockPrice : 0d });
            updateCmd.Parameters.Add(new NpgsqlParameter { Value = board == ForumBoards.Trade ? (object?)tradeSide ?? ForumTradeSides.Buy : DBNull.Value });
            updateCmd.Parameters.Add(new NpgsqlParameter { Value = nowUtc });
            await updateCmd.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        var row = await LoadSinglePostCoreAsync(conn, tx, postId, authorId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "帖子不存在。");
        await tx.CommitAsync(ct).ConfigureAwait(false);
        return row;
    }

    /// <summary>加载指定帖子的有效评论（优先保留已采纳答案与最新有效回复，按采纳置顶+发布时间升序展示，杜绝长楼层截断最新评论）。</summary>
    public async ValueTask<IReadOnlyList<ForumCommentRow>> ListCommentsAsync(
        Guid postId,
        int limit = DefaultCommentListLimit,
        CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        return await ListCommentsCoreAsync(conn, null, postId, limit, ct).ConfigureAwait(false);
    }

    private static async ValueTask<IReadOnlyList<ForumCommentRow>> ListCommentsCoreAsync(
        NpgsqlConnection conn,
        NpgsqlTransaction? tx,
        Guid postId,
        int limit,
        CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand("""
            WITH recent AS (
                SELECT c.comment_id,
                       c.post_id,
                       c.author_id,
                       p.display_name,
                       COALESCE(NULLIF(proj.avatar, ''), 'player') AS avatar,
                       GREATEST(1, FLOOR(COALESCE(proj.realm_rank, 1))::integer) AS realm_level,
                       z.prefix,
                       c.body,
                       c.is_accepted,
                       c.merit_tipped_total,
                       c.created_at
                FROM social.forum_comments c
                JOIN identity.players p ON p.player_id = c.author_id
                JOIN identity.accounts a ON a.account_id = p.account_id
                LEFT JOIN game.player_projection proj ON proj.player_id = c.author_id
                LEFT JOIN social.zongmen_members zm ON zm.player_id = c.author_id
                LEFT JOIN social.zongmen z ON z.zongmen_id = zm.zongmen_id AND z.disbanded_at IS NULL
                WHERE c.post_id = $1
                  AND c.deleted_at IS NULL
                  AND p.status = 1 AND a.status = 1 AND NOT a.is_bot
                ORDER BY c.is_accepted DESC, c.created_at DESC, c.comment_id DESC
                LIMIT $2
            )
            SELECT comment_id, post_id, author_id, display_name, avatar, realm_level, prefix, body, is_accepted, merit_tipped_total, created_at
            FROM recent
            ORDER BY is_accepted DESC, created_at ASC, comment_id ASC
            """, conn, tx);
        cmd.Parameters.Add(new NpgsqlParameter { Value = postId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = Math.Clamp(limit, 1, MaxCommentListLimit) });

        var list = new List<ForumCommentRow>();
        await using var reader = await cmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
        while (await reader.ReadAsync(ct).ConfigureAwait(false))
        {
            list.Add(new ForumCommentRow(
                CommentId: reader.GetGuid(0),
                PostId: reader.GetGuid(1),
                AuthorId: reader.GetGuid(2),
                AuthorName: reader.GetString(3),
                AuthorAvatar: reader.GetString(4),
                AuthorRealmLevel: reader.GetInt32(5),
                AuthorZongmenPrefix: reader.IsDBNull(6) ? null : reader.GetString(6),
                Body: reader.GetString(7),
                IsAccepted: reader.GetBoolean(8),
                MeritTippedTotal: reader.GetDouble(9),
                CreatedAt: reader.GetFieldValue<DateTimeOffset>(10).ToUniversalTime()));
        }
        return list;
    }

    /// <summary>发表评论：校验解锁/结帖/关闭边界，并在非本人回复未结帖提问时推进未读锚点以触发帖主红点。</summary>
    public async ValueTask<(ForumCommentRow Comment, Guid? NotifyQuestionAuthorId)> CreateCommentAsync(
        Guid postId,
        Guid authorId,
        string body,
        DateTimeOffset nowUtc,
        CancellationToken ct = default)
    {
        var commentId = Guid.NewGuid();
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var tx = await conn.BeginTransactionAsync(ct).ConfigureAwait(false);

        Guid postAuthorId;
        string board;
        string status;
        bool isUnlocked;
        DateTimeOffset? lastCommentAt;
        DateTimeOffset? authorLastReadAt;
        await using (var lockPost = new NpgsqlCommand("""
            SELECT gp.author_id,
                   gp.board,
                   gp.status,
                   (gp.unlock_price <= 0 OR gp.author_id = $2 OR u.viewer_id IS NOT NULL) AS is_unlocked,
                   gp.last_comment_at,
                   gp.author_last_read_comment_at
            FROM social.guide_posts gp
            LEFT JOIN social.guide_post_unlocks u ON u.post_id = gp.post_id AND u.viewer_id = $2
            WHERE gp.post_id = $1 AND gp.deleted_at IS NULL
            FOR UPDATE OF gp
            """, conn, tx))
        {
            lockPost.Parameters.Add(new NpgsqlParameter { Value = postId });
            lockPost.Parameters.Add(new NpgsqlParameter { Value = authorId });
            await using var reader = await lockPost.ExecuteReaderAsync(ct).ConfigureAwait(false);
            if (!await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.NotFound, "该帖子不存在或已删除。");
            }
            postAuthorId = reader.GetGuid(0);
            board = reader.GetString(1);
            status = reader.GetString(2);
            isUnlocked = reader.GetBoolean(3);
            lastCommentAt = reader.IsDBNull(4) ? null : reader.GetFieldValue<DateTimeOffset>(4).ToUniversalTime();
            authorLastReadAt = reader.IsDBNull(5) ? null : reader.GetFieldValue<DateTimeOffset>(5).ToUniversalTime();
        }

        if (board == ForumBoards.Guide && !isUnlocked)
        {
            await tx.RollbackAsync(ct).ConfigureAwait(false);
            throw new GuideOperationException(GuideOperationFailure.Forbidden, "请先解锁该攻略后再发表评论。");
        }
        if (board == ForumBoards.Question && status != ForumPostStatuses.Open)
        {
            await tx.RollbackAsync(ct).ConfigureAwait(false);
            throw new GuideOperationException(GuideOperationFailure.PostLocked, "该提问已结帖，不能继续评论。");
        }
        if (board == ForumBoards.Trade && status == ForumPostStatuses.Closed)
        {
            await tx.RollbackAsync(ct).ConfigureAwait(false);
            throw new GuideOperationException(GuideOperationFailure.PostLocked, "该交易帖已关闭，不能继续评论。");
        }

        // 保持评论创建时间相对既有评论与帖主已读水位严格单调递增（>= +1 微秒）：
        // 无需在新他人回复到达时抹空 author_last_read_comment_at，保证该回复后续若被删除，
        // 重算 last_other_comment_at 后可与既有已读水位精确比较并自动熄灭红点。
        var effectiveCommentAt = nowUtc.ToUniversalTime();
        if (lastCommentAt is { } prevCommentAt && effectiveCommentAt <= prevCommentAt)
            effectiveCommentAt = prevCommentAt.AddTicks(10);
        if (authorLastReadAt is { } prevReadAt && effectiveCommentAt <= prevReadAt)
            effectiveCommentAt = prevReadAt.AddTicks(10);

        await using (var ins = new NpgsqlCommand("""
            INSERT INTO social.forum_comments (comment_id, post_id, author_id, body, is_accepted, merit_tipped_total, created_at)
            VALUES ($1, $2, $3, $4, false, 0, $5)
            """, conn, tx))
        {
            ins.Parameters.Add(new NpgsqlParameter { Value = commentId });
            ins.Parameters.Add(new NpgsqlParameter { Value = postId });
            ins.Parameters.Add(new NpgsqlParameter { Value = authorId });
            ins.Parameters.Add(new NpgsqlParameter { Value = body });
            ins.Parameters.Add(new NpgsqlParameter { Value = effectiveCommentAt });
            await ins.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        var isOtherReplyToOpenQuestion = board == ForumBoards.Question
            && status == ForumPostStatuses.Open
            && authorId != postAuthorId;
        var isAuthorReplyToQuestion = board == ForumBoards.Question && authorId == postAuthorId;

        await using (var updPost = new NpgsqlCommand("""
            UPDATE social.guide_posts
            SET comment_count = comment_count + 1,
                last_comment_at = $2,
                last_other_comment_at = CASE WHEN $3 THEN $2 ELSE last_other_comment_at END,
                author_last_read_comment_at = CASE
                    WHEN $4 THEN GREATEST(COALESCE(author_last_read_comment_at, $2), COALESCE(last_other_comment_at, $2), $2)
                    ELSE author_last_read_comment_at
                END
            WHERE post_id = $1
            """, conn, tx))
        {
            updPost.Parameters.Add(new NpgsqlParameter { Value = postId });
            updPost.Parameters.Add(new NpgsqlParameter { Value = effectiveCommentAt });
            updPost.Parameters.Add(new NpgsqlParameter { Value = isOtherReplyToOpenQuestion });
            updPost.Parameters.Add(new NpgsqlParameter { Value = isAuthorReplyToQuestion });
            await updPost.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        ForumCommentRow? created = null;
        await using (var readCmd = new NpgsqlCommand("""
            SELECT c.comment_id, c.post_id, c.author_id, p.display_name,
                   COALESCE(NULLIF(proj.avatar, ''), 'player') AS avatar,
                   GREATEST(1, FLOOR(COALESCE(proj.realm_rank, 1))::integer) AS realm_level,
                   z.prefix, c.body, c.is_accepted, c.merit_tipped_total, c.created_at
            FROM social.forum_comments c
            JOIN identity.players p ON p.player_id = c.author_id
            LEFT JOIN game.player_projection proj ON proj.player_id = c.author_id
            LEFT JOIN social.zongmen_members zm ON zm.player_id = c.author_id
            LEFT JOIN social.zongmen z ON z.zongmen_id = zm.zongmen_id AND z.disbanded_at IS NULL
            WHERE c.comment_id = $1
            LIMIT 1
            """, conn, tx))
        {
            readCmd.Parameters.Add(new NpgsqlParameter { Value = commentId });
            await using var reader = await readCmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
            if (await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                created = new ForumCommentRow(
                    reader.GetGuid(0), reader.GetGuid(1), reader.GetGuid(2), reader.GetString(3),
                    reader.GetString(4), reader.GetInt32(5), reader.IsDBNull(6) ? null : reader.GetString(6),
                    reader.GetString(7), reader.GetBoolean(8), reader.GetDouble(9),
                    reader.GetFieldValue<DateTimeOffset>(10).ToUniversalTime());
            }
        }

        await tx.CommitAsync(ct).ConfigureAwait(false);
        return (created ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "评论创建后读取失败。"),
            isOtherReplyToOpenQuestion ? postAuthorId : null);
    }

    /// <summary>软删除本人未被采纳的评论，并重算所属帖子的评论数与未读锚点。</summary>
    public async ValueTask<Guid?> DeleteCommentAsync(
        Guid postId,
        Guid commentId,
        Guid actorId,
        DateTimeOffset nowUtc,
        CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var tx = await conn.BeginTransactionAsync(ct).ConfigureAwait(false);

        Guid postAuthorId;
        string board;
        await using (var lockPost = new NpgsqlCommand("""
            SELECT author_id, board
            FROM social.guide_posts
            WHERE post_id = $1 AND deleted_at IS NULL
            FOR UPDATE
            """, conn, tx))
        {
            lockPost.Parameters.Add(new NpgsqlParameter { Value = postId });
            await using var reader = await lockPost.ExecuteReaderAsync(ct).ConfigureAwait(false);
            if (!await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.NotFound, "该帖子不存在或已删除。");
            }
            postAuthorId = reader.GetGuid(0);
            board = reader.GetString(1);
        }

        await using (var checkComment = new NpgsqlCommand("""
            SELECT author_id, is_accepted
            FROM social.forum_comments
            WHERE comment_id = $1 AND post_id = $2 AND deleted_at IS NULL
            FOR UPDATE
            """, conn, tx))
        {
            checkComment.Parameters.Add(new NpgsqlParameter { Value = commentId });
            checkComment.Parameters.Add(new NpgsqlParameter { Value = postId });
            await using var reader = await checkComment.ExecuteReaderAsync(ct).ConfigureAwait(false);
            if (!await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.NotFound, "该评论不存在或已删除。");
            }
            var commentAuthorId = reader.GetGuid(0);
            var isAccepted = reader.GetBoolean(1);
            if (commentAuthorId != actorId)
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.Forbidden, "只能删除自己发表的评论。");
            }
            if (isAccepted)
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.PostLocked, "已被采纳为答案的回复不可删除。");
            }
        }

        await using (var del = new NpgsqlCommand("""
            UPDATE social.forum_comments
            SET deleted_at = $2
            WHERE comment_id = $1
            """, conn, tx))
        {
            del.Parameters.Add(new NpgsqlParameter { Value = commentId });
            del.Parameters.Add(new NpgsqlParameter { Value = nowUtc });
            await del.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        await using (var recalc = new NpgsqlCommand("""
            UPDATE social.guide_posts gp
            SET comment_count = (
                    SELECT count(*)::integer
                    FROM social.forum_comments c
                    JOIN identity.players p ON p.player_id = c.author_id
                    JOIN identity.accounts a ON a.account_id = p.account_id
                    WHERE c.post_id = gp.post_id AND c.deleted_at IS NULL AND p.status = 1 AND a.status = 1 AND NOT a.is_bot
                ),
                last_comment_at = (
                    SELECT max(c.created_at)
                    FROM social.forum_comments c
                    JOIN identity.players p ON p.player_id = c.author_id
                    JOIN identity.accounts a ON a.account_id = p.account_id
                    WHERE c.post_id = gp.post_id AND c.deleted_at IS NULL AND p.status = 1 AND a.status = 1 AND NOT a.is_bot
                ),
                last_other_comment_at = (
                    SELECT max(c.created_at)
                    FROM social.forum_comments c
                    JOIN identity.players p ON p.player_id = c.author_id
                    JOIN identity.accounts a ON a.account_id = p.account_id
                    WHERE c.post_id = gp.post_id AND c.deleted_at IS NULL AND c.author_id <> gp.author_id AND p.status = 1 AND a.status = 1 AND NOT a.is_bot
                )
            WHERE gp.post_id = $1
            """, conn, tx))
        {
            recalc.Parameters.Add(new NpgsqlParameter { Value = postId });
            await recalc.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        await tx.CommitAsync(ct).ConfigureAwait(false);
        return board == ForumBoards.Question ? postAuthorId : null;
    }

    /// <summary>
    /// 提问帖采纳单条非本人回答并结帖：
    /// - 原子检查两人同日冷却（social.forum_question_reward_pairs），当日首次发放 10 绑定功德（item.gongde-bound）；
    /// - 若 tipMeritAmount > 0，同事务扣除帖主流通功德（item.gongde），按 10% 扣税实时入账给解决者；
    /// - 置帖子 status='resolved'，清除未读红点，结帖后不可再评论。
    /// </summary>
    public async ValueTask<(GuidePostRow Row, IReadOnlyList<ForumCommentRow> Comments, Guid ResponderId, double SystemMeritGranted, bool PairCooldownHit, double TipPaidMerit, double TipReceivedMerit)> AcceptQuestionCommentAsync(
        Guid postId,
        Guid askerId,
        Guid commentId,
        string clientRequestId,
        double tipMeritAmount,
        DateTimeOffset nowUtc,
        CancellationToken ct = default)
    {
        Guid responderId;
        await using (var preConn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false))
        {
            await using var preCmd = new NpgsqlCommand("""
                SELECT gp.author_id, gp.board, gp.status, c.author_id
                FROM social.guide_posts gp
                JOIN social.forum_comments c ON c.post_id = gp.post_id AND c.comment_id = $2 AND c.deleted_at IS NULL
                JOIN identity.players rp ON rp.player_id = c.author_id
                JOIN identity.accounts ra ON ra.account_id = rp.account_id
                WHERE gp.post_id = $1 AND gp.deleted_at IS NULL AND rp.status = 1 AND ra.status = 1 AND NOT ra.is_bot
                LIMIT 1
                """, preConn);
            preCmd.Parameters.Add(new NpgsqlParameter { Value = postId });
            preCmd.Parameters.Add(new NpgsqlParameter { Value = commentId });
            await using var reader = await preCmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
            if (!await reader.ReadAsync(ct).ConfigureAwait(false))
                throw new GuideOperationException(GuideOperationFailure.NotFound, "提问帖或目标回答不存在。");
            var ownerId = reader.GetGuid(0);
            var board = reader.GetString(1);
            var status = reader.GetString(2);
            responderId = reader.GetGuid(3);
            if (board != ForumBoards.Question)
                throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "仅提问板块帖子支持采纳已解决。");
            if (ownerId != askerId)
                throw new GuideOperationException(GuideOperationFailure.Forbidden, "仅提问帖主可以标记已解决。");
            if (status != ForumPostStatuses.Open)
                throw new GuideOperationException(GuideOperationFailure.PostLocked, "该提问已经结帖，无法重复采纳。");
            if (responderId == askerId)
                throw new GuideOperationException(GuideOperationFailure.Forbidden, "不能采纳自己的回复作为答案。");
        }

        var (cstDate, _) = ResolveCstDayWindow(nowUtc);
        var sanitizedReqId = SanitizeRequestId(clientRequestId);
        var (_, tipNetAmount) = tipMeritAmount > 0d ? ComputeTaxAndNet(tipMeritAmount) : (0d, 0d);

        var lockPlayers = new[] { askerId, responderId }.Order().ToArray();
        var assetKeyList = new List<ParticipationAssetKey> { new(responderId, BoundMeritAssetId, string.Empty) };
        if (tipMeritAmount > 0d)
        {
            foreach (var pid in lockPlayers)
                assetKeyList.Add(new ParticipationAssetKey(pid, TradableMeritAssetId, string.Empty));
        }
        var assetKeys = assetKeyList.OrderBy(k => k.PlayerId).ThenBy(k => k.AssetId, StringComparer.Ordinal).ToArray();
        using var assetScope = participationAssets is not null
            ? await participationAssets.AcquireAsync(assetKeys, ct).ConfigureAwait(false)
            : null;
        var stripes = PlayerCommitGates.StripesFor(lockPlayers);
        await PlayerCommitGates.AcquireAllAsync(stripes, ct).ConfigureAwait(false);
        try
        {
            return await ExecuteSerializableAsync(async (conn, tx, token) =>
            {
                await using (var lockPost = new NpgsqlCommand("""
                    SELECT author_id, board, status
                    FROM social.guide_posts
                    WHERE post_id = $1 AND deleted_at IS NULL
                    FOR UPDATE
                    """, conn, tx))
                {
                    lockPost.Parameters.Add(new NpgsqlParameter { Value = postId });
                    await using var reader = await lockPost.ExecuteReaderAsync(token).ConfigureAwait(false);
                    if (!await reader.ReadAsync(token).ConfigureAwait(false))
                        throw new GuideOperationException(GuideOperationFailure.NotFound, "该提问不存在或已删除。");
                    if (reader.GetGuid(0) != askerId)
                        throw new GuideOperationException(GuideOperationFailure.Forbidden, "仅提问帖主可以标记已解决。");
                    if (reader.GetString(1) != ForumBoards.Question)
                        throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "仅提问板块帖子支持采纳已解决。");
                    if (reader.GetString(2) != ForumPostStatuses.Open)
                        throw new GuideOperationException(GuideOperationFailure.PostLocked, "该提问已经结帖，无法重复采纳。");
                }

                await using (var lockComment = new NpgsqlCommand("""
                    SELECT author_id
                    FROM social.forum_comments
                    WHERE comment_id = $1 AND post_id = $2 AND deleted_at IS NULL
                    FOR UPDATE
                    """, conn, tx))
                {
                    lockComment.Parameters.Add(new NpgsqlParameter { Value = commentId });
                    lockComment.Parameters.Add(new NpgsqlParameter { Value = postId });
                    var cAuthor = await lockComment.ExecuteScalarAsync(token).ConfigureAwait(false) as Guid?;
                    if (cAuthor is null)
                        throw new GuideOperationException(GuideOperationFailure.NotFound, "目标回答不存在或已删除。");
                    if (cAuthor.Value != responderId || cAuthor.Value == askerId)
                        throw new GuideOperationException(GuideOperationFailure.Forbidden, "不能采纳自己的回复作为答案。");
                }

                // 1. 两人每日冷却原子校验：同一北京时间自然日内 (askerId, responderId) 至多触发 1 次系统 10 绑定功德奖励。
                double systemGranted = 0d;
                bool pairCooldownHit;
                await using (var pairCmd = new NpgsqlCommand("""
                    INSERT INTO social.forum_question_reward_pairs (asker_id, responder_id, reward_date, post_id, granted_merit, created_at)
                    VALUES ($1, $2, $3, $4, $5, $6)
                    ON CONFLICT (asker_id, responder_id, reward_date) DO NOTHING
                    RETURNING 1
                    """, conn, tx))
                {
                    pairCmd.Parameters.Add(new NpgsqlParameter { Value = askerId });
                    pairCmd.Parameters.Add(new NpgsqlParameter { Value = responderId });
                    pairCmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Date, Value = cstDate });
                    pairCmd.Parameters.Add(new NpgsqlParameter { Value = postId });
                    pairCmd.Parameters.Add(new NpgsqlParameter { Value = QuestionSystemMeritReward });
                    pairCmd.Parameters.Add(new NpgsqlParameter { Value = nowUtc });
                    var inserted = await pairCmd.ExecuteScalarAsync(token).ConfigureAwait(false) is not null;
                    pairCooldownHit = !inserted;
                    if (inserted)
                        systemGranted = QuestionSystemMeritReward;
                }

                var primaryTxId = postId;
                if (systemGranted > 0d)
                {
                    var rewardKey = $"forum.question.reward:{postId:N}";
                    var rewardTxId = DeterministicGuid(rewardKey);
                    primaryTxId = rewardTxId;
                    var rewardCommit = await PostgresEconomyRepository.CommitCoreAsync(
                        conn,
                        tx,
                        new EconomyTransactionRequest(
                            rewardTxId,
                            rewardKey,
                            "forum.question_reward",
                            responderId,
                            [new AssetDelta(responderId, BoundMeritAssetId, string.Empty, systemGranted)],
                            nowUtc,
                            Encoding.UTF8.GetBytes($"{{\"postId\":\"{postId:D}\",\"askerId\":\"{askerId:D}\",\"responderId\":\"{responderId:D}\",\"merit\":{systemGranted}}}"),
                            PersistLedger: true),
                        token).ConfigureAwait(false);
                    if (rewardCommit.AlreadyCommitted)
                        systemGranted = 0d;
                }

                // 2. 可选附带流通功德打赏（严格仅扣除 item.gongde，严禁动用绑定功德；幂等重放时不重复虚增累计打赏额）。
                double actualTipPaid = 0d;
                double actualTipReceived = 0d;
                if (tipMeritAmount > 0d)
                {
                    var tipKey = $"forum.merit_tip:{askerId:N}:{sanitizedReqId}";
                    var tipTxId = DeterministicGuid(tipKey);
                    primaryTxId = tipTxId;
                    var deltas = BuildAssetTransferDeltas(TradableMeritAssetId, askerId, responderId, tipMeritAmount, tipNetAmount);
                    var tipCommit = await PostgresEconomyRepository.CommitCoreAsync(
                        conn,
                        tx,
                        new EconomyTransactionRequest(
                            tipTxId,
                            tipKey,
                            "forum.merit_tip",
                            askerId,
                            deltas,
                            nowUtc,
                            Encoding.UTF8.GetBytes($"{{\"kind\":\"accept_tip\",\"postId\":\"{postId:D}\",\"commentId\":\"{commentId:D}\",\"paid\":{tipMeritAmount},\"net\":{tipNetAmount}}}"),
                            PersistLedger: true),
                        token).ConfigureAwait(false);
                    if (!tipCommit.AlreadyCommitted)
                    {
                        actualTipPaid = tipMeritAmount;
                        actualTipReceived = tipNetAmount;
                    }
                }

                await using (var updComment = new NpgsqlCommand("""
                    UPDATE social.forum_comments
                    SET is_accepted = true,
                        merit_tipped_total = merit_tipped_total + $2
                    WHERE comment_id = $1
                    """, conn, tx))
                {
                    updComment.Parameters.Add(new NpgsqlParameter { Value = commentId });
                    updComment.Parameters.Add(new NpgsqlParameter { Value = actualTipPaid });
                    await updComment.ExecuteNonQueryAsync(token).ConfigureAwait(false);
                }

                await using (var updPost = new NpgsqlCommand("""
                    UPDATE social.guide_posts
                    SET status = 'resolved',
                        accepted_comment_id = $2,
                        accepted_responder_id = $3,
                        accepted_at = $4,
                        resolved_at = $4,
                        system_merit_granted = $5,
                        total_merit_tipped = total_merit_tipped + $6,
                        author_last_read_comment_at = $4,
                        updated_at = $4
                    WHERE post_id = $1
                    """, conn, tx))
                {
                    updPost.Parameters.Add(new NpgsqlParameter { Value = postId });
                    updPost.Parameters.Add(new NpgsqlParameter { Value = commentId });
                    updPost.Parameters.Add(new NpgsqlParameter { Value = responderId });
                    updPost.Parameters.Add(new NpgsqlParameter { Value = nowUtc });
                    updPost.Parameters.Add(new NpgsqlParameter { Value = systemGranted });
                    updPost.Parameters.Add(new NpgsqlParameter { Value = actualTipPaid });
                    await updPost.ExecuteNonQueryAsync(token).ConfigureAwait(false);
                }

                var row = await LoadSinglePostCoreAsync(conn, tx, postId, askerId, token).ConfigureAwait(false)
                    ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "提问帖不存在。");
                var comments = await ListCommentsCoreAsync(conn, tx, postId, DefaultCommentListLimit, token).ConfigureAwait(false);
                await CommitTransactionAsync(tx, primaryTxId, token).ConfigureAwait(false);
                return (row, comments, responderId, systemGranted, pairCooldownHit, actualTipPaid, actualTipReceived);
            }, ct).ConfigureAwait(false);
        }
        finally
        {
            PlayerCommitGates.ReleaseAll(stripes);
        }
    }

    /// <summary>帖主向提问帖下任意一条非本人回答单独手动打赏流通功德（item.gongde，10% 扣税，严禁绑定功德）。</summary>
    public async ValueTask<(TipForumCommentMeritResponse Response, Guid ResponderId, bool NewlyPaid)> TipQuestionCommentMeritAsync(
        Guid postId,
        Guid commentId,
        Guid tipperId,
        string clientRequestId,
        double amount,
        DateTimeOffset nowUtc,
        CancellationToken ct = default)
    {
        Guid responderId;
        await using (var preConn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false))
        {
            await using var preCmd = new NpgsqlCommand("""
                SELECT gp.author_id, gp.board, c.author_id
                FROM social.guide_posts gp
                JOIN social.forum_comments c ON c.post_id = gp.post_id AND c.comment_id = $2 AND c.deleted_at IS NULL
                JOIN identity.players rp ON rp.player_id = c.author_id
                JOIN identity.accounts ra ON ra.account_id = rp.account_id
                WHERE gp.post_id = $1 AND gp.deleted_at IS NULL AND rp.status = 1 AND ra.status = 1 AND NOT ra.is_bot
                LIMIT 1
                """, preConn);
            preCmd.Parameters.Add(new NpgsqlParameter { Value = postId });
            preCmd.Parameters.Add(new NpgsqlParameter { Value = commentId });
            await using var reader = await preCmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
            if (!await reader.ReadAsync(ct).ConfigureAwait(false))
                throw new GuideOperationException(GuideOperationFailure.NotFound, "提问帖或目标回答不存在。");
            var ownerId = reader.GetGuid(0);
            var board = reader.GetString(1);
            responderId = reader.GetGuid(2);
            if (board != ForumBoards.Question)
                throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "仅提问板块回答支持功德打赏。");
            if (ownerId != tipperId)
                throw new GuideOperationException(GuideOperationFailure.Forbidden, "仅提问帖主可对回答打赏功德。");
            if (responderId == tipperId)
                throw new GuideOperationException(GuideOperationFailure.Forbidden, "不能打赏自己的回复。");
        }

        var idempotencyKey = $"forum.merit_tip:{tipperId:N}:{SanitizeRequestId(clientRequestId)}";
        var txId = DeterministicGuid(idempotencyKey);
        var (_, netAmount) = ComputeTaxAndNet(amount);

        var lockPlayers = new[] { tipperId, responderId }.Order().ToArray();
        var assetKeys = lockPlayers.Select(pid => new ParticipationAssetKey(pid, TradableMeritAssetId, string.Empty)).ToArray();
        using var assetScope = participationAssets is not null
            ? await participationAssets.AcquireAsync(assetKeys, ct).ConfigureAwait(false)
            : null;
        var stripes = PlayerCommitGates.StripesFor(lockPlayers);
        await PlayerCommitGates.AcquireAllAsync(stripes, ct).ConfigureAwait(false);
        try
        {
            return await ExecuteSerializableAsync(async (conn, tx, token) =>
            {
                await using (var lockPost = new NpgsqlCommand("""
                    SELECT 1 FROM social.guide_posts WHERE post_id = $1 AND author_id = $2 AND board = 'question' AND deleted_at IS NULL FOR UPDATE
                    """, conn, tx))
                {
                    lockPost.Parameters.Add(new NpgsqlParameter { Value = postId });
                    lockPost.Parameters.Add(new NpgsqlParameter { Value = tipperId });
                    if (await lockPost.ExecuteScalarAsync(token).ConfigureAwait(false) is null)
                        throw new GuideOperationException(GuideOperationFailure.NotFound, "该提问不存在或已删除。");
                }

                await using (var lockComment = new NpgsqlCommand("""
                    SELECT 1 FROM social.forum_comments WHERE comment_id = $1 AND post_id = $2 AND author_id = $3 AND deleted_at IS NULL FOR UPDATE
                    """, conn, tx))
                {
                    lockComment.Parameters.Add(new NpgsqlParameter { Value = commentId });
                    lockComment.Parameters.Add(new NpgsqlParameter { Value = postId });
                    lockComment.Parameters.Add(new NpgsqlParameter { Value = responderId });
                    if (await lockComment.ExecuteScalarAsync(token).ConfigureAwait(false) is null)
                        throw new GuideOperationException(GuideOperationFailure.NotFound, "目标回答不存在或已删除。");
                }

                var deltas = BuildAssetTransferDeltas(TradableMeritAssetId, tipperId, responderId, amount, netAmount);
                var commitResult = await PostgresEconomyRepository.CommitCoreAsync(
                    conn,
                    tx,
                    new EconomyTransactionRequest(
                        txId,
                        idempotencyKey,
                        "forum.merit_tip",
                        tipperId,
                        deltas,
                        nowUtc,
                        Encoding.UTF8.GetBytes($"{{\"kind\":\"manual_tip\",\"postId\":\"{postId:D}\",\"commentId\":\"{commentId:D}\",\"paid\":{amount},\"net\":{netAmount}}}"),
                        PersistLedger: true),
                    token).ConfigureAwait(false);

                double commentTotal;
                double postTotal;
                if (!commitResult.AlreadyCommitted)
                {
                    await using var updComment = new NpgsqlCommand("""
                        UPDATE social.forum_comments
                        SET merit_tipped_total = merit_tipped_total + $2
                        WHERE comment_id = $1
                        RETURNING merit_tipped_total
                        """, conn, tx);
                    updComment.Parameters.Add(new NpgsqlParameter { Value = commentId });
                    updComment.Parameters.Add(new NpgsqlParameter { Value = amount });
                    commentTotal = Convert.ToDouble(await updComment.ExecuteScalarAsync(token).ConfigureAwait(false) ?? amount);

                    await using var updPost = new NpgsqlCommand("""
                        UPDATE social.guide_posts
                        SET total_merit_tipped = total_merit_tipped + $2
                        WHERE post_id = $1
                        RETURNING total_merit_tipped
                        """, conn, tx);
                    updPost.Parameters.Add(new NpgsqlParameter { Value = postId });
                    updPost.Parameters.Add(new NpgsqlParameter { Value = amount });
                    postTotal = Convert.ToDouble(await updPost.ExecuteScalarAsync(token).ConfigureAwait(false) ?? amount);
                }
                else
                {
                    await using var readTotals = new NpgsqlCommand("""
                        SELECT c.merit_tipped_total, gp.total_merit_tipped
                        FROM social.forum_comments c
                        JOIN social.guide_posts gp ON gp.post_id = c.post_id
                        WHERE c.comment_id = $1
                        """, conn, tx);
                    readTotals.Parameters.Add(new NpgsqlParameter { Value = commentId });
                    await using var reader = await readTotals.ExecuteReaderAsync(token).ConfigureAwait(false);
                    commentTotal = 0d;
                    postTotal = 0d;
                    if (await reader.ReadAsync(token).ConfigureAwait(false))
                    {
                        commentTotal = reader.GetDouble(0);
                        postTotal = reader.GetDouble(1);
                    }
                }

                await CommitTransactionAsync(tx, txId, token).ConfigureAwait(false);
                var resp = new TipForumCommentMeritResponse(
                    postId.ToString("D"),
                    commentId.ToString("D"),
                    amount,
                    netAmount,
                    commentTotal,
                    postTotal);
                return (resp, responderId, !commitResult.AlreadyCommitted);
            }, ct).ConfigureAwait(false);
        }
        finally
        {
            PlayerCommitGates.ReleaseAll(stripes);
        }
    }

    /// <summary>交易帖主切换「已成交/关闭（closed）」或「进行中（open）」状态。</summary>
    public async ValueTask<GuidePostRow> SetTradePostStatusAsync(
        Guid postId,
        Guid authorId,
        bool closed,
        DateTimeOffset nowUtc,
        CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var tx = await conn.BeginTransactionAsync(ct).ConfigureAwait(false);

        await using (var checkCmd = new NpgsqlCommand("""
            SELECT author_id, board
            FROM social.guide_posts
            WHERE post_id = $1 AND deleted_at IS NULL
            FOR UPDATE
            """, conn, tx))
        {
            checkCmd.Parameters.Add(new NpgsqlParameter { Value = postId });
            await using var reader = await checkCmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
            if (!await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.NotFound, "该帖子不存在或已删除。");
            }
            if (reader.GetGuid(0) != authorId)
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.Forbidden, "仅交易帖主可以修改交易状态。");
            }
            if (reader.GetString(1) != ForumBoards.Trade)
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "仅交易板块帖子支持开关状态。");
            }
        }

        await using (var upd = new NpgsqlCommand("""
            UPDATE social.guide_posts
            SET status = $2,
                resolved_at = CASE WHEN $3 THEN $4 ELSE NULL END,
                updated_at = $4
            WHERE post_id = $1
            """, conn, tx))
        {
            upd.Parameters.Add(new NpgsqlParameter { Value = postId });
            upd.Parameters.Add(new NpgsqlParameter { Value = closed ? ForumPostStatuses.Closed : ForumPostStatuses.Open });
            upd.Parameters.Add(new NpgsqlParameter { Value = closed });
            upd.Parameters.Add(new NpgsqlParameter { Value = nowUtc });
            await upd.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        var row = await LoadSinglePostCoreAsync(conn, tx, postId, authorId, ct).ConfigureAwait(false)
            ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "帖子不存在。");
        await tx.CommitAsync(ct).ConfigureAwait(false);
        return row;
    }

    /// <summary>查询公开/运维 Bug 列表（脱敏，仅返回角色名与帖子/评论正文，不泄露账号敏感信息）。</summary>
    public async ValueTask<PublicBugListResponseDto> ListPublicBugsAsync(
        string statusFilter,
        int limit,
        int offset,
        bool includeComments,
        CancellationToken ct = default)
    {
        var statusToken = ForumPostStatuses.NormalizeToken(statusFilter);
        var normalizedStatus = ForumPostStatuses.IsBugStatus(statusToken) ? statusToken : "all";
        var clampedLimit = Math.Clamp(limit, 1, 200);
        var clampedOffset = Math.Max(0, offset);

        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);

        int totalCount;
        var statusParam = normalizedStatus != "all" ? normalizedStatus : null;
        await using (var countCmd = new NpgsqlCommand("""
            SELECT count(*)::integer
            FROM social.guide_posts gp
            JOIN identity.players p ON p.player_id = gp.author_id
            JOIN identity.accounts a ON a.account_id = p.account_id
            WHERE gp.deleted_at IS NULL
              AND gp.board = 'bug'
              AND p.status = 1 AND a.status = 1 AND NOT a.is_bot
              AND ($1::varchar IS NULL OR gp.status = $1)
            """, conn))
        {
            countCmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Varchar, Value = (object?)statusParam ?? DBNull.Value });
            totalCount = (int)(await countCmd.ExecuteScalarAsync(ct).ConfigureAwait(false) ?? 0);
        }

        if (totalCount == 0 || clampedOffset >= totalCount)
            return new PublicBugListResponseDto(normalizedStatus, totalCount, []);

        var rows = new List<(Guid PostId, string Title, string Body, string Status, string AuthorName, int RealmLevel, int CommentCount, string ResolutionNote, DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt, DateTimeOffset? ResolvedAt)>();
        await using (var listCmd = new NpgsqlCommand("""
            SELECT gp.post_id,
                   gp.title,
                   gp.body,
                   gp.status,
                   p.display_name,
                   GREATEST(1, FLOOR(COALESCE(proj.realm_rank, 1))::integer) AS realm_level,
                   gp.comment_count,
                   gp.resolution_note,
                   gp.created_at,
                   gp.updated_at,
                   gp.resolved_at
            FROM social.guide_posts gp
            JOIN identity.players p ON p.player_id = gp.author_id
            JOIN identity.accounts a ON a.account_id = p.account_id
            LEFT JOIN game.player_projection proj ON proj.player_id = gp.author_id
            WHERE gp.deleted_at IS NULL
              AND gp.board = 'bug'
              AND p.status = 1 AND a.status = 1 AND NOT a.is_bot
              AND ($1::varchar IS NULL OR gp.status = $1)
            ORDER BY gp.created_at DESC, gp.post_id DESC
            LIMIT $2 OFFSET $3
            """, conn))
        {
            listCmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Varchar, Value = (object?)statusParam ?? DBNull.Value });
            listCmd.Parameters.Add(new NpgsqlParameter { Value = clampedLimit });
            listCmd.Parameters.Add(new NpgsqlParameter { Value = clampedOffset });
            await using var reader = await listCmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
            while (await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                rows.Add((
                    reader.GetGuid(0),
                    reader.GetString(1),
                    reader.GetString(2),
                    reader.GetString(3),
                    reader.GetString(4),
                    reader.GetInt32(5),
                    reader.GetInt32(6),
                    reader.GetString(7),
                    reader.GetFieldValue<DateTimeOffset>(8).ToUniversalTime(),
                    reader.GetFieldValue<DateTimeOffset>(9).ToUniversalTime(),
                    reader.IsDBNull(10) ? null : reader.GetFieldValue<DateTimeOffset>(10).ToUniversalTime()));
            }
        }

        var commentsByPost = new Dictionary<Guid, List<PublicBugCommentDto>>();
        if (includeComments && rows.Count > 0)
        {
            var postIds = rows.Select(r => r.PostId).ToArray();
            await using var commentCmd = new NpgsqlCommand("""
                WITH ranked AS (
                    SELECT c.post_id,
                           c.comment_id,
                           p.display_name,
                           c.body,
                           c.created_at,
                           ROW_NUMBER() OVER (PARTITION BY c.post_id ORDER BY c.created_at DESC, c.comment_id DESC) AS rn
                    FROM social.forum_comments c
                    JOIN identity.players p ON p.player_id = c.author_id
                    JOIN identity.accounts a ON a.account_id = p.account_id
                    WHERE c.post_id = ANY($1)
                      AND c.deleted_at IS NULL
                      AND p.status = 1 AND a.status = 1 AND NOT a.is_bot
                )
                SELECT post_id, comment_id, display_name, body, created_at
                FROM ranked
                WHERE rn <= $2
                ORDER BY post_id, created_at ASC, comment_id ASC
                """, conn);
            commentCmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Uuid, Value = postIds });
            commentCmd.Parameters.Add(new NpgsqlParameter { Value = MaxPublicBugCommentsPerPost });
            await using var reader = await commentCmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
            while (await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                var pid = reader.GetGuid(0);
                if (!commentsByPost.TryGetValue(pid, out var bucket))
                {
                    bucket = [];
                    commentsByPost[pid] = bucket;
                }
                bucket.Add(new PublicBugCommentDto(
                    reader.GetGuid(1).ToString("D"),
                    reader.GetString(2),
                    reader.GetString(3),
                    reader.GetFieldValue<DateTimeOffset>(4).ToUniversalTime()));
            }
        }

        var items = rows.Select(r => new PublicBugItemDto(
            PostId: r.PostId.ToString("D"),
            Title: r.Title,
            Body: r.Body,
            Status: r.Status,
            AuthorName: r.AuthorName,
            AuthorRealmLevel: r.RealmLevel,
            CommentCount: r.CommentCount,
            ResolutionNote: r.ResolutionNote,
            CreatedAt: r.CreatedAt,
            UpdatedAt: r.UpdatedAt,
            ResolvedAt: r.ResolvedAt,
            Comments: commentsByPost.TryGetValue(r.PostId, out var cList) ? cList : [])).ToArray();

        return new PublicBugListResponseDto(normalizedStatus, totalCount, items);
    }

    /// <summary>内部运维 API 标记指定反馈帖为「已解决」或重新打开为「待解决」。</summary>
    public async ValueTask<PublicBugItemDto> OpsSetBugStatusAsync(
        Guid postId,
        bool resolved,
        string resolutionNote,
        DateTimeOffset nowUtc,
        CancellationToken ct = default)
        => await OpsSetBugStatusAsync(
            postId,
            resolved ? ForumPostStatuses.Resolved : ForumPostStatuses.Open,
            resolutionNote,
            nowUtc,
            ct).ConfigureAwait(false);

    /// <summary>内部运维 API 更新反馈帖归类状态（open 待解决 / adopted 已采纳 / resolved 已解决 / fixed 已修复）。</summary>
    public async ValueTask<PublicBugItemDto> OpsSetBugStatusAsync(
        Guid postId,
        string targetStatus,
        string resolutionNote,
        DateTimeOffset nowUtc,
        CancellationToken ct = default)
    {
        if (!ForumPostStatuses.IsBugStatus(targetStatus))
            throw new GuideOperationException(GuideOperationFailure.InvalidArgument, "反馈状态仅支持 open / adopted / resolved / fixed。");

        var isHandled = ForumPostStatuses.IsBugHandled(targetStatus);
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var tx = await conn.BeginTransactionAsync(ct).ConfigureAwait(false);

        await using (var upd = new NpgsqlCommand("""
            UPDATE social.guide_posts
            SET status = $2,
                resolution_note = $3,
                resolved_at = CASE WHEN $4 THEN $5 ELSE NULL END,
                updated_at = $5
            WHERE post_id = $1 AND board = 'bug' AND deleted_at IS NULL
            RETURNING post_id
            """, conn, tx))
        {
            upd.Parameters.Add(new NpgsqlParameter { Value = postId });
            upd.Parameters.Add(new NpgsqlParameter { Value = targetStatus });
            upd.Parameters.Add(new NpgsqlParameter { Value = isHandled ? resolutionNote : string.Empty });
            upd.Parameters.Add(new NpgsqlParameter { Value = isHandled });
            upd.Parameters.Add(new NpgsqlParameter { Value = nowUtc });
            if (await upd.ExecuteScalarAsync(ct).ConfigureAwait(false) is null)
            {
                await tx.RollbackAsync(ct).ConfigureAwait(false);
                throw new GuideOperationException(GuideOperationFailure.NotFound, "该 Bug 反馈不存在或已删除。");
            }
        }

        PublicBugItemDto? result = null;
        await using (var readCmd = new NpgsqlCommand("""
            SELECT gp.post_id, gp.title, gp.body, gp.status, p.display_name,
                   GREATEST(1, FLOOR(COALESCE(proj.realm_rank, 1))::integer) AS realm_level,
                   gp.comment_count, gp.resolution_note, gp.created_at, gp.updated_at, gp.resolved_at
            FROM social.guide_posts gp
            JOIN identity.players p ON p.player_id = gp.author_id
            LEFT JOIN game.player_projection proj ON proj.player_id = gp.author_id
            WHERE gp.post_id = $1
            LIMIT 1
            """, conn, tx))
        {
            readCmd.Parameters.Add(new NpgsqlParameter { Value = postId });
            await using var reader = await readCmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
            if (await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                result = new PublicBugItemDto(
                    PostId: reader.GetGuid(0).ToString("D"),
                    Title: reader.GetString(1),
                    Body: reader.GetString(2),
                    Status: reader.GetString(3),
                    AuthorName: reader.GetString(4),
                    AuthorRealmLevel: reader.GetInt32(5),
                    CommentCount: reader.GetInt32(6),
                    ResolutionNote: reader.GetString(7),
                    CreatedAt: reader.GetFieldValue<DateTimeOffset>(8).ToUniversalTime(),
                    UpdatedAt: reader.GetFieldValue<DateTimeOffset>(9).ToUniversalTime(),
                    ResolvedAt: reader.IsDBNull(10) ? null : reader.GetFieldValue<DateTimeOffset>(10).ToUniversalTime(),
                    Comments: []);
            }
        }

        await tx.CommitAsync(ct).ConfigureAwait(false);
        return result ?? throw new GuideOperationException(GuideOperationFailure.NotFound, "该 Bug 反馈不存在。");
    }

    private static AssetDelta[] BuildAssetTransferDeltas(
        string assetId,
        Guid payerId,
        Guid recipientId,
        double paidAmount,
        double recipientNetAmount)
    {
        if (recipientNetAmount > 0d)
        {
            return
            [
                new AssetDelta(payerId, assetId, string.Empty, -paidAmount),
                new AssetDelta(recipientId, assetId, string.Empty, recipientNetAmount)
            ];
        }
        return [new AssetDelta(payerId, assetId, string.Empty, -paidAmount)];
    }
}
