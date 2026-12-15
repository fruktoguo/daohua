import type { PillTone } from '../components/PillLabel'
import { getT, useI18nStore } from '../i18n'

/** 开启金丹渡劫与突破前置的境界等级：Lv.42 半步金丹 */
export const JINDAN_REALM_LEVEL = 42

/** 内测内容闸门顺延目标：Lv.54 半步元婴（元婴篇章开放前暂止于此） */
export const HALF_STEP_YUANYING_REALM_LEVEL = 54

/** 金丹最高品阶（九品封顶，对应九重劫云） */
export const JINDAN_MAX_GRADE = 9

/** 鸿钧道途唯一 ID（提供额外特质点数容量上限） */
export const JINDAN_HONGJUN_PATH_ID = 'jindan.hongjun'

/** 金丹道行评分每品权重（仅计最高已证单丹品阶，九品封顶 +45 分） */
export const JINDAN_VALUATION_PER_MAX_GRADE = 5

/** 金丹四脉分类 */
export type JindanPulseId = 'offense' | 'swift' | 'defense' | 'mystic'

/** 十五道途前端完整元数据（严格对齐 Domain.Player.JindanRules 与 JindanTribulationRules） */
export interface JindanPathMeta {
  readonly id: string
  /** 所属脉系 */
  readonly pulse: JindanPulseId
  /** 修仙色调（对应 PillTone） */
  readonly tone: PillTone
  /** 定位方向短标（i18n key 后缀） */
  readonly slug: string
  /** 是否独立乘区（true 表示独立乘区比例；false 表示特殊点数或特质容量） */
  readonly isIndependentMultiplier: boolean
  /** 每品数值幅度（独立乘区为百分比整数如 5 表示 +5%/品；点数为每品点数；鸿钧为 2 且九品 +4 凑 20） */
  readonly perGradeAmount: number
  /** 满九品汇总值 */
  readonly maxGradeAmount: number
}

/** 全量 15 大金丹道途有序清单（按攻伐/疾行/镇守/奇道四脉排列） */
export const JINDAN_PATH_METAS: readonly JindanPathMeta[] = [
  // 攻伐脉（5）
  { id: 'jindan.qisha', pulse: 'offense', tone: 'crimson', slug: 'qisha', isIndependentMultiplier: false, perGradeAmount: 5, maxGradeAmount: 45 },
  { id: 'jindan.taixu', pulse: 'offense', tone: 'purple', slug: 'taixu', isIndependentMultiplier: false, perGradeAmount: 5, maxGradeAmount: 45 },
  { id: 'jindan.wanfa', pulse: 'offense', tone: 'violet', slug: 'wanfa', isIndependentMultiplier: false, perGradeAmount: 5, maxGradeAmount: 45 },
  { id: 'jindan.wuji', pulse: 'offense', tone: 'gold', slug: 'wuji', isIndependentMultiplier: false, perGradeAmount: 4, maxGradeAmount: 36 },
  { id: 'jindan.tianzhu', pulse: 'offense', tone: 'amber', slug: 'tianzhu', isIndependentMultiplier: true, perGradeAmount: 5, maxGradeAmount: 45 },
  // 疾行脉（2）
  { id: 'jindan.liuguang', pulse: 'swift', tone: 'sky', slug: 'liuguang', isIndependentMultiplier: false, perGradeAmount: 4, maxGradeAmount: 36 },
  { id: 'jindan.qianren', pulse: 'swift', tone: 'teal', slug: 'qianren', isIndependentMultiplier: false, perGradeAmount: 5, maxGradeAmount: 45 },
  // 镇守脉（6）
  { id: 'jindan.xumi', pulse: 'defense', tone: 'bronze', slug: 'xumi', isIndependentMultiplier: true, perGradeAmount: 4, maxGradeAmount: 36 },
  { id: 'jindan.buxiu', pulse: 'defense', tone: 'silver', slug: 'buxiu', isIndependentMultiplier: false, perGradeAmount: 4, maxGradeAmount: 36 },
  { id: 'jindan.taxu', pulse: 'defense', tone: 'cyan', slug: 'taxu', isIndependentMultiplier: true, perGradeAmount: 6, maxGradeAmount: 54 },
  { id: 'jindan.changsheng', pulse: 'defense', tone: 'emerald', slug: 'changsheng', isIndependentMultiplier: true, perGradeAmount: 5, maxGradeAmount: 45 },
  { id: 'jindan.qinghua', pulse: 'defense', tone: 'jade', slug: 'qinghua', isIndependentMultiplier: false, perGradeAmount: 6, maxGradeAmount: 54 },
  { id: 'jindan.tianshang', pulse: 'defense', tone: 'indigo', slug: 'tianshang', isIndependentMultiplier: false, perGradeAmount: 5, maxGradeAmount: 45 },
  // 奇道脉（2）
  { id: 'jindan.cangming', pulse: 'mystic', tone: 'qi', slug: 'cangming', isIndependentMultiplier: true, perGradeAmount: 6, maxGradeAmount: 54 },
  { id: 'jindan.hongjun', pulse: 'mystic', tone: 'gold', slug: 'hongjun', isIndependentMultiplier: false, perGradeAmount: 2, maxGradeAmount: 20 },
]

export const JINDAN_PATH_META_MAP: ReadonlyMap<string, JindanPathMeta> = new Map(
  JINDAN_PATH_METAS.map(item => [item.id, item]),
)

/** 查询指定道途的静态元数据 */
export function getJindanPathMeta(pathId: string | null | undefined): JindanPathMeta | null {
  if (!pathId) return null
  return JINDAN_PATH_META_MAP.get(pathId) ?? null
}

/** 获取指定道途的本地化名称 */
export function getJindanPathName(pathId: string | null | undefined): string {
  const meta = getJindanPathMeta(pathId)
  if (!meta) return ''
  return getT()(`insight.jindan.pathName.${meta.slug}`)
}

/** 格式化品阶显示（1..9 → 一品..九品） */
export function formatJindanGradeZh(grade: number): string {
  const g = Math.max(0, Math.min(JINDAN_MAX_GRADE, Math.trunc(grade)))
  if (g < 1) return getT()('insight.jindan.unprovenShort')
  return getT()(`insight.jindan.gradeLabel.g${g}`)
}

/** 格式化标准金丹道果称号：`丹成九品·天诛`；未结丹返回空串 */
export function formatJindanTitle(pathId: string | null | undefined, grade: number): string {
  const meta = getJindanPathMeta(pathId)
  const g = Math.max(0, Math.min(JINDAN_MAX_GRADE, Math.trunc(grade)))
  if (!meta || g < 1) return ''
  const t = getT()
  return t('insight.jindan.titleFormat', {
    grade: t(`insight.jindan.gradeLabel.g${g}`),
    name: t(`insight.jindan.pathName.${meta.slug}`),
  })
}

/**
 * 解析金丹道果称号展示文本：优先通过本地化词典计算 `formatJindanTitle(pathId, grade)`，
 * 外语态下绝不回退服务端硬编码中文 `serverTitle`。
 */
export function resolveJindanDisplayTitle(
  pathId: string | null | undefined,
  grade: number | null | undefined,
  serverTitle?: string | null,
): string {
  if (pathId && typeof grade === 'number' && Number.isFinite(grade) && grade >= 1) {
    const localized = formatJindanTitle(pathId, grade)
    if (localized) return localized
  }
  if (useI18nStore.getState().locale !== 'zh-CN') return ''
  return typeof serverTitle === 'string' ? serverTitle.trim() : ''
}

/**
 * 提取渡劫队列条目关联的金丹道途 ID（服务端将道途 ID 写入 `expedition.tribulationPathId` 与 `targetItemId`）。
 * 非已知金丹道途 ID 时返回 null。
 */
export function resolveTribulationQueuePathId(entry: {
  executionKind?: string | null
  targetItemId?: string | null
  expedition?: { tribulationPathId?: string | null } | null
}): string | null {
  const candidate = entry.expedition?.tribulationPathId || entry.targetItemId
  if (!candidate) return null
  return getJindanPathMeta(candidate) ? candidate : null
}

/** 计算当前激活金丹提供的额外特质点数上限（仅「鸿钧」生效：1~8 品 +2/品，9 品凑整 +20 点） */
export function resolveJindanExtraTraitCapacity(
  activePathId: string | null | undefined,
  pathGrades: Readonly<Record<string, number>> | null | undefined,
): number {
  if (activePathId !== JINDAN_HONGJUN_PATH_ID || !pathGrades) return 0
  const raw = pathGrades[activePathId]
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1) return 0
  const g = Math.min(JINDAN_MAX_GRADE, Math.trunc(raw))
  return g >= JINDAN_MAX_GRADE ? 20 : g * 2
}

/** 按已知激活品阶计算额外特质容量 */
export function resolveJindanExtraTraitCapacityByGrade(
  activePathId: string | null | undefined,
  activeGrade: number,
): number {
  if (activePathId !== JINDAN_HONGJUN_PATH_ID || activeGrade < 1) return 0
  const g = Math.min(JINDAN_MAX_GRADE, Math.trunc(activeGrade))
  return g >= JINDAN_MAX_GRADE ? 20 : g * 2
}

/** 判定当前是否允许发起金丹渡劫（与服务端 JindanRules.CanInitiateTribulation 同口径） */
export function canInitiateJindanTribulation(
  realmLevel: number,
  hasAnyGrade: boolean,
  expFull: boolean,
): boolean {
  if (realmLevel < JINDAN_REALM_LEVEL) return false
  if (realmLevel > JINDAN_REALM_LEVEL || hasAnyGrade) return true
  return expFull
}

/** 判定 Lv.42 半步金丹满修为时是否应把突破按钮切换为「凝成金丹」引导按钮 */
export function shouldShowCondenseJindanForBreakthrough(
  realmLevel: number,
  hasAnyGrade: boolean,
  expFull: boolean,
): boolean {
  return realmLevel === JINDAN_REALM_LEVEL && !hasAnyGrade && expFull
}

/** 获取指定重数对应的劫云名称（1..9） */
export function getTribulationCloudName(waveNumber: number): string {
  const w = Math.max(1, Math.min(JINDAN_MAX_GRADE, Math.trunc(waveNumber)))
  return getT()(`insight.jindan.cloudName.w${w}`)
}

/** 获取指定道途的综合已渡重数（已正式证得品阶与待凝丹已渡重数取较大值，0..9） */
export function resolveJindanEffectiveWave(
  pathId: string | null | undefined,
  pathGrades: Readonly<Record<string, number>> | null | undefined,
  pendingWaves: Readonly<Record<string, number>> | null | undefined,
): number {
  if (!pathId) return 0
  const g = pathGrades?.[pathId] ?? 0
  const p = pendingWaves?.[pathId] ?? 0
  const raw = Math.max(
    typeof g === 'number' && Number.isFinite(g) ? Math.trunc(g) : 0,
    typeof p === 'number' && Number.isFinite(p) ? Math.trunc(p) : 0,
  )
  return Math.max(0, Math.min(JINDAN_MAX_GRADE, raw))
}

/** 计算已证道途中的最高品阶（未结丹返回 0） */
export function resolveJindanMaxGrade(pathGrades: Readonly<Record<string, number>> | null | undefined): number {
  if (!pathGrades) return 0
  let max = 0
  for (const val of Object.values(pathGrades)) {
    if (typeof val === 'number' && Number.isFinite(val) && val > max) {
      max = Math.min(JINDAN_MAX_GRADE, Math.trunc(val))
    }
  }
  return max
}
