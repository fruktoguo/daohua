#!/usr/bin/env node
import { migrate } from './shuangji-migration.mjs';

const obsolete = new Set(['equipment.guichao', 'equipment.guichao-cooldown', 'equipment.mingmie']);

function convert(document) {
  let changed = false;
  // 只沿战斗快照和跨波携带路径行走，不扫描玩家自定义触发条件、战报和事件。
  function clean(state) {
    if (!state?.buffs) return;
    const keep = state.buffs.filter(buff => !obsolete.has(buff.buffId));
    if (keep.length === state.buffs.length) return;
    state.buffs = keep;
    changed = true;
  }
  function unit(state) {
    clean(state);
    for (const summon of state?.summons ?? []) unit(summon.state);
  }
  function expedition(wave) {
    unit(wave?.playerState);
    clean(wave?.soloConversionCarry);
    for (const ally of wave?.allies ?? []) {
      unit(ally.state);
      clean(ally.combatBuffs);
    }
    for (const enemy of wave?.enemies ?? []) unit(enemy.state);
  }
  function member(snapshot) {
    if (!snapshot) return;
    clean(snapshot.combatBuffs);
    member(snapshot.bossLoadout);
    member(snapshot.duelLoadout);
  }
  // 组队游标给出 [spec, runtime_state]，行动分段为行动数组，其余载荷为对象。
  for (const entry of Array.isArray(document) ? document : [document]) {
    if (!entry) continue;
    clean(entry.buffs);
    expedition(entry.expedition);
    for (const participant of entry.members ?? []) member(participant);
    for (const participant of entry.spec?.members ?? []) member(participant);
    // world 分段保存元神的战斗和队列；组队个人结算只携带元神战斗状态。
    clean(entry.yuanshen?.combat?.buffs);
    clean(entry.yuanshen?.buffs);
    for (const action of entry.yuanshen?.actions ?? []) expedition(action.expedition);
  }
  return changed;
}

migrate(110, 76, "'combat','action_queue','world'", convert, {
  partyFilter: `ended_at IS NULL OR EXISTS (SELECT FROM social.party_session_inbox i
    WHERE i.session_id = party_sessions.session_id AND i.consumed_at IS NULL)`,
  inboxFilter: 'true',
  marker: 'jindan_passives_converted',
}).catch(error => { console.error(error.message); process.exitCode = 1; });
