-- 停写并验证备份。仅调整竞技场设置和截止记录，签表和战斗副本由宿主按原种子处理。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.arena_states IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
    local_now timestamp := clock_timestamp() AT TIME ZONE 'Asia/Shanghai';
BEGIN
    IF actual = 112 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 111 THEN RAISE EXCEPTION '0112 需要数据库 v111，实际为 %', actual; END IF;
    WITH entries AS (
        SELECT state_key, payload::jsonb AS body, (payload->'entry')::jsonb AS e
        FROM game.arena_states WHERE state_key LIKE 'signup:%'
    )
    UPDATE game.arena_states s SET payload = jsonb_strip_nulls(jsonb_build_object(
        'owner', body->'owner',
        'entry', (e - 'enrolled') || jsonb_build_object('auto', (e->>'auto')::boolean OR
            ((e->>'enrolled')::boolean AND (e->>'date')::date >= local_now::date)),
        'skipDate', CASE WHEN NOT (e->>'enrolled')::boolean AND (e->>'auto')::boolean THEN e->>'date' END))::json
    FROM entries WHERE entries.state_key = s.state_key;

    UPDATE game.arena_states SET payload = jsonb_strip_nulls(jsonb_build_object(
        'errors', payload::jsonb, 'notices', '{}'::jsonb,
        'pending', CASE WHEN state_key = 'closed:2026-12-26' AND local_now::date = date '2026-12-26'
            AND local_now::time < time '20:00' THEN (
                SELECT jsonb_agg(key) FROM json_each_text(payload)
                WHERE value LIKE '配装失效：%') END))::json
    WHERE state_key LIKE 'closed:%';
    INSERT INTO platform.schema_version(version, applied_at) VALUES (112, now());
END $$;
COMMIT;
