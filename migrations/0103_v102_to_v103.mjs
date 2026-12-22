#!/usr/bin/env node
import { migrate } from './shuangji-migration.mjs';

function value(number) {
  const result = Number(number?.rawJSON);
  if (!Number.isFinite(result)) throw new Error('法宝战斗数值无效');
  return result;
}

function convert(document) {
  let changed = false;
  function visit(node) {
    if (!node || typeof node !== 'object' || JSON.isRawJSON(node)) return;
    if (Array.isArray(node.buffs)) {
      node.buffs = node.buffs.filter(buff => {
        // 只改战斗状态，不改释放条件、战报或玩家持有的法宝。
        if (buff.expiresAtSeconds == null && buff.remainingSeconds == null) return true;
        if (buff.buffId?.startsWith('item.fabao-')) {
          changed = true;
          return false;
        }
        if (buff.buffId === 'buff.jiansu') {
          const speed = buff.effects?.find(effect => value(effect.channel) === 16);
          const stacks = buff.stacks === undefined ? 1 : value(buff.stacks);
          if (value(speed?.value) !== -5 || !Number.isInteger(stacks) || stacks < 1 || stacks > 5)
            throw new Error('旧减速状态无效');
          speed.value = -1;
          buff.stacks = stacks * 5;
          changed = true;
        }
        return true;
      });
    }
    if (Array.isArray(node.summons)) {
      for (const summon of node.summons) {
        if (summon.sourceId !== 'item.fabao-sanshengjing') continue;
        // 原法宝满灵固定为 10000；撤回旧召唤面板修正，术攻折算仍由出手执行。
        if (summon.state.mirrorMana != null) throw new Error('三生镜分身已有实付记录');
        summon.state.mirrorMana = 10000;
        summon.stats.totalDamageBonusPoints = value(summon.stats.totalDamageBonusPoints) + 100;
        summon.stats.damageAbsorptionPoints = value(summon.stats.damageAbsorptionPoints) + 300;
        changed = true;
      }
    }
    for (const child of Object.values(node)) visit(child);
  }
  visit(document);
  return changed;
}

migrate(102, 72, "'combat','action_queue'", convert, {
  partyFilter: `ended_at IS NULL OR EXISTS (SELECT FROM social.party_session_inbox i
    WHERE i.session_id = party_sessions.session_id AND i.consumed_at IS NULL)`,
  inboxFilter: 'true',
  marker: 'fabao_converted',
}).catch(error => { console.error(error.message); process.exitCode = 1; });
