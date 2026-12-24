-- 商会按日整包拍卖；原直购统计不参与竞价，执行前停写备份。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual = 109 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 108 THEN RAISE EXCEPTION '0109 需要数据库 v108，实际为 %', actual; END IF;
    ALTER TABLE market.auction_lots
        ALTER COLUMN seller_player_id DROP NOT NULL,
        ADD COLUMN offer_id varchar(128),
        ADD CONSTRAINT ck_auction_source CHECK ((seller_player_id IS NULL) <> (offer_id IS NULL));
    CREATE UNIQUE INDEX ux_auction_daily_offer ON market.auction_lots(offer_id, starts_at) WHERE offer_id IS NOT NULL;
    DROP TABLE market.auction_shop_purchases, market.auction_shop_windows;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (109, now());
END $$;
COMMIT;
