import { getT } from '../i18n'
import { resolveLocalizedEntityName } from '../game/entityNames'
import { earlyNoCooldownAbility } from '../game/ids'
import { skillRisks, type SkillContext } from '../game/operationHints'
import type { CombatAbilityDefinition } from '../game/types'
import { dismissFloatingHint, showFloatingHint } from './FloatingHint'
import { ItemIcon } from './ItemIcon'

/** 只报告此次编辑新增的风险，不因打开面板或刷新快照打扰玩家。 */
export function hintSkillChange(before: SkillContext, after: SkillContext, abilities: readonly CombatAbilityDefinition[], anchor: HTMLElement | null, index?: number) {
  const t = getT()
  const scope = index === undefined ? anchor : anchor?.parentElement
  if (scope) dismissFloatingHint(scope)
  const old = skillRisks(before, abilities)
  const next = skillRisks(after, abilities)
  if (next.lastHp && !old.lastHp && showFloatingHint('lastHp', t('hints.lastHp'), anchor, 'danger')) return
  if (next.noAttack && !old.noAttack && showFloatingHint('noAttack', t('hints.noAttack'), anchor, 'danger')) return
  if (index === undefined) {
    const count = before.slots.filter(id => id?.startsWith('item.')).length
    if (count && before.traits?.includes('trait.fufatianming') && !after.traits?.includes('trait.fufatianming')
      && showFloatingHint('talisman', t('hints.talisman', { count }), anchor)) return
    if (next.pipeline && !old.pipeline) showFloatingHint('pipeline', t('hints.pipeline'), anchor)
    return
  }
  if (next.conversion && !old.conversion && showFloatingHint('conversion', t('hints.conversion'), anchor, 'info')) return
  const selected = next.spells[index]
  if (!selected || !index) return
  const label = (a: CombatAbilityDefinition) => resolveLocalizedEntityName(t, 'ability', a.abilityId, a.name)
  const early = earlyNoCooldownAbility(abilities, index, before.slots[index], selected.abilityId)
  const first = next.spells.findIndex(a => a && !a.cooldownMilliseconds)
  if (first < 0) return
  const firstSkill = next.spells[first]!
  const name = label(firstSkill)
  const icon = <ItemIcon itemId={firstSkill.abilityId} />
  // 用相对槽距定位，兼容内功单独成行的功法面板。
  const cells = Array.from(anchor?.parentElement?.querySelectorAll<HTMLElement>(':scope > .conditioned-tile, :scope > .loadout-preset-slot-cell') ?? [])
  const source = anchor && cells[cells.indexOf(anchor) + first - index]
  const point = first === index ? anchor : source ?? anchor
  if (next.basic && (first === index || !old.basic)) {
    showFloatingHint('earlyNoCooldown', <>{icon} {t('hints.basic', { name })}</>, point)
  } else if (first < index) {
    showFloatingHint('earlyNoCooldown', <>{icon} <ItemIcon itemId={selected.abilityId} /> {t('hints.behind', { first: name, next: label(selected) })}</>, point)
  } else if (early) {
    showFloatingHint('earlyNoCooldown', <>{icon} {t('app.abilitiesPanel.noCooldownHint', { name })}</>, anchor)
  }
}
