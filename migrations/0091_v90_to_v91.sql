-- v90 -> v91：洞府系统、三域同锚点建筑叠加与专属灵田（TASK-20261215-02）。
-- 1) social.zongmen_members 新增 can_manage_lingtian 列承载宗门独立灵田管理权限；
-- 2) 新增 game.dongfu 与 game.lingtian_slots 两张表及索引，并按最小权限原则向 daohua_api 授权、向 daohua_worker 撤销；
-- 3) 玩家 world 分段新增可缺省解码字段 anchorNodeId / lingtianPools / lingtianPoolAnchorNodeId，
--    仅重贴三处玩家存档载荷标签（v62 -> v63），不重写 JSON、编码或校验和。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 90 AND actual IS DISTINCT FROM 91 THEN
        RAISE EXCEPTION '0091 需要数据库 v90（或重试时 v91），实际为 %', actual;
    END IF;
END $$;

ALTER TABLE social.zongmen_members
    ADD COLUMN IF NOT EXISTS can_manage_lingtian boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS game.dongfu (
    player_id uuid PRIMARY KEY REFERENCES identity.players(player_id) ON DELETE CASCADE,
    name varchar(64) NOT NULL,
    anchor_node_id varchar(128) NOT NULL,
    created_at timestamptz NOT NULL,
    last_relocated_at timestamptz
);
CREATE INDEX IF NOT EXISTS ix_dongfu_anchor ON game.dongfu(anchor_node_id);

CREATE TABLE IF NOT EXISTS game.lingtian_slots (
    node_id varchar(128) NOT NULL,
    slot_index integer NOT NULL CHECK (slot_index >= 0),
    item_id varchar(128) NOT NULL,
    action_id varchar(128) NOT NULL,
    level integer NOT NULL DEFAULT 1 CHECK (level >= 1),
    target_level integer NOT NULL DEFAULT 0 CHECK (target_level >= 0),
    contributed_amount double precision NOT NULL DEFAULT 0 CHECK (contributed_amount >= 0),
    stock double precision NOT NULL DEFAULT 10000 CHECK (stock >= 0),
    stock_updated_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (node_id, slot_index),
    UNIQUE (node_id, item_id)
);
CREATE INDEX IF NOT EXISTS ix_lingtian_slots_node ON game.lingtian_slots(node_id);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_bootstrap') THEN
        ALTER TABLE game.dongfu OWNER TO daohua_bootstrap;
        ALTER TABLE game.lingtian_slots OWNER TO daohua_bootstrap;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON game.dongfu, game.lingtian_slots TO daohua_api;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_worker') THEN
        REVOKE ALL PRIVILEGES ON game.dongfu, game.lingtian_slots FROM daohua_worker;
    END IF;
END $$;

UPDATE game.player_state_heads SET schema_version = 63 WHERE schema_version = 62;
UPDATE game.player_state_sections SET schema_version = 63 WHERE schema_version = 62;
UPDATE platform.section_flush_queue SET schema_version = 63 WHERE schema_version = 62;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (91, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
