#!/usr/bin/env node
// 停写备份后的单步迁移；同一 psql 事务内按批读取，兼顾未刷盘/死信分段与组队检查点。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';

const limit = 4 * 1024 * 1024;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bytesSql = bytes => `decode('${bytes.toString('hex')}', 'hex')`;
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

// 锁定期间以 ctid 精确定位原行，包括同一玩家同一分段的多条排队版本。不会跨事务保存行地址。
const cursor = `DECLARE targets NO SCROLL CURSOR FOR
  SELECT json_build_array('section', ctid, codec, raw_bytes, checksum, encode(payload,'hex'))::text
    FROM game.player_state_sections WHERE schema_version = 65 AND section_kind IN ('combat','action_queue','loadout')
  UNION ALL SELECT json_build_array('queue', ctid, codec, raw_bytes, checksum, encode(payload,'hex'))::text
    FROM platform.section_flush_queue WHERE schema_version = 65 AND section_kind IN ('combat','action_queue','loadout')
  UNION ALL SELECT json_build_array('party', ctid, null, null, null,
      encode(convert_to(jsonb_build_array(spec, runtime_state)::text,'UTF8'),'hex'))::text
    FROM social.party_sessions WHERE spec::text LIKE '%buff.shuangji-%' OR runtime_state::text LIKE '%buff.shuangji-%'
  UNION ALL SELECT json_build_array('inbox', ctid, null, null, null, encode(convert_to(payload::text,'UTF8'),'hex'))::text
    FROM social.party_session_inbox WHERE consumed_at IS NULL AND payload::text LIKE '%buff.shuangji-%';`;

function update([kind, tid, codec, size, checksum, hex]) {
  const stored = Buffer.from(hex, 'hex');
  const player = kind === 'section' || kind === 'queue';
  if (player && (!stored.length || stored.length > limit || !['json', 'br-json'].includes(codec)))
    throw new Error('分段编码或大小无效');
  const raw = codec === 'br-json' ? brotliDecompressSync(stored, { maxOutputLength: limit }) : stored;
  if (player && (raw.length !== size || sha(raw) !== checksum)) throw new Error('分段长度或校验和不符');
  // 远征种子、序列号等 Int64 不可通过 JS double 往返；保留原始数字文本。
  const doc = JSON.parse(raw.toString('utf8'), (_, v, ctx) => typeof v === 'number' ? JSON.rawJSON(ctx.source) : v);
  if (!convert(doc)) return '';
  const bytes = Buffer.from(JSON.stringify(doc));
  const where = `WHERE ctid = '${tid}'::tid;`;
  if (!player) {
    const json = `convert_from(${bytesSql(bytes)},'UTF8')::jsonb`;
    return kind === 'party'
      ? `UPDATE social.party_sessions SET spec = d->0, runtime_state = nullif(d->1,'null'::jsonb) FROM (SELECT ${json} AS d) v ${where}`
      : `UPDATE social.party_session_inbox SET payload = ${json} ${where}`;
  }
  if (bytes.length > limit) throw new Error('转换后分段过大');
  const payload = codec === 'br-json'
    ? brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } }) : bytes;
  if (payload.length > limit) throw new Error('压缩后分段过大');
  const table = kind === 'section' ? 'game.player_state_sections' : 'platform.section_flush_queue';
  const length = kind === 'section' ? `, stored_bytes = ${payload.length}` : '';
  return `UPDATE ${table} SET payload = ${bytesSql(payload)}, raw_bytes = ${bytes.length}, checksum = '${sha(bytes)}'${length} ${where}`;
}

async function migrate() {
  if (typeof JSON.rawJSON !== 'function') throw new Error('需要 Node.js 22 或更新版本');
  const sql = await readFile(new URL('./0095_v94_to_v95.sql', import.meta.url), 'utf8');
  const [before, after] = sql.split('-- 0095 离线转换入口');
  if (!after) throw new Error('缺少配套 SQL 迁移入口');
  const env = process.env;
  const args = ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-U', env.DB_USER ?? 'daohua', '-d', env.DB_NAME ?? 'daohua'];
  const child = env.DB_CONTAINER
    ? spawn('docker', ['exec', '-i', env.DB_CONTAINER, 'psql', ...args])
    : spawn('psql', ['-h', '127.0.0.1', '-p', env.DB_PORT ?? '5432', ...args]);
  // 不输出 psql 原始错误（可能含存档）；失败时关闭连接，未提交的写入全部回滚。
  child.stderr.resume();
  let phase = '连接或停写、版本、提交头检查';
  child.stdin.on('error', () => child.kill());
  const exit = new Promise(resolve => {
    child.once('error', () => resolve(-1));
    child.once('close', resolve);
  });
  const fetch = "FETCH 32 FROM targets; SELECT 'BATCH';\n";
  let count = 0, changed = 0, committed = false;
  const lines = createInterface({ input: child.stdout });
  child.stdin.write(`${before}\nSELECT max(version) FROM platform.schema_version;\n`);
  try {
    for await (const line of lines) {
      if (line === '94') {
        phase = '载荷读取、校验与改写';
        child.stdin.write(`${cursor}\n${fetch}`);
      } else if (line === '95' || (line === 'BATCH' && count < 32)) {
        phase = '提交头更新、标签推进或提交';
        child.stdin.end(`SET LOCAL daohua.shuangji_converted = 'yes';\n${after}\nSELECT 'COMMITTED';\n`);
      } else if (line === 'BATCH') {
        count = 0;
        child.stdin.write(fetch);
      } else if (line === 'COMMITTED') committed = true;
      else {
        const statement = update(JSON.parse(line));
        count++;
        if (statement) {
          child.stdin.write(statement + '\n');
          changed++;
        }
      }
    }
    if (await exit !== 0 || !committed) throw new Error('未确认提交');
    console.log(`数据库 v95 / 玩家载荷 v66 已提交，改写 ${changed} 行双极载荷。`);
  } catch (error) {
    child.stdin.destroy();
    child.kill();
    await exit;
    throw new Error(`${phase}失败，请检查备份与数据库版本，勿启动服务。`);
  }
}

migrate().catch(error => { console.error(error.message); process.exitCode = 1; });
