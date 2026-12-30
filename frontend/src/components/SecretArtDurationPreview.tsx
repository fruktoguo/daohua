import { useMemo } from 'react'
import { TECHNIQUE_SPEED_RATIO_PER_LEVEL } from '../game/combatConstants'
import { localeParens, resolveAssetName, resolveLocalizedEntityName } from '../game/entityNames'
import { formatNumber } from '../game/format'
import { findEquipmentInCatalog } from '../game/ids'
import type { CombatEquipmentDefinition, EquippedItem } from '../game/types'
import { useT, type TFunction } from '../i18n'
import { FloatingTooltip } from './FloatingPopover'

/** 单条秘法速度加成展示项，与通用行动预览的 `action-bonus-pill` 保持同口径。 */
export interface SecretArtSpeedBonusItem {
  sourceName: string
  tag: string
  description: string
}

export interface SecretArtSpeedBonusInput {
  /** 秘法技艺等级 */
  techniqueLevel: number
  /** 当前生效（或所选配装候选）已穿戴装备列表 */
  wornEquipment: readonly EquippedItem[] | undefined
  /** 装备静态目录 */
  equipmentCatalog: readonly CombatEquipmentDefinition[]
  /** 五行灵根（金灵根）提供的秘法速度比率 */
  linggenSpeedRatio: number
  /** 持续消耗品（丹药等）速度加成条目列表 */
  consumableSpeedItems: readonly { itemId: string; name: string; ratio: number }[]
  /** 特质速度加成条目列表 */
  traitSpeedEntries: readonly { traitId: string; name: string; ratio: number }[]
  /** 当前地点有效建筑（公共建筑 + 洞府/宗门建筑叠加）秘法速度比率 */
  buildingSpeedRatio: number
}

/**
 * 汇总秘法行动（装备强化 / 化灵 / 分解 / 转化）的全部有效速度加成来源：
 * 秘法等级、已装备工具、灵根、持续消耗品、技艺特质与当前地点有效建筑（含公共建筑、洞府与宗门）。
 */
export function buildSecretArtSpeedBonuses(
  input: SecretArtSpeedBonusInput,
  t: TFunction,
): SecretArtSpeedBonusItem[] {
  const bonuses: SecretArtSpeedBonusItem[] = []

  // 1. 秘法技艺等级（每级 +5%）
  if (input.techniqueLevel > 0) {
    const speedPercent = Math.round(input.techniqueLevel * TECHNIQUE_SPEED_RATIO_PER_LEVEL * 100)
    const techniqueName = t('insight.technique.enhancement')
    bonuses.push({
      sourceName: techniqueName,
      tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
      description: t('app.action.bonusTechniqueSpeedDesc', {
        name: techniqueName,
        level: input.techniqueLevel,
        percent: speedPercent,
      }),
    })
  }

  // 2. 已装备秘法技艺工具（随强化等级按 1.05^L 缩放）
  for (const equipped of input.wornEquipment ?? []) {
    const eqDef = findEquipmentInCatalog(input.equipmentCatalog, equipped.itemId)
    const bonus = eqDef?.techniqueBonus
    if (!bonus || bonus.technique !== 'enhancement' || !Number.isFinite(bonus.speedRatio) || bonus.speedRatio <= 0) {
      continue
    }
    const enhanceLevel = equipped.enhancementLevel ?? 0
    const effectiveRatio = bonus.speedRatio * Math.pow(1.05, enhanceLevel)
    const baseName = resolveAssetName(t, equipped.itemId, eqDef.name)
    const toolName = enhanceLevel > 0 ? `${baseName} +${enhanceLevel}` : baseName
    const speedPercent = +(effectiveRatio * 100).toFixed(1)
    bonuses.push({
      sourceName: toolName,
      tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
      description: t('app.action.bonusToolSpeedDesc', {
        name: toolName,
        percent: speedPercent,
      }),
    })
  }

  // 3. 五行灵根（金灵根）
  if (input.linggenSpeedRatio > 0) {
    const speedPercent = +(input.linggenSpeedRatio * 100).toFixed(1)
    bonuses.push({
      sourceName: t('insight.subTab.linggen'),
      tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
      description: t('app.action.bonusLinggenSpeedDesc', { percent: speedPercent }),
    })
  }

  // 4. 持续消耗品 / 丹药（已含奇物增幅）
  for (const item of input.consumableSpeedItems) {
    if (!Number.isFinite(item.ratio) || item.ratio <= 0) continue
    const speedPercent = +(item.ratio * 100).toFixed(2)
    const localizedItemName = resolveAssetName(t, item.itemId, item.name)
    bonuses.push({
      sourceName: localizedItemName,
      tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
      description: t('app.action.bonusToolSpeedDesc', {
        name: localizedItemName,
        percent: speedPercent,
      }),
    })
  }

  // 5. 秘法技艺特质
  for (const entry of input.traitSpeedEntries) {
    if (!Number.isFinite(entry.ratio) || entry.ratio <= 0) continue
    const speedPercent = +(entry.ratio * 100).toFixed(1)
    const localizedTraitName = resolveLocalizedEntityName(t, 'trait', entry.traitId, entry.name)
    bonuses.push({
      sourceName: localizedTraitName,
      tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
      description: t('app.action.bonusTraitSpeedDesc', {
        name: localizedTraitName,
        percent: speedPercent,
      }),
    })
  }

  // 6. 当前地点建筑（公共建筑与同锚点洞府/宗门建筑叠加后的有效值）
  if (input.buildingSpeedRatio > 0) {
    const speedPercent = +(input.buildingSpeedRatio * 100).toFixed(1)
    bonuses.push({
      sourceName: t('app.action.bonusBuildingSource'),
      tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
      description: t('app.action.bonusBuildingSpeedDesc', { percent: speedPercent }),
    })
  }

  return bonuses
}

interface SecretArtDurationPreviewProps extends SecretArtSpeedBonusInput {
  /** 未加速前的基准单次耗时（秒） */
  baseDuration: number
  /** 计入全部速度加成后的实际单次耗时（秒） */
  actualDuration: number
}

/**
 * 秘法工作台共用的「单次耗时」预览块：展示实际耗时、基准耗时对照以及全部生效速度加成徽标。
 */
export function SecretArtDurationPreview({
  baseDuration,
  actualDuration,
  techniqueLevel,
  wornEquipment,
  equipmentCatalog,
  linggenSpeedRatio,
  consumableSpeedItems,
  traitSpeedEntries,
  buildingSpeedRatio,
}: SecretArtDurationPreviewProps): React.JSX.Element {
  const t = useT()
  const speedBonuses = useMemo(
    () =>
      buildSecretArtSpeedBonuses(
        {
          techniqueLevel,
          wornEquipment,
          equipmentCatalog,
          linggenSpeedRatio,
          consumableSpeedItems,
          traitSpeedEntries,
          buildingSpeedRatio,
        },
        t,
      ),
    [
      techniqueLevel,
      wornEquipment,
      equipmentCatalog,
      linggenSpeedRatio,
      consumableSpeedItems,
      traitSpeedEntries,
      buildingSpeedRatio,
      t,
    ],
  )

  return (
    <dd className="enhancement-duration">
      <span className="action-detail-value">
        <strong>{t('app.enhancement.durationSeconds', { seconds: formatNumber(actualDuration, { maxDecimals: 1 }) })}</strong>
        {Math.abs(actualDuration - baseDuration) > 0.05 && (
          <span className="action-detail-base-duration">
            {localeParens(t('app.action.baseDuration', { seconds: formatNumber(baseDuration, { maxDecimals: 1 }) }))}
          </span>
        )}
      </span>
      {speedBonuses.map((bonus, idx) => (
        <FloatingTooltip
          key={`secret-art-speed-${idx}`}
          placement="top"
          title={bonus.description}
          tone="gold"
        >
          <span className="action-bonus-pill action-bonus-pill--world">
            <span className="action-bonus-pill-source">{bonus.sourceName}</span>
            <strong className="action-bonus-pill-tag">{bonus.tag}</strong>
          </span>
        </FloatingTooltip>
      ))}
    </dd>
  )
}
