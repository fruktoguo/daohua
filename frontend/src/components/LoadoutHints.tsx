import { getT } from '../i18n'
import { resolveAssetName } from '../game/entityNames'
import { formatRemainingSeconds } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { resolvePresetCandidateEquipment } from '../game/loadoutPresets'
import type { ItemDefinition, LoadoutPreset } from '../game/types'
import { showFloatingHint } from './FloatingHint'
import { ItemIcon } from './ItemIcon'

export function hintPreset(preset: LoadoutPreset, anchor: HTMLElement) {
  const state = useGameStore.getState()
  const t = getT()
  const candidate = resolvePresetCandidateEquipment({
    preset, currentEquipment: state.combat?.equipment, equipmentCatalog: state.equipment,
    inventory: state.inventory, queueEntries: state.queue.entries, realmLevel: state.stats.realmLevel,
    techniqueExperiences: state.combat?.techniqueExperiences,
  })
  const count = preset.config.equipment.filter(wanted => !candidate.some(item =>
    item.itemId === wanted.itemId && item.enhancementLevel === wanted.enhancementLevel)).length
  if (count && showFloatingHint('missingGear', t('hints.missing', { count }), anchor)) return
  if (state.queue.autoUseSlots.combat.some(s => s.itemId) && !preset.config.autoUseSlots.some(s => s.actionType === 'combat' && s.itemId)) {
    showFloatingHint('emptyCombatBar', t('hints.empty'), anchor)
  }
}

export function hintDuration(item: ItemDefinition, seconds: number, anchor: HTMLElement) {
  if (seconds <= 0) return
  const t = getT()
  const name = resolveAssetName(t, item.itemId, item.name)
  const time = formatRemainingSeconds(Math.ceil(seconds))
  showFloatingHint('durationLoss', <><ItemIcon itemId={item.itemId} /> {t('hints.duration', { name, time })}</>, anchor)
}

export function hintDuplicate(item: ItemDefinition, anchor: HTMLElement, sandbox = false) {
  if (item.cooldownSeconds <= 0) return
  const t = getT()
  const name = resolveAssetName(t, item.itemId, item.name)
  const shared = sandbox || (!item.uniqueEffectType && (item.stackableSlotCount ?? 0) > 1)
  showFloatingHint('sharedCooldown', <><ItemIcon itemId={item.itemId} /> {shared ? t('hints.shared', { name }) : t('hints.move', { name })}</>, anchor, 'info')
}
