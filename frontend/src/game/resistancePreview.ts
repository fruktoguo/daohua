import config from '../../../config/game-data/expected-attributes.json' with { type: 'json' }
import { calculateRealmInfo } from './combatConstants'
import { BaseAttributeCatalog } from './simulator/engine/catalog'
import type { TFunction } from '../i18n'

// 与数值页共用同一份逐级面板。双抗的分母都取期望护甲，不取裸护甲或期望法抗。
export const baseAttributes = BaseAttributeCatalog.parse(config.baseAttributeAnchors)
export const expectedAttributes = BaseAttributeCatalog.parseBaselineModel(baseAttributes, config.baselineModel)

/** 只预览第一层减免。适应装甲已将法抗并入护甲，术法转为物理后也走最终护甲。 */
export function resistanceTooltip(
  t: TFunction, level: number, kind: 'armor' | 'magicRes', resistance: number, converted = false,
): string {
  const k = expectedAttributes.at(level).armor
  const pct = Number((100 * resistance / (resistance + k)).toFixed(2))
  const realm = calculateRealmInfo(0, level).minorName
  return t(converted ? 'insight.combat.convertedMagicResPreview' : `insight.combat.${kind}Preview`, { realm, pct })
}
