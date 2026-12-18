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

/** 境界赛只在比赛当天、天下大会只在本周开放。 */
export function canEnter(entry: ArenaEntry, nowMs: number) {
  const openHours = (entry.realm ? 0 : 6 * 24) + 18
  return entry.cutoffMs - openHours * 3600000 <= nowMs && nowMs < entry.cutoffMs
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
