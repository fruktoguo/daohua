-- 0075_v74_to_v75.sql
-- v74 -> v75 兼容迁移：
--   1. 新增定时与循环邮件调度表 social.scheduled_mails 及到期/终态两张部分索引；
--   2. 为 daohua_bootstrap / daohua_api / daohua_worker 补齐表属主、DML 与 social 序列权限；
--   3. 玩家分段载荷结构与存档标签保持 v53 不变。
-- 适用对象：platform.schema_version 最新行为 74 的既有库；执行后启动门禁（要求 v75）即通过。
-- 本文件与 migrations/ 目录可随时删除，不影响编译与启动；空库由 PostgresSchema.Sql 直建 v75。

BEGIN;

CREATE TABLE IF NOT EXISTS social.scheduled_mails (
    schedule_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mail_kind varchar(16) NOT NULL CHECK (mail_kind IN ('broadcast', 'personal')),
    target_player_id uuid NULL,
    target_display_name text NULL,
    title text NOT NULL,
    body text NOT NULL,
    sender_name text NOT NULL,
    attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
    only_existing_players boolean NOT NULL DEFAULT true,
    expire_days integer NULL CHECK (expire_days IS NULL OR (expire_days >= 1 AND expire_days <= 365)),
    never_expire boolean NOT NULL DEFAULT false,
    recurrence varchar(16) NOT NULL CHECK (recurrence IN ('once', 'daily', 'weekly', 'monthly')),
    time_zone_id varchar(64) NOT NULL DEFAULT 'Asia/Shanghai',
    anchor_at timestamptz NOT NULL,
    next_run_at timestamptz NULL,
    end_at timestamptz NULL,
    max_runs integer NULL CHECK (max_runs IS NULL OR max_runs >= 1),
    run_count integer NOT NULL DEFAULT 0 CHECK (run_count >= 0),
    status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'cancelled')),
    last_run_at timestamptz NULL,
    last_dispatched_mail_key text NULL,
    last_error text NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_scheduled_mails_due
    ON social.scheduled_mails(next_run_at, schedule_id)
    WHERE status = 'active' AND next_run_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_scheduled_mails_terminal
    ON social.scheduled_mails(updated_at)
    WHERE status IN ('completed', 'cancelled');

ALTER TABLE social.scheduled_mails OWNER TO daohua_bootstrap;

GRANT SELECT, INSERT, UPDATE, DELETE ON social.scheduled_mails
    TO daohua_api, daohua_worker;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA social
    TO daohua_api, daohua_worker;

INSERT INTO platform.schema_version(version, applied_at)
    VALUES (75, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
