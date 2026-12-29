import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const { LoginPage } = await import('./LoginPage.tsx')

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
