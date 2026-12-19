import type { ArenaCup, ArenaMatch } from './types'

/** 对应 ArenaRules 的赛程键。空字符串是轮空，undefined 是尚无赛果，二者不能混用。 */
interface Slot { id?: string; source?: string; lower?: boolean }
export interface DrawNode {
  key: string; x: number; y: number; title: string; section: 'eliminate' | 'winners' | 'losers' | 'finals'
  slots: Slot[]; match?: ArenaMatch; bye: boolean
}
export const cardW = 184, cardH = 108, stepX = 230, stepY = 126

export function buildDraw(cup: ArenaCup) {
  const indexed = new Map(cup.matches.map(m => [m.key, m]))
  const swiss = !cup.realm && cup.players.length > 128
  const size = swiss ? 64 : 2 ** Math.ceil(Math.log2(cup.players.length))
  const nodes: DrawNode[] = []
  if (size < 2) return nodes
  let order = [0, 1]
  while (order.length < size) order = order.flatMap(i => [i, 2 * order.length - 1 - i])
  // 海选尚未决出 64 人时不可按当前积分预填正赛，正赛实际双方由场次覆盖。
  let seats: Slot[] = order.map(i => ({ id: swiss ? undefined : cup.players[i]?.id ?? '' }))
  const blank: Slot = { id: '' }
  const rows = size / 2
  const lowerY = rows * stepY + 56
  function round(code: string, col: number, slots: Slot[], section: DrawNode['section'], title: string) {
    const winners: Slot[] = [], losers: Slot[] = []
    const count = slots.length / 2
    for (let i = 0; i < count; i++) {
      const key = `${code}-${i}`, match = indexed.get(key)
      const a = { ...slots[2 * i] }, b = { ...slots[2 * i + 1] }
      if (match) { a.id = match.a; b.id = match.b }
      const bye = a.id === '' || b.id === ''
      if (a.id === '' && b.id === '') { winners.push(blank); losers.push(blank); continue }
      const y = section === 'losers' ? lowerY + (i + .5) * 2 * stepY / count
        : section === 'finals' && size > 2 ? lowerY - 28 : (i + .5) * rows * stepY / count
      nodes.push({ key, x: 12 + col * stepX, y: y - cardH / 2 + 12, title, section, slots: [a, b], match, bye })
      const winner = match?.winner || undefined
      winners.push({ id: bye ? (a.id === '' ? b.id : a.id) : winner, source: key })
      losers.push(bye ? blank : { id: winner ? (winner === a.id ? b.id : a.id) : undefined, source: key, lower: true })
    }
    return { winners, losers }
  }
  let col = 0
  while (seats.length > (cup.realm ? 1 : 8)) {
    const n = seats.length
    seats = round(`s${n}`, col++, seats, 'eliminate', `${n} → ${n / 2}`).winners
  }
  if (cup.realm) return nodes
  if (size === 2) { round('f', 0, seats, 'finals', '2 → 1'); return nodes }
  let lower = [blank, blank]
  if (seats.length === 8) {
    const first = round('w1', col++, seats, 'winners', '8 → 4')
    seats = first.winners
    lower = round('l1', col, first.losers, 'losers', '4 → 2').winners
  }
  const semi = round('w2', col++, seats, 'winners', '4 → 2')
  // 半决赛负者交叉落入另一半区，四席双败没有败者首轮。
  const cross = round('l2', col, [lower[0], semi.losers[1], lower[1], semi.losers[0]], 'losers', '4 → 2')
  const upper = round('w3', col++, semi.winners, 'winners', '2 → 1')
  const lowerSemi = round('l3', col++, cross.winners, 'losers', '2 → 1')
  const lowerFinal = round('l4', col++, [lowerSemi.winners[0], upper.losers[0]], 'losers', '2 → 1')
  const finalists = [upper.winners[0], lowerFinal.winners[0]]
  const final = round('f', col++, finalists, 'finals', '2 → 1')
  const result = indexed.get('f-0')
  if (!result?.winner || result.winner === result.b) {
    round('r', col, finalists.map(s => ({ source: final.winners[0].source, id: result?.winner ? s.id : undefined })), 'finals', '↻')
  }
  return nodes
}

/** 仅统计已公布瑞士轮；奇数轮完整公布配对时，唯一缺席者轮空记一分。附加赛不计入积分。 */
export function swissTable(cup: ArenaCup) {
  const table = new Map(cup.players.map(player => [player.id, { player, points: 0, byes: 0, rivals: [] as string[], beaten: [] as string[] }]))
  const rounds = new Map<string, Set<string>>()
  for (const match of cup.matches) {
    if (!/^q\d+-\d+$/.test(match.key)) continue
    const key = match.key.split('-')[0]
    const paired = rounds.get(key) ?? new Set<string>()
    paired.add(match.a).add(match.b)
    rounds.set(key, paired)
    if (!match.winner) continue
    const win = table.get(match.winner)!, lost = match.winner === match.a ? match.b : match.a
    win.points++
    win.beaten.push(lost)
    win.rivals.push(lost)
    table.get(lost)!.rivals.push(match.winner)
  }
  for (const paired of rounds.values()) if (paired.size === table.size - 1) {
    for (const [id, row] of table) if (!paired.has(id)) { row.points++; row.byes++ }
  }
  const sum = (ids: string[]) => ids.reduce((n, id) => n + table.get(id)!.points, 0)
  return [...table.values()].map(r => ({ ...r, avg: sum(r.rivals) / Math.max(1, r.rivals.length), strength: sum(r.beaten) }))
    .sort((a, b) => b.points - a.points || b.avg - a.avg || b.strength - a.strength)
}
