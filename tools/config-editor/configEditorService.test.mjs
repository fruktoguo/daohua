import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import config, { loadAllConfigsFromDir } from './vite.config.ts';

test('开发和预览都限制在回环地址，静态目录只包含编辑器自身', () => {
  assert.equal(config.server.cors, false);
  assert.equal(config.preview.cors, false);
  assert.deepEqual(config.server.fs, { strict: true, allow: [path.dirname(fileURLToPath(import.meta.url))] });
  const plugin = config.plugins.find(p => p.name === 'daohua-config-storage-plugin');
  const check = (host, preview = '127.0.0.1') => plugin.configResolved({
    command: 'serve', server: { host }, preview: { host: preview }
  });
  check('127.0.0.1');
  check('localhost', '::1');
  assert.throws(() => check(true), /本机回环/);
  assert.throws(() => check('0.0.0.0'), /本机回环/);
  assert.throws(() => check('127.0.0.1', '::'), /本机回环/);
});

test('全量读取仅发送编辑内容和地图需要的引用，不附重复文件、绝对路径或虚构清单', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'daohua-editor-load-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const put = async (name, value) => {
    const file = path.join(dir, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(value));
  };
  await put('expected-attributes.json', {});
  await assert.rejects(loadAllConfigsFromDir(dir), /manifest\.json/);
  await put('manifest.json', { schemaVersion: 1 });
  await put('items/甲.json', [{ id: 'item.test', extra: 4 }]);
  await put('dungeons/乙.json', [{ id: 'd', nodeId: 'n', name: '秘境', tier: 2, baseLevel: 3, waves: [1] }]);
  await put('buildings/丙.json', [{ id: 'b', name: '洞府', category: 'test', buffs: [2] }]);
  await put('shop/丁.json', [{ id: 'shop.test' }]);
  const reply = await loadAllConfigsFromDir(dir);
  for (const key of ['rawFiles', 'relativeFileList', 'directory']) assert.equal(Object.hasOwn(reply, key), false);
  assert.deepEqual(reply.data['items.json'], [{ id: 'item.test', extra: 4, _sourceFile: 'items/甲.json' }]);
  assert.deepEqual(reply.data['dungeons.json'], [{ id: 'd', nodeId: 'n', name: '秘境', tier: 2, baseLevel: 3 }]);
  assert.deepEqual(reply.data['buildings.json'], [{ id: 'b', name: '洞府', category: 'test' }]);
  assert.equal(Object.hasOwn(reply.data, 'shop.json'), false);
});
