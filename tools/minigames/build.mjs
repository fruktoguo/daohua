import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const frontend = new URL('../../frontend/', import.meta.url)
const requireFrontend = createRequire(new URL('package.json', frontend))
const { build, transformSync } = requireFrontend('esbuild')
const { createElement } = requireFrontend('react')
const { renderToStaticMarkup } = requireFrontend('react-dom/server')
const titles = { ludo: '飞行棋', spider: '蜘蛛纸牌', gomoku: '五子棋', mahjong: '麻将', monopoly: '大富翁' }
const args = process.argv.slice(2)
const check = args.includes('--check')
const targets = args.filter(arg => arg !== '--check')
for (const id of targets) if (!Object.hasOwn(titles, id)) throw new Error(`未知玩法：${id}`)

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const art = path => `data:image/webp;base64,${readFileSync(new URL(path, frontend)).toString('base64')}`
const iconPath = new URL('src/components/Icon.tsx', frontend)
const icons = [
  'insight', 'market', 'exploration', 'crafting', 'map', 'combat', 'social', 'more',
  'inventory', 'log', 'settings', 'dice', 'checkin', 'codex', 'leaderboard', 'help',
  'changelog', 'chat', 'formation', 'mail', 'alert', 'bolt',
]
// 只在构建阶段渲染正式图标；预览产物没有 React 或运行时资源路径。
const iconModule = { exports: {} }
const { code: iconCode } = transformSync(readFileSync(iconPath, 'utf8'), { loader: 'tsx', jsx: 'automatic', format: 'cjs' })
Function('require', 'module', 'exports', iconCode)(requireFrontend, iconModule, iconModule.exports)

const itemIds = [
  'currency.spirit-stone', 'item.crimson-copper', 'item.dark-iron', 'item.beast-bone',
  'item.beast-fang', 'item.banling-flower', 'item.herb-essence', 'item.beast-hide',
  'equipment.kuteng-staff', 'equipment.liuyun-skirt', 'equipment.chijin-helmet',
  'ability.tuna-gong', 'ability.heavy-slash', 'ability.qingxin-jue',
]
const assets = {
  icons: Object.fromEntries(icons.map(name => [name, renderToStaticMarkup(createElement(iconModule.exports.Icon, { name }))])),
  players: [
    ['你', 'player'], ['青玄', 'avatar-wood-female'], ['云岚', 'avatar-fire-male'], ['玄烨', 'avatar-star-female'],
  ].map(([name, id]) => ({ name, src: art(`public/avatars/${id}.webp`) })),
  items: Object.fromEntries(itemIds.map(id => [id, art(`src/assets/items/${id}.webp`)])),
}

const template = read('shell.html')
const shellCss = read('shell.css')
const output = new URL('play/', import.meta.url)
const ids = targets.length ? [...new Set(targets)] : Object.keys(titles)
for (const id of ids) {
  const result = await build({
    stdin: {
      contents: `import { mountShell } from './shell.mjs'; import { game, mountGame } from './games/${id}/game.mjs'; mountShell(game, mountGame, __MG_ASSETS__);`,
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    define: { __MG_ASSETS__: JSON.stringify(assets) },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    charset: 'utf8',
    target: 'es2022',
    minify: true,
    legalComments: 'inline',
    write: false,
  })
  const css = shellCss + '\n' + read(`games/${id}/game.css`)
  const code = result.outputFiles[0].text.trimEnd()
  if (/<\/(?:script|style)/i.test(code + css)) throw new Error(`内联内容包含结束标签：${id}`)
  const html = template.replace(/%TITLE%|%CSS%|%SCRIPT%/g, mark => ({ '%TITLE%': titles[id], '%CSS%': css, '%SCRIPT%': code })[mark])
  const file = new URL(`${id}.html`, output)
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8').replaceAll('\r\n', '\n') !== html.replaceAll('\r\n', '\n')) {
      throw new Error(`试玩页未同步：${id}；请执行 node tools/minigames/build.mjs`)
    }
  } else {
    mkdirSync(output, { recursive: true })
    writeFileSync(file, html)
  }
  console.log(`${id}.html · ${Buffer.byteLength(html)} B${check ? ' · 已核对' : ''}`)
}
