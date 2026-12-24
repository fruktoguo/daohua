import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

function groupOf(key) {
  if (/^item:item\.(tome|fragment)\./.test(key)) return 'manual'
  return /^item:(item|equipment|ability)\./.exec(key)?.[1]
}

/** 先占回旧槽，再填空位。新增排序靠前的 ID 也不会推移后续页面。 */
export function planPages(items, previous) {
  const remaining = new Map(items.map(item => [item.key, item]))
  const pages = new Map()
  for (const key of Object.keys(previous).sort()) {
    if (!key.startsWith('atlas:')) continue
    const slots = previous[key].slots.map(id => remaining.delete(id) ? id : null)
    pages.set(key, slots)
  }
  for (const id of [...remaining.keys()].sort()) {
    const group = groupOf(id)
    if (!group) throw new Error(`未知图标组：${id}`)
    for (let i = 0; ; i++) {
      const key = `atlas:${group}.${i}`
      if (!pages.has(key)) pages.set(key, Array(16).fill(null))
      const slots = pages.get(key)
      const free = slots.indexOf(null)
      if (free < 0) continue
      slots[free] = id
      break
    }
  }
  return [...pages].filter(([, slots]) => slots.some(Boolean))
}

/** 锁中的物理页仅用于同步；运行时仍用原物品 ID，片段不参与 HTTP 请求。 */
export function manifestEntries(assets) {
  const entries = {}
  for (const key of Object.keys(assets).sort()) {
    const { url, slots } = assets[key]
    if (!url) continue
    if (!slots) entries[key] = url
    else slots.forEach((id, i) => {
      if (id) entries[id] = `${url}#dh-slot-${i}`
    })
  }
  return entries
}

export function packItemPages(assets, previous, localNames) {
  const sources = new Map()
  const output = []
  for (const item of assets) {
    if (item.tier > 1 && groupOf(item.key) && localNames.has(item.key.slice(5))) sources.set(item.key, item)
    else output.push(item)
  }
  const pending = []
  for (const [key, slots] of planPages([...sources.values()], previous)) {
    const inputs = slots.map(id => id && [id, sources.get(id).sha256])
    const sourceHash = digest(JSON.stringify(['4x4-128-q90-v1', inputs]))
    const page = { key, slots, sourceHash, category: 'atlas', ext: '.webp' }
    const prev = previous[key]
    if (prev?.url && prev.sourceHash === sourceHash) {
      page.sha256 = prev.sha256
      page.sizeBytes = prev.sizeBytes
    } else pending.push(page)
    output.push(page)
  }
  if (pending.length) {
    const paths = pending.map(page => page.slots.map(id => id && sources.get(id).abs))
    const script = fileURLToPath(new URL('./render-item-atlas.py', import.meta.url))
    const encoded = JSON.parse(execFileSync('python', ['-X', 'utf8', script], {
      input: JSON.stringify(paths), maxBuffer: 32 * 1024 * 1024,
    }))
    pending.forEach((page, i) => {
      page.bytes = Buffer.from(encoded[i], 'base64')
      page.sha256 = digest(page.bytes)
      page.sizeBytes = page.bytes.length
    })
  }
  return output
}
