import type { ArenaCup, ArenaEntry, ArenaMatch, ArenaReplay } from './types'

export const liveStream = {
  cursor: (data: ArenaReplay) => data.games.reduce((sum, game) => sum + game.events.length, 0),
  merge: (current: ArenaReplay, update: ArenaReplay) => ({
    ...update,
    games: update.games.map((game, index) => ({ ...game, events: [...(current.games[index]?.events ?? []), ...game.events] })),
  }),
}

const beijingClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const startTime = (ms: number) => beijingClock.format(ms)

export type EntryAction = { kind: 'entry'; auto: boolean; presetId: string } | { kind: 'backup'; presetId: string }

export function entryRequest({ realm, date }: ArenaEntry, { kind, ...settings }: EntryAction) {
  return { path: '/api/v1/arena/' + kind, body: JSON.stringify({ realm, date, ...settings }) }
}

export type ProfileSource = { realm: boolean; presetId?: string } | { cup: string; match: string }

/** 不传预设时读取本届备份，空串则预览当前配装。 */
export function profileQuery(source: ProfileSource) {
  if ('cup' in source) return new URLSearchParams({ cup: source.cup, match: source.match }).toString()
  const query = new URLSearchParams({ realm: String(source.realm) })
  if (source.presetId !== undefined) query.set('presetId', source.presetId)
  return query.toString()
}

/** 轮空和未开赛都不能进入观战，也不能通过上下场按钮跳入。 */
export function watchable(match: ArenaMatch) {
  return Boolean(match.a && match.b && (match.live || match.winner))
}

export function schedule(cups: ArenaCup[], playerId?: string) {
  return cups.flatMap(cup => cup.matches
    .filter(match => playerId === undefined || match.a === playerId || match.b === playerId)
    .map(match => ({ cup, match })))
    .sort((a, b) => a.match.startMs - b.match.startMs)
}

export function standings(cup: ArenaCup) {
  return cup.players.filter(player => cup.places[player.id] > 0)
    .sort((a, b) => cup.places[a.id] - cup.places[b.id])
}

/** 优先本人直播或下一场；没有本人待赛时推荐直播，最后才展示回放。 */
export function spotlight(cups: ArenaCup[], playerId: string) {
  let best: { cup: ArenaCup; match: ArenaMatch } | undefined
  let priority = Infinity
  for (const cup of cups) for (const match of cup.matches) {
    if (!match.a || !match.b) continue
    const other = Number(match.a !== playerId && match.b !== playerId)
    const rank = match.winner ? 4 + other : 2 * other + Number(!match.live)
    if (rank > priority) continue
    if (rank === priority && best && (match.winner ? match.startMs <= best.match.startMs : match.startMs >= best.match.startMs)) continue
    best = { cup, match }
    priority = rank
  }
  return best
}
