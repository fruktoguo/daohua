/**
 * 正式服玩家缺失消耗品补发脚本
 * 目标：角色「尐妖」(66b188b2-ea40-4497-bf4c-52c957965cc7)
 * 口径：遍历 config/game-data/items 下全部 kind="consumable" 的配表物品，
 *       背包余额 > 0 的一律不动；余额为 0 或无余额行的补发 QUANTITY 份。
 * 前置：玩家必须离线且运行时已卸载（kick → unload(flush=false) 丢弃内存钱包缓存）。
 * 安全：改写前备份 economy.player_asset_balances 全量行；UPSERT 仅命中 quantity=0 或缺失行；
 *       改写后校验已有余额未变化、目标全部到位，并延时复检无运行时回写。
 * SQL 经 stdin 交付远端 psql；Ops 令牌与面板路径均从远端读取，不硬编码。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PLAYER_ID = '66b188b2-ea40-4497-bf4c-52c957965cc7';
const QUANTITY = 1_000_000;
const ITEMS_DIR = path.resolve('config/game-data/items');

function ssh(remoteCommand, input) {
  return execFileSync(
    'ssh',
    ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'yuohira', remoteCommand],
    { input: input ?? '', encoding: 'utf-8', maxBuffer: 32 * 1024 * 1024 }
  ).trim();
}

function runPsql(sql) {
  return ssh('sudo docker exec -i daohua-db psql -U daohua -d daohua -v ON_ERROR_STOP=1 -t -A', sql);
}

function opsApi(method, endpoint, body) {
  const token = ssh("sudo grep '^OPS_TOKEN=' /opt/daohua/daohua.env | cut -d= -f2- | tr -d '\\r\\n'");
  const opsPath = ssh("sudo docker logs daohua-app 2>&1 | grep -oE '访问路径：/ops-[0-9a-f]+' | tail -1 | sed 's/.*：//'");
  if (!opsPath.startsWith('/ops-')) throw new Error('无法从生产日志读取当前 Ops 面板路径。');
  const curl = `curl -sS -X ${method} 'http://127.0.0.1:15128${opsPath}${endpoint}'`
    + ` -H 'X-Ops-Token: ${token}' -H 'Content-Type: application/json' --data-binary @-`;
  return ssh(curl, body === undefined ? '' : JSON.stringify(body));
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function loadConsumables() {
  const ids = [];
  for (const file of fs.readdirSync(ITEMS_DIR)) {
    if (!file.endsWith('.json')) continue;
    for (const item of JSON.parse(fs.readFileSync(path.join(ITEMS_DIR, file), 'utf8'))) {
      if (item.kind === 'consumable') ids.push(item.id);
    }
  }
  if (new Set(ids).size !== ids.length) throw new Error('配表存在重复消耗品 ID。');
  return ids;
}

function loadBalances() {
  const rows = runPsql(`
    SELECT asset_id || '|' || variant || '|' || quantity::text
    FROM economy.player_asset_balances
    WHERE player_id = '${PLAYER_ID}' AND variant = ''
    ORDER BY asset_id;
  `).split('\n').map(l => l.trim()).filter(Boolean);
  const map = new Map();
  for (const row of rows) {
    const [assetId, , quantity] = row.split('|');
    map.set(assetId, Number(quantity));
  }
  return map;
}

async function kickAndUnload() {
  for (let attempt = 1; attempt <= 8; attempt++) {
    console.log(`  第 ${attempt} 次：kick → unload(flush=false)`);
    console.log('  kick:', opsApi('POST', '/api/actions/kick', { playerId: PLAYER_ID }));
    const unload = opsApi('POST', '/api/actions/unload', { playerId: PLAYER_ID, flush: false });
    console.log('  unload:', unload);
    if (unload.includes('"action":"unload"')) return;
    await sleep(500);
  }
  throw new Error('多次 kick 后仍无法卸载玩家，已中止以免污染在线状态。');
}

async function main() {
  const consumables = loadConsumables();
  const balances = loadBalances();
  const missing = consumables.filter(id => !(balances.get(id) > 0));
  const existing = consumables.filter(id => balances.get(id) > 0);
  console.log(`配表消耗品 ${consumables.length} 种；背包已有 ${existing.length} 种；缺失 ${missing.length} 种。`);
  console.log(`缺失中零余额行 ${missing.filter(id => balances.has(id)).length} 种，无余额行 ${missing.filter(id => !balances.has(id)).length} 种。`);
  if (missing.length === 0) { console.log('无需补发。'); return; }

  console.log('=== 1. 踢下线并丢弃运行时钱包缓存 ===');
  await kickAndUnload();

  console.log('=== 2. 备份当前余额表全量行 ===');
  runPsql(`
    CREATE TABLE IF NOT EXISTS game.backup_player_asset_balances_manual (
      player_id uuid NOT NULL, asset_id varchar(128) NOT NULL, variant varchar(128) NOT NULL,
      quantity double precision NOT NULL, version bigint NOT NULL, updated_at timestamptz NOT NULL,
      backed_up_at timestamptz NOT NULL DEFAULT now()
    );
    DELETE FROM game.backup_player_asset_balances_manual WHERE player_id = '${PLAYER_ID}';
    INSERT INTO game.backup_player_asset_balances_manual(player_id, asset_id, variant, quantity, version, updated_at)
    SELECT player_id, asset_id, variant, quantity, version, updated_at
    FROM economy.player_asset_balances WHERE player_id = '${PLAYER_ID}';
  `);

  const values = missing.map(id => `('${id}')`).join(',\n');
  console.log('=== 3. 补发缺失消耗品（仅 quantity=0 或无行命中）===');
  const changed = Number(runPsql(`
    BEGIN;
    WITH target(asset_id) AS (VALUES ${values})
    INSERT INTO economy.player_asset_balances (player_id, asset_id, variant, quantity, version, updated_at)
    SELECT '${PLAYER_ID}', t.asset_id, '', ${QUANTITY}, 1, now() FROM target t
    ON CONFLICT (player_id, asset_id, variant) DO UPDATE
       SET quantity = EXCLUDED.quantity,
           version = economy.player_asset_balances.version + 1,
           updated_at = now()
     WHERE economy.player_asset_balances.quantity = 0;
    COMMIT;
    SELECT count(*) FROM economy.player_asset_balances
     WHERE player_id = '${PLAYER_ID}' AND variant = '' AND quantity = ${QUANTITY}
       AND asset_id IN (${missing.map(id => `'${id}'`).join(',')});
  `).split('\n').pop().trim());
  if (changed !== missing.length) {
    throw new Error(`补发数量不符：期望 ${missing.length}，实际 ${changed}。`);
  }

  console.log('=== 4. 校验已有消耗品余额未变动 ===');
  const after = loadBalances();
  const drift = existing.filter(id => after.get(id) !== balances.get(id));
  if (drift.length > 0) throw new Error(`已有消耗品余额发生意外变化：${drift.join(', ')}`);
  console.log(`已有 ${existing.length} 种消耗品余额全部保持不变。`);

  console.log('=== 5. 延时 15 秒复检数据库稳定性 ===');
  await sleep(15_000);
  const stable = loadBalances();
  const unstable = missing.filter(id => stable.get(id) !== QUANTITY);
  if (unstable.length > 0) throw new Error(`补发余额被运行时回写覆盖：${unstable.join(', ')}`);
  console.log(`复检通过：${missing.length} 种补发消耗品稳定为 ${QUANTITY}，玩家保持离线待重连加载。`);
}

await main();
