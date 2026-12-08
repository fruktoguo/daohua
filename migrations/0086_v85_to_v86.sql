-- 战斗流派：增加双极转换两种 Buff 效果通道；旧存档不含新通道，原载荷及校验和不需要重写。
BEGIN;

DO $$
BEGIN
    IF (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 85
       AND (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 86 THEN
        RAISE EXCEPTION '0086 requires database schema v85 (or v86 on retry), found %',
            (SELECT max(version) FROM platform.schema_version);
    END IF;
END $$;

UPDATE game.player_state_heads SET schema_version = 60 WHERE schema_version = 59;
UPDATE game.player_state_sections SET schema_version = 60 WHERE schema_version = 59;
UPDATE platform.section_flush_queue SET schema_version = 60 WHERE schema_version = 59;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (86, now())
ON CONFLICT (version) DO NOTHING;

COMMIT;
