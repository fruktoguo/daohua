import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { CONFIG_FILE_LIST } from './src/types/config.ts';
import { actionYieldError } from './src/types/enums.ts';

const editable = new Set<string>(CONFIG_FILE_LIST.map(file => file.name));
const references = new Set(['buildings.json', 'dungeons.json']);
const rootFiles = new Set(['manifest.json', 'expected-attributes.json', 'duel.json', 'market.json']);
type Snapshot = Map<string, string>;
type JsonObject = Record<string, unknown>;

export class ApiValidationError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 路径只能来自项目根目录、固定白名单和本次扫描到的真实文件。目录和文件都拒绝链接。 */
async function checkDirectory(dir: string, create = false): Promise<void> {
  let info;
  try {
    info = await fs.lstat(dir);
  } catch (error) {
    if (!create || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await fs.mkdir(dir);
    return;
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new ApiValidationError(403, `配表目录必须是本地实目录：${path.basename(dir)}`);
  }
}

function tableName(rel: string): string {
  const slash = rel.indexOf('/');
  return slash < 0 ? rel : rel.slice(0, slash) + '.json';
}

async function listConfigFiles(dir: string, include?: (filename: string) => boolean): Promise<string[]> {
  await checkDirectory(path.dirname(dir));
  await checkDirectory(dir);
  const files: string[] = [];
  const scan = async (subdir: string) => {
    const entries = await fs.readdir(path.join(dir, subdir), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.toLowerCase() === '.backup') continue;
      const rel = subdir ? `${subdir}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new ApiValidationError(403, `配表目录不接受链接：${rel}`);
      if (entry.isDirectory()) {
        if (subdir || !include || include(entry.name + '.json')) await scan(rel);
      } else if (entry.isFile() && !rel.startsWith('.') && !rel.includes('/.')
        && rel.endsWith('.json') && (!include || include(tableName(rel)))) {
        if (!subdir && !rootFiles.has(rel) && (editable.has(rel) || references.has(rel))) {
          throw new ApiValidationError(500, `分类配表应使用目录存储：${rel}`);
        }
        files.push(rel);
      }
    }
  };
  await scan('');
  return files.sort();
}

async function readSnapshot(dir: string, include?: (filename: string) => boolean): Promise<Snapshot> {
  const files = await listConfigFiles(dir, include);
  const entries = await Promise.all(files.map(async rel =>
    [rel, await fs.readFile(path.join(dir, rel), 'utf8')] as const));
  return new Map(entries);
}

function parseFile(rel: string, text: string): JsonObject | JsonObject[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiValidationError(500, `配表 JSON 解析失败：${rel}`);
  }
  if (!rel.includes('/')) {
    if (!isObject(data)) throw new ApiValidationError(500, `根配置顶层必须为 JSON 对象：${rel}`);
  } else if (!Array.isArray(data) || !data.every(isObject)) {
    throw new ApiValidationError(500, `分类配表必须为 JSON 对象数组：${rel}`);
  }
  return data;
}

function readTable(snapshot: Snapshot, filename: string, projection = false) {
  if (rootFiles.has(filename)) {
    const text = snapshot.get(filename);
    if (text === undefined) throw new ApiValidationError(500, `缺少根配置文件 ${filename}`);
    return parseFile(filename, text);
  }
  const rows: JsonObject[] = [];
  for (const [rel, text] of snapshot) {
    if (tableName(rel) !== filename) continue;
    for (const row of parseFile(rel, text) as JsonObject[]) {
      if (projection && filename === 'dungeons.json') {
        const { id, name, nodeId, tier, baseLevel } = row;
        rows.push({ id, name, nodeId, tier, baseLevel });
      } else if (projection && filename === 'buildings.json') {
        const { id, name, category } = row;
        rows.push({ id, name, category });
      } else {
        rows.push({ ...row, _sourceFile: rel });
      }
    }
  }
  return rows;
}

/** 指纹包含物理文件名和原文，新增、删除、空文件及外部编辑都能触发冲突。 */
function revision(snapshot: Snapshot, filename: string): string {
  const hash = createHash('sha256');
  for (const rel of [...snapshot.keys()].sort()) {
    if (tableName(rel) === filename) hash.update(rel).update('\0').update(snapshot.get(rel)!).update('\0');
  }
  return hash.digest('base64url');
}

export async function loadAllConfigsFromDir(dir: string) {
  const snapshot = await readSnapshot(dir, name => editable.has(name) || references.has(name));
  const data = Object.fromEntries([...editable, ...references].map(name => [name, readTable(snapshot, name, true)]));
  const revisions = Object.fromEntries([...editable].map(name => [name, revision(snapshot, name)]));
  return { ok: true, data, revisions };
}

export async function loadSingleConfigFromDir(filename: string, dir: string) {
  if (!editable.has(filename) && !references.has(filename) && !rootFiles.has(filename) && filename !== 'shop.json') {
    throw new ApiValidationError(403, `禁止读取非白名单配置：${filename}`);
  }
  const snapshot = await readSnapshot(dir, name => name === filename);
  return { ok: true, filename, data: readTable(snapshot, filename), revision: revision(snapshot, filename) };
}

/** 单表保存也必须检查原有子文件，损坏、不可读或形状错误都不能被当成空表覆盖。 */
export async function validateOmittedCategorySubfiles(
  cat: string, groups: Record<string, unknown[]>, dir: string, current?: Snapshot,
): Promise<string[]> {
  const filename = cat + '.json';
  if (!editable.has(filename) || rootFiles.has(filename)) throw new ApiValidationError(403, '禁止保存该分类');
  const snapshot = current ?? await readSnapshot(dir, name => name === filename);
  const files: string[] = [];
  for (const [rel, text] of snapshot) {
    if (tableName(rel) !== filename) continue;
    if (!Object.hasOwn(groups, rel)) parseFile(rel, text);
    files.push(rel);
  }
  return files;
}

async function planChanges(dir: string, snapshot: Snapshot, files: JsonObject): Promise<Snapshot> {
  const changes: Snapshot = new Map();
  const plan = (rel: string, data: unknown) => {
    const previous = snapshot.get(rel);
    if (previous !== undefined && JSON.stringify(parseFile(rel, previous)) === JSON.stringify(data)) return;
    changes.set(rel, JSON.stringify(data, null, 2) + '\n');
  };
  for (const [name, data] of Object.entries(files)) {
    if (rootFiles.has(name)) {
      if (!isObject(data)
        || (name === 'manifest.json' && (!Number.isInteger(data.schemaVersion) || typeof data.contentVersion !== 'string'))
        || (name === 'expected-attributes.json' && !Array.isArray(data.levelExpected))) {
        throw new ApiValidationError(400, `${name} 缺少必要的根配置字段`);
      }
      plan(name, data);
      continue;
    }
    if (!Array.isArray(data) || !data.every(row => isObject(row) && typeof row.id === 'string' && row.id.trim())) {
      throw new ApiValidationError(400, `${name} 必须为含有效 ID 的 JSON 对象数组`);
    }
    const cat = name.slice(0, -5);
    const defaultFile = `${cat}/default.json`;
    const groups: Record<string, JsonObject[]> = Object.create(null);
    for (const item of data) {
      const { _sourceFile, ...row } = item;
      if (name === 'actions.json' && row.yields != null) {
        if (!Array.isArray(row.yields)) throw new ApiValidationError(400, `行动 ${row.id} 的收益必须是数组`);
        for (const [index, entry] of row.yields.entries()) {
          const error = actionYieldError(entry);
          if (error) throw new ApiValidationError(400, `行动 ${row.id} 收益 #${index + 1}：${error}`);
        }
      }
      const rel = _sourceFile === undefined ? defaultFile : _sourceFile;
      if (typeof rel !== 'string' || tableName(rel) !== name || (!snapshot.has(rel) && rel !== defaultFile)) {
        throw new ApiValidationError(400, `${name} 中存在无效来源文件`);
      }
      (groups[rel] ??= []).push(row);
    }
    const existing = await validateOmittedCategorySubfiles(cat, groups, dir, snapshot);
    if (groups[defaultFile] && !snapshot.has(defaultFile) && existing.some(rel => (parseFile(rel, snapshot.get(rel)!) as JsonObject[]).length)) {
      throw new ApiValidationError(400, `${name} 条目缺少来源文件，请重新加载后编辑`);
    }
    for (const rel of existing) groups[rel] ??= [];
    for (const [rel, rows] of Object.entries(groups)) plan(rel, rows);
  }
  return changes;
}

async function backup(root: string, snapshot: Snapshot) {
  let parent = root;
  for (const name of ['output', 'config-editor', 'backups']) {
    parent = path.join(parent, name);
    await checkDirectory(parent, true);
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID();
  const staging = path.join(parent, '.' + timestamp);
  await fs.mkdir(staging);
  try {
    for (const [rel, text] of snapshot) {
      const dest = path.join(staging, rel);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, text, { flag: 'wx' });
    }
    await fs.rename(staging, path.join(parent, timestamp));
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    throw error;
  }
  return { count: snapshot.size, timestamp };
}

function assertRevisions(snapshot: Snapshot, names: string[], expected: JsonObject) {
  for (const name of names) {
    if (expected[name] !== revision(snapshot, name)) {
      throw new ApiValidationError(409, `${name} 已在磁盘上变更，请先复制未保存的内容，再重新加载核对。`);
    }
  }
}

async function save(root: string, dir: string, files: unknown, expected: unknown) {
  if (!isObject(files) || !Object.keys(files).length || !isObject(expected)) {
    throw new ApiValidationError(400, '缺少待保存的配表数据或加载版本');
  }
  const names = Object.keys(files);
  if (names.some(name => !editable.has(name))) throw new ApiValidationError(403, '只允许保存可编辑配表');
  const current = await readSnapshot(dir);
  assertRevisions(current, names, expected);
  const changes = await planChanges(dir, current, files);
  if (changes.size) {
    const { timestamp } = await backup(root, current);
    const staged = new Map<string, string>();
    const written: string[] = [];
    try {
      for (const [rel, text] of changes) {
        const dest = path.join(dir, rel);
        if (!current.has(rel)) await checkDirectory(path.dirname(dest), true);
        const temp = dest + '.' + randomUUID() + '.tmp';
        staged.set(rel, temp);
        await fs.writeFile(temp, text, { flag: 'wx' });
      }
      // 备份和暂存可能耗时，再次核对外部写入后，才逐文件原子替换。
      assertRevisions(await readSnapshot(dir, name => names.includes(name)), names, expected);
      for (const [rel, temp] of staged) {
        await fs.rename(temp, path.join(dir, rel));
        written.push(rel);
      }
    } catch (error) {
      const failed: string[] = [];
      for (const rel of written.reverse()) {
        try {
          const previous = current.get(rel);
          if (previous === undefined) await fs.unlink(path.join(dir, rel));
          else {
            const temp = staged.get(rel)!;
            await fs.writeFile(temp, previous, { flag: 'wx' });
            await fs.rename(temp, path.join(dir, rel));
          }
        } catch {
          failed.push(rel);
        }
      }
      if (failed.length) {
        throw new ApiValidationError(500, `保存中断，回滚失败：${failed.join('、')}。请使用 output/config-editor/backups/${timestamp} 恢复。`);
      }
      throw error;
    } finally {
      for (const temp of staged.values()) await fs.rm(temp, { force: true });
    }
    for (const [rel, text] of changes) current.set(rel, text);
  }
  return { ok: true, revisions: Object.fromEntries(names.map(name => [name, revision(current, name)])) };
}

/** 同一编辑器进程的读、写和快照串行执行，避免多标签页读到半份批量结果。 */
export function createConfigStorage(root: string) {
  const dir = path.join(root, 'config', 'game-data');
  let tail = Promise.resolve();
  const run = <T>(action: () => Promise<T>) => {
    const result = tail.then(action);
    // 失败仍通过 result 返回给当前请求，后续请求只等前一项结束。
    tail = result.then(() => {}, () => {});
    return result;
  };
  return {
    load: () => run(() => loadAllConfigsFromDir(dir)),
    file: (name: string) => run(() => loadSingleConfigFromDir(name, dir)),
    save: (files: unknown, revisions: unknown) => run(() => save(root, dir, files, revisions)),
    backup: () => run(async () => backup(root, await readSnapshot(dir))),
    // DataTool 会递归枚举不可编辑目录；启动前也要检查这些路径，避免跟随目录链接。
    validate: <T>(action: () => Promise<T>) => run(async () => {
      await listConfigFiles(dir);
      return action();
    }),
  };
}
