-- v81 -> v82：坊市云游散修托底与传音议价系统。
-- 1) 新增 market.npc_offers（每笔挂单至多 1 条云游散修传音议价单，支持 pending -> accepting(5s) -> settled 闭环）；
-- 2) 新增 market.npc_bailout_daily_usage（按 UTC 自然日统计单人与全服每日托底限额）；
-- 3) 新增 market.npc_virtual_pool（云游散修虚拟中转仓库存池）；
-- 4) 授予 daohua_api 三张新表最小 DML 权限并收敛表属主至 daohua_bootstrap；
-- 5) 玩家八分段存档载荷标签保持 v57 不变，不改写任何存量数据。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 81 AND actual IS DISTINCT FROM 82 THEN
        RAISE EXCEPTION '0082 需要数据库 v81（或重试时 v82），实际为 %', actual;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS market.npc_offers (
    order_id uuid PRIMARY KEY REFERENCES market.orders(order_id) ON DELETE CASCADE,
    player_id uuid NOT NULL REFERENCES identity.players(player_id),
    side varchar(8) NOT NULL CHECK (side IN ('buy', 'sell')),
    asset_id varchar(128) NOT NULL,
    variant varchar(128) NOT NULL DEFAULT '',
    original_price double precision NOT NULL CHECK (original_price > 0 AND original_price = original_price AND original_price < 'Infinity'::double precision),
    quoted_price double precision NOT NULL CHECK (quoted_price > 0 AND quoted_price = quoted_price AND quoted_price < 'Infinity'::double precision),
    max_quantity double precision NOT NULL CHECK (max_quantity > 0 AND max_quantity = max_quantity AND max_quantity < 'Infinity'::double precision),
    status varchar(24) NOT NULL CHECK (status IN ('pending', 'accepting', 'settled', 'declined', 'expired', 'invalidated')),
    message text NOT NULL,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    accepted_at timestamptz NULL,
    settle_at timestamptz NULL,
    updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_market_npc_offers_player_active
    ON market.npc_offers(player_id, status, expires_at)
    WHERE status IN ('pending', 'accepting');
CREATE INDEX IF NOT EXISTS ix_market_npc_offers_accepting
    ON market.npc_offers(settle_at)
    WHERE status = 'accepting';
CREATE INDEX IF NOT EXISTS ix_market_npc_offers_player_asset
    ON market.npc_offers(player_id, asset_id, side, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_market_npc_offers_terminal
    ON market.npc_offers(updated_at)
    WHERE status IN ('settled', 'declined', 'expired', 'invalidated');

CREATE TABLE IF NOT EXISTS market.npc_bailout_daily_usage (
    day_key date NOT NULL,
    player_id uuid NOT NULL,
    buy_notional double precision NOT NULL DEFAULT 0 CHECK (buy_notional >= 0 AND buy_notional = buy_notional AND buy_notional < 'Infinity'::double precision),
    sell_notional double precision NOT NULL DEFAULT 0 CHECK (sell_notional >= 0 AND sell_notional = sell_notional AND sell_notional < 'Infinity'::double precision),
    buy_equipment_count integer NOT NULL DEFAULT 0 CHECK (buy_equipment_count >= 0),
    fill_count integer NOT NULL DEFAULT 0 CHECK (fill_count >= 0),
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (day_key, player_id)
);
CREATE INDEX IF NOT EXISTS ix_market_npc_bailout_usage_day ON market.npc_bailout_daily_usage(day_key);

CREATE TABLE IF NOT EXISTS market.npc_virtual_pool (
    asset_id varchar(128) NOT NULL,
    variant varchar(128) NOT NULL DEFAULT '',
    quantity double precision NOT NULL DEFAULT 0 CHECK (quantity >= 0 AND quantity = quantity AND quantity < 'Infinity'::double precision),
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (asset_id, variant)
);

DO $$
DECLARE
    market_owner name := (
        SELECT pg_catalog.pg_get_userbyid(nspowner)
        FROM pg_catalog.pg_namespace
        WHERE nspname = 'market'
    );
BEGIN
    IF market_owner IS NOT NULL AND market_owner <> current_user THEN
        EXECUTE pg_catalog.format('ALTER TABLE market.npc_offers OWNER TO %I', market_owner);
        EXECUTE pg_catalog.format('ALTER TABLE market.npc_bailout_daily_usage OWNER TO %I', market_owner);
        EXECUTE pg_catalog.format('ALTER TABLE market.npc_virtual_pool OWNER TO %I', market_owner);
    ELSIF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'daohua_bootstrap') THEN
        ALTER TABLE market.npc_offers OWNER TO daohua_bootstrap;
        ALTER TABLE market.npc_bailout_daily_usage OWNER TO daohua_bootstrap;
        ALTER TABLE market.npc_virtual_pool OWNER TO daohua_bootstrap;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'daohua_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON
            market.npc_offers,
            market.npc_bailout_daily_usage,
            market.npc_virtual_pool
        TO daohua_api;
    END IF;
END $$;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (82, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
