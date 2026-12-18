#!/usr/bin/env node
import { migrate } from './shuangji-migration.mjs';

const direction = /^buff\.shuangji-(yin|yang)(-suppression)?$/;

function convert(document) {
  let changed = false;
  // 只改战内/跨波状态和明确的释放条件引用，不改历史战报或其他按 ID 索引的数据。
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.condition === 'buff-stacks' && direction.test(node.buffId) && node.buffId.endsWith('-suppression')) {
      node.buffId = node.buffId.replace(/-suppression$/, '');
      changed = true;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'buffs' && Array.isArray(value)) {
        const pair = value.filter(b => direction.test(b.buffId));
        if (!pair.length) continue;
        const suppression = pair.find(b => b.buffId.endsWith('-suppression'));
        const source = suppression ?? pair[0];
        const id = source.buffId.replace(/-suppression$/, '');
        if (new Set(pair.map(b => b.buffId)).size !== pair.length
          || pair.some(b => b.buffId !== id && b !== suppression)) throw new Error('双极方向冲突或重复');
        if (source.expiresAtSeconds == null && source.remainingSeconds == null) throw new Error('双极缺少时长');
        const single = { ...source, buffId: id, name: id.endsWith('-yin') ? '双极·阴' : '双极·阳', stacks: 1,
          effects: null, statRatios: null, missingHitpointsPerStack: 0 };
        node[key] = value.filter(b => b === pair[0] || !pair.includes(b)).map(b => b === pair[0] ? single : b);
        changed = true;
      } else visit(value);
    }
  }
  visit(document);
  return changed;
}

migrate(94, 66, "'combat','action_queue','loadout'", convert)
  .catch(error => { console.error(error.message); process.exitCode = 1; });
