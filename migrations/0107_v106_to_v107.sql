-- v106 -> v107 兼容迁移：新增系统商店每周限购认领表。
-- 玩家载荷结构不变，周窗口按北京时间周一零点切换。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual = 107 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 106 THEN
        RAISE EXCEPTION '0107 需要数据库 v106，实际为 %', actual;
    END IF;

    CREATE TABLE IF NOT EXISTS economy.shop_weekly_purchases (
        player_id uuid NOT NULL REFERENCES identity.players(player_id),
        offer_id varchar(64) NOT NULL,
        week_index bigint NOT NULL,
        quantity integer NOT NULL CHECK (quantity >= 0),
        updated_at timestamptz NOT NULL,
        PRIMARY KEY (player_id, offer_id, week_index)
    );
    CREATE INDEX IF NOT EXISTS ix_shop_weekly_purchases_updated
        ON economy.shop_weekly_purchases(updated_at);

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_bootstrap') THEN
        EXECUTE 'ALTER TABLE economy.shop_weekly_purchases OWNER TO daohua_bootstrap';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_api') THEN
        EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON economy.shop_weekly_purchases TO daohua_api';
    END IF;
    INSERT INTO platform.schema_version(version, applied_at)
        VALUES (107, now()) ON CONFLICT (version) DO NOTHING;
END $$;

COMMIT;
