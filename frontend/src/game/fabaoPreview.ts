import type { TFunction } from '../i18n'
import type { PillTone } from '../components/PillLabel'
import { expectedAttributes } from './resistancePreview'

/** 只在最终文案取近似值，不用显示精度计算临界层数。 */
function display(value: number) {
  return Number(value.toFixed(3))
}

/** 法宝悬浮详情的胶囊条目契约（与 ItemDisplay PillBonusLabel 同构）。 */
export interface FabaoPillSpec {
  readonly key: string
  readonly glyph: string
  readonly label: string
  readonly tone: PillTone
  readonly value: string
}

/**
 * 为八件法宝生成带图标与色阶的结构化胶囊词条，供 ItemDisplay 主悬浮卡渲染；
 * 与 describeFabao 共用同一套容量/耗灵/威能公式，杜绝双口径漂移。
 */
export function describeFabaoPills(t: TFunction, id: string, level: number, enhancement: number): FabaoPillSpec[] {
  const capacity = expectedAttributes.at(level).mp * 1.05 ** enhancement
  const charge = capacity * 0.05
  const paid = capacity * 0.06
  const power = 2 * paid / (paid + 10000)

  const pills: FabaoPillSpec[] = [
    { key: 'fabao-capacity', glyph: 'mp', label: t('insight.fabao.pill.capacity'), tone: 'qi', value: `${display(capacity)}` },
    { key: 'fabao-charge', glyph: 'mp-regen', label: t('insight.fabao.pill.charge'), tone: 'cyan', value: `${display(charge)}（5%）` },
  ]
  const upkeep: FabaoPillSpec = {
    key: 'fabao-upkeep', glyph: 'mp', label: t('insight.fabao.pill.upkeep'), tone: 'amber', value: `${display(paid)}（6%）`,
  }

  switch (id) {
    case 'item.fabao-bihuozhao':
      return [
        ...pills,
        upkeep,
        { key: 'fabao-fire-res', glyph: 'magic-res', label: t('insight.fabao.pill.fireRes'), tone: 'crimson', value: t('insight.fabao.pill.points', { value: Math.ceil(100 * power) }) },
        { key: 'fabao-fire-dew', glyph: 'hp-regen', label: t('insight.fabao.pill.fireDew'), tone: 'emerald', value: t('insight.fabao.pill.dewFactor', { factor: display(power) }) },
      ]
    case 'item.fabao-xuanbingzhu':
      return [
        ...pills,
        upkeep,
        { key: 'fabao-ice-dmg', glyph: 'spell-damage', label: t('insight.fabao.pill.iceDmg'), tone: 'cyan', value: t('insight.fabao.pill.points', { value: Math.ceil(30 * power) }) },
        { key: 'fabao-ice-slow', glyph: 'accuracy', label: t('insight.fabao.pill.iceSlow'), tone: 'sky', value: t('insight.fabao.pill.slowStacks', { slow: Math.ceil(power) }) },
      ]
    case 'item.fabao-fantianyin':
      return [
        ...pills,
        upkeep,
        { key: 'fabao-seal', glyph: 'armor', label: t('insight.fabao.pill.seal'), tone: 'gold', value: `${display(150 * paid / (paid + 5000))}%` },
      ]
    case 'item.fabao-shixuefan':
      return [
        ...pills,
        upkeep,
        { key: 'fabao-banner', glyph: 'hp-regen', label: t('insight.fabao.pill.banner'), tone: 'crimson', value: `${display(15 * paid / (paid + 5000))}%` },
      ]
    case 'item.fabao-dangmoling':
      return [
        ...pills,
        upkeep,
        { key: 'fabao-bell', glyph: 'skill-bonus', label: t('insight.fabao.pill.bell'), tone: 'purple', value: t('insight.fabao.pill.bellValue') },
      ]
    case 'item.fabao-zijinhulu':
      return [
        ...pills,
        { key: 'fabao-gourd', glyph: 'armor', label: t('insight.fabao.pill.gourd'), tone: 'gold', value: t('insight.fabao.pill.gourdValue', { shield: display(capacity) }) },
      ]
    case 'item.fabao-wanjianxia':
      return [
        ...pills,
        { key: 'fabao-swords', glyph: 'phys-damage', label: t('insight.fabao.pill.swords'), tone: 'crimson', value: t('insight.fabao.pill.swordsValue', { ratio: display(200 * capacity / (capacity + 165000)) }) },
      ]
    case 'item.fabao-sanshengjing':
      return [
        ...pills,
        { key: 'fabao-mirror-dur', glyph: 'cooldown-reduction', label: t('insight.fabao.pill.mirrorDur'), tone: 'purple', value: t('insight.fabao.pill.mirrorDurValue') },
        { key: 'fabao-mirror-dealt', glyph: 'skill-bonus', label: t('insight.fabao.pill.mirrorDealt'), tone: 'gold', value: `${display(100 * capacity / (capacity + 165000))}%` },
        { key: 'fabao-mirror-taken', glyph: 'armor', label: t('insight.fabao.pill.mirrorTaken'), tone: 'amber', value: `${display(100 * (1 + 495000 / capacity))}%` },
      ]
    default:
      return pills
  }
}

export function describeFabao(t: TFunction, id: string, level: number, enhancement: number): string[] {
  const capacity = expectedAttributes.at(level).mp * 1.05 ** enhancement
  const storage = t('insight.fabao.capacity', { capacity: display(capacity), charge: display(capacity * 0.05) })
  const paid = capacity * 0.06
  const sustained = t('insight.fabao.upkeep', { cost: display(paid) })
  const power = 2 * paid / (paid + 10000)
  switch (id) {
    case 'item.fabao-bihuozhao':
      return [storage, sustained, t('insight.fabao.fire', { stacks: Math.ceil(100 * power), factor: display(power) })]
    case 'item.fabao-xuanbingzhu':
      return [storage, sustained, t('insight.fabao.ice', { stacks: Math.ceil(30 * power), slow: Math.ceil(power) })]
    case 'item.fabao-fantianyin':
      return [storage, sustained, t('insight.fabao.seal', { ratio: display(150 * paid / (paid + 5000)) })]
    case 'item.fabao-shixuefan':
      return [storage, sustained, t('insight.fabao.banner', { ratio: display(15 * paid / (paid + 5000)) })]
    case 'item.fabao-dangmoling':
      return [storage, sustained, t('insight.fabao.bell')]
    case 'item.fabao-zijinhulu':
      return [storage, t('insight.fabao.gourd', { shield: display(capacity) })]
    case 'item.fabao-wanjianxia':
      return [storage, t('insight.fabao.swords', { ratio: display(200 * capacity / (capacity + 165000)) })]
    case 'item.fabao-sanshengjing':
      return [storage, t('insight.fabao.mirror', {
        dealt: display(100 * capacity / (capacity + 165000)), taken: display(100 * (1 + 495000 / capacity)),
      })]
    default:
      return [storage]
  }
}
