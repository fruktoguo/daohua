import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createConfigStorage } from './configStorage.ts';

async function project(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'daohua-editor-save-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'config', 'game-data');
  const backups = path.join(root, 'output', 'config-editor', 'backups');
  const put = async (rel, text) => {
    const file = path.join(dir, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  };
  const read = rel => fs.readFile(path.join(dir, rel), 'utf8');
  await put('manifest.json', '{"schemaVersion":1,"contentVersion":"v1"}');
  await put('expected-attributes.json', '{"levelExpected":[]}');
  await put('items/a.json', '[{"id":"甲","extra":1}]');
  await put('items/b.json', '[{"id":"乙"}]');
  await put('dungeons/副本.json', '[{"id":"副本","waves":[1]}]');
  return { root, dir, backups, put, read, storage: createConfigStorage(root) };
}

test('再保存不改写未变子文件，备份完整原文，删除最后一项只清空对应分表', async t => {
  const { storage, read, backups, dir } = await project(t);
  const { data, revisions } = await storage.load();
  const rows = data['items.json'];
  await storage.save({ 'items.json': rows }, revisions);
  await assert.rejects(fs.stat(backups), { code: 'ENOENT' });
  const a = await read('items/a.json');
  const b = await read('items/b.json');
  rows[0].extra = 2;
  const next = await storage.save({ 'items.json': rows }, revisions);
  assert.notEqual(next.revisions['items.json'], revisions['items.json']);
  assert.deepEqual(JSON.parse(await read('items/a.json')), [{ id: '甲', extra: 2 }]);
  assert.equal(await read('items/b.json'), b);
  const [folder] = await fs.readdir(backups);
  const previous = rel => fs.readFile(path.join(backups, folder, rel), 'utf8');
  assert.equal(await previous('items/a.json'), a);
  assert.equal(await previous('items/b.json'), b);
  assert.equal(await previous('dungeons/副本.json'), await read('dungeons/副本.json'));
  await assert.rejects(fs.stat(path.join(dir, '.backup')), { code: 'ENOENT' });
  await storage.save({ 'items.json': rows.slice(0, 1) }, next.revisions);
  assert.equal(await read('items/b.json'), '[]\n');
  assert.deepEqual((await storage.file('items.json')).data, rows.slice(0, 1));
});

test('批量保存先校验全部分类和来源，禁止把只读索引当作原表提交', async t => {
  const { storage, read, backups } = await project(t);
  const { data, revisions } = await storage.load();
  const before = await read('manifest.json');
  const changed = { ...data['manifest.json'], contentVersion: 'v2' };
  for (const invalid of [
    { 'items.json': {} }, { 'items.json': [null] }, { 'items.json': [{}] },
    { 'items.json': [{ id: '甲' }] },
    { 'items.json': [{ id: '甲', _sourceFile: 'items/不存在.json' }] },
    { 'items.json': [{ id: '乙', _sourceFile: 'dungeons/副本.json' }] },
    { 'manifest.json': [] }, { 'expected-attributes.json': {} },
    { 'dungeons.json': data['dungeons.json'] }, { 'buildings.json': [] }, { 'unknown.json': [] },
  ]) {
    await assert.rejects(storage.save({ 'manifest.json': changed, ...invalid }, revisions),
      e => e.status === 400 || e.status === 403);
    assert.equal(await read('manifest.json'), before);
  }
  await assert.rejects(fs.stat(backups), { code: 'ENOENT' });
});

test('跨标签提交同一版本仅首个生效，外部新增或损坏的分表不会被清空', async t => {
  const { storage, read, put } = await project(t);
  const { data, revisions } = await storage.load();
  const rows = data['items.json'];
  const [first, second] = await Promise.allSettled([
    storage.save({ 'items.json': rows.slice(0, 1) }, revisions),
    storage.save({ 'items.json': [] }, revisions),
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.reason.status, 409);
  assert.equal(JSON.parse(await read('items/a.json')).length, 1);
  await put('items/c.json', '[{"id":"丙"}]');
  await assert.rejects(storage.save({ 'items.json': [] }, first.value.revisions), { status: 409 });
  assert.equal(await read('items/c.json'), '[{"id":"丙"}]');
  const next = await storage.file('items.json');
  await put('items/a.json', '损坏原文');
  await assert.rejects(storage.save({ 'items.json': rows }, { 'items.json': next.revision }), { status: 409 });
  assert.equal(await read('items/a.json'), '损坏原文');
  await assert.rejects(storage.load(), { status: 500 });
});

test('备份目标不可用与目录链接均阻断写入，失败不影响后续读取', async t => {
  const { storage, root, dir, read } = await project(t);
  const { revisions } = await storage.load();
  const before = await read('items/a.json');
  await fs.writeFile(path.join(root, 'output'), '普通文件');
  await assert.rejects(storage.save({ 'items.json': [] }, revisions), { status: 403 });
  assert.equal(await read('items/a.json'), before);
  const other = path.join(root, 'empty');
  await fs.mkdir(other);
  await fs.symlink(other, path.join(dir, 'actions'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(storage.file('actions.json'), { status: 403 });
  await assert.rejects(storage.save({ 'items.json': [] }, revisions), { status: 403 });
  await assert.rejects(storage.validate(async () => assert.fail('目录链接不能传给 DataTool')), { status: 403 });
  assert.deepEqual(await fs.readdir(other), []);
  assert.equal(await read('items/a.json'), before);
});

test('多文件提交中途失败会恢复已替换的文件并清理暂存文件', async t => {
  const { storage, dir, read } = await project(t);
  const { revisions } = await storage.load();
  const before = await read('items/a.json');
  const rename = fs.rename;
  t.mock.method(fs, 'rename', (src, dst) => {
    if (dst === path.join(dir, 'items', 'b.json')) throw Error('模拟第二次替换失败');
    return rename(src, dst);
  });
  await assert.rejects(storage.save({ 'items.json': [] }, revisions), /模拟第二次替换失败/);
  assert.equal(await read('items/a.json'), before);
  assert.equal(await read('items/b.json'), '[{"id":"乙"}]');
  assert.deepEqual((await fs.readdir(path.join(dir, 'items'))).sort(), ['a.json', 'b.json']);
  assert.deepEqual((await storage.load()).revisions, revisions);
});

test('首个新分类可创建默认文件，连续保存使用最新版本', async t => {
  const { storage, read } = await project(t);
  const { revisions } = await storage.load();
  const rows = [{ id: '行动' }];
  const first = await storage.save({ 'actions.json': rows }, revisions);
  assert.deepEqual(JSON.parse(await read('actions/default.json')), rows);
  rows.push({ id: '行动二' });
  await storage.save({ 'actions.json': rows }, first.revisions);
  assert.deepEqual(JSON.parse(await read('actions/default.json')), rows);
});

test('收益必须可被领域加载：错误收益阻断整批保存，六维归属明确后才可落盘', async t => {
  const { storage, read } = await project(t);
  const { revisions } = await storage.load();
  const save = entry => storage.save({
    'manifest.json': { schemaVersion: 1, contentVersion: 'v2' },
    'actions.json': [{ id: '修炼', yields: [entry] }]
  }, revisions);
  for (const entry of [
    { kind: 'qi', per: 'repeat' }, { kind: 'experience', per: 'hour' },
    { kind: 'rootexp', per: 'second' }, { kind: 'rootexp', per: 'repeat', aspect: '未知' },
    { kind: 'item', per: 'repeat', id: '' }
  ]) {
    await assert.rejects(save(entry), { status: 400, message: /修炼 收益 #1/ });
  }
  assert.deepEqual((await storage.load()).revisions, revisions);
  const valid = { kind: 'RootExp', per: 'second', aspect: 'stamina', amount: 1 };
  await save(valid);
  assert.deepEqual(JSON.parse(await read('actions/default.json'))[0].yields, [valid]);
});
