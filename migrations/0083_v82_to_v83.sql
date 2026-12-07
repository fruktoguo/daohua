-- v82 -> v83：道友攻略升级为多板块论坛（攻略 / 提问 / Bug / 交易）。
-- 1) 扩展 social.guide_posts：增加板块、状态、交易方向、评论计数、红点未读锚点、采纳结帖与修复说明字段及部分索引；
-- 2) 新增 social.forum_comments（四板块通用评论表）；
-- 3) 新增 social.forum_general_daily_quotas / forum_general_weekly_quotas（非攻略板块共享日 10 / 周 30 发帖额度）；
-- 4) 新增 social.forum_question_reward_pairs（提问采纳系统功德「两人每日限 1 次」冷却记录表）；
-- 5) 授予 daohua_api 四张新表最小 DML 权限并收敛表属主至 daohua_bootstrap；
-- 6) 玩家八分段存档载荷标签保持 v57 不变，存量攻略帖子自动沿用 board='guide'、status='open'。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 82 AND actual IS DISTINCT FROM 83 THEN
        RAISE EXCEPTION '0083 需要数据库 v82（或重试时 v83），实际为 %', actual;
    END IF;
END $$;

ALTER TABLE social.guide_posts
    ADD COLUMN IF NOT EXISTS board varchar(16) NOT NULL DEFAULT 'guide',
    ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'open',
    ADD COLUMN IF NOT EXISTS trade_side varchar(8) NULL,
    ADD COLUMN IF NOT EXISTS comment_count integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_comment_at timestamptz NULL,
    ADD COLUMN IF NOT EXISTS last_other_comment_at timestamptz NULL,
    ADD COLUMN IF NOT EXISTS author_last_read_comment_at timestamptz NULL,
    ADD COLUMN IF NOT EXISTS accepted_comment_id uuid NULL,
    ADD COLUMN IF NOT EXISTS accepted_responder_id uuid NULL REFERENCES identity.players(player_id),
    ADD COLUMN IF NOT EXISTS accepted_at timestamptz NULL,
    ADD COLUMN IF NOT EXISTS system_merit_granted double precision NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS total_merit_tipped double precision NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS resolution_note varchar(400) NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS resolved_at timestamptz NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_guide_posts_board') THEN
        ALTER TABLE social.guide_posts ADD CONSTRAINT ck_guide_posts_board CHECK (board IN ('guide', 'question', 'bug', 'trade'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_guide_posts_status') THEN
        ALTER TABLE social.guide_posts ADD CONSTRAINT ck_guide_posts_status CHECK (status IN ('open', 'resolved', 'closed'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_guide_posts_trade_side') THEN
        ALTER TABLE social.guide_posts ADD CONSTRAINT ck_guide_posts_trade_side CHECK (trade_side IS NULL OR trade_side IN ('buy', 'sell'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_guide_posts_comment_count') THEN
        ALTER TABLE social.guide_posts ADD CONSTRAINT ck_guide_posts_comment_count CHECK (comment_count >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_guide_posts_system_merit_granted') THEN
        ALTER TABLE social.guide_posts ADD CONSTRAINT ck_guide_posts_system_merit_granted CHECK (system_merit_granted >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_guide_posts_total_merit_tipped') THEN
        ALTER TABLE social.guide_posts ADD CONSTRAINT ck_guide_posts_total_merit_tipped CHECK (total_merit_tipped >= 0);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS ix_guide_posts_board_created
    ON social.guide_posts(board, created_at DESC, post_id DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_guide_posts_bug_open
    ON social.guide_posts(created_at DESC, post_id DESC)
    WHERE deleted_at IS NULL AND board = 'bug' AND status = 'open';
CREATE INDEX IF NOT EXISTS ix_guide_posts_question_unread
    ON social.guide_posts(author_id, last_other_comment_at DESC)
    WHERE deleted_at IS NULL AND board = 'question' AND status = 'open' AND last_other_comment_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS social.forum_comments (
    comment_id uuid PRIMARY KEY,
    post_id uuid NOT NULL REFERENCES social.guide_posts(post_id) ON DELETE CASCADE,
    author_id uuid NOT NULL REFERENCES identity.players(player_id),
    body text NOT NULL CHECK (char_length(btrim(body)) > 0),
    is_accepted boolean NOT NULL DEFAULT false,
    merit_tipped_total double precision NOT NULL DEFAULT 0 CHECK (merit_tipped_total >= 0),
    created_at timestamptz NOT NULL,
    deleted_at timestamptz NULL
) WITH (fillfactor = 85);
CREATE INDEX IF NOT EXISTS ix_forum_comments_post_created
    ON social.forum_comments(post_id, created_at ASC, comment_id ASC)
    WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_forum_comments_deleted
    ON social.forum_comments(deleted_at)
    WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS social.forum_general_daily_quotas (
    player_id uuid NOT NULL REFERENCES identity.players(player_id),
    post_date date NOT NULL,
    post_count integer NOT NULL DEFAULT 0 CHECK (post_count >= 0),
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (player_id, post_date)
);
CREATE INDEX IF NOT EXISTS ix_forum_general_daily_quotas_updated
    ON social.forum_general_daily_quotas(updated_at);

CREATE TABLE IF NOT EXISTS social.forum_general_weekly_quotas (
    player_id uuid NOT NULL REFERENCES identity.players(player_id),
    week_start_date date NOT NULL,
    post_count integer NOT NULL DEFAULT 0 CHECK (post_count >= 0),
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (player_id, week_start_date)
);
CREATE INDEX IF NOT EXISTS ix_forum_general_weekly_quotas_updated
    ON social.forum_general_weekly_quotas(updated_at);

CREATE TABLE IF NOT EXISTS social.forum_question_reward_pairs (
    asker_id uuid NOT NULL REFERENCES identity.players(player_id),
    responder_id uuid NOT NULL REFERENCES identity.players(player_id),
    reward_date date NOT NULL,
    post_id uuid NOT NULL REFERENCES social.guide_posts(post_id) ON DELETE CASCADE,
    granted_merit double precision NOT NULL CHECK (granted_merit > 0),
    created_at timestamptz NOT NULL,
    PRIMARY KEY (asker_id, responder_id, reward_date)
);
CREATE INDEX IF NOT EXISTS ix_forum_question_reward_pairs_created
    ON social.forum_question_reward_pairs(created_at);

DO $$
DECLARE
    social_owner name := (
        SELECT pg_catalog.pg_get_userbyid(nspowner)
        FROM pg_catalog.pg_namespace
        WHERE nspname = 'social'
    );
BEGIN
    IF social_owner IS NOT NULL AND social_owner <> current_user THEN
        EXECUTE pg_catalog.format('ALTER TABLE social.forum_comments OWNER TO %I', social_owner);
        EXECUTE pg_catalog.format('ALTER TABLE social.forum_general_daily_quotas OWNER TO %I', social_owner);
        EXECUTE pg_catalog.format('ALTER TABLE social.forum_general_weekly_quotas OWNER TO %I', social_owner);
        EXECUTE pg_catalog.format('ALTER TABLE social.forum_question_reward_pairs OWNER TO %I', social_owner);
    ELSIF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'daohua_bootstrap') THEN
        ALTER TABLE social.forum_comments OWNER TO daohua_bootstrap;
        ALTER TABLE social.forum_general_daily_quotas OWNER TO daohua_bootstrap;
        ALTER TABLE social.forum_general_weekly_quotas OWNER TO daohua_bootstrap;
        ALTER TABLE social.forum_question_reward_pairs OWNER TO daohua_bootstrap;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'daohua_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON
            social.forum_comments,
            social.forum_general_daily_quotas,
            social.forum_general_weekly_quotas,
            social.forum_question_reward_pairs
        TO daohua_api;
    END IF;
END $$;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (83, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
