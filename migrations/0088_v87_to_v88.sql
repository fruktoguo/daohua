-- v87 -> v88：月卡会员传音表情包托管配额账本与限流窗口表。
-- 1) 新增 social.chat_image_uploads（记录会员传音表情包 sha256、beeimg_photo_id、URL、大小与上传时间，支撑 200 MB FIFO 淘汰与全服去重）；
-- 2) 新增 social.chat_image_upload_events（持久化单玩家 5/分、60/时、120/天 上传频控事件）；
-- 3) 按最小权限原则为 daohua_api 授权并从 daohua_worker 撤销；
-- 4) 玩家八分段存档载荷标签保持 v60（快照最低读者保持 v56）不变。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 87 AND actual IS DISTINCT FROM 88 THEN
        RAISE EXCEPTION '0088 需要数据库 v87（或重试时 v88），实际为 %', actual;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS social.chat_image_uploads (
    sha256 char(64) PRIMARY KEY,
    beeimg_photo_id bigint NOT NULL CHECK (beeimg_photo_id > 0),
    public_url varchar(500) NOT NULL CHECK (char_length(public_url) > 0),
    size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 1048576),
    mime varchar(64) NOT NULL DEFAULT '',
    uploader_player_id uuid NOT NULL REFERENCES identity.players(player_id) ON DELETE CASCADE,
    uploaded_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_chat_image_uploads_uploaded_at
    ON social.chat_image_uploads(uploaded_at ASC, sha256 ASC);

CREATE TABLE IF NOT EXISTS social.chat_image_upload_events (
    event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    player_id uuid NOT NULL REFERENCES identity.players(player_id) ON DELETE CASCADE,
    uploaded_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_chat_image_upload_events_player_time
    ON social.chat_image_upload_events(player_id, uploaded_at DESC);
CREATE INDEX IF NOT EXISTS ix_chat_image_upload_events_time
    ON social.chat_image_upload_events(uploaded_at);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_bootstrap') THEN
        ALTER TABLE social.chat_image_uploads OWNER TO daohua_bootstrap;
        ALTER TABLE social.chat_image_upload_events OWNER TO daohua_bootstrap;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON social.chat_image_uploads, social.chat_image_upload_events TO daohua_api;
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA social TO daohua_api;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_worker') THEN
        REVOKE ALL PRIVILEGES ON social.chat_image_uploads, social.chat_image_upload_events FROM daohua_worker;
    END IF;
END $$;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (88, now())
ON CONFLICT (version) DO NOTHING;

COMMIT;
