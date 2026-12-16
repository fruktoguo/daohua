-- v93 -> v94：战斗消耗品与持续效果统一时钟分流（回复类寻怪生效并扣减、纯战斗类寻怪冻结）。
-- 1) 组队会话检查点（social.party_sessions.runtime_state.consumableLedger[*]）与
--    未消费个人结算收件箱（social.party_session_inbox.payload.consumableSlots[*]）中的
--    SessionConsumableSlot 将 sustainedExpiresAtUnixSeconds 折算为 sustainedRemainingSeconds；
-- 2) 玩家八分段存档载荷与标签保持 v65，无表结构/权限变更，登记库版本 94。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 93 AND actual IS DISTINCT FROM 94 THEN
        RAISE EXCEPTION '0094 需要数据库 v93（或重试时 v94），实际为 %', actual;
    END IF;
END $$;

UPDATE social.party_sessions
   SET runtime_state = jsonb_set(
           runtime_state,
           '{consumableLedger}',
           (
               SELECT coalesce(jsonb_agg(
                   CASE
                       WHEN elem ? 'sustainedExpiresAtUnixSeconds' THEN
                           (elem - 'sustainedExpiresAtUnixSeconds') || jsonb_build_object(
                               'sustainedRemainingSeconds',
                               GREATEST(
                                   0::double precision,
                                   COALESCE((elem->>'sustainedExpiresAtUnixSeconds')::double precision, 0)
                                   - COALESCE((runtime_state->>'advancedAtUnixSeconds')::double precision, 0)
                               )
                           )
                       ELSE elem
                   END
               ), '[]'::jsonb)
               FROM jsonb_array_elements(runtime_state->'consumableLedger') AS elem
           ),
           false
       )
 WHERE runtime_state IS NOT NULL
   AND jsonb_typeof(runtime_state->'consumableLedger') = 'array'
   AND EXISTS (
       SELECT 1
       FROM jsonb_array_elements(runtime_state->'consumableLedger') AS elem
       WHERE elem ? 'sustainedExpiresAtUnixSeconds'
   );

UPDATE social.party_session_inbox
   SET payload = jsonb_set(
           payload,
           '{consumableSlots}',
           (
               SELECT coalesce(jsonb_agg(
                   CASE
                       WHEN elem ? 'sustainedExpiresAtUnixSeconds' THEN
                           (elem - 'sustainedExpiresAtUnixSeconds') || jsonb_build_object(
                               'sustainedRemainingSeconds',
                               GREATEST(
                                   0::double precision,
                                   COALESCE((elem->>'sustainedExpiresAtUnixSeconds')::double precision, 0)
                                   - COALESCE(EXTRACT(EPOCH FROM (payload->>'to')::timestamptz), 0)
                               )
                           )
                       ELSE elem
                   END
               ), '[]'::jsonb)
               FROM jsonb_array_elements(payload->'consumableSlots') AS elem
           ),
           false
       )
 WHERE consumed_at IS NULL
   AND jsonb_typeof(payload->'consumableSlots') = 'array'
   AND EXISTS (
       SELECT 1
       FROM jsonb_array_elements(payload->'consumableSlots') AS elem
       WHERE elem ? 'sustainedExpiresAtUnixSeconds'
   );

INSERT INTO platform.schema_version(version, applied_at)
VALUES (94, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
