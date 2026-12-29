import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const { LoginPage, beginNativeTapTapLogin } = await import('./LoginPage.tsx')

test('原生授权只能回调一次，卸载时不清除其他页面接管的回调', t => {
  const previous = globalThis.window
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
  const results = []
  const receive = result => results.push(result)
  const bridge = { hasNativeTapTapLogin: () => true }
  globalThis.window = {}
  assert.equal(beginNativeTapTapLogin(receive), null)
  window.DaoHuaNative = bridge
  assert.throws(() => beginNativeTapTapLogin(receive), /原生授权入口/)
  bridge.startNativeTapTapLogin = () => { throw new Error('无法打开') }
  assert.throws(() => beginNativeTapTapLogin(receive), /无法打开/)
  assert.equal(window.onTapTapNativeLogin, undefined)
  bridge.startNativeTapTapLogin = () => {}
  const releaseFirst = beginNativeTapTapLogin(receive)
  const stale = window.onTapTapNativeLogin
  const releaseSecond = beginNativeTapTapLogin(receive)
  const current = window.onTapTapNativeLogin
  releaseFirst()
  stale({ success: true, openId: 'stale' })
  assert.equal(window.onTapTapNativeLogin, current)
  current({ success: false, error: 'canceled' })
  current({ success: true, openId: 'duplicate' })
  assert.equal(window.onTapTapNativeLogin, undefined)
  releaseSecond()
  const releaseLast = beginNativeTapTapLogin(receive)
  const last = window.onTapTapNativeLogin
  releaseLast()
  last({ success: true, openId: 'late' })
  assert.deepEqual(results, [{ success: false, error: 'canceled' }])
})

test('登录与邀请注册使用独立的密码填充语义，注册道号长度与服务端一致', t => {
  const previous = globalThis.window
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
  globalThis.window = { location: { search: '' } }
  const login = renderToStaticMarkup(createElement(LoginPage))
  assert.match(login, /id="login-acc-input"[^>]*autocomplete="username"/i)
  assert.match(login, /id="login-pwd-input"[^>]*autocomplete="current-password"/i)

  globalThis.window.location.search = '?invite=TEST123'
  const registration = renderToStaticMarkup(createElement(LoginPage))
  assert.match(registration, /id="reg-char-input"[^>]*maxlength="64"/i)
  assert.equal(registration.match(/autocomplete="new-password"/gi)?.length, 2)
  assert.match(registration, /id="reg-invite-input"[^>]*value="TEST123"/)
})
