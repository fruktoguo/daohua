import { getAvatarCandidateUrls } from '../game/avatarStore'
import { resolveItemIconFallbackUrl } from '../game/itemIcons'

interface Row { id?: string; prefix?: string; name: string; value: string; detail?: string }
export interface ProfileSection { title: string; columns: number; rows: Row[] }
interface Metric { label: string; value: string }
interface PrintCard {
  actor: string; name: string; title: string; subtitle: string; warning: string; empty: string
  roots: Metric[]; stats: Metric[]; sections: ProfileSection[]
}

const gold = '#f6d591', jade = '#81e1cb', ink = '#0b171e', paper = '#f3f1dc'
const width = 1000, margin = 28, gap = 8

/** 固定印刷版宽度，先排版再按实高绘制，不读取屏幕尺寸或滚动区可见范围。 */
export async function exportProfile(card: PrintCard) {
  // 只取同源图，避免 CDN 跨域使画布禁止导出。
  const avatarUrl = getAvatarCandidateUrls(card.actor).at(-1)!
  const urls = new Set([avatarUrl])
  for (const row of card.sections.flatMap(section => section.rows)) {
    const url = resolveItemIconFallbackUrl(row.id)
    if (url) urls.add(url)
  }
  const images = new Map<string, HTMLImageElement>()
  await Promise.all([...urls].map(async url => {
    const image = new Image()
    image.src = url
    await image.decode()
    images.set(url, image)
  }))
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  const font = (size: number) => `${size >= 18 ? 'bold' : 'normal'} ${size}px "Microsoft YaHei", sans-serif`
  const wrap = (text: string, max: number, size: number) => {
    const lines: string[] = []
    ctx.font = font(size)
    for (const part of text.split('\n')) {
      let line = ''
      for (const char of part) {
        if (ctx.measureText(line + char).width > max) { lines.push(line); line = '' }
        line += char
      }
      lines.push(line)
    }
    return lines
  }
  const draw = (text: string, x: number, y: number, size: number, color: string, max: number) => {
    ctx.font = font(size)
    ctx.fillStyle = color
    ctx.fillText(text, x, y, max)
  }
  const cells = (metrics: Metric[]): ProfileSection => ({ title: '', columns: metrics === card.roots ? 6 : 4,
    rows: metrics.map(({ label, value }) => ({ name: label, value })) })
  const warning = card.warning ? wrap(card.warning, width - margin * 2, 17) : []
  const blocks = [cells(card.roots), cells(card.stats), ...card.sections]
  function layout(paint: boolean) {
    let y = 155 + warning.length * 26
    for (const { title, columns, rows } of blocks) {
      if (title) {
        if (paint) draw(`◇  ${title}`, margin, y + 12, 21, gold, 900)
        y += 49
      }
      if (title && !rows.length) {
        if (paint) draw(card.empty, margin, y, 16, jade, 900)
        y += 28
      }
      const w = (width - 2 * margin + gap) / columns - gap
      for (let i = 0; i < rows.length; i += columns) {
        const group = rows.slice(i, i + columns).map(row => ({ ...row,
          lines: row.detail ? wrap(row.detail, w - 32, 16) : [] }))
        const height = (title ? 59 : 40) + Math.max(...group.map(row => row.lines.length)) * 25
        if (paint) group.forEach((row, j) => {
          let x = margin + j * (w + gap)
          const right = x + w - 13
          ctx.fillStyle = title ? '#152932' : '#11232b'
          ctx.fillRect(x, y, w, height)
          ctx.fillStyle = columns === 6 ? jade : '#416470'
          ctx.fillRect(x, y, 2, height)
          row.lines.forEach((line, n) => draw(line, x + 16, y + 49 + n * 25, 16, '#bad0d4', w - 32))
          x += 12
          const top = y + (title ? 16 : 9)
          if (row.prefix) { draw(row.prefix, x, top + 3, 15, jade, 64); x += 70 }
          const image = images.get(resolveItemIconFallbackUrl(row.id) ?? '')
          if (image) { ctx.drawImage(image, x, top - 8, 40, 40); x += 48 }
          const valueWidth = title ? 80 : columns === 6 ? 76 : 102
          draw(row.name, x, top, title ? 19 : 16, paper, right - valueWidth - x - 5)
          ctx.textAlign = 'right'
          draw(row.value, right, top, 18, title ? gold : jade, valueWidth)
          ctx.textAlign = 'left'
        })
        y += height + gap
      }
    }
    return y + margin
  }
  const height = Math.ceil(layout(false))
  // 限制移动浏览器单张画布像素量，超长条件自动降采样而非截断。
  const scale = Math.min(2, Math.sqrt(16_000_000 / (width * height)), 16000 / height)
  canvas.width = Math.ceil(width * scale)
  canvas.height = Math.ceil(height * scale)
  ctx.scale(scale, scale)
  ctx.textBaseline = 'top'
  ctx.fillStyle = ink
  ctx.fillRect(0, 0, width, height)
  const gradient = ctx.createLinearGradient(0, 0, width, 0)
  gradient.addColorStop(0, '#184573'); gradient.addColorStop(.48, '#123433'); gradient.addColorStop(1, '#643238')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, 130)
  ctx.strokeStyle = gold
  ctx.strokeRect(10, 10, width - 20, height - 20)
  ctx.drawImage(images.get(avatarUrl)!, margin, 17, 98, 98)
  draw(card.name, 145, 29, 32, paper, 530)
  draw(card.title, 691, 39, 20, gold, 275)
  draw(card.subtitle, 145, 82, 19, jade, 810)
  warning.forEach((line, i) => draw(line, margin, 140 + i * 26, 17, gold, width - 2 * margin))
  layout(true)
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(), 'image/png'))
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `${card.name}-${card.title}.png`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 60000)
}
