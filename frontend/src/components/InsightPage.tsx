import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import { RealmBadge } from './RealmBadge'
import { PillStatLabel, PillBonusLabel, type PillTone } from './PillLabel'
import { formatChineseSplitNumber, formatNumber } from '../game/format'
import { FloatingTooltip } from './FloatingPopover'
import { UnitNumber } from './UnitNumber'
import {
  DEFAULT_ROOT_ATTRIBUTE_POINTS,
  HALF_STEP_JINDAN_REALM_LEVEL,
  MAX_REALM_LEVEL,
  REALM_LEVEL_UPGRADE_EXP_TO_NEXT,
  TECHNIQUE_IDS,
  TECHNIQUE_SPEED_RATIO_PER_LEVEL,
  TECHNIQUE_DAMAGE_BONUS_POINTS_PER_LEVEL,
  getRootCumulativeExpForLevel,
  calculateRealmInfo,
  calculateRealmProgress,
  calculateBaseAttributes,
  hitpointRegenLadderMultiplier,
  calculateTechniqueProgress,
  calculateTraitCapacity,
  findMutuallyExclusiveTrait,
  serverExpToNextCap,
  type TraitMeta,
} from '../game/combatConstants'
import {
  displayTraitDefinition,
  matchesTraitTags,
  normalizeTraitTagFilter,
  traitMainTagLabel,
  traitSecondaryTagLabel,
} from '../game/traitCatalog'
import { useTraitCatalogValue } from '../game/useTraitCatalog'
import { isExternalLocaleActive, resolveLocalizedEntityName } from '../game/entityNames'
import {
  GENJI_REALM_LEVEL,
  GENJI_REQUIRED_ATTR_LEVEL,
  calculateGenjiCap,
  isGenjiUnlocked,
  resolveGenjiBonusPoints,
  resolveGenjiCondenseCost,
  resolveRequiredZhujiPills,
  shouldShowCondenseGenjiForBreakthrough,
} from '../game/genjiCalculations'
import { useGameStore } from '../game/gameStore'
import { gameClient } from '../network/gameClient'
import { useT } from '../i18n'
import { CombatAttributePanel } from './CombatAttributePanel'
import { playerDisplayBuffs } from '../game/buffChannels'
import { BreakthroughConfirmModal } from './BreakthroughConfirmModal'
import { HeavenGateModal } from './HeavenGateModal'
import { LINGGEN_AXIS_CAP, LINGGEN_ELEMENT_KEYS } from '../game/linggenBoard'
import {
  LINGGEN_ELEMENT_TONES,
  formatLinggenBoostReduce,
  getLinggenDerivedBonuses,
  shouldShowOpenHeavenGate,
} from '../game/linggenCalculations'
import {
  JINDAN_MAX_GRADE,
  JINDAN_REALM_LEVEL,
  formatJindanTitle,
  getJindanPathName,
  getTribulationCloudName,
  resolveJindanDisplayTitle,
  resolveJindanExtraTraitCapacity,
  shouldShowCondenseJindanForBreakthrough,
} from '../game/jindanCalculations'
import {
  JindanChoosePathModal,
  JindanCondenseConfirmModal,
  JindanPanel,
  JindanTribulationConfirmModal,
} from './JindanPanel'
import { StatGlyph } from './StatGlyph'
import { TraitBarItem } from './TraitBarItem'
import { ItemIcon } from './ItemDisplay'

/** 内视五大核心模块 Tab 标识 */
type InsightTab = 'roots' | 'foundation' | 'combat' | 'technique' | 'biography' | 'traits'

/** 根基模块二级子 Tab 标识 (六维、基础、灵根、金丹) */
type RootsSubTab = 'sixDimensions' | 'baseAttributes' | 'linggen' | 'jindan'

const EMPTY_BUFFS: NonNullable<ReturnType<typeof useGameStore.getState>['buffs']> = []
const EMPTY_ABILITY_SLOTS: NonNullable<NonNullable<ReturnType<typeof useGameStore.getState>['combat']>['abilitySlots']> = []
const EMPTY_EXPERIENCES: Readonly<Record<string, number>> = {}

/**
 * 角色内视修行总览主页面 (InsightPage)
 *
 * 体系与交互结构：
 * 1. 头部修仙境界展示：当前大境界/境界阶段/小境界 (RealmBadge)、所在地灵气倍率、修为突破进度条与一键突破按钮；
 * 2. 根基 Tab (roots)：
 *    - 六维根基 (sixDimensions)：体魄、经脉、根骨、力道、神识、身法等级与属性固定值加成；
 *    - 基础属性 (baseAttributes)：展示当前境界的基础属性底座数值 (Base Pool)；
 * 3. 底蕴 Tab (foundation)：道行底蕴与战斗历练值纯净展示；
 * 4. 斗法 Tab (combat)：展示攻防、博弈对抗 (命中/闪避/暴击/化解)、时序与五行增免伤等全量乘区，以及运转中的丹药与神通 Buff；
 * 5. 生平 Tab (biography)：记录斩妖总数、玩家争锋破敌战绩及闭关苦修累计时长。
 */
export const InsightPage = memo(function InsightPage(): React.JSX.Element {
  const t = useT()
  const [activeTab, setActiveTab] = useState<InsightTab>('roots')
  const traitCatalog = useTraitCatalogValue(activeTab === 'traits', true)
  const [traitMainTagFilter, setTraitMainTagFilter] = useState('all')
  const [traitSecondaryTagFilter, setTraitSecondaryTagFilter] = useState('all')
  const [rootsSubTab, setRootsSubTab] = useState<RootsSubTab>('sixDimensions')
  const [isBreakthroughModalOpen, setIsBreakthroughModalOpen] = useState(false)
  const [isJindanChooseModalOpen, setIsJindanChooseModalOpen] = useState(false)
  const [isJindanTribulationModalOpen, setIsJindanTribulationModalOpen] = useState(false)
  const [isJindanCondenseModalOpen, setIsJindanCondenseModalOpen] = useState(false)
  const [isHeavenGateModalOpen, setIsHeavenGateModalOpen] = useState(false)
  const [isGenjiHighlighted, setIsGenjiHighlighted] = useState(false)
  const [useZhujiPill, setUseZhujiPill] = useState(false)
  const genjiHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (genjiHighlightTimerRef.current) clearTimeout(genjiHighlightTimerRef.current)
    }
  }, [])

  const name = useGameStore(state => state.name)
  const rawRealmLevel = useGameStore(state => state.stats.realmLevel)
  const rawExperience = useGameStore(state => state.stats.experience)
  const expToNextLinggen = useGameStore(state => state.stats.expToNextLinggen)
  const heavenGateEntered = useGameStore(state => state.stats.heavenGateEntered === true)
  const linggenMultiplier = useGameStore(state => state.stats.linggenMultiplier)
  const rawGenjiPoints = useGameStore(state => state.stats.genjiPoints)
  const rawGenjiCap = useGameStore(state => state.stats.genjiCap)
  const rawGenjiUnlocked = useGameStore(state => state.stats.genjiUnlocked)
  const rawGenjiNextCost = useGameStore(state => state.stats.genjiNextCost)
  const jindanActivePathId = useGameStore(state => state.stats.jindanActivePathId ?? null)
  const jindanPathGrades = useGameStore(state => state.stats.jindanPathGrades ?? null)
  const jindanSelectedPathId = useGameStore(state => state.stats.jindanSelectedPathId ?? null)
  const jindanPendingWaves = useGameStore(state => state.stats.jindanPendingWaves ?? null)
  const jindanActiveGrade = useGameStore(state => state.stats.jindanActiveGrade ?? 0)
  const jindanTitle = useGameStore(state => state.stats.jindanTitle ?? '')
  const jindanExtraTraitCapacityRaw = useGameStore(state => state.stats.jindanExtraTraitCapacity)
  const inTribulation = useGameStore(state =>
    state.queue.entries.some(entry => entry.executionKind === 'tribulation'),
  )
  const needHeavenGateFields = isHeavenGateModalOpen || (activeTab === 'roots' && rootsSubTab === 'linggen')
  const heavenGateRolled = useGameStore(state => isHeavenGateModalOpen ? state.stats.heavenGateRolled : undefined)
  const heavenGateConfirmed = useGameStore(state => needHeavenGateFields ? state.stats.heavenGateConfirmed : undefined)
  const heavenGateRerollCount = useGameStore(state => needHeavenGateFields ? (state.stats.heavenGateRerollCount ?? 0) : 0)
  const foundation = useGameStore(state =>
    (activeTab === 'foundation' || isHeavenGateModalOpen) ? state.stats.foundation : undefined,
  )
  const combatExperience = useGameStore(state => activeTab === 'foundation' ? state.stats.combatExperience : undefined)
  const bioCombatEnemiesDefeated = useGameStore(state =>
    activeTab === 'biography' && state.stats.combatEnemiesDefeated !== undefined
      ? Math.floor(state.stats.combatEnemiesDefeated)
      : undefined,
  )
  const bioDuelWins = useGameStore(state =>
    activeTab === 'biography' && state.stats.duelWins !== undefined
      ? Math.floor(state.stats.duelWins)
      : undefined,
  )
  const bioCombatLosses = useGameStore(state =>
    activeTab === 'biography' && state.stats.combatLosses !== undefined
      ? Math.floor(state.stats.combatLosses)
      : undefined,
  )
  const bioCultivationSeconds = useGameStore(state =>
    activeTab === 'biography' && state.stats.cultivationSeconds !== undefined
      ? Math.floor(state.stats.cultivationSeconds)
      : undefined,
  )
  const bioNormalKills = useGameStore(state =>
    activeTab === 'biography' && state.stats.normalKills !== undefined
      ? Math.floor(state.stats.normalKills)
      : undefined,
  )
  const bioEliteKills = useGameStore(state =>
    activeTab === 'biography' && state.stats.eliteKills !== undefined
      ? Math.floor(state.stats.eliteKills)
      : undefined,
  )
  const bioBossKills = useGameStore(state =>
    activeTab === 'biography' && state.stats.bossKills !== undefined
      ? Math.floor(state.stats.bossKills)
      : undefined,
  )
  const bioAgeYears = useGameStore(state =>
    activeTab === 'biography' && state.stats.ageSeconds !== undefined
      ? Math.floor(state.stats.ageSeconds / 31536000)
      : undefined,
  )
  const bioLifespanYears = useGameStore(state =>
    activeTab === 'biography' && state.stats.lifespanYears !== undefined
      ? Math.floor(state.stats.lifespanYears)
      : undefined,
  )
  const traitIds = useGameStore(state => activeTab === 'traits' ? state.stats.traitIds : undefined)
  const unlockedTraitsRaw = useGameStore(state => activeTab === 'traits' ? state.stats.unlockedTraits : undefined)
  const isPendingBreakthrough = useGameStore(state => state.isPendingBreakthrough)
  const staminaRawLevel = useGameStore(state => state.combat?.staminaLevel)
  const meridiansRawLevel = useGameStore(state => state.combat?.meridiansLevel)
  const boneRawLevel = useGameStore(state => state.combat?.boneLevel)
  const attackRawLevel = useGameStore(state => state.combat?.attackLevel)
  const consciousnessRawLevel = useGameStore(state => state.combat?.consciousnessLevel)
  const agilityRawLevel = useGameStore(state => state.combat?.agilityLevel)
  const needSixDimExp = activeTab === 'roots' && rootsSubTab === 'sixDimensions'
  const staminaRawExp = useGameStore(state => needSixDimExp ? (state.combat?.staminaExp ?? 0) : 0)
  const meridiansRawExp = useGameStore(state => needSixDimExp ? (state.combat?.meridiansExp ?? 0) : 0)
  const boneRawExp = useGameStore(state => needSixDimExp ? (state.combat?.boneExp ?? 0) : 0)
  const attackRawExp = useGameStore(state => needSixDimExp ? (state.combat?.attackExp ?? 0) : 0)
  const consciousnessRawExp = useGameStore(state => needSixDimExp ? (state.combat?.consciousnessExp ?? 0) : 0)
  const agilityRawExp = useGameStore(state => needSixDimExp ? (state.combat?.agilityExp ?? 0) : 0)
  const techniqueExperiences = useGameStore(state => activeTab === 'technique' ? state.combat?.techniqueExperiences : undefined)
  const combatAbilitySlots = useGameStore(state => activeTab === 'combat' ? state.combat?.abilitySlots : undefined)
  const combatEquipment = useGameStore(state => activeTab === 'combat' ? state.combat?.equipment : undefined)
  const combatAbilityExperiences = useGameStore(state => activeTab === 'combat' ? state.combat?.abilityExperiences : undefined)
  const attributes = useGameStore(state => activeTab === 'combat' ? state.combatAttributes : null)
  const persistentBuffs = useGameStore(state => activeTab === 'combat' ? state.buffs : EMPTY_BUFFS)
  const expedition = useGameStore(state => activeTab === 'combat' ? state.queue.entries[0]?.expedition : undefined)
  const queueTime = useGameStore(state => expedition?.playerBuffs?.length ? state.queueServerTimeUnixMilliseconds : 0)
  const freeze = expedition?.phase !== 'combat' && expedition?.phase !== 'duel'
  const buffs = useMemo(() => playerDisplayBuffs(persistentBuffs, expedition?.playerBuffs,
    expedition?.battleElapsedSeconds ?? 0, queueTime, freeze),
  [persistentBuffs, expedition?.playerBuffs, expedition?.battleElapsedSeconds, queueTime, freeze])
  // 逆命丹持有量：逆天改命时可选消耗，把底蕴成本从 25% 降到 5%。
  const reverseFatePillCount = useGameStore(state =>
    isHeavenGateModalOpen
      ? state.inventory.reduce((total, item) => item.itemId === 'item.reverse-fate-pill' ? total + item.amount : total, 0)
      : 0,
  )
  // 筑基丹持有量：根基凝练时可选消耗（最多抵扣 80%，每枚抵扣 1000 万，向上取整；须凑齐满额颗数方可勾选）。
  const shouldTrackZhujiPill = activeTab === 'roots' && rootsSubTab === 'sixDimensions' && (rawRealmLevel ?? 1) >= GENJI_REALM_LEVEL
  const zhujiPillCount = useGameStore(state =>
    shouldTrackZhujiPill
      ? state.inventory.reduce((total, item) => item.itemId === 'item.zhuji-pill' ? total + item.amount : total, 0)
      : 0,
  )

  // 服用碎灵丹退回未入天门时，自动将根基子页签从「灵根」切回「六维」，防止停留在无入口孤儿子视图。
  useEffect(() => {
    if (!heavenGateEntered && rootsSubTab === 'linggen') {
      setRootsSubTab('sixDimensions')
    }
  }, [heavenGateEntered, rootsSubTab])
  useEffect(() => {
    if ((rawRealmLevel ?? 1) < JINDAN_REALM_LEVEL && rootsSubTab === 'jindan') {
      setRootsSubTab('sixDimensions')
    }
  }, [rawRealmLevel, rootsSubTab])

  // 境界计算体系 (大境界 · 境界阶段 · 小境界)
  // 入天门后瓶颈 = 配表值 × 灵根乘区（总纲 §7.7.5.1），必须用服务端权威 expToNextLinggen；
  // 未入天门时乘区恒 1，服务端值与本地静态曲线一致，可安全回退。
  const expToNextCap = serverExpToNextCap(expToNextLinggen, rawRealmLevel)
  const realmProgress = useMemo(
    () => calculateRealmProgress(rawExperience ?? 0, rawRealmLevel, expToNextCap),
    [rawRealmLevel, rawExperience, expToNextCap],
  )
  const authoritativeExpToNext = realmProgress.expToNext ?? 0
  // 叩天门满修但尚未入天门：突破按钮语义改为「开天门」，且服务端会阻断直接突破。
  const realmLevel = rawRealmLevel ?? 1
  // 内测内容闸门：半步金丹（Lv.42）暂不开放突破至金丹一层（未结丹时仍显示「凝成金丹」入口，已结丹后突破按钮置灰提示），服务端同口径拦截。
  const breakthroughCapped = realmLevel >= HALF_STEP_JINDAN_REALM_LEVEL
  const expFull = isPendingBreakthrough || realmProgress.progressPercentage >= 99.99
  const hasAnyJindan = Boolean(jindanPathGrades && Object.keys(jindanPathGrades).length > 0)
  const showJindanSubTab = hasAnyJindan || (realmLevel >= JINDAN_REALM_LEVEL && expFull)
  const showOpenGateBtn = shouldShowOpenHeavenGate(realmLevel, heavenGateEntered, expFull)
  const showCondenseJindanBtn = !showOpenGateBtn
    && shouldShowCondenseJindanForBreakthrough(realmLevel, hasAnyJindan, expFull)
  const jindanSelectedPendingWave = jindanSelectedPathId ? (jindanPendingWaves?.[jindanSelectedPathId] ?? 0) : 0
  const jindanSelectedPathName = jindanSelectedPathId ? getJindanPathName(jindanSelectedPathId) : ''
  const jindanSelectedMaxed = jindanSelectedPendingWave >= JINDAN_MAX_GRADE
  const jindanNextWave = Math.min(JINDAN_MAX_GRADE, jindanSelectedPendingWave + 1)
  useEffect(() => {
    if (!showJindanSubTab && rootsSubTab === 'jindan') setRootsSubTab('sixDimensions')
  }, [showJindanSubTab, rootsSubTab])
  const effectiveActiveGrade = jindanActivePathId
    ? (jindanPathGrades?.[jindanActivePathId] ?? jindanActiveGrade)
    : jindanActiveGrade
  const displayJindanTitle = resolveJindanDisplayTitle(jindanActivePathId, effectiveActiveGrade, jindanTitle)
  const jindanExtraTraitCapacity = jindanExtraTraitCapacityRaw !== undefined
    ? jindanExtraTraitCapacityRaw
    : resolveJindanExtraTraitCapacity(jindanActivePathId, jindanPathGrades)
  const realmInfo = useMemo(
    () => calculateRealmInfo(rawExperience ?? 0, rawRealmLevel, expToNextCap),
    [rawRealmLevel, rawExperience, expToNextCap, t],
  )

  // 筑基期根基常驻养成状态（Lv.30 半步筑基满修为开启，Lv.31+ 天然常驻）
  const genjiPoints = Math.max(0, Math.trunc(rawGenjiPoints ?? 0))
  const genjiCap = useMemo(
    () => (rawGenjiCap && rawGenjiCap > 0 ? rawGenjiCap : calculateGenjiCap(realmLevel)),
    [rawGenjiCap, realmLevel],
  )
  // 对齐 GenjiRules.ResolveEffectiveExpCap：Lv.127 飞升满级无下一重修为表项，回退取 Lv.126 瓶颈 × 灵根乘区
  const genjiEffectiveExpCap = useMemo(() => {
    if (authoritativeExpToNext > 0) return authoritativeExpToNext
    if (realmLevel >= MAX_REALM_LEVEL) {
      const prevCap = REALM_LEVEL_UPGRADE_EXP_TO_NEXT[MAX_REALM_LEVEL - 2] ?? 0
      const linggenMult = typeof linggenMultiplier === 'number' && Number.isFinite(linggenMultiplier) && linggenMultiplier > 0
        ? linggenMultiplier
        : 1
      return prevCap * linggenMult
    }
    return 0
  }, [authoritativeExpToNext, realmLevel, linggenMultiplier])
  const currentExp = rawExperience ?? 0
  const genjiExpReached = isPendingBreakthrough || (genjiEffectiveExpCap > 0 && currentExp + 1e-9 >= genjiEffectiveExpCap)
  const genjiUnlocked = isGenjiUnlocked(realmLevel, rawGenjiUnlocked, genjiPoints, genjiExpReached)
  const genjiBaseCost = useMemo(() => {
    if (genjiPoints >= genjiCap) return 0
    if (rawGenjiNextCost && rawGenjiNextCost > 0) return rawGenjiNextCost
    return resolveGenjiCondenseCost(genjiEffectiveExpCap, genjiPoints, genjiCap)
  }, [rawGenjiNextCost, genjiEffectiveExpCap, genjiPoints, genjiCap])
  const requiredZhujiPills = useMemo(() => resolveRequiredZhujiPills(genjiBaseCost), [genjiBaseCost])
  const hasEnoughZhujiPill = requiredZhujiPills > 0 && zhujiPillCount >= requiredZhujiPills
  useEffect(() => {
    if (shouldTrackZhujiPill && !hasEnoughZhujiPill && useZhujiPill) setUseZhujiPill(false)
  }, [shouldTrackZhujiPill, hasEnoughZhujiPill, useZhujiPill])
  const genjiPillActive = useZhujiPill && hasEnoughZhujiPill
  const genjiNextCost = useMemo(() => {
    if (!genjiPillActive) return genjiBaseCost
    return resolveGenjiCondenseCost(genjiEffectiveExpCap, genjiPoints, genjiCap, true)
  }, [genjiPillActive, genjiBaseCost, genjiEffectiveExpCap, genjiPoints, genjiCap])
  const canCondenseGenji = genjiUnlocked && genjiPoints < genjiCap && genjiNextCost > 0 && currentExp + 1e-9 >= genjiNextCost
  const genjiCostPercent = genjiEffectiveExpCap > 0 && genjiNextCost > 0
    ? Number(((genjiNextCost / genjiEffectiveExpCap) * 100).toFixed(1))
    : 0

  // 六维根基换算定义 (横向展示：数值胶囊 + 属性加成胶囊列表)
  // 文本统一从 insight.root.* 词典取，经验进度按原始等级结算，右侧衍生加成按「原始点数 + 根基向上取整加成」有效值结算
  const dimensions = useMemo(() => {
    const staminaLevel = Math.floor(Math.max(0, staminaRawLevel ?? DEFAULT_ROOT_ATTRIBUTE_POINTS)) // 体魄
    const meridiansLevel = Math.floor(Math.max(0, meridiansRawLevel ?? DEFAULT_ROOT_ATTRIBUTE_POINTS)) // 经脉
    const boneLevel = Math.floor(Math.max(0, boneRawLevel ?? DEFAULT_ROOT_ATTRIBUTE_POINTS)) // 根骨
    const strengthLevel = Math.floor(Math.max(0, attackRawLevel ?? DEFAULT_ROOT_ATTRIBUTE_POINTS)) // 力道
    const consciousnessLevel = Math.floor(Math.max(0, consciousnessRawLevel ?? DEFAULT_ROOT_ATTRIBUTE_POINTS)) // 神识
    const agilityLevel = Math.floor(Math.max(0, agilityRawLevel ?? DEFAULT_ROOT_ATTRIBUTE_POINTS)) // 身法

    const staminaBonus = resolveGenjiBonusPoints(staminaLevel, genjiPoints)
    const meridiansBonus = resolveGenjiBonusPoints(meridiansLevel, genjiPoints)
    const boneBonus = resolveGenjiBonusPoints(boneLevel, genjiPoints)
    const strengthBonus = resolveGenjiBonusPoints(strengthLevel, genjiPoints)
    const consciousnessBonus = resolveGenjiBonusPoints(consciousnessLevel, genjiPoints)
    const agilityBonus = resolveGenjiBonusPoints(agilityLevel, genjiPoints)

    const effStamina = staminaLevel + staminaBonus
    const effMeridians = meridiansLevel + meridiansBonus
    const effBone = boneLevel + boneBonus
    const effStrength = strengthLevel + strengthBonus
    const effConsciousness = consciousnessLevel + consciousnessBonus
    const effAgility = agilityLevel + agilityBonus
    const hpRegenLadder = hitpointRegenLadderMultiplier(realmLevel)

    // 格式化经验进度：升级所需经验 = 下一级累计经验 - 当前级累计经验；
    // 当前经验 = loadout 下发的真实六维经验 - 当前级累计经验（缺省按 0 处理）。
    const getProgress = (level: number, exp: number | undefined) => {
      const baseExp = getRootCumulativeExpForLevel(level)
      const nextExp = getRootCumulativeExpForLevel(level + 1.0)
      const req = Math.max(1, Math.floor(nextExp - baseExp))
      const cur = Math.min(req, Math.max(0, Math.floor((exp ?? 0) - baseExp)))
      return {
        current: cur,
        max: req,
        text: `${formatNumber(cur)}/${formatNumber(req)}`,
      }
    }

    return [
      {
        id: 'stamina',
        tone: 'emerald' as PillTone,
        level: staminaLevel,
        genjiBonus: staminaBonus,
        effectiveLevel: effStamina,
        progress: getProgress(staminaLevel, staminaRawExp),
        bonuses: [
          { value: `${Math.floor(effStamina)}% +${Math.floor(effStamina * 12)}`, tone: 'emerald' as PillTone },
          { value: `${Math.floor(effStamina)}% +${Math.floor(effStamina)}`, tone: 'bronze' as PillTone },
          { value: `${Math.floor(effStamina)}% +${Number((effStamina * 0.5 * hpRegenLadder).toFixed(1))}`, tone: 'emerald' as PillTone },
        ],
      },
      {
        id: 'meridians',
        tone: 'cyan' as PillTone,
        level: meridiansLevel,
        genjiBonus: meridiansBonus,
        effectiveLevel: effMeridians,
        progress: getProgress(meridiansLevel, meridiansRawExp),
        bonuses: [
          { value: `${Math.floor(effMeridians)}% +${Math.floor(effMeridians * 7)}`, tone: 'cyan' as PillTone },
          { value: `${Math.floor(effMeridians)}% +${Math.floor(effMeridians)}`, tone: 'violet' as PillTone },
          { value: `${Math.floor(effMeridians * 2)}%`, tone: 'cyan' as PillTone },
        ],
      },
      {
        id: 'bone',
        tone: 'amber' as PillTone,
        level: boneLevel,
        genjiBonus: boneBonus,
        effectiveLevel: effBone,
        progress: getProgress(boneLevel, boneRawExp),
        bonuses: [
          { value: `${Math.floor(effBone)}% +${Math.floor(effBone * 12)}`, tone: 'amber' as PillTone },
          { value: `${Math.floor(effBone)}% +${Math.floor(effBone * 7)}`, tone: 'silver' as PillTone },
          { value: `${Math.floor(effBone)}% +${Math.floor(effBone)}`, tone: 'amber' as PillTone },
        ],
      },
      {
        id: 'strength',
        tone: 'crimson' as PillTone,
        level: strengthLevel,
        genjiBonus: strengthBonus,
        effectiveLevel: effStrength,
        progress: getProgress(strengthLevel, attackRawExp),
        bonuses: [
          { value: `${Math.floor(effStrength)}% +${Math.floor(effStrength)}`, tone: 'crimson' as PillTone },
          { value: `${Math.floor(effStrength)}% +${Math.floor(effStrength)}`, tone: 'slate' as PillTone },
          { value: `${Math.floor(effStrength)}% +${Math.floor(effStrength)}`, tone: 'crimson' as PillTone },
        ],
      },
      {
        id: 'consciousness',
        tone: 'purple' as PillTone,
        level: consciousnessLevel,
        genjiBonus: consciousnessBonus,
        effectiveLevel: effConsciousness,
        progress: getProgress(consciousnessLevel, consciousnessRawExp),
        bonuses: [
          { value: `${Math.floor(effConsciousness * 2)}% +${Math.floor(effConsciousness * 2)}`, tone: 'purple' as PillTone },
          { value: `${Math.floor(effConsciousness)}% +${Math.floor(effConsciousness)}`, tone: 'sky' as PillTone },
        ],
      },
      {
        id: 'agility',
        tone: 'teal' as PillTone,
        level: agilityLevel,
        genjiBonus: agilityBonus,
        effectiveLevel: effAgility,
        progress: getProgress(agilityLevel, agilityRawExp),
        bonuses: [
          { value: `${Math.floor(effAgility)}% +${Math.floor(effAgility)}`, tone: 'teal' as PillTone },
          { value: `${Math.floor(effAgility)}% +${Math.floor(effAgility)}`, tone: 'muted' as PillTone },
          { value: `${Math.floor(effAgility)}% +${Math.floor(effAgility)}`, tone: 'teal' as PillTone },
        ],
      },
    ]
  }, [
    attackRawLevel,
    boneRawLevel,
    meridiansRawLevel,
    staminaRawLevel,
    agilityRawLevel,
    consciousnessRawLevel,
    attackRawExp,
    boneRawExp,
    meridiansRawExp,
    staminaRawExp,
    agilityRawExp,
    consciousnessRawExp,
    genjiPoints,
    realmLevel,
  ])

  const maxEffectiveRootLevel = useMemo(
    () => dimensions.reduce((max, dim) => (dim.effectiveLevel > max ? dim.effectiveLevel : max), 0),
    [dimensions],
  )
  const showCondenseGenjiBtn = !showOpenGateBtn
    && shouldShowCondenseGenjiForBreakthrough(realmLevel, maxEffectiveRootLevel, expFull)

  const handleGuideOrCondenseGenji = () => {
    if (activeTab !== 'roots' || rootsSubTab !== 'sixDimensions') {
      setActiveTab('roots')
      setRootsSubTab('sixDimensions')
      setIsGenjiHighlighted(true)
      if (genjiHighlightTimerRef.current) clearTimeout(genjiHighlightTimerRef.current)
      genjiHighlightTimerRef.current = setTimeout(() => setIsGenjiHighlighted(false), 1800)
      return
    }
    if (canCondenseGenji) {
      gameClient.sendCommand('progression.genji', { usePill: genjiPillActive })
    } else {
      setIsGenjiHighlighted(true)
      if (genjiHighlightTimerRef.current) clearTimeout(genjiHighlightTimerRef.current)
      genjiHighlightTimerRef.current = setTimeout(() => setIsGenjiHighlighted(false), 1800)
    }
  }

  // 特质容量与当前装配特质列表（叠加鸿钧金丹额外特质上限）
  const traitCapacity = useMemo(
    () => calculateTraitCapacity(realmLevel, jindanExtraTraitCapacity),
    [realmLevel, jindanExtraTraitCapacity],
  )
  const equippedTraits = useMemo(() => {
    const ids = traitIds ?? []
    const progressMap = new Map((unlockedTraitsRaw ?? []).map(t => [t.id, t]))
    return ids
      .map(id => {
        const def = displayTraitDefinition(traitCatalog, id)
        const prog = progressMap.get(id)
        const level = prog?.level ?? 1
        const exp = prog?.exp ?? 0
        return def ? { id, def, level, exp } : null
      })
      .filter((t): t is { id: string; def: TraitMeta; level: number; exp: number } => t !== null)
  }, [traitIds, unlockedTraitsRaw, traitCatalog])

  const equippedTraitCost = useMemo(() => {
    return equippedTraits.reduce((sum, item) => sum + item.def.cost, 0)
  }, [equippedTraits])

  const unlockedTraits = useMemo(() => {
    const list = unlockedTraitsRaw ?? []
    return [...list]
      .map(item => {
        const def = displayTraitDefinition(traitCatalog, item.id)
        return def ? { ...item, def } : null
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => {
        if (b.def.quality !== a.def.quality) return b.def.quality - a.def.quality
        if (b.level !== a.level) return b.level - a.level
        return a.id.localeCompare(b.id)
      })
  }, [unlockedTraitsRaw, traitCatalog])

  const { mainTag: effectiveTraitMainTag, secondaryTag: effectiveTraitSecondaryTag } = useMemo(
    () => normalizeTraitTagFilter(traitCatalog, traitMainTagFilter, traitSecondaryTagFilter),
    [traitCatalog, traitMainTagFilter, traitSecondaryTagFilter],
  )
  const isTraitTagFilterActive = effectiveTraitMainTag !== 'all' || effectiveTraitSecondaryTag !== 'all'

  const filteredUnlockedTraits = useMemo(() => {
    if (!isTraitTagFilterActive) return unlockedTraits
    return unlockedTraits.filter(item => matchesTraitTags(item.def, effectiveTraitMainTag, effectiveTraitSecondaryTag))
  }, [unlockedTraits, isTraitTagFilterActive, effectiveTraitMainTag, effectiveTraitSecondaryTag])

  const equippedTraitIdSet = useMemo(() => new Set(traitIds ?? []), [traitIds])

  const toggleTraitCtxRef = useRef({
    equippedTraitCost,
    t,
    traitCapacity,
    traitCatalog,
  })
  toggleTraitCtxRef.current = {
    equippedTraitCost,
    t,
    traitCapacity,
    traitCatalog,
  }

  const handleToggleTrait = useCallback((id: string, cost: number) => {
    const {
      equippedTraitCost: latestCost,
      t: latestT,
      traitCapacity: latestCap,
      traitCatalog: latestCatalog,
    } = toggleTraitCtxRef.current
    const currentIds = useGameStore.getState().stats.traitIds ?? []
    if (currentIds.includes(id)) {
      const nextIds = currentIds.filter(item => item !== id)
      gameClient.sendCommand('trait.set', { traitIds: nextIds })
    } else {
      const conflictId = findMutuallyExclusiveTrait(currentIds, id)
      if (conflictId) {
        const currentName = resolveLocalizedEntityName(latestT, 'trait', id, displayTraitDefinition(latestCatalog, id)?.name)
        const conflictName = resolveLocalizedEntityName(latestT, 'trait', conflictId, displayTraitDefinition(latestCatalog, conflictId)?.name)
        useGameStore.getState().setNotice(latestT('insight.traits.mutuallyExclusiveTip', {
          name: currentName,
          conflict: conflictName,
        }))
        return
      }
      if (latestCost + cost > latestCap) {
        useGameStore.getState().setNotice(latestT('insight.traits.overCapacityTip'))
        return
      }
      const nextIds = [...currentIds, id]
      gameClient.sendCommand('trait.set', { traitIds: nextIds })
    }
  }, [])

  // 七项生活技艺：等级/经验进度复用修为曲线前 30 级线性削减的技艺曲线（0 级起步），每级提供对应技艺行动 5% 速度加成
  const techniques = useMemo(() => {
    const experiences = techniqueExperiences ?? EMPTY_EXPERIENCES
    const tones: Record<string, PillTone> = {
      alchemy: 'emerald',
      forging: 'crimson',
      talisman: 'amber',
      enhancement: 'gold',
      formation: 'purple',
      gathering: 'teal',
      mining: 'bronze',
    }
    return TECHNIQUE_IDS.map(id => {
      const progress = calculateTechniqueProgress(experiences[id] ?? 0)
      const maxed = progress.expToNext <= 0 && progress.level > 0
      return {
        id,
        tone: tones[id] ?? ('default' as PillTone),
        level: progress.level,
        speedPercent: progress.level * TECHNIQUE_SPEED_RATIO_PER_LEVEL * 100,
        damageBonusPercent:
          id === 'talisman' || id === 'formation'
            ? progress.level * TECHNIQUE_DAMAGE_BONUS_POINTS_PER_LEVEL
            : null,
        progress: {
          current: Math.floor(progress.currentLayerExp),
          max: Math.max(1, Math.floor(progress.expToNext)),
          text: maxed
            ? t('insight.technique.maxLevelLabel')
            : t('insight.technique.expProgress', {
                current: formatNumber(Math.floor(progress.currentLayerExp)),
                max: formatNumber(Math.floor(progress.expToNext)),
              }),
        },
      }
    })
  }, [techniqueExperiences, t])

  // 0. 当前境界基础属性底座 (Base Flat · 乘区一，对齐服务端按整数境界等级取锚点，不做层内修为插值)
  const basePool = useMemo(() => calculateBaseAttributes(0, rawRealmLevel), [rawRealmLevel])

  // 斗法战斗属性：直接渲染服务端权威终值 (combat.attributes)，与战场单位详情弹窗共用同一面板

  // 4. 生平记录 (斩妖为怪物击败数，破敌严格为斗法击败玩家数，败走为败退次数，苦修为修炼时长，全部向下取整)
  const duelPlayersDefeated = useGameStore(state =>
    activeTab === 'biography' && state.duel
      ? Math.floor((state.duel.reports ?? []).reduce((sum, report) => sum + report.duelWins, 0))
      : null,
  )
  const biographyData = useMemo(() => {
    const totalMonsters: number = bioCombatEnemiesDefeated ?? 0
    const playersDefeated: number =
      bioDuelWins !== undefined ? bioDuelWins : (duelPlayersDefeated ?? 0)
    const totalDefeats: number = bioCombatLosses ?? 0
    const cultivationSeconds: number = bioCultivationSeconds ?? 0
    const cultivationHours: number = Math.floor(cultivationSeconds / 3600.0)

    return {
      totalMonsters,
      playersDefeated,
      totalDefeats,
      cultivationSeconds,
      cultivationHours,
    }
  }, [
    bioCombatEnemiesDefeated,
    bioDuelWins,
    bioCombatLosses,
    bioCultivationSeconds,
    duelPlayersDefeated,
  ])

  return (
    <section className="panel insight-page">
      {/* 头部：道号、境界与形象总览 */}
      <header className="panel-header insight-page-header">
        <div className="insight-hero">
          <div className="insight-hero-info">
            <div className="insight-title-row">
              <h2 className="insight-main-title">{name}</h2>
              <RealmBadge realmInfo={realmInfo} />
              {displayJindanTitle && (
                <span className="jindan-title-badge">{displayJindanTitle}</span>
              )}
            </div>
            {/* 突破修为进度 */}
            <div className="insight-progress-block">
              <div className="insight-progress-meta">
                <span>{t('insight.progressLabel')}</span>
                {isPendingBreakthrough || realmInfo.layerProgress >= 99.99 ? (
                  <strong className="tone-gold">{t(breakthroughCapped ? 'common.progressComplete' : 'insight.progressComplete')}</strong>
                ) : (
                  <strong>
                    <UnitNumber tooltipLabel={t('insight.currentExp')} value={Math.floor(realmProgress.currentLayerExp)} /> /{' '}
                    <UnitNumber tooltipLabel={t('insight.nextExp')} value={Math.floor(realmProgress.expToNext)} /> ({Math.floor(realmInfo.layerProgress * 10) / 10}%)
                  </strong>
                )}
              </div>
              <FloatingTooltip
                placement="top"
                title={
                  <div className="unit-number-tooltip-inline">
                    <span className="unit-number-tooltip-label">{t('insight.totalSpirit')}</span>
                    <TotalSpiritTooltipValue />
                  </div>
                }
              >
                <div className="insight-progress-bar">
                  <div className="insight-progress-fill" style={{ width: `${isPendingBreakthrough || realmInfo.layerProgress >= 99.99 ? 100 : realmInfo.layerProgress}%` }} />
                </div>
              </FloatingTooltip>
              {showOpenGateBtn && (
                <button
                  className="insight-breakthrough-btn"
                  onClick={() => setIsHeavenGateModalOpen(true)}
                  type="button"
                >
                  {t('insight.heavenGate.openBtn')}
                </button>
              )}
              {showCondenseGenjiBtn && (
                <FloatingTooltip
                  placement="top"
                  title={t('insight.genji.openBtnTooltip', {
                    current: maxEffectiveRootLevel,
                    req: GENJI_REQUIRED_ATTR_LEVEL,
                  })}
                  tone="gold"
                  triggerClassName="insight-breakthrough-tooltip-trigger"
                >
                  <button
                    className="insight-breakthrough-btn"
                    onClick={handleGuideOrCondenseGenji}
                    type="button"
                  >
                    {t('insight.genji.openBtn')}
                  </button>
                </FloatingTooltip>
              )}
              {showCondenseJindanBtn && !jindanSelectedPathId && (
                <FloatingTooltip
                  placement="top"
                  title={t('insight.jindan.chooseBtnTooltip')}
                  tone="gold"
                  triggerClassName="insight-breakthrough-tooltip-trigger"
                >
                  <button
                    className="insight-breakthrough-btn"
                    onClick={() => setIsJindanChooseModalOpen(true)}
                    type="button"
                  >
                    {t('insight.jindan.chooseBtn')}
                  </button>
                </FloatingTooltip>
              )}
              {showCondenseJindanBtn && jindanSelectedPathId && (
                <div className="insight-jindan-action-group">
                  <FloatingTooltip
                    placement="top"
                    title={inTribulation
                      ? t('insight.jindan.blockedChooseInTribulation')
                      : t('insight.jindan.reselectBtnTooltip', { name: jindanSelectedPathName })}
                    tone={inTribulation ? 'danger' : 'gold'}
                    triggerClassName={`insight-breakthrough-tooltip-trigger${inTribulation ? ' is-disabled' : ''}`}
                  >
                    <button
                      className="ghost-button insight-jindan-reselect-btn"
                      disabled={inTribulation}
                      onClick={() => {
                        if (!inTribulation) setIsJindanChooseModalOpen(true)
                      }}
                      type="button"
                    >
                      {t('insight.jindan.reselectBtn')}
                    </button>
                  </FloatingTooltip>

                  <FloatingTooltip
                    placement="top"
                    title={jindanSelectedMaxed
                      ? t('insight.jindan.tribulateBtnMaxedTooltip', { name: jindanSelectedPathName })
                      : t('insight.jindan.tribulateBtnTooltip', {
                          name: jindanSelectedPathName,
                          wave: jindanNextWave,
                          total: JINDAN_MAX_GRADE,
                          cloud: getTribulationCloudName(jindanNextWave),
                        })}
                    tone="gold"
                    triggerClassName={`insight-breakthrough-tooltip-trigger${jindanSelectedMaxed ? ' is-disabled' : ''}`}
                  >
                    <button
                      className={jindanSelectedPendingWave >= 1 ? 'ghost-button insight-jindan-tribulate-top-btn' : 'insight-breakthrough-btn'}
                      disabled={jindanSelectedMaxed}
                      onClick={() => {
                        if (!jindanSelectedMaxed) setIsJindanTribulationModalOpen(true)
                      }}
                      type="button"
                    >
                      {t('insight.jindan.tribulateBtn')}
                    </button>
                  </FloatingTooltip>

                  {jindanSelectedPendingWave >= 1 && (
                    <FloatingTooltip
                      placement="top"
                      title={inTribulation
                        ? t('insight.jindan.blockedCondenseInTribulation')
                        : t('insight.jindan.condenseTopBtnTooltip', {
                            title: formatJindanTitle(jindanSelectedPathId, jindanSelectedPendingWave),
                          })}
                      tone={inTribulation ? 'danger' : 'gold'}
                      triggerClassName={`insight-breakthrough-tooltip-trigger${inTribulation ? ' is-disabled' : ''}`}
                    >
                      <button
                        className="insight-breakthrough-btn"
                        disabled={inTribulation}
                        onClick={() => {
                          if (!inTribulation) setIsJindanCondenseModalOpen(true)
                        }}
                        type="button"
                      >
                        {t('insight.breakthroughBtn')}
                      </button>
                    </FloatingTooltip>
                  )}
                </div>
              )}
              {!showOpenGateBtn && !showCondenseGenjiBtn && !showCondenseJindanBtn && (isPendingBreakthrough || (realmInfo.layerProgress >= 99.99 && currentExp > 0)) && (
                <FloatingTooltip
                  placement="top"
                  title={breakthroughCapped ? t('insight.breakthroughCappedTooltip') : undefined}
                  tone="gold"
                  triggerClassName={`insight-breakthrough-tooltip-trigger${breakthroughCapped ? ' is-disabled' : ''}`}
                >
                  <button
                    className="insight-breakthrough-btn"
                    disabled={breakthroughCapped}
                    onClick={() => {
                      if (!breakthroughCapped) setIsBreakthroughModalOpen(true)
                    }}
                    type="button"
                  >
                    {t('insight.breakthroughBtn')}
                  </button>
                </FloatingTooltip>
              )}
            </div>
          </div>
        </div>

        {/* 内视四大核心分类导航：根基 | 底蕴 | 斗法 | 生平 */}
        <nav className="insight-tabs" role="tablist">
          <button
            aria-selected={activeTab === 'roots'}
            className={`insight-tab-btn ${activeTab === 'roots' ? 'active' : ''}`}
            onClick={() => setActiveTab('roots')}
            role="tab"
            type="button"
          >
            {t('insight.tab.roots')}
          </button>
          <button
            aria-selected={activeTab === 'foundation'}
            className={`insight-tab-btn ${activeTab === 'foundation' ? 'active' : ''}`}
            onClick={() => setActiveTab('foundation')}
            role="tab"
            type="button"
          >
            {t('insight.tab.foundation')}
          </button>
          <button
            aria-selected={activeTab === 'combat'}
            className={`insight-tab-btn ${activeTab === 'combat' ? 'active' : ''}`}
            onClick={() => setActiveTab('combat')}
            role="tab"
            type="button"
          >
            {t('insight.tab.combat')}
          </button>
          <button
            aria-selected={activeTab === 'technique'}
            className={`insight-tab-btn ${activeTab === 'technique' ? 'active' : ''}`}
            onClick={() => setActiveTab('technique')}
            role="tab"
            type="button"
          >
            {t('insight.tab.technique')}
          </button>
          <button
            aria-selected={activeTab === 'biography'}
            className={`insight-tab-btn ${activeTab === 'biography' ? 'active' : ''}`}
            onClick={() => setActiveTab('biography')}
            role="tab"
            type="button"
          >
            {t('insight.tab.biography')}
          </button>
          <button
            aria-selected={activeTab === 'traits'}
            className={`insight-tab-btn ${activeTab === 'traits' ? 'active' : ''}`}
            onClick={() => setActiveTab('traits')}
            role="tab"
            type="button"
          >
            {t('insight.tab.traits')}
          </button>
        </nav>
      </header>

      {/* 主体内容 */}
      <div className="insight-body">
        {/* ========================================================================= */}
        {/* TAB 1: 根基 (支持二级 Tab 切换：六维 | 基础)                                  */}
        {/* ========================================================================= */}
        {activeTab === 'roots' && (
          <div className="insight-panel insight-panel--roots">
            <div className="insight-sub-tabs" role="tablist">
              <button
                aria-selected={rootsSubTab === 'sixDimensions'}
                className={`insight-sub-tab-btn ${rootsSubTab === 'sixDimensions' ? 'active' : ''}`}
                onClick={() => setRootsSubTab('sixDimensions')}
                role="tab"
                type="button"
              >
                {t('insight.subTab.sixDimensions')}
              </button>
              <button
                aria-selected={rootsSubTab === 'baseAttributes'}
                className={`insight-sub-tab-btn ${rootsSubTab === 'baseAttributes' ? 'active' : ''}`}
                onClick={() => setRootsSubTab('baseAttributes')}
                role="tab"
                type="button"
              >
                {t('insight.subTab.base')}
              </button>
              {heavenGateEntered && (
                <button
                  aria-selected={rootsSubTab === 'linggen'}
                  className={`insight-sub-tab-btn ${rootsSubTab === 'linggen' ? 'active' : ''}`}
                  onClick={() => setRootsSubTab('linggen')}
                  role="tab"
                  type="button"
                >
                  {t('insight.subTab.linggen')}
                </button>
              )}
              {showJindanSubTab && (
                <button
                  aria-selected={rootsSubTab === 'jindan'}
                  className={`insight-sub-tab-btn ${rootsSubTab === 'jindan' ? 'active' : ''}`}
                  onClick={() => setRootsSubTab('jindan')}
                  role="tab"
                  type="button"
                >
                  {t('insight.subTab.jindan')}
                </button>
              )}
            </div>

            {rootsSubTab === 'sixDimensions' ? (
              <div className="insight-roots-list">
                {genjiUnlocked && genjiCap > 0 && (
                  <div className={`insight-genji-card ${isGenjiHighlighted ? 'is-highlighted' : ''}`}>
                    <div className="insight-genji-main">
                      <div className="insight-genji-header">
                        <FloatingTooltip
                          placement="top"
                          title={<div style={{ whiteSpace: 'pre-line' }}>{t('insight.genji.tooltip')}</div>}
                          tone="gold"
                        >
                          <span className="insight-genji-title enhancement-term">{t('insight.genji.title')}</span>
                        </FloatingTooltip>
                        <strong className="insight-genji-progress-num">
                          {t('insight.genji.progressText', { current: genjiPoints, cap: genjiCap })}
                        </strong>
                        <span className="insight-genji-badge">
                          {t('insight.genji.allSixBonus', { percent: genjiPoints })}
                        </span>
                        {realmLevel === GENJI_REALM_LEVEL && (
                          <span className={`insight-genji-req ${maxEffectiveRootLevel >= GENJI_REQUIRED_ATTR_LEVEL ? 'is-met' : ''}`}>
                            {maxEffectiveRootLevel >= GENJI_REQUIRED_ATTR_LEVEL
                              ? t('insight.genji.breakthroughReqMet', {
                                  current: maxEffectiveRootLevel,
                                  req: GENJI_REQUIRED_ATTR_LEVEL,
                                })
                              : t('insight.genji.breakthroughReqPending', {
                                  current: maxEffectiveRootLevel,
                                  req: GENJI_REQUIRED_ATTR_LEVEL,
                                })}
                          </span>
                        )}
                      </div>
                      <div className="insight-genji-bar">
                        <div
                          className="insight-genji-bar-fill"
                          style={{ width: `${Math.min(100, (genjiPoints / Math.max(1, genjiCap)) * 100)}%` }}
                        />
                        <FloatingTooltip
                          placement="top"
                          title={t('insight.genji.halfMarkTooltip', { half: Math.floor(genjiCap / 2) })}
                          tone="jade"
                        >
                          <span className="insight-genji-bar-half" />
                        </FloatingTooltip>
                      </div>
                    </div>
                    <div className="insight-genji-actions">
                      {genjiPoints < genjiCap && zhujiPillCount > 0 && requiredZhujiPills > 0 && (
                        <label className={`insight-genji-pill-toggle${hasEnoughZhujiPill ? '' : ' is-disabled'}`}>
                          <input
                            type="checkbox"
                            checked={genjiPillActive}
                            disabled={!hasEnoughZhujiPill}
                            onChange={event => setUseZhujiPill(event.currentTarget.checked)}
                          />
                          <ItemIcon itemId="item.zhuji-pill" />
                          <span>{t('insight.genji.useZhujiPill', { required: formatNumber(requiredZhujiPills), count: formatNumber(zhujiPillCount) })}</span>
                        </label>
                      )}
                      {genjiPoints < genjiCap ? (
                        <>
                          <div className="insight-genji-cost">
                            <span className="insight-genji-cost-label">{t('insight.genji.costLabel')}{isExternalLocaleActive() ? ': ' : '：'}</span>
                            <strong className={canCondenseGenji ? 'tone-gold' : 'insight-genji-cost-lack'}>
                              <UnitNumber tooltipLabel={t('insight.genji.costLabel')} value={Math.floor(genjiNextCost)} />
                              {' '}{t('insight.genji.costUnit')}
                            </strong>
                            {genjiCostPercent > 0 && (
                              <span className="insight-genji-cost-ratio">
                                {t('insight.genji.costRatioHint', { percent: genjiCostPercent })}
                              </span>
                            )}
                          </div>
                          {canCondenseGenji ? (
                            <button
                              className="insight-breakthrough-btn insight-genji-btn"
                              onClick={() => gameClient.sendCommand('progression.genji', { usePill: genjiPillActive })}
                              type="button"
                            >
                              {t('insight.genji.condenseBtn')}
                            </button>
                          ) : (
                            <FloatingTooltip
                              placement="top"
                              title={t('insight.genji.condenseInsufficientTip', {
                                lack: formatNumber(Math.max(1, Math.ceil(genjiNextCost - currentExp))),
                              })}
                              tone="danger"
                              triggerClassName="insight-genji-tooltip-trigger is-disabled"
                            >
                              <span className="insight-genji-btn-wrap">
                                <button
                                  className="insight-breakthrough-btn insight-genji-btn"
                                  disabled
                                  type="button"
                                >
                                  {t('insight.genji.condenseBtn')}
                                </button>
                              </span>
                            </FloatingTooltip>
                          )}
                        </>
                      ) : (
                        <span className="insight-genji-capped">{t('insight.genji.capReached')}</span>
                      )}
                    </div>
                  </div>
                )}
                {dimensions.map(dim => (
                  <div className="insight-root-row" key={dim.id}>
                    <PillStatLabel
                      icon={<StatGlyph glyph={dim.id === 'strength' ? 'attack' : dim.id} />}
                      label={t(`insight.root.${dim.id}.name`)}
                      value={
                        dim.genjiBonus > 0 ? (
                          <>
                            {dim.effectiveLevel}{' '}
                            <span className="insight-root-base-level">({dim.level})</span>
                          </>
                        ) : (
                          dim.level
                        )
                      }
                      tone={dim.tone}
                      progress={dim.progress}
                      tooltip={t(`insight.root.${dim.id}.desc`, {
                        hpRegenFlat: Number((0.5 * hitpointRegenLadderMultiplier(realmLevel)).toFixed(1)),
                      })}
                      tooltipTone={dim.tone === 'purple' ? 'purple' : dim.tone === 'qi' ? 'qi' : dim.tone === 'jade' ? 'jade' : 'gold'}
                    />
                    <div className="insight-root-bonuses">
                      {dim.bonuses.map((bonus, idx) => (
                        <PillBonusLabel
                          key={idx}
                          label={t(`insight.root.${dim.id}.benefit${idx + 1}`)}
                          value={bonus.value}
                          tone={bonus.tone}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : rootsSubTab === 'linggen' && heavenGateEntered ? (
              <div className="insight-linggen-layout">
                <div className="insight-roots-list">
                  {LINGGEN_ELEMENT_KEYS.map(key => {
                    const points = heavenGateConfirmed?.[key] ?? 0
                    const derived = getLinggenDerivedBonuses(key, points)
                    return (
                      <div className="insight-root-row" key={key}>
                        <PillStatLabel
                          className="insight-linggen-main"
                          icon={<StatGlyph glyph={`element-${key}`} />}
                          label={t(`insight.heavenGate.element.${key}`)}
                          value={formatLinggenBoostReduce(points)}
                          tone={LINGGEN_ELEMENT_TONES[key]}
                          progress={{
                            current: points,
                            max: LINGGEN_AXIS_CAP,
                            text: `${points}/${LINGGEN_AXIS_CAP}`,
                          }}
                          tooltip={t(`insight.combat.${key}BoostReduceTooltip`)}
                        />
                        <div className="insight-root-bonuses">
                          {derived.map(item => (
                            <PillBonusLabel
                              key={item.key}
                              icon={<StatGlyph glyph={item.glyph} />}
                              label={t(item.labelKey)}
                              value={item.valueText}
                              tone={item.tone}
                            />
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="insight-linggen-actions">
                  <span className="insight-linggen-meta">
                    {t('insight.heavenGate.rerollCount', { count: heavenGateRerollCount })}
                  </span>
                  <button
                    className="insight-breakthrough-btn"
                    type="button"
                    onClick={() => setIsHeavenGateModalOpen(true)}
                  >
                    {t('insight.heavenGate.rerollBtn')}
                  </button>
                </div>
              </div>
            ) : rootsSubTab === 'jindan' && realmLevel >= JINDAN_REALM_LEVEL ? (
              <JindanPanel expFull={expFull} />
            ) : (
              <div className="insight-base-layout">
                {/* 第 1 排：血蓝与自然回复 */}
                <div className="insight-base-row">
                  <PillStatLabel
                    icon={<StatGlyph glyph="hp" />}
                    label={t('insight.base.maxHp')}
                    value={Math.floor(basePool.baseHp)}
                    tone="emerald"
                    tooltip={t('insight.combat.hpTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="mp" />}
                    label={t('insight.base.maxMp')}
                    value={Math.floor(basePool.baseMp)}
                    tone="cyan"
                    tooltip={t('insight.combat.mpTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="hp-regen" />}
                    label={t('insight.base.hpRegen')}
                    value={Math.floor(basePool.baseHpRegen)}
                    tone="emerald"
                    tooltip={t('insight.combat.hpRegenTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="mp-regen" />}
                    label={t('insight.base.mpRegen')}
                    value={Math.floor(basePool.baseMpRegen)}
                    tone="cyan"
                    tooltip={t('insight.combat.mpRegenTooltip')}
                  />
                </div>

                {/* 第 2 排：AD / AP / 物理护甲 / 术法抗性 */}
                <div className="insight-base-row">
                  <PillStatLabel
                    icon={<StatGlyph glyph="phys-atk" />}
                    label={t('insight.base.physAtk')}
                    value={Math.floor(basePool.baseAd)}
                    tone="crimson"
                    tooltip={t('insight.base.physAtkTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="spell-atk" />}
                    label={t('insight.base.spellAtk')}
                    value={Math.floor(basePool.baseAp)}
                    tone="indigo"
                    tooltip={t('insight.base.spellAtkTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="armor" />}
                    label={t('insight.base.armor')}
                    value={Math.floor(basePool.baseArmor)}
                    tone="bronze"
                    tooltip={t('insight.combat.armorTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="magic-res" />}
                    label={t('insight.base.magicRes')}
                    value={Math.floor(basePool.baseMagicRes)}
                    tone="violet"
                    tooltip={t('insight.combat.magicResTooltip')}
                  />
                </div>

                {/* 第 3 排：命中闪避 暴击免暴 破招化解 */}
                <div className="insight-base-row">
                  <PillStatLabel
                    icon={<StatGlyph glyph="accuracy" />}
                    label={t('insight.base.accuracy')}
                    value={Math.floor(basePool.baseAccuracy)}
                    tone="sky"
                    tooltip={t('insight.base.accuracyTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="evasion" />}
                    label={t('insight.base.evasion')}
                    value={Math.floor(basePool.baseEvasion)}
                    tone="teal"
                    tooltip={t('insight.base.evasionTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="crit" />}
                    label={t('insight.base.crit')}
                    value={Math.floor(basePool.baseCrit)}
                    tone="gold"
                    tooltip={t('insight.base.critTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="crit-avoid" />}
                    label={t('insight.base.critAvoid')}
                    value={Math.floor(basePool.baseCritAvoid)}
                    tone="slate"
                    tooltip={t('insight.base.critAvoidTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="parry-break" />}
                    label={t('insight.base.parryBreak')}
                    value={Math.floor(basePool.baseBreak)}
                    tone="amber"
                    tooltip={t('insight.base.parryBreakTooltip')}
                  />
                  <PillStatLabel
                    icon={<StatGlyph glyph="parry-resolve" />}
                    label={t('insight.base.parryResolve')}
                    value={Math.floor(basePool.baseParry)}
                    tone="silver"
                    tooltip={t('insight.base.parryResolveTooltip')}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 2: 底蕴 (直接显示纯数值，无图标，无多余加成标签)                         */}
        {/* ========================================================================= */}
        {activeTab === 'foundation' && (
          <div className="insight-panel insight-panel--foundation">
            <div className="insight-foundation-pills">
              <div className="insight-foundation-pill-row">
                <PillStatLabel
                  icon={<StatGlyph glyph="foundation" />}
                  label={t('insight.foundation.reserve')}
                  value={foundation === undefined ? t('common.emptyData') : Math.floor(foundation)}
                  tone="gold"
                  tooltip={t('insight.foundation.reserveTooltip')}
                  tooltipTone="gold"
                />
              </div>

              <div className="insight-foundation-pill-row">
                <PillStatLabel
                  icon={<StatGlyph glyph="combat-exp" />}
                  label={t('insight.foundation.combatExp')}
                  value={combatExperience === undefined ? t('common.emptyData') : Math.floor(combatExperience)}
                  tone="qi"
                  tooltip={t('insight.foundation.combatExpTooltip')}
                  tooltipTone="qi"
                />
              </div>
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 3: 斗法 (全面采用复合 Label 展示各战斗属性，移除普攻机制)                   */}
        {/* ========================================================================= */}
        {activeTab === 'combat' && (
          <div className="insight-panel insight-panel--combat">
            {attributes && (
              <CombatAttributePanel
                attributes={attributes}
                buffs={buffs}
                loadout={{
                  skills: combatAbilitySlots ?? EMPTY_ABILITY_SLOTS,
                  equipment: combatEquipment,
                  abilityExperiences: (combatAbilityExperiences ?? EMPTY_EXPERIENCES) as Record<string, number>,
                }}
              />
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 4: 技艺 (七项生活技艺：等级 + 本级经验进度 + 每级 5% 行动速度加成)          */}
        {/* ========================================================================= */}
        {activeTab === 'technique' && (
          <div className="insight-panel insight-panel--technique">
            <div className="insight-roots-list">
              {techniques.map(tech => (
                <div className="insight-root-row" key={tech.id}>
                  <PillStatLabel
                    icon={<StatGlyph glyph={tech.id} />}
                    label={t(`insight.technique.${tech.id}`)}
                    progress={tech.progress}
                    tone={tech.tone}
                    tooltip={t(`insight.technique.${tech.id}Tooltip`)}
                    tooltipTone="gold"
                    value={t('insight.technique.levelLabel', { level: tech.level })}
                  />
                  <div className="insight-root-bonuses">
                    <PillBonusLabel
                      label={t('insight.technique.speedBonusLabel')}
                      tooltip={t('insight.technique.speedBonusTooltip')}
                      tooltipTone="gold"
                      tone={tech.tone}
                      value={`+${formatNumber(tech.speedPercent, { showDecimals: false })}%`}
                    />
                    {tech.damageBonusPercent !== null && (
                      <PillBonusLabel
                        label={t(
                          tech.id === 'talisman'
                            ? 'insight.technique.talismanDamageBonusLabel'
                            : 'insight.technique.formationDamageBonusLabel',
                        )}
                        tooltip={t(
                          tech.id === 'talisman'
                            ? 'insight.technique.talismanDamageBonusTooltip'
                            : 'insight.technique.formationDamageBonusTooltip',
                        )}
                        tooltipTone="gold"
                        tone={tech.tone}
                        value={`+${formatNumber(tech.damageBonusPercent, { showDecimals: false })}%`}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 5: 生平 (历练、争锋、修行)                                             */}
        {/* ========================================================================= */}
        {activeTab === 'biography' && (
          <div className="insight-panel insight-panel--biography">
            <div className="insight-pill-group">
              <h4 className="insight-pill-group-title">{t('insight.bio.groupAdventure')}</h4>
              <div className="insight-pill-group-items">
                <PillStatLabel icon={<StatGlyph glyph="bio-monsters" />} label={t('insight.bio.totalMonsters')} value={bioCombatEnemiesDefeated === undefined ? t('common.emptyData') : biographyData.totalMonsters} tone="crimson" tooltip={t('insight.bio.totalMonstersTooltip')} />
                <PillStatLabel icon={<StatGlyph glyph="bio-normal" />} label={t('insight.bio.normalKills')} value={bioNormalKills === undefined ? t('common.emptyData') : bioNormalKills} tone="bronze" tooltip={t('insight.bio.normalKillsTooltip')} />
                <PillStatLabel icon={<StatGlyph glyph="bio-elite" />} label={t('insight.bio.eliteKills')} value={bioEliteKills === undefined ? t('common.emptyData') : bioEliteKills} tone="gold" tooltip={t('insight.bio.eliteKillsTooltip')} />
                <PillStatLabel icon={<StatGlyph glyph="bio-boss" />} label={t('insight.bio.bossKills')} value={bioBossKills === undefined ? t('common.emptyData') : bioBossKills} tone="crimson" tooltip={t('insight.bio.bossKillsTooltip')} />
              </div>
            </div>

            <div className="insight-pill-group">
              <h4 className="insight-pill-group-title">{t('insight.bio.groupRivalry')}</h4>
              <div className="insight-pill-group-items">
                <PillStatLabel icon={<StatGlyph glyph="bio-pvp-win" />} label={t('insight.bio.playersDefeated')} value={duelPlayersDefeated === null ? t('common.emptyData') : biographyData.playersDefeated} tone="emerald" tooltip={t('insight.bio.playersDefeatedTooltip')} />
                <PillStatLabel icon={<StatGlyph glyph="bio-pvp-loss" />} label={t('insight.bio.totalDefeats')} value={bioCombatLosses === undefined ? t('common.emptyData') : biographyData.totalDefeats} tone="crimson" tooltip={t('insight.bio.totalDefeatsTooltip')} />
              </div>
            </div>

            <div className="insight-pill-group">
              <h4 className="insight-pill-group-title">{t('insight.bio.groupCultivation')}</h4>
              <div className="insight-pill-group-items">
                <PillStatLabel icon={<StatGlyph glyph="bio-cultivation" />} label={t('insight.bio.cultivation')} value={bioCultivationSeconds === undefined ? t('common.emptyData') : t('insight.bio.cultivationValue', { hours: formatNumber(biographyData.cultivationHours) })} tone="gold" />
                <PillStatLabel icon={<StatGlyph glyph="bio-lifespan" />} label={t('insight.bio.lifespan')} value={bioAgeYears === undefined || bioLifespanYears === undefined ? t('common.emptyData') : t('insight.bio.lifespanValue', { age: formatNumber(bioAgeYears), lifespan: formatNumber(bioLifespanYears) })} tone="emerald" tooltip={t('insight.bio.lifespanTooltip')} />
              </div>
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 6: 特质 (展现当前装配特质与容量仪表盘)                                     */}
        {/* ========================================================================= */}
        {activeTab === 'traits' && (
          <div className="insight-panel insight-panel--traits">
            {/* 顶部特质容量横条 */}
            <div className="insight-traits-capacity-card">
              <div className="insight-traits-capacity-info">
                <span className="insight-traits-capacity-title">{t('insight.traits.capacityLabel')}</span>
                <strong className={equippedTraitCost > traitCapacity ? 'tone-danger' : 'tone-gold'}>
                  {equippedTraitCost} / {traitCapacity} {t('insight.traits.pointUnit')}
                  {traitCapacity >= equippedTraitCost && (
                    <span className="insight-traits-capacity-remain">
                      {' '}({t('insight.traits.remainLabel', { count: traitCapacity - equippedTraitCost })})
                    </span>
                  )}
                </strong>
              </div>
              <div className="insight-traits-progress-bar">
                <div
                  className={`insight-traits-progress-fill ${equippedTraitCost > traitCapacity ? 'is-overflow' : ''}`}
                  style={{ width: `${Math.min(100, (equippedTraitCost / Math.max(1, traitCapacity)) * 100)}%` }}
                />
              </div>
            </div>

            {/* 已装配特质列表 */}
            <div className="insight-traits-section">
              <h3 className="insight-traits-section-title">
                {t('insight.traits.equippedListTitle')}
                <span className="insight-traits-section-count">({equippedTraits.length})</span>
              </h3>
              {equippedTraits.length === 0 ? (
                <div className="nearby-empty insight-traits-empty">
                  <p>{t('insight.traits.noneEquippedTip')}</p>
                </div>
              ) : (
                <div className="insight-traits-bar-list">
                  {equippedTraits.map(item => (
                    <TraitBarItem
                      actionLabel={t('insight.traits.unequipBtn')}
                      def={item.def}
                      exp={item.exp}
                      isEquipped
                      key={item.id}
                      level={item.level}
                      mode="insight"
                      onToggleTrait={handleToggleTrait}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* 已解锁特质列表 */}
            <div className="insight-traits-section">
              <h3 className="insight-traits-section-title">
                {t('insight.traits.unlockedListTitle')}
                <span className="insight-traits-section-count">
                  ({isTraitTagFilterActive ? `${filteredUnlockedTraits.length} / ${unlockedTraits.length}` : unlockedTraits.length})
                </span>
              </h3>
              {unlockedTraits.length > 0 && traitCatalog && (
                <div className="filter-bar insight-traits-filter-bar" role="toolbar" aria-label={t('insight.traits.filterAria')}>
                  <label className="filter-grade-field">
                    <span className="filter-label">{t('app.traitTags.mainLabel')}</span>
                    <select
                      aria-label={t('app.traitTags.mainLabel')}
                      className="filter-grade-select"
                      value={effectiveTraitMainTag}
                      onChange={event => setTraitMainTagFilter(event.target.value)}
                    >
                      <option value="all">{t('insight.traits.filterAll')}</option>
                      {traitCatalog.activeMainTagIds.map(id => (
                        <option key={id} value={id}>{traitMainTagLabel(t, id)}</option>
                      ))}
                    </select>
                  </label>
                  <label className="filter-grade-field">
                    <span className="filter-label">{t('app.traitTags.secondaryLabel')}</span>
                    <select
                      aria-label={t('app.traitTags.secondaryLabel')}
                      className="filter-grade-select"
                      value={effectiveTraitSecondaryTag}
                      onChange={event => setTraitSecondaryTagFilter(event.target.value)}
                    >
                      <option value="all">{t('insight.traits.filterAll')}</option>
                      {traitCatalog.secondaryTags.map(tag => (
                        <option key={tag.id} value={tag.id}>{traitSecondaryTagLabel(t, tag)}</option>
                      ))}
                    </select>
                  </label>
                  {isTraitTagFilterActive && (
                    <button
                      className="ghost-button insight-traits-filter-reset"
                      onClick={() => {
                        setTraitMainTagFilter('all')
                        setTraitSecondaryTagFilter('all')
                      }}
                      type="button"
                    >
                      {t('insight.traits.resetFilterBtn')}
                    </button>
                  )}
                </div>
              )}
              {unlockedTraits.length === 0 ? (
                <div className="nearby-empty insight-traits-empty">
                  <p>{t('insight.traits.noneUnlockedTip')}</p>
                </div>
              ) : filteredUnlockedTraits.length === 0 ? (
                <div className="nearby-empty insight-traits-empty insight-traits-empty--filtered">
                  <p>{t('insight.traits.noMatchedTip')}</p>
                </div>
              ) : (
                <div className="insight-traits-bar-list">
                  {filteredUnlockedTraits.map(item => {
                    const isEquipped = equippedTraitIdSet.has(item.id)
                    const conflictId = !isEquipped ? findMutuallyExclusiveTrait(traitIds ?? [], item.id) : null
                    const canEquip = isEquipped || (conflictId === null && equippedTraitCost + item.def.cost <= traitCapacity)
                    return (
                      <TraitBarItem
                        actionLabel={isEquipped ? t('insight.traits.unequipBtn') : t('insight.traits.equipBtn')}
                        def={item.def}
                        disabled={!isEquipped && !canEquip}
                        exp={item.exp}
                        isEquipped={isEquipped}
                        key={item.id}
                        level={item.level}
                        mode="insight"
                        onToggleTrait={handleToggleTrait}
                      />
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 开天门阵盘：叩天门满修后由此取得五行灵根，入天门后方可继续突破 */}
      {isHeavenGateModalOpen && (
        <HeavenGateModal
          open={isHeavenGateModalOpen}
          rolled={heavenGateRolled}
          confirmed={heavenGateConfirmed}
          entered={heavenGateEntered}
          rerollCount={heavenGateRerollCount}
          foundation={foundation ?? 0}
          expToNext={authoritativeExpToNext}
          rerollCostPlain={Math.max(1, Math.round(authoritativeExpToNext * 0.25))}
          rerollCostPill={Math.max(1, Math.round(authoritativeExpToNext * 0.05))}
          reverseFatePillCount={reverseFatePillCount}
          onRoll={() => gameClient.sendCommand('progression.heaven_gate', { action: 'roll' })}
          onAllocate={values => gameClient.sendCommand('progression.heaven_gate', {
            action: 'allocate',
            metal: values.metal,
            wood: values.wood,
            water: values.water,
            fire: values.fire,
            earth: values.earth,
          })}
          onEnter={values => {
            gameClient.sendCommand('progression.heaven_gate', {
              action: 'enter',
              metal: values.metal,
              wood: values.wood,
              water: values.water,
              fire: values.fire,
              earth: values.earth,
            })
            setIsHeavenGateModalOpen(false)
          }}
          onAccept={values => {
            gameClient.sendCommand('progression.heaven_gate', {
              action: 'accept',
              metal: values.metal,
              wood: values.wood,
              water: values.water,
              fire: values.fire,
              earth: values.earth,
            })
          }}
          onDiscard={() => {
            gameClient.sendCommand('progression.heaven_gate', {
              action: 'discard',
            })
          }}
          onReroll={usePill => gameClient.sendCommand('progression.heaven_gate', { action: 'reroll', usePill })}
          onClose={() => setIsHeavenGateModalOpen(false)}
        />
      )}
      {/* 破境突破二次确认弹窗：确认后才发送突破命令，发送即关闭（突破后预览已失效） */}
      <BreakthroughConfirmModal
        open={isBreakthroughModalOpen && !breakthroughCapped}
        currentRealmLevel={rawRealmLevel}
        onConfirm={() => {
          gameClient.sendCommand('progression.breakthrough', {})
          setIsBreakthroughModalOpen(false)
        }}
        onClose={() => setIsBreakthroughModalOpen(false)}
      />
      {/* 半步金丹满修为：选择 / 重新选择金丹道途弹窗（含二次确认） */}
      <JindanChoosePathModal
        isReselect={Boolean(jindanSelectedPathId)}
        onClose={() => setIsJindanChooseModalOpen(false)}
        open={isJindanChooseModalOpen}
      />
      {/* 半步金丹满修为：渡劫二次确认弹窗（确认后置顶加入队列并切入战场） */}
      <JindanTribulationConfirmModal
        expFull={expFull}
        initialPathId={jindanSelectedPathId}
        onClose={() => setIsJindanTribulationModalOpen(false)}
        open={isJindanTribulationModalOpen}
      />
      {/* 半步金丹满修为：击破至少 1 重后解锁的突破凝丹二次确认弹窗 */}
      <JindanCondenseConfirmModal
        onClose={() => setIsJindanCondenseModalOpen(false)}
        open={isJindanCondenseModalOpen}
        pathId={jindanSelectedPathId}
      />
    </section>
  )
})

const TotalSpiritTooltipValue = memo(function TotalSpiritTooltipValue(): React.JSX.Element {
  const totalSpirit = useGameStore(state => Math.floor(state.stats.lifetimeExperience ?? 0))
  return <strong className="unit-number-tooltip-split">{formatChineseSplitNumber(totalSpirit)}</strong>
})
