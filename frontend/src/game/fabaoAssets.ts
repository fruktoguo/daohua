import type { FabaoConfig } from './fabaoTypes'
import type { InventoryItem } from './types'

/** 法宝仍属于物品目录，只在强化、交易和占用时与装备共用变体规则。 */
export function isFabao(id: string): boolean {
  return id.startsWith('item.fabao-')
}

export function fabaoKey(slot?: Pick<FabaoConfig, 'fabaoItemId' | 'fabaoEnhancementLevel'>): string {
  return slot?.fabaoItemId ? `${slot.fabaoItemId}#${slot.fabaoEnhancementLevel}` : ''
}

/** 行动开场：空槽明确卸下；预设精确等级缺件或已锁定时保留当前法宝。 */
export function resolvePresetFabaoKey(current: string, preset: FabaoConfig | undefined, inventory: readonly InventoryItem[],
  locked: ReadonlyMap<string, number>, realm: number): string {
  if (!preset) return current
  const key = fabaoKey(preset)
  if (!key) return ''
  const variant = preset.fabaoEnhancementLevel ? `+${preset.fabaoEnhancementLevel}` : ''
  const held = inventory.find(i => i.itemId === preset.fabaoItemId && (i.variant ?? '') === variant)?.amount ?? 0
  return realm >= 43 && held > (locked.get(key) ?? 0) ? key : current
}
