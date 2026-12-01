-- 角色配装预设和开场装配：新增字段均可缺省解码，不改动已有玩家载荷字节或校验和。
BEGIN;

DO $$
BEGIN
    IF (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 73
       AND (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 74 THEN
        RAISE EXCEPTION '0074 requires database schema v73 (or v74 on retry), found %',
            (SELECT max(version) FROM platform.schema_version);
    END IF;
END $$;

ALTER TABLE social.party_members
    ADD COLUMN IF NOT EXISTS preparation_generation uuid NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN IF NOT EXISTS ready_preset jsonb;

ALTER TABLE social.party_sessions
    ADD COLUMN IF NOT EXISTS preparation_generations jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS opening_order bigint GENERATED ALWAYS AS IDENTITY;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_api') THEN
        GRANT USAGE, SELECT ON SEQUENCE social.party_sessions_opening_order_seq TO daohua_api;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_worker') THEN
        GRANT USAGE, SELECT ON SEQUENCE social.party_sessions_opening_order_seq TO daohua_worker;
    END IF;
END $$;

-- 活跃旧会话没有私有配装，但仍要按迁移时尚未取消的旧准备代次收尾。
UPDATE social.party_sessions s
SET preparation_generations = COALESCE((
    SELECT jsonb_object_agg(m.player_id::text, m.preparation_generation)
    FROM social.party_members m
    JOIN LATERAL jsonb_array_elements(s.spec -> 'members') frozen
      ON m.player_id = (frozen ->> 'playerId')::uuid
    WHERE m.party_id = s.party_id AND m.ready
), '{}'::jsonb)
WHERE s.ended_at IS NULL AND s.preparation_generations = '{}'::jsonb
  AND NOT EXISTS (SELECT 1 FROM platform.schema_version WHERE version = 74);

UPDATE game.player_state_heads SET schema_version = 53 WHERE schema_version = 52;
UPDATE game.player_state_sections SET schema_version = 53 WHERE schema_version = 52;
UPDATE platform.section_flush_queue SET schema_version = 53 WHERE schema_version = 52;

INSERT INTO platform.schema_version(version, applied_at) VALUES (74, now()) ON CONFLICT (version) DO NOTHING;
COMMIT;
