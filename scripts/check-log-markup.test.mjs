import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { KINDS, scanCSharpInterpolatedLogMarkup } from './check-log-markup.mjs'

test('检出 $"、$@"、@$"（含跨行）与 $""" 插值字符串中的未转义单层引用标记', () => {
  const bad = `
class Sample
{
    string A(int x) => $"获得 {{item:item.herb|灵草}} x{x}";
    string B(int x) => $@"第一行
第二行触发 {{trait:trait.xuyi|蓄意}} {x}";
    string C(int x) => @$"跨行逆序前缀
命中 {{ability:ability.slash|重劈}} {x}";
    string D(int x) => $"""
        原始插值串 {{buff:buff.ranhun|燃烧}} {x}
        """;
    string E(int x) => $"挑战秘境 {{dungeon:dungeon.cangwu|苍梧秘境}} {x}";
}
`
  const failures = scanCSharpInterpolatedLogMarkup(bad, 'src/Sample.cs')
  assert.equal(failures.length, 5)
  assert.match(failures[0], /src\/Sample\.cs:4 .*\{\{item:/)
  assert.match(failures[1], /src\/Sample\.cs:6 .*\{\{trait:/)
  assert.match(failures[2], /src\/Sample\.cs:8 .*\{\{ability:/)
  assert.match(failures[3], /src\/Sample\.cs:10 .*\{\{buff:/)
  assert.match(failures[4], /src\/Sample\.cs:12 .*\{\{dungeon:/)
})

test('放行四花括号转义、普通字符串、同行闭合后普通字符串、注释及 $$$""" 原始插值串', () => {
  const good = `
// 注释里的 $"{{item:item.bad|不报错}}"
/* 块注释 $@"{{trait:trait.bad|不报错}}" */
class Clean
{
    string Escaped(int n) => $"正确转义 {{{{item:item.herb|灵草|{n}}}}}";
    string PlainAfterInterp(int n) => string.Concat($"{n}", " 普通串 {{item:item.herb|灵草}}");
    string VerbatimPlain() => @"逐字普通串 {{enemy:monster.boar|野猪}}";
    string HoleWithPlain(bool ok) => $"{(ok ? "普通分支 {{location:node.village|村落}}" : "无")}";
    string TripleDollarRaw(int n) => $$$"""
        三美元原始插值 {{{n}}} 内双花括号是合法字面量 {{building:building.hall|大殿}}
        """;
}
`
  assert.deepEqual(scanCSharpInterpolatedLogMarkup(good, 'src/Clean.cs'), [])
})

test('检出插值表达式洞内部嵌套插值字符串中的未转义标记', () => {
  const nested = 'class N { string F(bool ok, int v) => $"{(ok ? $"嵌套 {{mechanic:dodge|闪避}} {v}" : "ok")}"; }\n'
  const failures = scanCSharpInterpolatedLogMarkup(nested, 'src/Nested.cs')
  assert.equal(failures.length, 1)
  assert.match(failures[0], /src\/Nested\.cs:1 .*\{\{mechanic:/)
})

test('KINDS 白名单与 frontend/src/logging/gameLogService.ts REFERENCE_PATTERN 引用种类双向一致', () => {
  const thisDir = path.dirname(fileURLToPath(import.meta.url))
  const gameLogSource = readFileSync(
    path.resolve(thisDir, '..', 'frontend', 'src', 'logging', 'gameLogService.ts'),
    'utf8',
  )
  const match = gameLogSource.match(/const REFERENCE_PATTERN\s*=\s*\/\\\{\\\{\(([^)]+)\):/)
  assert.ok(match, '未能从 gameLogService.ts 提取 REFERENCE_PATTERN 引用种类列表')
  const frontendKinds = [...new Set(match[1].split('|'))].sort()
  const scriptKinds = [...new Set(KINDS.split('|'))].sort()
  assert.deepEqual(scriptKinds, frontendKinds)
})
