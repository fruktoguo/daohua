-- v107 -> v108：新增拍卖行拍品、竞价记录与商会周期库存。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual = 108 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 107 THEN RAISE EXCEPTION '0108 需要数据库 v107，实际为 %', actual; END IF;
    CREATE TABLE IF NOT EXISTS market.auction_lots (
        lot_id uuid PRIMARY KEY,
        seller_player_id uuid NOT NULL REFERENCES identity.players(player_id),
        asset_id varchar(128) NOT NULL,
        variant varchar(128) NOT NULL DEFAULT '',
        quantity double precision NOT NULL CHECK (quantity > 0 AND quantity = quantity AND quantity < 'Infinity'::double precision),
        starting_price double precision NOT NULL CHECK (starting_price > 0 AND starting_price = starting_price AND starting_price < 'Infinity'::double precision),
        current_price double precision NOT NULL CHECK (current_price > 0 AND current_price = current_price AND current_price < 'Infinity'::double precision),
        highest_bidder_id uuid NULL REFERENCES identity.players(player_id),
        status varchar(16) NOT NULL CHECK (status IN ('active', 'sold', 'failed', 'cancelled')),
        starts_at timestamptz NOT NULL,
        ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
        listing_fee double precision NOT NULL DEFAULT 1000 CHECK (listing_fee >= 0),
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        settled_at timestamptz NULL
    );
    CREATE INDEX IF NOT EXISTS ix_auction_lots_active_end ON market.auction_lots(ends_at, lot_id) WHERE status = 'active';
    CREATE INDEX IF NOT EXISTS ix_auction_lots_seller ON market.auction_lots(seller_player_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS ix_auction_lots_asset ON market.auction_lots(asset_id, variant, status, ends_at);
    CREATE TABLE IF NOT EXISTS market.auction_bids (
        bid_id uuid PRIMARY KEY,
        lot_id uuid NOT NULL REFERENCES market.auction_lots(lot_id) ON DELETE CASCADE,
        bidder_player_id uuid NOT NULL REFERENCES identity.players(player_id),
        amount double precision NOT NULL CHECK (amount > 0 AND amount = amount AND amount < 'Infinity'::double precision),
        created_at timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_auction_bids_lot ON market.auction_bids(lot_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS ix_auction_bids_bidder ON market.auction_bids(bidder_player_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS market.auction_shop_windows (
        offer_id varchar(128) NOT NULL,
        window_key varchar(32) NOT NULL,
        sold_quantity integer NOT NULL DEFAULT 0 CHECK (sold_quantity >= 0),
        updated_at timestamptz NOT NULL,
        PRIMARY KEY (offer_id, window_key)
    );
    CREATE TABLE IF NOT EXISTS market.auction_shop_purchases (
        player_id uuid NOT NULL REFERENCES identity.players(player_id),
        offer_id varchar(128) NOT NULL,
        window_key varchar(32) NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        updated_at timestamptz NOT NULL,
        PRIMARY KEY (player_id, offer_id, window_key)
    );
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_bootstrap') THEN
        EXECUTE 'ALTER TABLE market.auction_lots OWNER TO daohua_bootstrap';
        EXECUTE 'ALTER TABLE market.auction_bids OWNER TO daohua_bootstrap';
        EXECUTE 'ALTER TABLE market.auction_shop_windows OWNER TO daohua_bootstrap';
        EXECUTE 'ALTER TABLE market.auction_shop_purchases OWNER TO daohua_bootstrap';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_api') THEN
        EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON market.auction_lots, market.auction_bids, market.auction_shop_windows, market.auction_shop_purchases TO daohua_api';
    END IF;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (108, now()) ON CONFLICT (version) DO NOTHING;
END $$;
COMMIT;
