import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

// key={playerId || account.id} 在角色就绪后与 key={playerId} 相同。
function keyCandidates(node) {
  if (ts.isParenthesizedExpression(node)) return keyCandidates(node.expression)
  if (ts.isBinaryExpression(node) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
    return [...keyCandidates(node.left), ...keyCandidates(node.right)]
  }
  // React 将数字键也转换成字符串；表达式与同名字符串字面量则不能混为一谈。
  return [ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ? `值:${node.text}` : `表达式:${node.getText()}`]
}

function findConflicts(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const conflicts = []
  function visit(node) {
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const seen = new Map()
      for (const child of node.children) {
        const tag = ts.isJsxElement(child) ? child.openingElement : child
        if (!ts.isJsxOpeningElement(tag) && !ts.isJsxSelfClosingElement(tag)) continue
        const key = tag.attributes.properties.find(attr => ts.isJsxAttribute(attr) && attr.name.getText() === 'key')?.initializer
        if (!key) continue
        const value = ts.isJsxExpression(key) ? key.expression : key
        if (!value) continue
        const location = `${tag.tagName.getText()} 第 ${sf.getLineAndCharacterOfPosition(key.getStart()).line + 1} 行`
        for (const candidate of new Set(keyCandidates(value))) {
          if (seen.has(candidate)) conflicts.push(`${file}：${seen.get(candidate)} 与 ${location} 可能共用 key（${candidate}），请区分业务前缀`)
          else seen.set(candidate, location)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return conflicts
}

test('兄弟组件键检查：识别角色就绪后重复的键，不跨父级比较', () => {
  const sample = '<><Guide key={id || account?.id || "anon"}/><Notice key={id}/><div><Panel key={id}/></div></>'
  assert.equal(findConflicts('sample.tsx', sample).length, 1)
})

test('前端 JSX 直接兄弟组件不得共用显式 key', () => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const files = ts.sys.readDirectory(root, ['.tsx'], ['private-impl', 'private-cdn'], ['**/*.tsx'])
  assert.ok(files.some(file => file.endsWith('/App.tsx')), '未扫描到主界面')
  const conflicts = files.flatMap(file => findConflicts(file, readFileSync(file, 'utf8')))
  assert.deepEqual(conflicts, [])
})
