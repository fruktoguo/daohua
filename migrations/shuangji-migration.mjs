// 停写备份后的单步迁移；同一 psql 事务内按批读取，兼顾未刷盘/死信分段与组队检查点。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';

const limit = 4 * 1024 * 1024;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bytesSql = bytes => `decode('${bytes.toString('hex')}', 'hex')`;

// 锁定期间以 ctid 精确定位原行，包括同一玩家同一分段的多条排队版本。不会跨事务保存行地址。
const cursor = (kinds, partyFilter, inboxFilter) => `DECLARE targets NO SCROLL CURSOR FOR
  SELECT json_build_array('section', ctid, codec, raw_bytes, checksum, encode(payload,'hex'))::text
    FROM game.player_state_sections WHERE section_kind IN (${kinds})
  UNION ALL SELECT json_build_array('queue', ctid, codec, raw_bytes, checksum, encode(payload,'hex'))::text
    FROM platform.section_flush_queue WHERE section_kind IN (${kinds})
  UNION ALL SELECT json_build_array('party', ctid, null, null, null,
      encode(convert_to(jsonb_build_array(spec, runtime_state)::text,'UTF8'),'hex'))::text
    FROM social.party_sessions WHERE ${partyFilter}
  UNION ALL SELECT json_build_array('inbox', ctid, null, null, null, encode(convert_to(payload::text,'UTF8'),'hex'))::text
    FROM social.party_session_inbox WHERE consumed_at IS NULL AND (${inboxFilter});`;

function update([kind, tid, codec, size, checksum, hex, ...context], convert) {
  const stored = Buffer.from(hex, 'hex');
  const player = kind === 'section' || kind === 'queue';
  if (player && (!stored.length || stored.length > limit || !['json', 'br-json'].includes(codec)))
    throw new Error('分段编码或大小无效');
  const raw = codec === 'br-json' ? brotliDecompressSync(stored, { maxOutputLength: limit }) : stored;
  if (player && (raw.length !== size || sha(raw) !== checksum)) throw new Error('分段长度或校验和不符');
  // 远征种子、序列号等 Int64 不可通过 JS double 往返；保留原始数字文本。
  const doc = JSON.parse(raw.toString('utf8'), (_, v, ctx) => typeof v === 'number' ? JSON.rawJSON(ctx.source) : v);
  if (!convert(doc, ...context)) return '';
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

export async function migrate(from, targetSection, kinds, convert, {
  partyFilter = "spec::text LIKE '%buff.shuangji-%' OR runtime_state::text LIKE '%buff.shuangji-%'",
  inboxFilter = "payload::text LIKE '%buff.shuangji-%'",
  marker = 'shuangji_converted',
  sectionCursor = null,
  setup = '',
} = {}) {
  if (typeof JSON.rawJSON !== 'function') throw new Error('需要 Node.js 22 或更新版本');
  const to = from + 1;
  const step = String(to).padStart(4, '0');
  const sql = await readFile(new URL(`./${step}_v${from}_to_v${to}.sql`, import.meta.url), 'utf8');
  const [before, after] = sql.split(`-- ${step} 离线转换入口`);
  if (!after) throw new Error('缺少配套 SQL 迁移入口');
  const env = process.env;
  const host = env.DB_HOST || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('迁移仅允许回环 DB_HOST');
  const args = ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-U', env.DB_USER ?? 'daohua', '-d', env.DB_NAME ?? 'daohua'];
  const child = env.DB_CONTAINER
    ? spawn('docker', ['exec', '-i', env.DB_CONTAINER, 'psql', ...args])
    : spawn('psql', ['-h', host, '-p', env.DB_PORT ?? '5432', ...args]);
  // 不输出 psql 原始错误（可能含存档）；失败时关闭连接，未提交的写入全部回滚。
  // 仅允许迁移脚本内以当前步骤号开头的固定阻断原因；不要透传 DETAIL、SQL 或存档内容。
  const errors = createInterface({ input: child.stderr });
  errors.on('line', line => {
    const reason = line.match(/ERROR:\s+(\d{4} .+)$/)?.[1];
    if (reason?.startsWith(`${step} `) && sql.includes(`RAISE EXCEPTION '${reason}';`)) console.error(reason);
  });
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
      if (line === String(from)) {
        phase = '载荷读取、校验与改写';
        child.stdin.write(`${setup}\n${sectionCursor ?? cursor(kinds, partyFilter, inboxFilter)}\n${fetch}`);
      } else if (line === String(to) || (line === 'BATCH' && count < 32)) {
        phase = '提交头更新、标签推进或提交';
        child.stdin.end(`SET LOCAL daohua.${marker} = 'yes';\n${after}\nSELECT 'COMMITTED' FROM platform.schema_version HAVING max(version) = ${to};\n`);
      } else if (line === 'BATCH') {
        count = 0;
        child.stdin.write(fetch);
      } else if (line === 'COMMITTED') committed = true;
      else {
        const statement = update(JSON.parse(line), convert);
        count++;
        if (statement) {
          child.stdin.write(statement + '\n');
          changed++;
        }
      }
    }
    if (await exit !== 0 || !committed) throw new Error('未确认提交');
    console.log(`数据库 v${to} / 玩家载荷 v${targetSection} 已提交，改写 ${changed} 行载荷。`);
  } catch (error) {
    child.stdin.destroy();
    child.kill();
    await exit;
    throw new Error(`${phase}失败，请检查备份与数据库版本，勿启动服务。`);
  }
}
