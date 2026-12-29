import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

const { useForumStore } = await import('./forumStore.ts')
const state = useForumStore.getState
const publish = (unreadQuestionCount, read) => state().applySummary({ unreadQuestionCount }, read)

test('论坛迟到列表不能覆盖实时推送，同值推送也使在途读取失效且不触发重复通知', t => {
  state().reset()
  let notifications = 0
  t.after(useForumStore.subscribe(() => { notifications++ }))
  const list = state().beginSummaryRead()
  publish(3)
  publish(0, list)
  const detail = state().beginSummaryRead()
  publish(3)
  publish(1, detail)
  assert.equal(state().unreadQuestionCount, 3)
  assert.equal(notifications, 1)
})

test('论坛只接受新生效的回复，已取消的请求不挡先到的有效结果，登出使旧登录回执失效', () => {
  state().reset()
  const first = state().beginSummaryRead()
  const next = state().beginSummaryRead()
  state().beginSummaryRead()
  publish(2, next)
  publish(9, first)
  assert.equal(state().unreadQuestionCount, 2)
  const lastSession = state().beginSummaryRead()
  state().reset()
  publish(7, lastSession)
  assert.equal(state().unreadQuestionCount, 0)
  publish(1, state().beginSummaryRead())
  assert.equal(state().unreadQuestionCount, 1)
  state().reset()
})
