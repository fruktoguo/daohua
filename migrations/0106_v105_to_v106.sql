-- 旧关联不能证明当前设备归属，存量账号等待首次登录或握手。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual = 106 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 105 THEN
        RAISE EXCEPTION '0106 需要数据库 v105，实际为 %', actual;
    END IF;
    ALTER TABLE identity.accounts
        ADD COLUMN active_device_hashes text[] NOT NULL DEFAULT '{}',
        ADD COLUMN active_device_at timestamptz NULL;
    CREATE INDEX ix_accounts_active_device ON identity.accounts USING gin(active_device_hashes);
    INSERT INTO platform.schema_version(version, applied_at) VALUES (106, now());
END $$;
COMMIT;
