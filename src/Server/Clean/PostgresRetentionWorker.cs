namespace Server.Clean;

/// <summary>
/// 只清理可重建或超期运行/流水记录，确保热库体积在高负载 2c4g/40g 上保持严格有界：
/// - 瞬时幂等防重表 <c>economy.transient_idempotency</c> 保留 2 小时；
/// - 非白名单历史 <c>economy.transactions</c> 无延迟分批排空；
/// - 5 类白名单账本与日志（坊市/商店功德/登入上下线审计/PVP 斗法/邮件与跨玩家社交）统一热表保留 30 天（期满删除，依赖定期备份留档）；
/// - 余额表、活跃挂单与未投递 outbox 永不删除；
/// - 每 5 分钟触发一轮，单轮最多连续执行 8 个短事务批次以快速追平历史积压。
/// </summary>
public sealed class PostgresRetentionRepository(
    NpgsqlDataSource dataSource,
    ServerOptions options,
    ILogger<PostgresRetentionRepository> logger)
{
    private const int MaxPassesPerCycle = 8;
    private readonly LogThrottle _badReplacementLog = new(TimeSpan.FromMinutes(1));

    private enum CleanupStepKind
    {
        Outbox,
        DeadOutbox,
        DeadFlushQueue,
        StaleRuntimeLeases,
        Sessions,
        Audit,
        RiskEvents,
        ComputeJobs,
        DataProtectionKeys,
        SettlementClaims,
        ParticipationInboxes,
        TransientIdempotency,
        NonWhitelistTransactions,
        WhitelistTransactions,
        DuelLogs,
        ArenaReplays,
        MarketTrades,
        TerminalOrders,
        TerminalReservations,
        ShopDailyPurchases,
        ShopWeeklyPurchases,
        ExpiredPlayerMails,
        ExpiredBroadcastMails,
        TerminalScheduledMails,
        StickerTombstones,
        ExpiredLoadoutInspectGrants,
        ExpiredGuideDailyQuotas,
        ExpiredForumGeneralDailyQuotas,
        ExpiredForumGeneralWeeklyQuotas,
        ExpiredForumQuestionRewardPairs,
        DeletedForumComments,
        DeletedGuidePosts,
        FinishedDouDiZhuGames,
        TerminalNpcOffers,
        ExpiredNpcBailoutUsage,
        ExpiredChatImageUploadEvents,
        Count
    }

    private sealed record CleanupStepSpec(
        CleanupStepKind Kind,
        object Cutoff,
        int BatchSize,
        string SelectorSql,
        string DeleteTemplate,
        CleanupStepKind? TriggeredBy = null);

    /// <summary>按外键安全顺序逐表独立短事务多批排空可清理数据；单表故障或锁超时不回滚已提交批，且跳过已清空表以节省 IOPS。</summary>
    public async ValueTask<RetentionResult> PruneAsync(
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        var outboxBefore = now - options.DeliveredOutboxRetention;
        var deadBefore = now - TimeSpan.FromDays(7);
        var staleLeaseBefore = now - TimeSpan.FromHours(1);
        var sessionsBefore = now - options.SessionRetention;
        var auditBefore = now - options.AuditRetention;
        var ledgerBefore = now - options.LedgerRetention;
        var stickerTombstonesBeforeMs = ledgerBefore.ToUnixTimeMilliseconds();
        var transientBefore = now - options.TransientIdempotencyRetention;
        var riskBefore = now - options.AccountRiskEventRetention;
        var computeBefore = now - options.ComputeJobRetention;
        var keysBefore = now - options.DataProtectionKeyRetention;
        var claimsBefore = now - options.SettlementClaimRetention;
        var normalBatch = options.RetentionBatchSize;
        var largeBatch = Math.Min(10_000, normalBatch * 16);

        CleanupStepSpec[] steps =
        [
            new(CleanupStepKind.Outbox, outboxBefore, normalBatch, """
                SELECT outbox_id
                FROM platform.integration_outbox
                WHERE delivered_at IS NOT NULL AND delivered_at < $1
                ORDER BY delivered_at
                LIMIT $2
                """, "DELETE FROM platform.integration_outbox o USING ({0}) doomed WHERE o.outbox_id = doomed.outbox_id"),

            new(CleanupStepKind.DeadOutbox, deadBefore, normalBatch, """
                SELECT outbox_id
                FROM platform.integration_outbox
                WHERE delivered_at IS NULL AND status = 'dead' AND visible_at < $1
                ORDER BY visible_at
                LIMIT $2
                """, "DELETE FROM platform.integration_outbox o USING ({0}) doomed WHERE o.outbox_id = doomed.outbox_id"),

            new(CleanupStepKind.DeadFlushQueue, deadBefore, normalBatch, "", ""),

            new(CleanupStepKind.StaleRuntimeLeases, staleLeaseBefore, normalBatch, """
                SELECT player_id
                FROM game.player_runtime_leases
                WHERE lease_until < $1
                ORDER BY lease_until, player_id
                LIMIT $2 FOR UPDATE SKIP LOCKED
                """, "DELETE FROM game.player_runtime_leases l USING ({0}) doomed WHERE l.player_id = doomed.player_id AND l.lease_until < $1"),

            new(CleanupStepKind.Sessions, sessionsBefore, normalBatch, """
                SELECT session_id
                FROM identity.auth_sessions
                WHERE (revoked_at IS NOT NULL AND revoked_at < $1)
                   OR expires_at < $1
                ORDER BY expires_at
                LIMIT $2
                """, "DELETE FROM identity.auth_sessions s USING ({0}) doomed WHERE s.session_id = doomed.session_id"),

            new(CleanupStepKind.Audit, auditBefore, largeBatch, """
                SELECT event_id
                FROM identity.audit_events
                WHERE occurred_at < $1
                ORDER BY occurred_at
                LIMIT $2
                """, "DELETE FROM identity.audit_events e USING ({0}) doomed WHERE e.event_id = doomed.event_id"),

            new(CleanupStepKind.RiskEvents, riskBefore, largeBatch, """
                SELECT event_id FROM identity.account_risk_events WHERE occurred_at < $1 ORDER BY occurred_at LIMIT $2
                """, "DELETE FROM identity.account_risk_events e USING ({0}) doomed WHERE e.event_id = doomed.event_id"),

            new(CleanupStepKind.ComputeJobs, computeBefore, normalBatch, """
                SELECT job_id
                FROM platform.compute_jobs
                WHERE updated_at < $1
                  AND status IN ('succeeded', 'failed', 'cancelled', 'dead')
                ORDER BY updated_at
                LIMIT $2
                """, "DELETE FROM platform.compute_jobs j USING ({0}) doomed WHERE j.job_id = doomed.job_id"),

            new(CleanupStepKind.DataProtectionKeys, keysBefore, normalBatch, """
                SELECT key_id
                FROM identity.data_protection_keys
                WHERE expires_at IS NOT NULL AND expires_at < $1
                ORDER BY expires_at
                LIMIT $2
                """, "DELETE FROM identity.data_protection_keys k USING ({0}) doomed WHERE k.key_id = doomed.key_id"),

            new(CleanupStepKind.SettlementClaims, claimsBefore, normalBatch, """
                SELECT player_id, request_id
                FROM market.settlement_claims
                WHERE claimed_at < $1
                ORDER BY claimed_at
                LIMIT $2
                """, "DELETE FROM market.settlement_claims c USING ({0}) doomed WHERE c.player_id = doomed.player_id AND c.request_id = doomed.request_id"),

            // 终局已消费组队结算载荷回收必须在清理关联事务前执行，以释放 consumed_transaction_id 外键占用。
            new(CleanupStepKind.ParticipationInboxes, now, normalBatch, """
                SELECT inbox.session_id, inbox.player_id, inbox.sequence
                FROM social.party_session_inbox inbox
                JOIN social.party_sessions session ON session.session_id = inbox.session_id
                WHERE session.ended_at IS NOT NULL AND inbox.consumed_at <= $1
                ORDER BY inbox.consumed_at
                LIMIT $2
                """, "DELETE FROM social.party_session_inbox inbox USING ({0}) doomed WHERE inbox.session_id = doomed.session_id AND inbox.player_id = doomed.player_id AND inbox.sequence = doomed.sequence"),

            // 1. 瞬时经济幂等防重表（保留 2 小时）：承载 PersistLedger=false 的短期防重窗口。
            new(CleanupStepKind.TransientIdempotency, transientBefore, largeBatch, """
                SELECT player_id, idempotency_key
                FROM economy.transient_idempotency
                WHERE created_at < $1
                ORDER BY created_at
                LIMIT $2
                """, """
                DELETE FROM economy.transient_idempotency t
                USING ({0}) doomed
                WHERE t.player_id = doomed.player_id AND t.idempotency_key = doomed.idempotency_key
                """),

            // 2. 非白名单历史流水（单人模拟/战斗掉落/养成消耗/participation.settlement 等）立即排空，级联删除 economy.transaction_lines。
            new(CleanupStepKind.NonWhitelistTransactions, now, largeBatch, """
                SELECT t.transaction_id
                FROM economy.transactions t
                WHERE t.created_at <= $1
                  AND NOT (
                      t.transaction_type IN ('market', 'shop.buy', 'player.unlock_avatar', 'monthly_card.activate', 'mail.claim', 'participation.assets', 'building.contribute', 'doudizhu.escrow', 'doudizhu.settlement', 'guide.reward', 'forum.question_reward', 'forum.merit_tip', 'privacy.inspect', 'system-grant')
                      OR t.transaction_type LIKE 'market.%'
                      OR t.transaction_type LIKE 'invitation.%'
                      OR t.transaction_type LIKE 'zongmen.%'
                      OR t.transaction_type LIKE 'dongfu.%'
                      OR t.transaction_type LIKE 'lingtian.%'
                      OR t.transaction_type LIKE 'ops.%'
                  )
                  AND NOT EXISTS (SELECT 1 FROM social.party_session_inbox i WHERE i.consumed_transaction_id = t.transaction_id)
                ORDER BY t.created_at
                LIMIT $2
                """, "DELETE FROM economy.transactions t USING ({0}) doomed WHERE t.transaction_id = doomed.transaction_id",
                TriggeredBy: CleanupStepKind.ParticipationInboxes),

            // 3. 白名单不可变账本（坊市/商店功德/邮件与跨玩家社交消耗品交互）统一热表保留 30 天。
            new(CleanupStepKind.WhitelistTransactions, ledgerBefore, largeBatch, """
                SELECT t.transaction_id
                FROM economy.transactions t
                WHERE t.created_at < $1
                  AND (
                      t.transaction_type IN ('market', 'shop.buy', 'player.unlock_avatar', 'monthly_card.activate', 'mail.claim', 'participation.assets', 'building.contribute', 'doudizhu.escrow', 'doudizhu.settlement', 'guide.reward', 'forum.question_reward', 'forum.merit_tip', 'privacy.inspect', 'system-grant')
                      OR t.transaction_type LIKE 'market.%'
                      OR t.transaction_type LIKE 'invitation.%'
                      OR t.transaction_type LIKE 'zongmen.%'
                      OR t.transaction_type LIKE 'dongfu.%'
                      OR t.transaction_type LIKE 'lingtian.%'
                      OR t.transaction_type LIKE 'ops.%'
                  )
                  AND NOT EXISTS (SELECT 1 FROM social.party_session_inbox i WHERE i.consumed_transaction_id = t.transaction_id)
                ORDER BY t.created_at
                LIMIT $2
                """, "DELETE FROM economy.transactions t USING ({0}) doomed WHERE t.transaction_id = doomed.transaction_id",
                TriggeredBy: CleanupStepKind.ParticipationInboxes),

            // 4. PVP 斗法完整收益日志：统一 30 天滚动清理。
            new(CleanupStepKind.DuelLogs, ledgerBefore, largeBatch, """
                SELECT duel_log_id
                FROM game.duel_logs
                WHERE occurred_at < $1
                ORDER BY occurred_at
                LIMIT $2
                """, "DELETE FROM game.duel_logs d USING ({0}) doomed WHERE d.duel_log_id = doomed.duel_log_id"),

            // 只回收分局事件，不影响永久历史、称号和发奖幂等键。
            new(CleanupStepKind.ArenaReplays, now - TimeSpan.FromDays(30), normalBatch, """
                SELECT replay_key FROM game.arena_replays
                WHERE created_at <= $1
                ORDER BY created_at
                LIMIT $2
                """, "DELETE FROM game.arena_replays r USING ({0}) doomed WHERE r.replay_key = doomed.replay_key"),

            // 5. 坊市成交明细：必须在终态 orders 之前删除，释放 buy_order_id/sell_order_id 外键约束。
            new(CleanupStepKind.MarketTrades, ledgerBefore, largeBatch, """
                SELECT trade_id
                FROM market.trades
                WHERE traded_at < $1
                ORDER BY traded_at
                LIMIT $2
                """, "DELETE FROM market.trades t USING ({0}) doomed WHERE t.trade_id = doomed.trade_id"),

            // 6. 无活跃成交外键引用的超期终态挂单：活跃单（active / partially_filled）与 30 天内完结单永不删除。
            new(CleanupStepKind.TerminalOrders, ledgerBefore, largeBatch, """
                SELECT o.order_id
                FROM market.orders o
                WHERE o.status IN ('filled', 'cancelled', 'expired')
                  AND o.updated_at < $1
                  AND NOT EXISTS (
                      SELECT 1 FROM market.trades tr
                      WHERE tr.buy_order_id = o.order_id OR tr.sell_order_id = o.order_id
                  )
                ORDER BY o.updated_at
                LIMIT $2
                """, "DELETE FROM market.orders o USING ({0}) doomed WHERE o.order_id = doomed.order_id",
                TriggeredBy: CleanupStepKind.MarketTrades),

            // 7. 终态冻结预占行（consumed / released）：活跃冻结行永不删除。
            new(CleanupStepKind.TerminalReservations, ledgerBefore, largeBatch, """
                SELECT reservation_id
                FROM economy.reservations
                WHERE status <> 'active' AND updated_at < $1
                ORDER BY updated_at
                LIMIT $2
                """, "DELETE FROM economy.reservations r USING ({0}) doomed WHERE r.reservation_id = doomed.reservation_id"),

            // 8. 过期系统商店每日限购记录。
            new(CleanupStepKind.ShopDailyPurchases, ledgerBefore, largeBatch, """
                SELECT player_id, offer_id, day_index
                FROM economy.shop_daily_purchases
                WHERE updated_at < $1
                ORDER BY updated_at
                LIMIT $2
                """, """
                DELETE FROM economy.shop_daily_purchases p
                USING ({0}) doomed
                WHERE p.player_id = doomed.player_id AND p.offer_id = doomed.offer_id AND p.day_index = doomed.day_index
                """),

            // 9. 过期系统商店每周限购记录。
            new(CleanupStepKind.ShopWeeklyPurchases, ledgerBefore, largeBatch, """
                SELECT player_id, offer_id, week_index
                FROM economy.shop_weekly_purchases
                WHERE updated_at < $1
                ORDER BY updated_at
                LIMIT $2
                """, """
                DELETE FROM economy.shop_weekly_purchases p
                USING ({0}) doomed
                WHERE p.player_id = doomed.player_id AND p.offer_id = doomed.offer_id AND p.week_index = doomed.week_index
                """),

            new(CleanupStepKind.ExpiredPlayerMails, now, normalBatch, """
                SELECT mail_id
                FROM social.player_mails
                WHERE expires_at IS NOT NULL AND expires_at < $1
                ORDER BY expires_at
                LIMIT $2
                """, "DELETE FROM social.player_mails m USING ({0}) doomed WHERE m.mail_id = doomed.mail_id"),

            new(CleanupStepKind.ExpiredBroadcastMails, now, normalBatch, """
                SELECT broadcast_id
                FROM social.broadcast_mails
                WHERE expires_at IS NOT NULL AND expires_at < $1
                ORDER BY expires_at
                LIMIT $2
                """, "DELETE FROM social.broadcast_mails m USING ({0}) doomed WHERE m.broadcast_id = doomed.broadcast_id"),

            new(CleanupStepKind.TerminalScheduledMails, ledgerBefore, normalBatch, """
                SELECT schedule_id
                FROM social.scheduled_mails
                WHERE status IN ('completed', 'cancelled') AND updated_at < $1
                ORDER BY updated_at
                LIMIT $2
                """, "DELETE FROM social.scheduled_mails s USING ({0}) doomed WHERE s.schedule_id = doomed.schedule_id"),

            // 9. 传音表情包软删除墓碑：超过 30 天的 deleted_at 记录彻底清除（deleted_at 为 Unix 毫秒时间戳）。
            new(CleanupStepKind.StickerTombstones, stickerTombstonesBeforeMs, normalBatch, """
                SELECT player_id, sticker_id
                FROM social.player_stickers
                WHERE deleted_at IS NOT NULL AND deleted_at < $1
                ORDER BY deleted_at
                LIMIT $2
                """, """
                DELETE FROM social.player_stickers s
                USING ({0}) doomed
                WHERE s.player_id = doomed.player_id AND s.sticker_id = doomed.sticker_id
                """),

            // 10. 过期超过 7 天的配装付费查阅当日授权、攻略每日额度记录及软删除超过 30 天的攻略帖子（级联清理子表）。
            new(CleanupStepKind.ExpiredLoadoutInspectGrants, deadBefore, normalBatch, """
                SELECT viewer_id, target_id, access_date
                FROM social.loadout_inspect_grants
                WHERE expires_at < $1
                ORDER BY expires_at
                LIMIT $2
                """, """
                DELETE FROM social.loadout_inspect_grants g
                USING ({0}) doomed
                WHERE g.viewer_id = doomed.viewer_id AND g.target_id = doomed.target_id AND g.access_date = doomed.access_date
                """),

            new(CleanupStepKind.ExpiredGuideDailyQuotas, deadBefore, normalBatch, """
                SELECT player_id, post_date
                FROM social.guide_daily_quotas
                WHERE updated_at < $1
                ORDER BY updated_at
                LIMIT $2
                """, """
                DELETE FROM social.guide_daily_quotas q
                USING ({0}) doomed
                WHERE q.player_id = doomed.player_id AND q.post_date = doomed.post_date
                """),

            new(CleanupStepKind.ExpiredForumGeneralDailyQuotas, deadBefore, normalBatch, """
                SELECT player_id, post_date
                FROM social.forum_general_daily_quotas
                WHERE updated_at < $1
                ORDER BY updated_at
                LIMIT $2
                """, """
                DELETE FROM social.forum_general_daily_quotas q
                USING ({0}) doomed
                WHERE q.player_id = doomed.player_id AND q.post_date = doomed.post_date
                """),

            new(CleanupStepKind.ExpiredForumGeneralWeeklyQuotas, now - TimeSpan.FromDays(21), normalBatch, """
                SELECT player_id, week_start_date
                FROM social.forum_general_weekly_quotas
                WHERE updated_at < $1
                ORDER BY updated_at
                LIMIT $2
                """, """
                DELETE FROM social.forum_general_weekly_quotas q
                USING ({0}) doomed
                WHERE q.player_id = doomed.player_id AND q.week_start_date = doomed.week_start_date
                """),

            new(CleanupStepKind.ExpiredForumQuestionRewardPairs, deadBefore, normalBatch, """
                SELECT asker_id, responder_id, reward_date
                FROM social.forum_question_reward_pairs
                WHERE created_at < $1
                ORDER BY created_at
                LIMIT $2
                """, """
                DELETE FROM social.forum_question_reward_pairs p
                USING ({0}) doomed
                WHERE p.asker_id = doomed.asker_id AND p.responder_id = doomed.responder_id AND p.reward_date = doomed.reward_date
                """),

            new(CleanupStepKind.DeletedForumComments, ledgerBefore, normalBatch, """
                SELECT comment_id
                FROM social.forum_comments
                WHERE deleted_at IS NOT NULL AND deleted_at < $1
                ORDER BY deleted_at
                LIMIT $2
                """, "DELETE FROM social.forum_comments c USING ({0}) doomed WHERE c.comment_id = doomed.comment_id"),

            new(CleanupStepKind.DeletedGuidePosts, ledgerBefore, normalBatch, """
                SELECT post_id
                FROM social.guide_posts
                WHERE deleted_at IS NOT NULL AND deleted_at < $1
                ORDER BY deleted_at
                LIMIT $2
                """, "DELETE FROM social.guide_posts p USING ({0}) doomed WHERE p.post_id = doomed.post_id"),

            // 11. 已结束超过 2 小时的斗地主终态牌局检查点（未全员主动点离开的残留赛后视图）。
            new(CleanupStepKind.FinishedDouDiZhuGames, transientBefore, normalBatch, """
                SELECT game_id
                FROM social.doudizhu_games
                WHERE status <> 0 AND updated_at < $1
                ORDER BY updated_at
                LIMIT $2
                """, "DELETE FROM social.doudizhu_games g USING ({0}) doomed WHERE g.game_id = doomed.game_id"),

            // 12. 坊市云游散修终态传音议价单（保留 7 天）与超期每日限额汇总行（保留 30 天）。
            new(CleanupStepKind.TerminalNpcOffers, deadBefore, normalBatch, """
                SELECT order_id
                FROM market.npc_offers
                WHERE status IN ('settled', 'declined', 'expired', 'invalidated') AND updated_at < $1
                ORDER BY updated_at
                LIMIT $2
                """, "DELETE FROM market.npc_offers o USING ({0}) doomed WHERE o.order_id = doomed.order_id"),

            new(CleanupStepKind.ExpiredNpcBailoutUsage, DateOnly.FromDateTime(ledgerBefore.UtcDateTime), normalBatch, """
                SELECT day_key, player_id
                FROM market.npc_bailout_daily_usage
                WHERE day_key < $1
                ORDER BY day_key
                LIMIT $2
                """, """
                DELETE FROM market.npc_bailout_daily_usage u
                USING ({0}) doomed
                WHERE u.day_key = doomed.day_key AND u.player_id = doomed.player_id
                """),

            // 13. 传音会员图床上传频控滑动窗口事件：清理超过 25 小时的历史频控行（覆盖 24 小时日限流窗口并预留 1 小时余量）。
            new(CleanupStepKind.ExpiredChatImageUploadEvents, now - TimeSpan.FromHours(25), normalBatch, """
                SELECT event_id
                FROM social.chat_image_upload_events
                WHERE uploaded_at < $1
                ORDER BY uploaded_at
                LIMIT $2
                """, "DELETE FROM social.chat_image_upload_events e USING ({0}) doomed WHERE e.event_id = doomed.event_id"),
        ];

        var totals = new int[(int)CleanupStepKind.Count];
        var hasBacklog = new bool[(int)CleanupStepKind.Count];
        Array.Fill(hasBacklog, true);

        var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        try
        {
        for (var pass = 0; pass < MaxPassesPerCycle; pass++)
        {
            var anyHitCap = false;
            foreach (var step in steps)
            {
                // API 始终执行完整留存；独立 worker 不需要身份、租约、账本等敏感表权限。
                if (options.ProcessRole == ServerProcessRole.PersistenceWorker
                    && step.Kind is not (CleanupStepKind.Outbox or CleanupStepKind.DeadOutbox or CleanupStepKind.DeadFlushQueue))
                    continue;
                var idx = (int)step.Kind;
                var shouldRun = hasBacklog[idx] || (step.TriggeredBy is { } dep && hasBacklog[(int)dep]);
                if (!shouldRun) continue;

                NpgsqlTransaction? transaction = null;
                try
                {
                    if (connection.FullState != System.Data.ConnectionState.Open)
                    {
                        await connection.DisposeAsync();
                        connection = await dataSource.OpenConnectionAsync(cancellationToken);
                    }
                    transaction = await connection.BeginTransactionAsync(cancellationToken);
                    var deleted = step.Kind == CleanupStepKind.DeadFlushQueue
                        ? await DeleteReplacedDeadSectionsAsync(connection, transaction, deadBefore, step.BatchSize, cancellationToken)
                        : await DeleteBatchAsync(connection, transaction, step.SelectorSql, step.DeleteTemplate,
                            step.Cutoff, step.BatchSize, cancellationToken);
                    await transaction.CommitAsync(cancellationToken);

                    totals[idx] += deleted;
                    hasBacklog[idx] = deleted >= step.BatchSize;
                    if (hasBacklog[idx]) anyHitCap = true;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    if (transaction is not null)
                    {
                        try { await transaction.RollbackAsync(CancellationToken.None); }
                        catch { }
                    }
                    hasBacklog[idx] = false;
                    logger.LogWarning(ex, "留存清理单步异常，已隔离并继续清理后续表 step={Step} pass={Pass}", step.Kind, pass);
                }
                finally
                {
                    if (transaction is not null)
                        await transaction.DisposeAsync();
                }
            }
            if (!anyHitCap) break;
        }
        }
        finally
        {
            await connection.DisposeAsync();
        }

        var result = new RetentionResult(
            totals[(int)CleanupStepKind.Outbox],
            totals[(int)CleanupStepKind.Sessions],
            totals[(int)CleanupStepKind.Audit],
            totals[(int)CleanupStepKind.ComputeJobs],
            totals[(int)CleanupStepKind.DataProtectionKeys],
            totals[(int)CleanupStepKind.SettlementClaims],
            totals[(int)CleanupStepKind.RiskEvents],
            totals[(int)CleanupStepKind.ParticipationInboxes],
            totals[(int)CleanupStepKind.NonWhitelistTransactions] + totals[(int)CleanupStepKind.WhitelistTransactions],
            totals[(int)CleanupStepKind.TransientIdempotency],
            totals[(int)CleanupStepKind.ExpiredPlayerMails]
                + totals[(int)CleanupStepKind.ExpiredBroadcastMails]
                + totals[(int)CleanupStepKind.TerminalScheduledMails],
            totals[(int)CleanupStepKind.DuelLogs],
            totals[(int)CleanupStepKind.MarketTrades],
            totals[(int)CleanupStepKind.TerminalOrders],
            totals[(int)CleanupStepKind.TerminalReservations],
            totals[(int)CleanupStepKind.ShopDailyPurchases],
            totals[(int)CleanupStepKind.ShopWeeklyPurchases],
            totals[(int)CleanupStepKind.StaleRuntimeLeases],
            totals[(int)CleanupStepKind.DeadFlushQueue],
            totals[(int)CleanupStepKind.DeadOutbox],
            totals[(int)CleanupStepKind.StickerTombstones],
            totals[(int)CleanupStepKind.ExpiredLoadoutInspectGrants]
                + totals[(int)CleanupStepKind.ExpiredGuideDailyQuotas]
                + totals[(int)CleanupStepKind.ExpiredForumGeneralDailyQuotas]
                + totals[(int)CleanupStepKind.ExpiredForumGeneralWeeklyQuotas]
                + totals[(int)CleanupStepKind.ExpiredForumQuestionRewardPairs]
                + totals[(int)CleanupStepKind.DeletedForumComments]
                + totals[(int)CleanupStepKind.DeletedGuidePosts]
                + totals[(int)CleanupStepKind.FinishedDouDiZhuGames]
                + totals[(int)CleanupStepKind.TerminalNpcOffers]
                + totals[(int)CleanupStepKind.ExpiredNpcBailoutUsage]
                + totals[(int)CleanupStepKind.ExpiredChatImageUploadEvents],
            totals[(int)CleanupStepKind.ArenaReplays]);

        if (result.Total > 0)
            logger.LogInformation(
                "已完成运行与白名单流水清理 outbox={Outbox} deadOutbox={DeadOutbox} deadQueue={DeadQueue} staleLeases={StaleLeases} sessions={Sessions} audit={Audit} compute={Compute} dataProtectionKeys={DataProtectionKeys} settlementClaims={SettlementClaims} accountRiskEvents={AccountRiskEvents} participationInboxes={ParticipationInboxes} transactions={Transactions} transientIdempotency={TransientIdempotency} expiredMails={ExpiredMails} duelLogs={DuelLogs} marketTrades={MarketTrades} terminalOrders={TerminalOrders} terminalReservations={TerminalReservations} shopDailyPurchases={ShopDailyPurchases} shopWeeklyPurchases={ShopWeeklyPurchases} stickerTombstones={StickerTombstones} arenaReplays={ArenaReplays}",
                result.Outbox, result.DeadOutboxRows, result.DeadQueueRows, result.StaleRuntimeLeases,
                result.Sessions, result.Audit, result.ComputeJobs, result.DataProtectionKeys,
                result.SettlementClaims, result.AccountRiskEvents, result.ParticipationInboxes, result.EmptyTransactions,
                result.TransientIdempotency, result.ExpiredMails, result.DuelLogs, result.MarketTrades,
                result.TerminalOrders, result.TerminalReservations, result.ShopDailyPurchases, result.ShopWeeklyPurchases, result.StickerTombstones, result.ArenaReplays);
        return result;
    }

    private async Task<int> DeleteReplacedDeadSectionsAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
        DateTimeOffset before, int batchSize, CancellationToken cancellationToken)
    {
        var validated = new List<long>();
        // 同时钉住候选死信和实际落盘替代行。不得在校验之后把恢复中的行或坏替代者当作清理证据。
        await using (var select = new NpgsqlCommand("""
            SELECT q.queue_id, s.player_id, s.section_kind, s.section_version, s.schema_version,
                   s.codec, s.payload, s.raw_bytes, s.checksum, s.updated_at
            FROM platform.section_flush_queue q
            JOIN game.player_state_sections s ON s.player_id = q.player_id AND s.section_kind = q.section_kind
            WHERE q.status = 'dead' AND q.updated_at < $1 AND s.section_version > q.state_version
              AND s.schema_version = $3
            ORDER BY q.updated_at, q.queue_id
            LIMIT $2 FOR UPDATE OF q SKIP LOCKED FOR SHARE OF s SKIP LOCKED
            """, connection, transaction))
        {
            select.Parameters.Add(new NpgsqlParameter { Value = before });
            select.Parameters.Add(new NpgsqlParameter { Value = batchSize });
            select.Parameters.Add(new NpgsqlParameter { Value = SectionCodec.CurrentSchemaVersion });
            await using var reader = await select.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var queueId = reader.GetInt64(0);
                var replacement = new StoredSection(reader.GetGuid(1), reader.GetString(2), reader.GetInt64(3),
                    reader.GetInt32(4), reader.GetString(5), reader.GetFieldValue<byte[]>(6), reader.GetInt32(7),
                    reader.GetString(8), reader.GetFieldValue<DateTimeOffset>(9));
                try { PostgresSectionRepository.VerifySectionPayload(replacement); }
                catch (InvalidDataException ex)
                {
                    if (_badReplacementLog.TryAcquire())
                        logger.LogWarning(ex, "刷盘死信的落盘替代分段无效，保留证据 queueId={QueueId} player={PlayerId} section={Section}",
                            queueId, replacement.PlayerId, replacement.SectionKind);
                    continue;
                }
                validated.Add(queueId);
            }
        }
        if (validated.Count == 0) return 0;
        await using var delete = new NpgsqlCommand("""
            DELETE FROM platform.section_flush_queue WHERE queue_id = ANY($1) AND status = 'dead' AND updated_at < $2
            """, connection, transaction);
        delete.Parameters.Add(new NpgsqlParameter { Value = validated.ToArray() });
        delete.Parameters.Add(new NpgsqlParameter { Value = before });
        return await delete.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task<int> DeleteBatchAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        string selectorSql,
        string deleteTemplate,
        object before,
        int batchSize,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(string.Format(
            System.Globalization.CultureInfo.InvariantCulture,
            deleteTemplate,
            selectorSql), connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = before });
        command.Parameters.Add(new NpgsqlParameter { Value = batchSize });
        return await command.ExecuteNonQueryAsync(cancellationToken);
    }
}

/// <summary>一轮清理的删除行数统计。</summary>
/// <param name="Outbox">已删除的已投递 outbox 行数。</param>
/// <param name="Sessions">已删除的过期/已撤销会话行数。</param>
/// <param name="Audit">已删除的审计事件行数。</param>
/// <param name="ComputeJobs">已删除的终态冷挂机任务行数。</param>
/// <param name="DataProtectionKeys">已删除的过期 Data Protection key 行数。</param>
/// <param name="SettlementClaims">已删除的过期结算确认游标行数。</param>
/// <param name="AccountRiskEvents">已删除的过期账号风险事件行数。</param>
/// <param name="ParticipationInboxes">已删除的终态会话已消费结算载荷行数。</param>
/// <param name="EmptyTransactions">已删除的非白名单/超期白名单经济流水事务行数。</param>
/// <param name="TransientIdempotency">已删除的超期瞬时经济幂等防重行数。</param>
/// <param name="ExpiredMails">已删除的过期个人邮件与全服群发公告行数。</param>
/// <param name="DuelLogs">已删除的超期 PVP 斗法日志行数。</param>
/// <param name="MarketTrades">已删除的超期坊市成交明细行数。</param>
/// <param name="TerminalOrders">已删除的超期无引用终态挂单行数。</param>
/// <param name="TerminalReservations">已删除的超期终态冻结记录行数。</param>
/// <param name="ShopDailyPurchases">已删除的超期系统商店每日限购记录行数。</param>
/// <param name="ShopWeeklyPurchases">已删除的超期系统商店每周限购记录行数。</param>
/// <param name="StaleRuntimeLeases">已删除的超期玩家运行时租约行数。</param>
/// <param name="DeadQueueRows">已删除的超期 section 死信队列行数。</param>
/// <param name="DeadOutboxRows">已删除的超期 outbox 死信行数。</param>
/// <param name="StickerTombstones">已删除的超期表情包软删除墓碑行数。</param>
/// <param name="ArenaReplays">已删除的超期竞技场分局事件行数。</param>
public sealed record RetentionResult(
    int Outbox,
    int Sessions,
    int Audit,
    int ComputeJobs,
    int DataProtectionKeys,
    int SettlementClaims,
    int AccountRiskEvents,
    int ParticipationInboxes = 0,
    int EmptyTransactions = 0,
    int TransientIdempotency = 0,
    int ExpiredMails = 0,
    int DuelLogs = 0,
    int MarketTrades = 0,
    int TerminalOrders = 0,
    int TerminalReservations = 0,
    int ShopDailyPurchases = 0,
    int ShopWeeklyPurchases = 0,
    int StaleRuntimeLeases = 0,
    int DeadQueueRows = 0,
    int DeadOutboxRows = 0,
    int StickerTombstones = 0,
    int GuideAndPrivacyPruned = 0,
    int ArenaReplays = 0)
{
    /// <summary>本轮删除总行数。</summary>
    public int Total => Outbox + Sessions + Audit + ComputeJobs + DataProtectionKeys + SettlementClaims
        + AccountRiskEvents + ParticipationInboxes + EmptyTransactions + TransientIdempotency + ExpiredMails
        + DuelLogs + ArenaReplays + MarketTrades + TerminalOrders + TerminalReservations + ShopDailyPurchases + ShopWeeklyPurchases
        + StaleRuntimeLeases + DeadQueueRows + DeadOutboxRows + StickerTombstones + GuideAndPrivacyPruned;
}

/// <summary>定期清理后台任务：启动 5 分钟后首次执行，之后按配置周期（默认 5 分钟）多批排空超期流水与日志。</summary>
public sealed class PostgresRetentionWorker(
    PostgresRetentionRepository repository,
    ServerOptions options,
    ILogger<PostgresRetentionWorker> logger) : BackgroundService
{
    private readonly LogThrottle _errorLog = new(TimeSpan.FromMinutes(1));

    /// <summary>
    /// 清理主循环：启动延迟 5 分钟（避开建库与 key-ring 热路径）后首跑，
    /// 之后经 PeriodicTimer 按 <see cref="ServerOptions.RetentionInterval"/> 触发一轮
    /// <see cref="PostgresRetentionRepository.PruneAsync"/>；单轮失败经节流记日志，下个周期重试。
    /// </summary>
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try { await Task.Delay(TimeSpan.FromMinutes(5), stoppingToken); }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }

        using var timer = new PeriodicTimer(options.RetentionInterval);
        do
        {
            try { await repository.PruneAsync(DateTimeOffset.UtcNow, stoppingToken); }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception exception)
            {
                if (_errorLog.TryAcquire()) logger.LogError(exception, "运行与流水留存清理失败，将在下个周期重试。");
            }
        }
        while (await HostedLoopSupport.WaitNextTickQuietlyAsync(timer, stoppingToken));
    }
}
