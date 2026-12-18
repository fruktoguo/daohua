-- v95 -> v96：竞技场独立存储，玩家分段保持 v66。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 95 AND actual IS DISTINCT FROM 96 THEN
        RAISE EXCEPTION '0096 需要数据库 v95（或重试时 v96），实际为 %', actual;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS game.arena_states (
    state_key text PRIMARY KEY,
    payload json NOT NULL
);
CREATE TABLE IF NOT EXISTS game.arena_replays (
    replay_key text PRIMARY KEY,
    payload json NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_arena_replays_created ON game.arena_replays(created_at);
CREATE TABLE IF NOT EXISTS game.arena_rewards (
    reward_key text PRIMARY KEY
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_bootstrap') THEN
        ALTER TABLE game.arena_states OWNER TO daohua_bootstrap;
        ALTER TABLE game.arena_replays OWNER TO daohua_bootstrap;
        ALTER TABLE game.arena_rewards OWNER TO daohua_bootstrap;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_api') THEN
        GRANT SELECT, INSERT, UPDATE ON game.arena_states TO daohua_api;
        GRANT SELECT, INSERT, DELETE ON game.arena_replays TO daohua_api;
        GRANT SELECT, INSERT ON game.arena_rewards TO daohua_api;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_worker') THEN
        REVOKE ALL PRIVILEGES ON game.arena_states, game.arena_replays, game.arena_rewards FROM daohua_worker;
    END IF;
END $$;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (96, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
