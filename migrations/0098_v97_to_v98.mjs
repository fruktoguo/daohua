#!/usr/bin/env node
import { migrate } from './shuangji-migration.mjs';

function convert(document) {
  let changed = false;
  // 波中单位、单人跨波携带、组队冻结镜像与待结算成员都用 buffs 数组。不要改写装配条件或战报。
  function visit(node) {
    if (!node || typeof node !== 'object' || JSON.isRawJSON(node)) return;
    if (Array.isArray(node.buffs)) {
      for (const buff of node.buffs) {
        if (buff.buffId !== 'buff.shuangji-yin' && buff.buffId !== 'buff.shuangji-yang') continue;
        if (buff.expiresAtSeconds == null && buff.remainingSeconds == null) continue;
        // 缺省层数与 CombatBuffState、CombatBuffCarry 的构造默认值一致。其余数字仍按原文写回。
        if (buff.stacks !== undefined && Number(buff.stacks.rawJSON) !== 1) continue;
        buff.stacks = buff.buffId === 'buff.shuangji-yin' ? 150 : 50;
        changed = true;
      }
    }
    for (const value of Object.values(node)) visit(value);
  }
  visit(document);
  return changed;
}

migrate(97, 68, "'combat','action_queue'", convert)
  .catch(error => { console.error(error.message); process.exitCode = 1; });
