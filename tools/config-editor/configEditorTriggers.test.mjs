import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, stop as stopEsbuild } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tempBundle = path.join(tmpdir(), `daohua-config-editor-triggers-${Date.now()}.mjs`);

await build({
  stdin: {
    resolveDir: __dirname,
    loader: 'tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      export { React, renderToStaticMarkup };
      export {
        ACTION_EXECUTION_KINDS,
        TRIGGER_CONDITIONS,
        TRIGGER_UNIT_CONDITIONS,
        TRIGGER_BOOL_CONDITIONS
      } from './src/types/enums.ts';
      export {
        CombatTriggerEditor,
        canReadCasting,
        resolveAllowedTriggerConditions,
        normalizeTriggerItem,
        sanitizeTriggerList
      } from './src/components/common/CombatTriggerEditor.tsx';
    `
  },
  plugins: [
    {
      name: 'stub-config-context',
      setup(b) {
        b.onResolve({ filter: /context\/ConfigContext$/ }, () => ({
          path: 'stub-config-context',
          namespace: 'stub'
        }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          loader: 'ts',
          contents: `
            export function useConfigContext() {
              return {
                configs: {
                  'abilities.json': [
                    { id: 'spell.fireball', name: '火球术', discipline: 'spell', castMilliseconds: 1500 }
                  ]
                }
              };
            }
          `
        }));
      }
    }
  ],
  bundle: true,
  format: 'esm',
  platform: 'node',
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
  },
  outfile: tempBundle
});

const mod = await import(pathToFileURL(tempBundle).href);

after(async () => {
  await stopEsbuild();
  rmSync(tempBundle, { force: true });
});

test('ACTION_EXECUTION_KINDS 包含 tribulation 金丹渡劫执行模式', () => {
  const values = mod.ACTION_EXECUTION_KINDS.map(opt => opt.value);
  assert.ok(values.includes('tribulation'), 'ACTION_EXECUTION_KINDS 应包含 tribulation');
  assert.deepEqual(values, ['timed', 'combatEncounter', 'dungeon', 'tribulation', 'travel']);
});

test('casting-remaining-seconds 属于单体数值条件且仅限 self / target / target-enemy 可选', () => {
  assert.ok(
    mod.TRIGGER_CONDITIONS.some(opt => opt.value === 'casting-remaining-seconds'),
    'TRIGGER_CONDITIONS 应注册 casting-remaining-seconds'
  );
  assert.ok(
    mod.TRIGGER_UNIT_CONDITIONS.has('casting-remaining-seconds'),
    'TRIGGER_UNIT_CONDITIONS 应注册 casting-remaining-seconds'
  );
  assert.equal(
    mod.TRIGGER_BOOL_CONDITIONS.has('casting-remaining-seconds'),
    false,
    'casting-remaining-seconds 为数值秒数条件，不应归入布尔条件集合'
  );

  for (const dep of ['self', 'target-enemy', 'target']) {
    assert.equal(mod.canReadCasting(dep), true);
    const allowed = mod.resolveAllowedTriggerConditions(dep, false).map(o => o.value);
    assert.ok(allowed.includes('casting-remaining-seconds'), `${dep} 无读条技能表时仍可选剩余读条时间`);
  }

  for (const dep of ['ally-lowest-hp', 'enemy-highest-hp', 'allies', 'enemies', 'battle']) {
    assert.equal(mod.canReadCasting(dep), false);
    const allowed = mod.resolveAllowedTriggerConditions(dep, true).map(o => o.value);
    assert.equal(allowed.includes('casting-remaining-seconds'), false, `${dep} 不得暴露 casting-remaining-seconds`);
  }
});

test('normalizeTriggerItem 保留 prev.logic 并在跨布尔/不支持读条目标时正确回退', () => {
  const fromBoolToRemSec = mod.normalizeTriggerItem(
    {
      dependency: 'target-enemy',
      condition: 'stun-status',
      comparator: 'is-active',
      value: 0,
      logic: 'or'
    },
    'target-enemy',
    { requestedCondition: 'casting-remaining-seconds' }
  );
  assert.deepEqual(fromBoolToRemSec, {
    dependency: 'target-enemy',
    condition: 'casting-remaining-seconds',
    comparator: 'greater-than-equal',
    value: 1,
    logic: 'or'
  });

  const fallbackOnNonCastingTarget = mod.normalizeTriggerItem(
    {
      dependency: 'self',
      condition: 'casting-remaining-seconds',
      comparator: 'less-than-equal',
      value: 0.6,
      logic: 'or'
    },
    'ally-lowest-hp'
  );
  assert.deepEqual(fallbackOnNonCastingTarget, {
    dependency: 'ally-lowest-hp',
    condition: 'current-hp',
    comparator: 'less-than-equal',
    value: 0.6,
    logic: 'or'
  });
});

test('sanitizeTriggerList 剥离首条与非 or 的 logic 字段，仅保留 index > 0 的 or', () => {
  const sanitized = mod.sanitizeTriggerList([
    {
      dependency: 'self',
      condition: 'current-hp-percentage',
      comparator: 'less-than-equal',
      value: 50,
      logic: 'or'
    },
    {
      dependency: 'target-enemy',
      condition: 'casting-remaining-seconds',
      comparator: 'less-than-equal',
      value: 0.8,
      logic: 'or'
    },
    {
      dependency: 'self',
      condition: 'current-mana-percentage',
      comparator: 'greater-than-equal',
      value: 20,
      logic: 'and'
    }
  ]);

  assert.equal('logic' in sanitized[0], false, '首条严禁保留 logic');
  assert.equal(sanitized[1].logic, 'or', '第二条应保留 logic=or');
  assert.equal('logic' in sanitized[2], false, '显式 and 应剥离为缺省');
});

test('CombatTriggerEditor 仅在 idx > 0 渲染 且 (AND) / 或 (OR) 切换按钮', () => {
  const { React, renderToStaticMarkup, CombatTriggerEditor } = mod;

  const singleHtml = renderToStaticMarkup(
    React.createElement(CombatTriggerEditor, {
      label: '默认触发条件',
      triggers: [
        {
          dependency: 'self',
          condition: 'casting-remaining-seconds',
          comparator: 'less-than-equal',
          value: 0.5
        }
      ],
      onChange: () => {}
    })
  );
  assert.equal(singleHtml.includes('且 (AND)'), false, '仅首条时不应出现且/或切换');
  assert.equal(singleHtml.includes('或 (OR)'), false, '仅首条时不应出现且/或切换');
  assert.ok(singleHtml.includes('step="0.1"'), '剩余读条秒数输入框应支持 0.1s 步长');

  const multiHtml = renderToStaticMarkup(
    React.createElement(CombatTriggerEditor, {
      label: '默认触发条件',
      triggers: [
        {
          dependency: 'self',
          condition: 'current-hp-percentage',
          comparator: 'less-than-equal',
          value: 35
        },
        {
          dependency: 'target-enemy',
          condition: 'casting-remaining-seconds',
          comparator: 'less-than-equal',
          value: 0.8,
          logic: 'or'
        }
      ],
      onChange: () => {}
    })
  );
  assert.ok(multiHtml.includes('条件 #2 与上一条的逻辑关系'), '第二条应渲染逻辑关系切换组');
  assert.ok(multiHtml.includes('且 (AND)'), '第二条应渲染 且 (AND) 按钮');
  assert.ok(multiHtml.includes('或 (OR)'), '第二条应渲染 或 (OR) 按钮');
});
