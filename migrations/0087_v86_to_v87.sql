-- v86 -> v87：论坛反馈板块细分五档分类（全部 / 待解决 / 已采纳 / 已解决 / 已修复）。
-- 1) 扩展 social.guide_posts.status 检查约束纳入 'adopted'（已采纳）与 'fixed'（已修复）；
-- 2) 按官方回复前缀（【自动采纳】/【自动修复回复】）与既有处理说明幂等回填历史反馈帖归类状态；
-- 3) 玩家八分段存档载荷标签保持 v60（快照最低读者保持 v56）不变。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
    rec record;
BEGIN
    IF actual IS DISTINCT FROM 86 AND actual IS DISTINCT FROM 87 THEN
        RAISE EXCEPTION '0087 需要数据库 v86（或重试时 v87），实际为 %', actual;
    END IF;

    FOR rec IN
        SELECT c.conname
        FROM pg_catalog.pg_constraint c
        WHERE c.conrelid = 'social.guide_posts'::regclass
          AND c.contype = 'c'
          AND (
              c.conname IN ('ck_guide_posts_status', 'guide_posts_status_check')
              OR (
                  pg_catalog.pg_get_constraintdef(c.oid) LIKE '%status%'
                  AND pg_catalog.pg_get_constraintdef(c.oid) NOT LIKE '%trade_side%'
              )
          )
    LOOP
        EXECUTE pg_catalog.format('ALTER TABLE social.guide_posts DROP CONSTRAINT %I', rec.conname);
    END LOOP;

    ALTER TABLE social.guide_posts
        ADD CONSTRAINT ck_guide_posts_status
        CHECK (status IN ('open', 'adopted', 'resolved', 'fixed', 'closed'));
END $$;

-- 回填历史「已采纳」优化反馈帖（含官方【自动采纳】评论或备注以“已采纳”开头）
WITH adopted_candidates AS (
    SELECT gp.post_id,
           (
               SELECT max(fc.created_at)
               FROM social.forum_comments fc
               JOIN identity.players fp ON fp.player_id = fc.author_id
               WHERE fc.post_id = gp.post_id
                 AND fc.deleted_at IS NULL
                 AND fp.display_name IN ('小师妹', '尐妖')
                 AND fc.body LIKE '%【自动采纳】%'
           ) AS official_replied_at
    FROM social.guide_posts gp
    WHERE gp.board = 'bug'
      AND gp.deleted_at IS NULL
      AND gp.status IN ('open', 'resolved')
)
UPDATE social.guide_posts gp
SET status = 'adopted',
    resolved_at = COALESCE(gp.resolved_at, ac.official_replied_at, gp.updated_at, now()),
    updated_at = GREATEST(gp.updated_at, COALESCE(ac.official_replied_at, gp.updated_at))
FROM adopted_candidates ac
WHERE gp.post_id = ac.post_id
  AND (ac.official_replied_at IS NOT NULL OR btrim(gp.resolution_note) LIKE '已采纳%');

-- 回填历史「已修复」Bug 反馈帖（含官方【自动修复回复】评论或备注以“已修复”开头）
WITH fixed_candidates AS (
    SELECT gp.post_id,
           (
               SELECT max(fc.created_at)
               FROM social.forum_comments fc
               JOIN identity.players fp ON fp.player_id = fc.author_id
               WHERE fc.post_id = gp.post_id
                 AND fc.deleted_at IS NULL
                 AND fp.display_name IN ('小师妹', '尐妖')
                 AND fc.body LIKE '%【自动修复回复】%'
           ) AS official_replied_at
    FROM social.guide_posts gp
    WHERE gp.board = 'bug'
      AND gp.deleted_at IS NULL
      AND gp.status IN ('open', 'resolved')
)
UPDATE social.guide_posts gp
SET status = 'fixed',
    resolved_at = COALESCE(gp.resolved_at, fc.official_replied_at, gp.updated_at, now()),
    updated_at = GREATEST(gp.updated_at, COALESCE(fc.official_replied_at, gp.updated_at))
FROM fixed_candidates fc
WHERE gp.post_id = fc.post_id
  AND (fc.official_replied_at IS NOT NULL OR btrim(gp.resolution_note) LIKE '已修复%');

INSERT INTO platform.schema_version(version, applied_at)
VALUES (87, now())
ON CONFLICT (version) DO NOTHING;

COMMIT;
