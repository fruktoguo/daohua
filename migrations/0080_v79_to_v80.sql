-- v79 -> v80：月卡系统（「太初月令」）全栈上线。
-- 1) 新增 game.player_monthly_cards 旁路状态表与角色最小权限；
-- 2) game.player_projection 新增 monthly_card_expires_at 列供冷挂机扫描/组队超时/存在感判定直接读取；
-- 3) settings 分段载荷新增可缺省解码字段 monthlyCardExpiresAtUnixSeconds，推进玩家存档标签 56 -> 57（不改写载荷与校验和）。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 79 AND actual IS DISTINCT FROM 80 THEN
        RAISE EXCEPTION '0080 需要数据库 v79（或重试时 v80），实际为 %', actual;
    END IF;
END $$;

ALTER TABLE game.player_projection
    ADD COLUMN IF NOT EXISTS monthly_card_expires_at timestamptz NULL;

CREATE TABLE IF NOT EXISTS game.player_monthly_cards (
    player_id uuid PRIMARY KEY REFERENCES identity.players(player_id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    first_activated_at timestamptz NOT NULL,
    free_avatar_unlock_available boolean NOT NULL DEFAULT false,
    daily_mail_grant_end_day_index bigint NOT NULL,
    daily_mail_last_accrued_day_index bigint NOT NULL,
    daily_mail_unclaimed_days integer NOT NULL DEFAULT 0 CHECK (daily_mail_unclaimed_days >= 0),
    daily_mail_first_unclaimed_day_index bigint NULL,
    daily_mail_last_accrued_at timestamptz NOT NULL,
    daily_mail_is_read boolean NOT NULL DEFAULT false,
    daily_mail_claim_seq integer NOT NULL DEFAULT 0 CHECK (daily_mail_claim_seq >= 0),
    updated_at timestamptz NOT NULL
);

DO $$
DECLARE
    game_owner name := (
        SELECT pg_catalog.pg_get_userbyid(nspowner)
        FROM pg_catalog.pg_namespace
        WHERE nspname = 'game'
    );
BEGIN
    IF game_owner IS NOT NULL AND game_owner <> current_user THEN
        EXECUTE pg_catalog.format('ALTER TABLE game.player_monthly_cards OWNER TO %I', game_owner);
    ELSIF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'daohua_bootstrap') THEN
        ALTER TABLE game.player_monthly_cards OWNER TO daohua_bootstrap;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'daohua_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON game.player_monthly_cards TO daohua_api;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'daohua_worker') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON game.player_monthly_cards TO daohua_worker;
    END IF;
END $$;

UPDATE game.player_state_heads SET schema_version = 57 WHERE schema_version = 56;
UPDATE game.player_state_sections SET schema_version = 57 WHERE schema_version = 56;
UPDATE platform.section_flush_queue SET schema_version = 57 WHERE schema_version = 56;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (80, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
