-- 停写并备份后执行。已经开赛的对局保持原样，未开赛的旧剧本改键封存，随回放正常到期。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.arena_states, game.arena_replays IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE game.arena_replays ADD COLUMN IF NOT EXISTS profiles json NOT NULL DEFAULT '{}';
DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
    cut bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
    cup record;
    fixtures jsonb;
    next_start bigint;
BEGIN
    IF actual = 99 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 98 THEN RAISE EXCEPTION '0099 需要数据库 v98，实际为 %', actual; END IF;
    -- 旧版先写回放再写签表。若在两次写入间异常退出，未来剧本可能尚无对应签表行。
    UPDATE game.arena_replays SET replay_key = 'v98:' || replay_key
     WHERE (payload#>>'{games,0,startMs}')::bigint > cut AND replay_key NOT LIKE 'v98:%';
    FOR cup IN SELECT state_key, payload::jsonb AS body FROM game.arena_states
        WHERE state_key LIKE 'cup:%' AND NOT (payload->>'finished')::boolean
    LOOP
        SELECT jsonb_agg(CASE WHEN (f#>>'{pair,startMs}')::bigint > cut
                   THEN jsonb_set(f, '{scores}', '[]') ELSE f END ORDER BY seq),
               min((f#>>'{pair,startMs}')::bigint) FILTER (WHERE (f#>>'{pair,startMs}')::bigint > cut)
          INTO fixtures, next_start
          FROM jsonb_array_elements(cup.body->'fixtures') WITH ORDINALITY AS e(f, seq);
        IF next_start IS NULL THEN CONTINUE; END IF;
        UPDATE game.arena_replays SET replay_key = 'v98:' || replay_key
         WHERE replay_key IN (SELECT substr(cup.state_key, 5) || ':' || (f#>>'{pair,key}')
             FROM jsonb_array_elements(fixtures) f WHERE (f#>>'{pair,startMs}')::bigint > cut);
        UPDATE game.arena_states SET payload = jsonb_set(jsonb_set(cup.body, '{fixtures}', fixtures),
            '{advanceAt}', to_jsonb(least(next_start, (cup.body->>'advanceAt')::bigint)))::json
         WHERE state_key = cup.state_key;
    END LOOP;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (99, now());
END $$;
COMMIT;
