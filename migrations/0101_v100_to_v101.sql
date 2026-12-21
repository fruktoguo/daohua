-- 双抗按出手者等级取期望护甲。停写备份后执行；已生成的回放不再参与伤害计算。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_state_heads, game.player_state_sections,
    platform.section_flush_queue, social.party_sessions, game.arena_states IN SHARE ROW EXCLUSIVE MODE;

-- v101 配表 GameDataCatalog.LoadEmbedded().ExpectedAttributes.At(1..127).Armor；不可按当前角色等级代替冻结等级。
CREATE OR REPLACE FUNCTION pg_temp.attack_base(stats jsonb, lvl integer) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    anchors double precision[] := ARRAY[
        58, 72, 87, 104, 122, 141, 162, 184, 208, 237,
        264, 293, 325, 358, 393, 431, 471, 616, 696, 784,
        871, 969, 1080, 1190, 1310, 1450, 1580, 1730, 1900, 2380,
        2910, 3260, 3670, 4210, 4690, 5220, 5940, 6610, 7300, 8210,
        9050, 11500, 13600, 15000, 16600, 18500, 20400, 22400, 25000, 27300,
        29700, 32900, 35800, 38900, 45400, 50400, 55500, 61900, 68100, 74800,
        83100, 91000, 99300, 110000, 120000, 131000, 149000, 163000, 178000, 195000,
        212000, 230000, 251000, 272000, 293000, 320000, 345000, 371000, 422000, 459000,
        500000, 550000, 596000, 647000, 710000, 765000, 828000, 903000, 977000, 1050000,
        1180000, 1270000, 1370000, 1490000, 1600000, 1720000, 1860000, 1990000, 2140000, 2310000,
        2470000, 2640000, 2960000, 3210000, 3490000, 3810000, 4120000, 4460000, 4840000, 5230000,
        5650000, 6110000, 6580000, 7090000, 7800000, 8370000, 8980000, 9680000, 10300000, 11000000,
        11900000, 12600000, 13500000, 14500000, 15400000, 16400000, 34700000];
BEGIN
    IF jsonb_typeof(stats) IS DISTINCT FROM 'object' OR anchors[lvl] IS NULL THEN
        RAISE EXCEPTION '战斗镜像缺少面板或有效冻结等级：%', lvl;
    END IF;
    RETURN (stats - 'resistanceScale') || jsonb_build_object('resistanceBase', anchors[lvl]);
END $$;

CREATE OR REPLACE FUNCTION pg_temp.attack_member(m jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE slot text;
BEGIN
    FOREACH slot IN ARRAY ARRAY['bossLoadout','duelLoadout'] LOOP
        IF jsonb_typeof(m->slot) = 'object' THEN
            m := jsonb_set(m, ARRAY[slot], pg_temp.attack_member(m->slot));
        END IF;
    END LOOP;
    RETURN jsonb_set(m, '{stats}', pg_temp.attack_base(m->'stats', (m->>'realmLevel')::integer));
END $$;

CREATE OR REPLACE FUNCTION pg_temp.attack_spec(spec jsonb) RETURNS jsonb LANGUAGE sql AS $$
    SELECT jsonb_set(spec, '{members}', (SELECT jsonb_agg(pg_temp.attack_member(m) ORDER BY n)
        FROM jsonb_array_elements(spec->'members') WITH ORDINALITY AS member(m,n)))
$$;

-- 仅核对本次换算的成员身份、顺序、等级及基数。其余缺省字段由运行时按文档模型比较。
CREATE OR REPLACE FUNCTION pg_temp.attack_keys(spec jsonb) RETURNS jsonb LANGUAGE sql AS $$
    SELECT jsonb_agg(jsonb_build_array(m->'playerId', m->'realmLevel', m#>'{stats,resistanceBase}',
        m#>'{bossLoadout,realmLevel}', m#>'{bossLoadout,stats,resistanceBase}',
        m#>'{duelLoadout,realmLevel}', m#>'{duelLoadout,stats,resistanceBase}') ORDER BY n)
    FROM jsonb_array_elements(spec->'members') WITH ORDINALITY AS member(m,n)
$$;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual = 101 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 100 THEN
        RAISE EXCEPTION '0101 需要数据库 v100，实际为 %', actual;
    END IF;
    IF EXISTS (SELECT 1 FROM game.player_state_heads WHERE schema_version <> 69)
       OR EXISTS (SELECT 1 FROM game.player_state_sections WHERE schema_version <> 69)
       OR EXISTS (SELECT 1 FROM platform.section_flush_queue WHERE schema_version <> 69) THEN
        RAISE EXCEPTION '0101 需要玩家状态头、分段与刷写队列标签均为 v69';
    END IF;

    -- 两份冻结规格必须同序同值，不能只处理开场规格。
    UPDATE social.party_sessions SET spec = pg_temp.attack_spec(spec),
        runtime_state = CASE WHEN runtime_state IS NOT NULL THEN
            jsonb_set(runtime_state, '{spec}', pg_temp.attack_spec(runtime_state->'spec')) END
    WHERE ended_at IS NULL;
    IF EXISTS (SELECT FROM social.party_sessions WHERE ended_at IS NULL AND runtime_state IS NOT NULL
        AND pg_temp.attack_keys(runtime_state->'spec') IS DISTINCT FROM pg_temp.attack_keys(spec)) THEN
        RAISE EXCEPTION '组队冻结规格不一致';
    END IF;

    -- 已封盘但尚未生成剧本时，重启仍从镜像推演。
    UPDATE game.arena_states SET payload = jsonb_set(payload::jsonb, '{mirrors}', (
        SELECT jsonb_object_agg(id, jsonb_set(m, '{unit,stats}',
            pg_temp.attack_base(m#>'{unit,stats}', (m#>>'{profile,realmLevel}')::integer)))
        FROM jsonb_each(payload::jsonb->'mirrors') AS mirror(id,m)
    ))::json WHERE state_key LIKE 'cup:%' AND (payload->>'finished')::boolean IS NOT TRUE
        AND payload::jsonb->'mirrors' <> '{}'::jsonb;

    UPDATE game.player_state_heads SET schema_version = 70 WHERE schema_version = 69;
    UPDATE game.player_state_sections SET schema_version = 70 WHERE schema_version = 69;
    UPDATE platform.section_flush_queue SET schema_version = 70 WHERE schema_version = 69;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (101, now());
END $$;
COMMIT;
