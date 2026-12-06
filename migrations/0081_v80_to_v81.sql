-- v80 -> v81：单次兑换码批次支持「允许同玩家多兑（卡密模式）」。
-- 1) economy.redeem_batches 新增 allow_multiple_per_player boolean NOT NULL DEFAULT false；
-- 2) 新增约束 ck_redeem_batches_multi_single_use，物理禁止 universal 通用口令码开启同玩家多兑；
-- 3) 玩家八分段存档载荷标签保持 v57 不变，不改写任何存量数据。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 80 AND actual IS DISTINCT FROM 81 THEN
        RAISE EXCEPTION '0081 需要数据库 v80（或重试时 v81），实际为 %', actual;
    END IF;
END $$;

ALTER TABLE economy.redeem_batches
    ADD COLUMN IF NOT EXISTS allow_multiple_per_player boolean NOT NULL DEFAULT false;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint
        WHERE conname = 'ck_redeem_batches_multi_single_use'
          AND conrelid = 'economy.redeem_batches'::regclass
    ) THEN
        ALTER TABLE economy.redeem_batches
            ADD CONSTRAINT ck_redeem_batches_multi_single_use
            CHECK (NOT allow_multiple_per_player OR mode = 'single_use');
    END IF;
END $$;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (81, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
