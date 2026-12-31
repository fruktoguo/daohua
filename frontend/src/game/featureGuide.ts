import type { CraftingMode, HelpJumpTarget, MapSubTab, RightColumnTab, SocialSubTab, TabId } from '../uiStore'
import type { InventoryItem } from './types'

/** 仅决定入口的默认可见性，不代替配方、战斗或其他领域准入。 */
export const unlock = {
  market: 2, social: 3, enhancement: 4, consumables: 5, residence: 6,
  loadout: 7, auction: 8, analysis: 9, duel: 10, dungeon: 12,
} as const

const tabs: Partial<Record<TabId, number>> = {
  market: unlock.market, shop: unlock.market, auction: unlock.auction, social: unlock.social,
  codex: unlock.social, leaderboard: unlock.analysis, numbers: unlock.analysis,
}
const crafts: Record<CraftingMode, number> = {
  alchemy: 1, forging: 1, enhancement: unlock.enhancement, talisman: unlock.consumables, formation: unlock.consumables,
}
const social: Record<SocialSubTab, number> = {
  party: unlock.social, guide: unlock.social, invite: unlock.social,
  dongfu: unlock.residence, zongmen: unlock.residence, arena: unlock.duel, doudizhu: unlock.duel,
}
const maps: Record<MapSubTab, number> = { map: 1, monsters: 1, people: unlock.social, buildings: unlock.residence }

export const tabVisible = (level: number, tab: TabId) => level >= (tabs[tab] ?? 1)
export const craftVisible = (level: number, mode: CraftingMode) => level >= crafts[mode]
export const socialVisible = (level: number, page: SocialSubTab) => level >= social[page]
export const mapVisible = (level: number, page: MapSubTab) => level >= maps[page]

export function helpTargetVisible(level: number, target: HelpJumpTarget) {
  if (target.tab === 'crafting') return craftVisible(level, target.craftingMode)
  if (target.tab === 'social') return socialVisible(level, target.socialSubTab ?? 'party')
  if (target.tab === 'map') return mapVisible(level, target.mapSubTab ?? 'map')
  return tabVisible(level, target.tab)
}

export function featureLevel(state: { stats: { realmLevel?: number }, showAllFeatures: boolean }) {
  return state.showAllFeatures ? Infinity : state.stats.realmLevel ?? 1
}

export function readShowAll(playerId: string) {
  try { return localStorage.getItem(`daohua.showAllFeatures.${playerId}`) === '1' }
  catch { return false }
}

export function writeShowAll(playerId: string, show: boolean) {
  try { localStorage.setItem(`daohua.showAllFeatures.${playerId}`, show ? '1' : '0') }
  catch { /* 禁用本地存储时仅本次会话有效。 */ }
}

export type GuideTarget = HelpJumpTarget | { tab: 'auction' | 'simulator' | 'dungeon' }
  | { tab: 'bag'; page: RightColumnTab } | { tab: 'peak' }

interface Goal {
  key: string
  target: GuideTarget
}

/** 目标只负责定位，绝不自动消耗资源、切装或开始行动。 */
const goals: Record<number, Goal> = {
  [unlock.market]: { key: 'market', target: { tab: 'market' } },
  [unlock.social]: { key: 'party', target: { tab: 'social', socialSubTab: 'party' } },
  [unlock.enhancement]: { key: 'enhance', target: { tab: 'crafting', craftingMode: 'enhancement' } },
  [unlock.consumables]: { key: 'talisman', target: { tab: 'crafting', craftingMode: 'talisman' } },
  [unlock.residence]: { key: 'residence', target: { tab: 'social', socialSubTab: 'zongmen' } },
  [unlock.loadout]: { key: 'loadout', target: { tab: 'bag', page: 'loadout' } },
  [unlock.auction]: { key: 'auction', target: { tab: 'auction' } },
  [unlock.analysis]: { key: 'analysis', target: { tab: 'simulator' } },
  [unlock.duel]: { key: 'arena', target: { tab: 'social', socialSubTab: 'arena' } },
  11: { key: 'route', target: { tab: 'peak' } },
  [unlock.dungeon]: { key: 'dungeon', target: { tab: 'dungeon' } },
  13: { key: 'gear', target: { tab: 'bag', page: 'equipment' } },
  14: { key: 'spells', target: { tab: 'bag', page: 'abilities' } },
  15: { key: 'roots', target: { tab: 'insight' } },
  16: { key: 'practice', target: { tab: 'simulator' } },
  17: { key: 'prepare', target: { tab: 'insight' } },
}

// 修真各层按同一大境界内的进度，依次引导探索、完善配装与破境准备。
const practice = [
  'roots', 'explore', 'gear', 'spells', 'resources', 'alchemy',
  'practice', 'upgrade', 'party', 'challenge', 'prepare',
] as const
const targets: Record<typeof practice[number], GuideTarget> = {
  roots: { tab: 'insight' }, explore: { tab: 'map', mapSubTab: 'monsters' },
  gear: { tab: 'bag', page: 'equipment' }, spells: { tab: 'bag', page: 'abilities' },
  resources: { tab: 'codex' }, alchemy: { tab: 'crafting', craftingMode: 'alchemy' },
  practice: { tab: 'simulator' }, upgrade: { tab: 'crafting', craftingMode: 'enhancement' },
  party: { tab: 'social', socialSubTab: 'party' }, challenge: { tab: 'exploration' },
  prepare: { tab: 'insight' },
}

export function levelGoal(level: number): Goal {
  if (goals[level]) return goals[level]
  const key = practice[(level - 19) % 12] ?? 'prepare'
  return { key, target: targets[key] }
}

export type Discovery = 'manual' | 'awakening' | 'equipment' | 'charm'
export function discoveryOf(item: Pick<InventoryItem, 'itemId' | 'amount' | 'subCategory'>): Discovery | undefined {
  if (item.amount <= 0) return
  if (item.itemId.startsWith('item.tome.')) return 'manual'
  if (item.itemId === 'item.awakening-stone' || item.itemId === 'item.awakening-stone-choice') return 'awakening'
  if (item.itemId.startsWith('equipment.')) return 'equipment'
  if (item.subCategory === 'talisman' || item.subCategory === 'formation') return 'charm'
}
