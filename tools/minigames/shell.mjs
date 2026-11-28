import { createMotion } from './motion.mjs'

const channels = [
  ['all', '综合'], ['world', '世界'], ['nearby', '附近'], ['system', '系统'],
  ['combat', '战斗'], ['friend', '好友'], ['sect', '宗门'], ['party', '队伍'],
]
const nav = [
  ['insight', '内视'], ['market', '坊市', true], ['exploration', '历练'], ['crafting', '技艺', true],
  ['map', '地图'], ['combat', '详情'], ['social', '同道', true], ['more', '其他', true],
]
const subNav = [['social', '队伍'], ['dice', '对弈'], ['formation', '宗门'], ['codex', '攻略'], ['chat', '邀请']]
const moreNav = [
  ['social', '同道'], ['checkin', '签到'], ['codex', '图鉴'], ['leaderboard', '榜单'], ['changelog', '更新日志'],
  ['help', '帮助'], ['log', '日志', 'chat'], ['log', '记录'], ['settings', '设置'],
]
const mobileNav = [
  ['insight', '内视'], ['market', '坊市'], ['exploration', '历练'], ['combat', '详情'],
  ['crafting', '技艺'], ['inventory', '背包', 'bag'], ['more', '更多', 'table'],
]
const samples = {
  inventory: [
    ['重要', [['currency.spirit-stone', '灵石', '4260', 'currency']]],
    ['材料', [
      ['item.banling-flower', '半灵花', '18', 'herb'], ['item.herb-essence', '草木精华', '6', 'herb'],
      ['item.crimson-copper', '赤铜', '12', 'ore'], ['item.dark-iron', '玄铁', '8', 'ore'],
      ['item.beast-bone', '兽骨', '24', 'loot'], ['item.beast-fang', '兽牙', '5', 'loot'], ['item.beast-hide', '兽皮', '9', 'loot'],
    ]],
  ],
  equipment: [
    ['装备', [
      ['equipment.kuteng-staff', '枯藤杖', '', 'weapon'], ['equipment.liuyun-skirt', '流云裙', '', 'armor'],
      ['equipment.chijin-helmet', '赤金盔', '', 'armor'],
    ]],
  ],
  abilities: [
    ['功法', [
      ['ability.tuna-gong', '吐纳功', '', 'kungfu'], ['ability.heavy-slash', '重斩', '', 'kungfu'],
      ['ability.qingxin-jue', '清心诀', '', 'kungfu'],
    ]],
  ],
}
const tones = { move: [380, 220], deal: [600, 260], score: [540, 360], end: [480, 180] }
const lineIcon = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true"><path d="${paths}"/></svg>`
const maximizeIcon = lineIcon('M3 8V3h5M21 8V3h-5M3 16v5h5m13-5v5h-5')
const minimizeIcon = lineIcon('M8 3v5H3M16 3v5h5M8 21v-5H3m13 5v-5h5')
const phoneIcon = lineIcon('M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 15h2')
const restartIcon = lineIcon('M4 11a8 8 0 1 1 2 6M4 5v6h6')
const mutedIcon = lineIcon('M11 4 6 9H3v6h3l5 5V4Zm5 6 5 5m0-5-5 5')
const speakerIcon = lineIcon('M11 4 6 9H3v6h3l5 5V4Zm4 5a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12')
const expandIcon = lineIcon('M9 4H4v5m0-5 6 6m5 10h5v-5m0 5-6-6')
const taiji = `<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="14.5" fill="none" stroke="currentColor"/><path d="M16 3a13 13 0 0 1 0 26 6.5 6.5 0 0 1 0-13 6.5 6.5 0 0 0 0-13Z" fill="#18150c"/><path d="M16 29a13 13 0 0 1 0-26 6.5 6.5 0 0 1 0 13 6.5 6.5 0 0 0 0 13Z" fill="#ead6a0"/><circle cx="16" cy="9.5" r="2" fill="#18150c"/><circle cx="16" cy="22.5" r="2" fill="#ead6a0"/></svg>`

export function mountShell(game, mountGame, art) {
  const byId = id => document.getElementById(id)
  const app = byId('app'), arena = byId('arena'), field = byId('gamefield'), status = byId('status')
  const result = byId('result'), top = byId('app-top'), left = byId('app-left')
  const navMobile = byId('mobile-nav'), bag = byId('bag'), chat = byId('chat')
  const narrow = matchMedia('(max-width: 960px)'), portrait = matchMedia('(orientation: portrait)')
  const glyph = name => `<span class="mg-glyph" aria-hidden="true">${art.icons[name]}</span>`
  const body = document.documentElement
  let forcePortrait = false
  let fallback = false
  let switchingFullscreen = false
  let fullscreenMode = 'embedded'
  let mode = game.defaultMode
  let clean
  let motion
  let audio
  let soundOn = false
  let dark = false
  let chatTab = 'all'
  let bagTab = 'inventory'
  const messages = [
    { group: 'system', name: '同道', text: '开局' },
  ]

  top.innerHTML = `
    <div class="mg-player-block"><div><strong>孤鹤</strong><span class="mg-realm">凡俗</span><span class="mg-form">凡胎</span><i class="mg-presence"></i></div>
      <span class="mg-realm-progress">0/500 (0%)</span></div>
    <div class="mg-queue"><span class="mg-queue-idle">队列空闲</span><span class="mg-queue-state">队列 0</span></div>
    <div class="mg-top-actions"><span class="mg-top-stamina" aria-label="体力 240 / 1680">${glyph('bolt')}240/1680</span>
      <span class="mg-top-icon" aria-hidden="true">${glyph('alert')}</span>
      <span class="mg-top-icon" aria-hidden="true">${glyph('social')}</span>
      <span class="mg-top-icon" aria-hidden="true">${glyph('changelog')}</span>
      <span class="mg-top-icon" aria-hidden="true">${glyph('mail')}</span>
      <button type="button" id="theme" class="mg-theme" data-e2e="theme" aria-label="转为深色" title="转为深色">${taiji}</button></div>`

  left.innerHTML = `<nav class="mg-left-list">${nav.map(([id, label, fold]) =>
    id === 'social'
      ? `<details open><summary class="mg-nav-item is-active">${glyph(id)}<span>${label}</span><i>›</i></summary>
          <div class="mg-left-sub">${subNav.map(([key, value]) => `<span${key === 'dice' ? ' class="is-active" aria-current="page"' : ''}>${value}</span>`).join('')}</div>
        </details>`
      : `<div class="mg-nav-item">${glyph(id)}<span>${label}</span>${fold ? '<i>›</i>' : ''}</div>`).join('')}</nav>
    <div class="mg-left-foot"><div class="mg-nav-item">${glyph('log')}记录</div><div class="mg-nav-item">${glyph('settings')}设置</div></div>`

  const mobileItem = ([icon, label, view], current = false) => {
    const content = `${glyph(icon)}<span>${label}</span>`
    return view
      ? `<button type="button" data-view-to="${view}" ${current ? 'class="is-active" aria-current="page"' : ''}>${content}</button>`
      : `<span>${content}</span>`
  }
  navMobile.innerHTML = `
    <div class="mg-mobile-sub mg-mobile-social">${subNav.map(([id, label]) => mobileItem([id, label, id === 'dice' ? 'table' : null], id === 'dice')).join('')}</div>
    <div class="mg-mobile-sub">${moreNav.map(([id, label, view]) => mobileItem([id, label, id === 'social' ? 'table' : view], id === 'social')).join('')}</div>
    <div class="mg-mobile-main">${mobileNav.map(entry => mobileItem(entry, entry[0] === 'more')).join('')}</div>`

  bag.innerHTML = `
    <div class="mg-bag-tabs" aria-label="背包分页">
      ${[['inventory', '储物袋'], ['equipment', '装备'], ['abilities', '功法']].map(([id, label]) =>
        `<button type="button" data-bag="${id}" aria-pressed="${bagTab === id}">${label}</button>`).join('')}
    </div><div class="mg-bag-content" id="bag-content"></div>`
  chat.innerHTML = `
    <header class="mg-chat-head">
      <div class="mg-chat-tabs" aria-label="聊天频道">${channels.map(([id, label]) =>
        `<button type="button" data-chat="${id}" aria-pressed="${id === chatTab}">${label}</button>`).join('')}</div>
      <button id="chat-expand" type="button" class="mg-icon" data-e2e="chat-expand" aria-label="展开日志" aria-expanded="false" title="展开日志">${expandIcon}</button>
    </header>
    <div class="mg-feed" id="feed" role="log"></div>
    <form class="mg-chat-form" id="chat-form" hidden><input id="chat-input" aria-label="传音" placeholder="传音" maxlength="140" autocomplete="off">
      <button type="submit">发送</button></form>`

  const modeSelect = document.createElement('select')
  modeSelect.id = 'mode'
  modeSelect.dataset.e2e = 'mode'
  modeSelect.setAttribute('aria-label', game.modeLabel)
  modeSelect.title = game.modeLabel
  for (const option of game.options) modeSelect.add(new Option(option.label, option.value))
  modeSelect.value = mode
  const iconButton = (key, label, icon) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'mg-icon mg-action'
    button.dataset.e2e = key
    labelButton(button, label)
    button.innerHTML = icon
    return button
  }
  function labelButton(button, label) {
    button.title = label
    button.setAttribute('aria-label', label)
  }
  const sound = iconButton('sound', '音效开', mutedIcon)
  sound.setAttribute('aria-pressed', 'false')
  const reset = iconButton('reset', '重开', restartIcon)
  const phone = iconButton('portrait', '竖屏', phoneIcon)
  const full = iconButton('fullscreen', '最大化', maximizeIcon)
  byId('game-tools').append(modeSelect, sound, reset, phone, full)

  function drawBag() {
    for (const button of bag.querySelectorAll('[data-bag]')) button.setAttribute('aria-pressed', String(button.dataset.bag === bagTab))
    byId('bag-content').innerHTML = samples[bagTab].map(([label, items]) => `<section class="mg-bag-group">
      <header>${label}<span>${items.length}</span></header><div class="mg-item-grid">${items.map(([id, name, amount, kind]) =>
        `<div class="mg-item" data-item-id="${id}" data-kind="${kind}" title="${name}${amount ? ` ×${amount}` : ''}"><img alt="${name}" src="${art.items[id]}">
          ${amount ? `<span>×${amount}</span>` : ''}</div>`).join('')}</div></section>`).join('')
  }
  bag.addEventListener('click', event => {
    const tab = event.target.closest('[data-bag]')
    if (!tab) return
    bagTab = tab.dataset.bag
    drawBag()
  })

  function drawChat() {
    for (const button of chat.querySelectorAll('[data-chat]')) button.setAttribute('aria-pressed', String(button.dataset.chat === chatTab))
    byId('chat-form').hidden = !['world', 'nearby', 'friend', 'sect', 'party'].includes(chatTab)
    const feed = byId('feed')
    const rows = messages.filter(message => chatTab === 'all' || message.group === chatTab)
    const nodes = rows.map(({ name, text }) => {
      const node = document.createElement('p')
      const sender = document.createElement('b')
      sender.textContent = name
      node.append(sender, ` · ${text}`)
      return node
    })
    if (!nodes.length) {
      const empty = document.createElement('span')
      empty.className = 'mg-feed-empty'
      empty.textContent = '暂无消息'
      nodes.push(empty)
    }
    feed.replaceChildren(...nodes)
    feed.scrollTop = feed.scrollHeight
  }
  chat.addEventListener('click', event => {
    const tab = event.target.closest('[data-chat]')
    if (!tab) return
    chatTab = tab.dataset.chat
    drawChat()
  })
  byId('chat-form').addEventListener('submit', event => {
    event.preventDefault()
    const input = byId('chat-input')
    const text = input.value.trim()
    if (!text) return
    messages.push({ group: chatTab, name: '孤鹤', text })
    if (messages.length > 100) messages.shift()
    input.value = ''
    drawChat()
  })
  byId('chat-expand').addEventListener('click', event => {
    const expanded = chat.classList.toggle('is-expanded')
    labelButton(event.currentTarget, expanded ? '收起日志' : '展开日志')
    event.currentTarget.setAttribute('aria-expanded', String(expanded))
    event.currentTarget.innerHTML = expanded ? minimizeIcon : expandIcon
  })
  byId('theme').addEventListener('click', event => {
    dark = !dark
    body.dataset.theme = dark ? 'dark' : 'light'
    labelButton(event.currentTarget, dark ? '转为浅色' : '转为深色')
  })

  function setView(view) {
    if (view !== app.dataset.view) motion?.cancel()
    app.dataset.view = view
    for (const button of navMobile.querySelectorAll('[data-view-to]')) {
      const current = button.dataset.viewTo === view
      button.classList.toggle('is-active', current)
      if (current) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    }
  }
  navMobile.addEventListener('click', event => {
    const target = event.target.closest('[data-view-to]')
    if (target && !fallback) setView(target.dataset.viewTo)
  })
  function setLayout() {
    motion?.cancel()
    const mobile = forcePortrait || narrow.matches
    const vertical = forcePortrait || (narrow.matches && portrait.matches)
    app.classList.toggle('mg-preview', forcePortrait && (!narrow.matches || !portrait.matches))
    app.classList.toggle('mg-narrow', mobile)
    app.classList.toggle('mg-portrait', vertical)
    phone.hidden = !forcePortrait && narrow.matches && portrait.matches
    labelButton(phone, forcePortrait ? '退出竖屏' : '竖屏')
    phone.setAttribute('aria-pressed', String(forcePortrait))
    if (!mobile) setView('table')
  }
  phone.addEventListener('click', () => {
    forcePortrait = !forcePortrait
    setLayout()
  })
  narrow.addEventListener('change', setLayout)
  portrait.addEventListener('change', setLayout)

  function syncFullscreen() {
    const next = fallback ? 'page' : document.fullscreenElement === arena ? 'native' : 'embedded'
    if (next !== fullscreenMode) motion?.cancel()
    fullscreenMode = next
    const active = next !== 'embedded'
    arena.classList.toggle('is-max', fallback)
    labelButton(full, active ? '还原' : '最大化')
    full.setAttribute('aria-pressed', String(active))
    full.innerHTML = active ? minimizeIcon : maximizeIcon
    for (const region of [top, left, navMobile, bag, chat]) region.inert = active
  }
  full.addEventListener('click', async () => {
    if (switchingFullscreen) return
    if (fallback) {
      fallback = false
    } else if (document.fullscreenElement === arena) {
      switchingFullscreen = true
      try { await document.exitFullscreen() }
      catch { setStatus('无法还原') }
      finally { switchingFullscreen = false }
    } else if (arena.requestFullscreen) {
      switchingFullscreen = true
      try { await arena.requestFullscreen() }
      catch { fallback = true }
      finally { switchingFullscreen = false }
    } else {
      fallback = true
    }
    syncFullscreen()
  })
  document.addEventListener('fullscreenchange', syncFullscreen)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && fallback) {
      fallback = false
      syncFullscreen()
      full.focus()
    }
  })

  function play(cue) {
    if (!soundOn || audio?.state !== 'running') return
    const [from, to] = tones[cue]
    const start = audio.currentTime
    const oscillator = audio.createOscillator()
    const gain = audio.createGain()
    oscillator.type = cue === 'end' ? 'triangle' : 'sine'
    oscillator.frequency.setValueAtTime(from, start)
    oscillator.frequency.exponentialRampToValueAtTime(to, start + .08)
    gain.gain.setValueAtTime(.035, start)
    gain.gain.exponentialRampToValueAtTime(.001, start + .11)
    oscillator.connect(gain)
    gain.connect(audio.destination)
    oscillator.start(start)
    oscillator.stop(start + .12)
  }
  sound.hidden = typeof AudioContext !== 'function'
  sound.addEventListener('click', async () => {
    soundOn = !soundOn
    if (soundOn) {
      try {
        audio ??= new AudioContext()
        await audio.resume()
        play('move')
      } catch {
        soundOn = false
      }
    }
    sound.setAttribute('aria-pressed', String(soundOn))
    labelButton(sound, soundOn ? '音效关' : '音效开')
    sound.innerHTML = soundOn ? speakerIcon : mutedIcon
  })

  function setStatus(text) {
    if (status.textContent !== text) status.textContent = text
  }
  function showResult({ title, rows = [] }, round) {
    byId('result-title').textContent = title
    byId('result-data').replaceChildren(...rows.map(([label, value]) => {
      const row = document.createElement('div')
      const key = document.createElement('dt'), number = document.createElement('dd')
      key.textContent = label
      number.textContent = value
      row.append(key, number)
      return row
    }))
    field.inert = true
    result.hidden = false
    void round.run(fx => Promise.all([
      fx.animate(result, [{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' }),
      fx.animate(result.firstElementChild, [
        { transform: 'translateY(14px) scale(.94)', opacity: 0 },
        { transform: 'translateY(-2px) scale(1.015)', opacity: 1, offset: .72 },
        { transform: 'translateY(0) scale(1)', opacity: 1 },
      ], { duration: 300, easing: 'cubic-bezier(.22,.66,.28,1)' }),
    ]))
    if (app.dataset.view === 'table') byId('rematch').focus({ preventScroll: true })
  }
  function start() {
    motion?.dispose()
    clean?.()
    field.inert = false
    field.replaceChildren()
    result.hidden = true
    setStatus('')
    const round = createMotion(field)
    motion = round
    clean = mountGame({
      field, players: art.players, motion: round,
      setStatus: text => { if (!round.disposed) setStatus(text) },
      result: outcome => { if (!round.disposed) showResult(outcome, round) },
      play: cue => { if (!round.disposed) play(cue) },
    }, mode)
  }
  reset.addEventListener('click', start)
  byId('rematch').addEventListener('click', () => {
    start()
    modeSelect.focus({ preventScroll: true })
  })
  modeSelect.addEventListener('change', () => {
    mode = modeSelect.value
    start()
  })
  drawBag()
  drawChat()
  setLayout()
  syncFullscreen()
  start()
}
