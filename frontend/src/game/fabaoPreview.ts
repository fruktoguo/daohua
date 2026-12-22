import type { TFunction } from '../i18n'
import { expectedAttributes } from './resistancePreview'

/** 只在最终文案取近似值，不用显示精度计算临界层数。 */
function display(value: number) {
  return Number(value.toFixed(3))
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
