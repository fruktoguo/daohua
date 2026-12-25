#!/usr/bin/env node
import { migrate } from './shuangji-migration.mjs';

// SQL 钱包、行动索引和 Brotli 分段必须使用同一张映射表。
const replacements = new Map();
for (const [oldId, newId] of Object.entries({
  14: '10', 15: '11', 17: '13', 18: '05', 19: '06', 20: '07',
  26: '09', 30: '27', 31: '28', 35: '21', 36: '33', 37: '34',
})) {
  for (const prefix of ['equipment.jindan-', 'forge.jindan-']) replacements.set(prefix + oldId, prefix + newId);
}
const setup = `INSERT INTO jindan_map VALUES ${[...replacements].map(([a, b]) => `('${a}','${b}')`).join(',')};`;
const order = ['physicalAttack', 'accuracy', 'criticalChance', 'break', 'spellAttack', 'physicalArmor',
  'spellResistance', 'maxHitpoints', 'maxManapoints', 'evasion', 'criticalAvoidance', 'parry'];
const equipment = /^equipment\.jindan-(0[1-9]|[1-3]\d|4[0-4])$/;
// 先读有效境界，再读行动，最后处理暂停开关。已覆盖的死信不决定当前穿戴。
const sectionCursor = `DECLARE targets NO SCROLL CURSOR FOR
  SELECT json_build_array(kind, tid, codec, raw_bytes, checksum, encode(payload,'hex'), player_id, section_kind, active)::text
  FROM (
    SELECT *, NOT dead AND version = max(version) FILTER (WHERE NOT dead)
      OVER (PARTITION BY player_id, section_kind) AS active FROM jindan_sections
  ) sections ORDER BY CASE section_kind WHEN 'progression' THEN 1 WHEN 'loadout' THEN 2
    WHEN 'action_queue' THEN 3 ELSE 4 END;`;
const levels = new Map();
const pause = new Set();
function stop(reason) {
  console.error(`0110 阻断：${reason}，请人工核对后重试。`);
  throw new Error(reason);
}
function convert(doc, playerId, kind, active) {
  if (!doc || typeof doc !== 'object' || JSON.isRawJSON(doc) || Array.isArray(doc) !== ['action_queue', 'buffs'].includes(kind))
    stop('分段形状异常');
  if (kind === 'progression') {
    const level = Number(doc.realmLevel?.rawJSON);
    if (!Number.isInteger(level) || level < 1) stop('境界无效');
    if (active) levels.set(playerId, level);
  }
  const level = levels.get(playerId);
  if (!level && kind !== 'progression') stop('缺少境界分段');
  let changed = false;
  if (kind === 'loadout') {
    if (!Array.isArray(doc.state?.equipment) || !Array.isArray(doc.equippedItemIds) || doc.state.equipmentStatOrder != null)
      stop('装配分段形状异常');
    doc.state.equipmentStatOrder = order;
    changed = true;
    // 穿戴只引用钱包余额。卸下时不返还第二份物品，预设留待达标后再用。
    if (level < 43) {
      doc.state.equipment = doc.state.equipment.filter(slot => !equipment.test(slot.itemId));
      doc.equippedItemIds = doc.equippedItemIds.filter(id => !equipment.test(id.value));
    }
  }
  // 旧配方改号后前置装备可能不同，不得离线消耗另一件装备。锻造门槛仍为原来的 42 级。
  const actions = kind === 'action_queue' ? doc : kind === 'world' ? doc.yuanshen?.actions : null;
  if (active && actions) {
    for (const action of actions) {
      const id = action.intent.actionId.value;
      if (!/^forge\.jindan-\d\d$/.test(id)) continue;
      // 丹羽两仪囊编号没变，但前置从朱砂囊变为两流派共用的沉星珠。
      if (!replacements.has(id) && id !== 'forge.jindan-42') continue;
      if (kind === 'action_queue') pause.add(playerId);
      else { doc.yuanshen.queuePaused = true; changed = true; }
    }
  }
  if (kind === 'settings' && pause.has(playerId)) {
    doc.queuePaused = true;
    changed = true;
  }
  function visit(node, frozen = false) {
    if (!node || typeof node !== 'object' || JSON.isRawJSON(node)) return;
    if (level < 43 && frozen && Array.isArray(node.equipment)) {
      const remaining = node.equipment.filter(slot => !equipment.test(slot.itemId));
      if (remaining.length !== node.equipment.length) {
        node.equipment = remaining;
        changed = true;
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'frozenLoadout' && value && level >= 43) {
        value.frozenStatOrder = order;
        changed = true;
      }
      if (replacements.has(key)) stop('存档字典键需要人工合并');
      if (key === 'name' || key === 'displayName') continue;
      if (replacements.has(value)) {
        node[key] = replacements.get(value);
        changed = true;
      } else visit(value, frozen || key === 'frozenLoadout');
    }
  }
  visit(doc);
  return changed;
}

migrate(109, 75, null, convert, { sectionCursor, setup, marker: 'jindan_converted' })
  .catch(error => { console.error(error.message); process.exitCode = 1; });
