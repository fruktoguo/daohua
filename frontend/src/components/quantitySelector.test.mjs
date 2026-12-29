import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

test('数量框即时预览和提交使用相同的完整数值及上下限，交易模式保留原输入', async t => {
  const React = createRequire(import.meta.url)('react')
  t.mock.method(React, 'useSyncExternalStore', (_, read) => read())
  t.mock.method(React, 'useDebugValue', () => {})
  t.mock.method(React, 'useCallback', fn => fn)
  t.mock.method(React, 'useEffect', () => {})
  let draft
  const focused = { current: false }
  t.mock.method(React, 'useRef', () => focused)
  t.mock.method(React, 'useState', initial => [draft ?? initial, value => { draft = value }])
  const { QuantitySelector } = await import('./QuantitySelector.tsx')
  const enter = (text, options = {}) => {
    draft = undefined
    let value = 42
    const control = () => {
      const props = { ariaLabel: '数量', max: 999, value, onChange: n => { value = n }, ...options }
      const children = QuantitySelector(props).props.children
      return React.Children.toArray(children).find(c => c.type === 'input').props
    }
    const field = { value: text, valueAsNumber: text === '' ? NaN : Number(text) }
    const event = { currentTarget: field, target: field }
    control().onFocus()
    control().onChange(event)
    const preview = value
    assert.equal(draft, text)
    control().onBlur(event)
    assert.equal(focused.current, false)
    return [preview, value, draft]
  }
  assert.deepEqual(enter('1e2'), [100, 100, '100'])
  assert.deepEqual(enter('1.7e2'), [170, 170, '170'])
  assert.deepEqual(enter('6.9'), [6, 6, '6'])
  assert.deepEqual(enter('9999'), [999, 999, '999'])
  assert.deepEqual(enter('0'), [1, 1, '1'])
  assert.deepEqual(enter('-7', { min: 0 }), [0, 0, '0'])
  assert.deepEqual(enter(''), [42, 42, '42'])
  assert.deepEqual(enter('1e2', { commitOnInput: false }), [42, 100, '100'])
  assert.deepEqual(enter('9999', { preserveInput: true }), [9999, 9999, '9999'])
  assert.deepEqual(enter('6.9', { preserveInput: true }), [0, 0, '6.9'])
  assert.deepEqual(enter('', { preserveInput: true }), [0, 0, ''])
})
