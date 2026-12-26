/** 在线改档：仅在本机内存副本执行可信 SQL，线上只接收带原值的单人差量。 */
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const directory = 'data/private-ops/audits';
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const digest = data => createHash('sha256').update(data).digest('hex');

export function changesFor({ items, balances }, sql) {
  const before = new Map(balances.filter(row => row.variant === '').map(row => [row.assetId, row.quantity]));
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE wallet(asset_id TEXT PRIMARY KEY, kind TEXT NOT NULL, quantity REAL NOT NULL) STRICT');
    const add = db.prepare('INSERT INTO wallet VALUES (?, ?, ?)');
    for (const [id, kind] of Object.entries(items)) add.run(id, kind, before.get(id) ?? 0);
    db.exec(sql);
    const rows = db.prepare('SELECT asset_id, kind, quantity FROM wallet ORDER BY asset_id').all();
    if (rows.length !== Object.keys(items).length) throw new Error('只能更新数量，不可增删行。');
    const changes = [];
    for (const { asset_id: assetId, kind, quantity: after } of rows) {
      if (!Object.hasOwn(items, assetId) || items[assetId] !== kind) throw new Error('不允许更换物品或分类。');
      const prior = before.get(assetId) ?? 0;
      if (prior === after) continue;
      if (![prior, after].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 1e15)) throw new Error(`数量越界：${assetId}`);
      changes.push({ assetId, before: prior, after });
    }
    return changes;
  } finally { db.close(); }
}

function call(player, action, edit) {
  if (!guid.test(player)) throw new Error('角色 ID 必须是小写 UUID。');
  // 密钥只在容器内交给 curl，不进入 SSH 命令、参数列表或本地文件。
  const remote = `sudo -n docker exec -i daohua-app sh -eu -c '
    test -n "$Ops__WalletEditToken"
    curl -sS --noproxy "*" --max-time 30 --fail-with-body -H @/dev/fd/3 -H "Content-Type: application/json" --data-binary @- http://127.0.0.1:8080/internal/wallet/${player}/${action} 3<<END
X-Wallet-Token: $Ops__WalletEditToken
END
  '`;
  try {
    const result = execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'yuohira', remote],
      { input: JSON.stringify(edit ?? {}), encoding: 'utf8', timeout: 45000, stdio: 'pipe' });
    return JSON.parse(result);
  } catch (error) {
    let code;
    try { code = JSON.parse(error.stdout).code; } catch { code = '未取得有效响应'; }
    throw new Error(`${code}。如已提交，请先按原请求号核账，不要重新生成请求。`);
  }
}

function main([mode, id, arg, reason, ...extra]) {
  if (mode === 'apply' && guid.test(id) && arg && !reason && !extra.length) {
    const data = readFileSync(`${directory}/wallet-${id}.json`, 'utf8');
    if (digest(data) !== arg) throw new Error('预览摘要不匹配。');
    const { backup, edit } = JSON.parse(data);
    if (edit.requestId !== id) throw new Error('请求号不匹配。');
    const result = call(backup.playerId, 'apply', edit);
    if (!result.transactionId) throw new Error('未确认提交，请核账。');
    console.log(result.alreadyCommitted ? '已入账，未重复修改' : '已提交', result.transactionId);
    if (!result.refreshed) { console.error('热刷新待补偿，请勿重复入账。'); process.exitCode = 2; }
    return;
  }
  if (mode !== 'preview' || !arg || !reason?.trim() || extra.length) {
    throw new Error('用法：preview <角色UUID> <SQL文件> <原因> 或 apply <请求UUID> <预览摘要>');
  }
  const sql = readFileSync(arg, 'utf8');
  const backup = call(id, 'preview');
  if (backup.playerId !== id) throw new Error('角色不匹配。');
  const changes = changesFor(backup, sql);
  if (!changes.length) return console.log('无需修改。');
  const requestId = randomUUID();
  const edit = { requestId, previewAt: backup.previewAt, reason, changes };
  const data = JSON.stringify({ backup, edit }, null, 2);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(`${directory}/wallet-${requestId}.json`, data, { flag: 'wx', mode: 0o600 });
  console.log(`目标 ${id}，共 ${changes.length} 项，尚未改动。`);
  for (const row of changes) console.log(`${row.assetId}: ${row.before} → ${row.after}`);
  console.log(`核对后十分钟内执行：node scripts/online-wallet.mjs apply ${requestId} ${digest(data)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
