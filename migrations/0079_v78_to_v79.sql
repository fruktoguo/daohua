-- v78 -> v79：角色名片「完全隐藏」查看例外改由数据库动态配置。
-- 新增 social.player_card_access_accounts；玩家八分段载荷与标签不变。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 78 AND actual IS DISTINCT FROM 79 THEN
        RAISE EXCEPTION '0079 需要数据库 v78（或重试时 v79），实际为 %', actual;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS social.player_card_access_accounts (
    account_id uuid PRIMARY KEY REFERENCES identity.accounts(account_id) ON DELETE CASCADE,
    note varchar(120) NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);

DO $$
DECLARE
    social_owner name := (
        SELECT pg_catalog.pg_get_userbyid(nspowner)
        FROM pg_catalog.pg_namespace
        WHERE nspname = 'social'
    );
BEGIN
    IF social_owner IS NOT NULL AND social_owner <> current_user THEN
        EXECUTE pg_catalog.format('ALTER TABLE social.player_card_access_accounts OWNER TO %I', social_owner);
    ELSIF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'daohua_bootstrap') THEN
        EXECUTE 'ALTER TABLE social.player_card_access_accounts OWNER TO daohua_bootstrap';
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'daohua_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON social.player_card_access_accounts TO daohua_api;
    END IF;
END $$;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (79, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
