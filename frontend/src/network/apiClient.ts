import { registerBaseAttributeAnchors, type BaseAttributeAnchor } from '../game/combatConstants'
import type { ActionDefinition, AuctionLot, BuildingDefinition, CombatAbilityDefinition, CombatAttributes, CombatBuffEntry, CombatEncounterDefinition, CombatEquipmentDefinition, DungeonDefinition, ExpeditionPhase, ItemDefinition, MapNodeBuilding, MarketBook, MarketItemStats, MarketNpcOffer, MarketNpcOfferSettleResult, MarketNpcOfferSummary, MarketOrder, MarketVariantSummary, PlayerDuelRecordsResponseDto, ShopState, TriggerBuffOption, TriggerSpec, WorldMapDefinition } from '../game/types'
import { mapCombatAttributes, mapCombatBuffs } from './snapshot'
import type { SimulatorEnvironmentDto, SimulatorProfileDto } from '../game/simulator/simulatorTypes'
import {
  createRequestId,
  type AcceptQuestionCommentResponseDto,
  type CheckinClaimResponseDto,
  type CheckinStatusDto,
  type ForumBoard,
  type ForumCommentDto,
  type ForumSummaryDto,
  type GuideListResponseDto,
  type GuidePostDetailDto,
  type GuidePostUpsertPayload,
  type LeaderboardIndexDto,
  type LeaderboardSnapshotDto,
  type MailClaimResponseDto,
  type MailDeleteResponseDto,
  type MailDetailResponseDto,
  type MailListResponseDto,
  type MailReadResponseDto,
  type MailSummaryDto,
  type RedeemCodeResponseDto,
  type SetGuideLikeResponseDto,
  type TipForumCommentMeritResponseDto,
  type TipGuidePostResponseDto,
  type UnlockPlayerLoadoutResponseDto,
} from './protocol'
import { isExternalLocaleActive } from '../game/entityNames'
import { getT, type TFunction } from '../i18n'
import { getApiUrl, getHttpBase } from './apiUrl'
import { getReplyHelloId, getSessionAccount, getSessionGeneration } from './sessionState'

export { getApiUrl, getHttpBase }

/** API 请求的最大等待时间，避免网络半断开时页面永久停留在加载态。 */
const REQUEST_TIMEOUT_MS = 15_000

function startTimeout(fn: () => void, ms: number): ReturnType<typeof globalThis.setTimeout> {
  return typeof window !== 'undefined' ? window.setTimeout(fn, ms) : globalThis.setTimeout(fn, ms)
}

function stopTimeout(id: ReturnType<typeof globalThis.setTimeout>): void {
  if (typeof window !== 'undefined') window.clearTimeout(id as unknown as number)
  else globalThis.clearTimeout(id)
}

interface CatalogSections {
  actions: ActionDefinition[]
  maps: WorldMapDefinition[]
  encounters: CombatEncounterDefinition[]
  dungeons: DungeonDefinition[]
  items: ItemDefinition[]
  equipment: CombatEquipmentDefinition[]
  'base-attributes': BaseAttributeAnchor[]
  abilities: CombatAbilityDefinition[]
  buildings: BuildingDefinition[]
  buffs: TriggerBuffOption[]
  triggers: TriggerSpec
}

const sectionNames = [
  'actions', 'maps', 'encounters', 'dungeons', 'items', 'equipment',
  'base-attributes', 'abilities', 'buildings', 'buffs', 'triggers',
] as const satisfies readonly (keyof CatalogSections)[]

interface CatalogManifest {
  fingerprint: string
  revisions: Record<keyof CatalogSections, string>
}

interface CatalogBatch {
  manifest: CatalogManifest
  manifestTag: string
  sections: CatalogSections
}

const fingerprintHeader = 'X-Game-Data-Fingerprint'
let catalogBatch: CatalogBatch | null = null
let catalogRequest: AbortController | null = null

/** Hello 只使用最近一批通过校验的配表指纹，不从 HTTP 缓存验证器推断逻辑版本。 */
export function getCatalogFingerprint(): string | null {
  return catalogBatch?.manifest.fingerprint ?? null
}

function alignedManifest(manifest: CatalogManifest, fingerprint: string | null): boolean {
  return !!fingerprint && manifest?.fingerprint === fingerprint && sectionNames.every(name =>
    typeof manifest.revisions?.[name] === 'string' && manifest.revisions[name].length > 0)
}

function validSection(name: keyof CatalogSections, data: CatalogSections[keyof CatalogSections]): boolean {
  if (name !== 'triggers') return Array.isArray(data)
  return !!data && !Array.isArray(data) && Number.isInteger(data.maxTriggersPerList) && Number.isFinite(data.equalTolerance)
}

function loadCatalog(signal: AbortSignal, cache: 'no-cache' | 'reload'): Promise<CatalogBatch | null> {
  return requestWithTimeout('/api/v1/catalog/bootstrap', { signal, cache, credentials: 'omit' }, async response => {
    if (!response.ok) throw await parseError(response)
    const batch = await response.json() as CatalogBatch
    return alignedManifest(batch?.manifest, response.headers.get(fingerprintHeader))
      && typeof batch.manifestTag === 'string' && batch.manifestTag.length > 0
      && sectionNames.every(name => validSection(name, batch.sections?.[name])) ? batch : null
  })
}

/** 同页重登只校验清单。内存里的公开原表按修订号复用，不保存角色、驻地或本地化投影。 */
async function refreshCatalog(previous: CatalogBatch, signal: AbortSignal): Promise<CatalogBatch | null> {
  const update = await requestWithTimeout('/api/v1/catalog/manifest', {
    signal, cache: 'no-store', credentials: 'omit', headers: { 'If-None-Match': previous.manifestTag },
  }, async response => {
    const fingerprint = response.headers.get(fingerprintHeader)
    const manifestTag = response.headers.get('ETag')
    if (response.status === 304) return manifestTag && fingerprint === previous.manifest.fingerprint ? previous : null
    if (!response.ok) throw await parseError(response)
    const manifest = await response.json() as CatalogManifest
    return manifestTag && alignedManifest(manifest, fingerprint) ? { manifest, manifestTag } : null
  })
  if (!update) return null
  if (update === previous) return previous
  signal.throwIfAborted()
  const { manifest, manifestTag } = update
  const changed = sectionNames.filter(name => manifest.revisions[name] !== previous.manifest.revisions[name])
  // 全部失效也交给外层唯一一次整包重载，避免再发一轮逐表请求。
  if (changed.length === sectionNames.length) return null
  const sections = { ...previous.sections }
  const valid = await Promise.all(changed.map(name => requestWithTimeout(`/api/v1/catalog/${name}`, {
    signal, cache: 'no-cache', credentials: 'omit',
  }, async response => {
    if (!response.ok) throw await parseError(response)
    const data = await response.json() as CatalogSections[typeof name]
    if (response.headers.get(fingerprintHeader) !== manifest.fingerprint
      || response.headers.get('X-Game-Data-Revision') !== manifest.revisions[name]
      || !validSection(name, data)) return false
    Object.assign(sections, { [name]: data })
    return true
  })))
  return valid.every(Boolean) ? { manifest, manifestTag, sections } : null
}

// 原表跨登录复用，防止改名或插入个人节点污染下次登录。直接遍历 JSON，避免为每层对象再分配值数组。
function freezeCatalog(value: unknown): void {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) freezeCatalog(value[i])
  } else {
    const fields = value as Record<string, unknown>
    for (const key in fields) if (Object.hasOwn(fields, key)) freezeCatalog(fields[key])
  }
  Object.freeze(value)
}

/** 首登整包；缺头或混版仅强制重载一次，锚点、清单与配表全部就绪后才允许 Hello 使用新指纹。 */
export async function fetchGameCatalog(signal?: AbortSignal) {
  signal?.throwIfAborted()
  catalogRequest?.abort()
  const request = new AbortController()
  catalogRequest = request
  const abort = () => request.abort()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    let batch = catalogBatch ? await refreshCatalog(catalogBatch, request.signal) : await loadCatalog(request.signal, 'no-cache')
    request.signal.throwIfAborted()
    if (!batch) {
      batch = await loadCatalog(request.signal, 'reload')
      request.signal.throwIfAborted()
      if (!batch) throw new Error(getT()('common.net.catalogVersionMismatch'))
    }
    const { 'base-attributes': anchors, triggers, ...tables } = batch.sections
    if (batch !== catalogBatch) {
      for (const name of sectionNames) {
        if (batch.sections[name] !== catalogBatch?.sections[name]) freezeCatalog(batch.sections[name])
      }
      registerBaseAttributeAnchors(anchors)
      catalogBatch = batch
    }
    return { ...tables, triggerSpec: triggers }
  } catch (error) {
    request.abort()
    throw error
  } finally {
    signal?.removeEventListener('abort', abort)
    if (catalogRequest === request) catalogRequest = null
  }
}

/**
 * 拉取全图节点公共建筑索引（nodeId → 建筑摘要），供大地图地点详情合并展示玩家建筑。
 * 动态共享数据、非配表目录，故不走 catalog 指纹缓存通道。
 */
export async function fetchNodeBuildingIndex(signal?: AbortSignal): Promise<Record<string, MapNodeBuilding[]>> {
  return requestJson<Record<string, MapNodeBuilding[]>>('/api/v1/world/node-buildings', { signal })
}

/** 按需拉取当前行动内的 PVP 斗法紧凑记录（WS 快照已剥离明细以节省流量）。 */
export async function fetchPlayerDuelRecords(
  playerId: string,
  signal?: AbortSignal,
): Promise<PlayerDuelRecordsResponseDto> {
  return requestJson<PlayerDuelRecordsResponseDto>(`/api/v1/players/${encodeURIComponent(playerId)}/duel-records`, { signal })
}

function parseNumericVariant(value: string | null, fallback: number): number {
  if (value === null) return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

/** 服务端错误响应体的宽松形态（RFC 7807 ProblemDetails 及自定义 code/message 变体） */
export interface ProblemDetailsLike {
  title?: string
  detail?: string
  code?: string
  message?: string
}

/** 保留接口错误码供调用方本地化；原有可读文案仍通过 message 提供。 */
export class ApiResponseError extends Error {
  readonly code: string | undefined
  readonly status: number | undefined

  constructor(message: string, code: string | undefined, status?: number) {
    super(message)
    this.code = code
    this.status = status
  }
}

async function parseError(response: Response): Promise<ApiResponseError> {
  let detail = `HTTP ${response.status}`
  let code: string | undefined
  try {
    const body = await response.json() as ProblemDetailsLike
    detail = body.detail || body.message || body.title || body.code || detail
    code = typeof body.code === 'string' ? body.code : typeof body.title === 'string' ? body.title : undefined
  } catch {
    // 非 JSON 错误只保留状态码或明确网关提示，避免把服务端 HTML 泄漏到 UI。
    if (response.status === 429) {
      detail = getT()('common.net.rateLimited')
      code = 'TOO_MANY_REQUESTS'
    } else if (response.status === 503) {
      detail = getT()('common.net.serverUpdating')
      code = 'SERVER_UPDATING'
    } else if (response.status === 502 || response.status === 504) {
      detail = getT()('common.net.serverUnavailable')
      code = 'SERVER_UNAVAILABLE'
    }
  }
  if (!code && response.status === 429) {
    code = 'TOO_MANY_REQUESTS'
  }
  return new ApiResponseError(detail, code, response.status)
}

const BUILTIN_API_ERROR_CODE_KEYS: Readonly<Record<string, string>> = {
  REQUEST_TIMEOUT: 'common.net.requestTimeout',
  TOO_MANY_REQUESTS: 'common.net.rateLimited',
  RATE_LIMITED: 'common.net.rateLimited',
  SERVER_UPDATING: 'common.net.serverUpdating',
  SERVER_UNAVAILABLE: 'common.net.serverUnavailable',
}

/**
 * 解析 REST API 异常为用户可读的本地化错误提示：
 * 1. 优先匹配 ApiResponseError / LeaderboardApiError 的结构化 code；
 * 2. 中文模式下允许回退服务端可读非空 message；
 * 3. 外语模式下未命中映射时统一回退 t(fallbackKey)，阻断服务端中文错误文案穿透。
 */
export function resolveApiErrorMessage(
  error: unknown,
  codeKeyMap: Readonly<Record<string, string>> | undefined,
  fallbackKey: string,
  t: TFunction = getT(),
): string {
  const rawCode = typeof error === 'object' && error !== null && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined
  const status = typeof error === 'object' && error !== null && 'status' in error && typeof (error as { status?: unknown }).status === 'number'
    ? (error as { status: number }).status
    : undefined
  const code = rawCode || (status === 429 ? 'TOO_MANY_REQUESTS' : undefined)
  const builtinKey = code ? BUILTIN_API_ERROR_CODE_KEYS[code] : undefined
  if (builtinKey) return t(builtinKey)
  const mappedKey = code && codeKeyMap ? codeKeyMap[code] : undefined
  if (mappedKey) {
    if (!isExternalLocaleActive() && error instanceof Error && error.message.includes('错误码：SEC-')) {
      return error.message
    }
    return t(mappedKey)
  }
  if (!isExternalLocaleActive() && error instanceof Error && error.message && !/^HTTP \d+$/.test(error.message)) {
    return error.message
  }
  return t(fallbackKey)
}

/**
 * 同源 JSON API 请求基座。
 * 默认携带 HttpOnly Cookie（credentials: include）、强制 JSON 头、15 秒超时中止，
 * 并转发调用方 AbortSignal；非 2xx 解析错误体抛出可读 Error，204 返回 undefined。
 */
export async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  return requestWithTimeout(path, init, async response => {
    if (!response.ok) throw await parseError(response)
    return response.status === 204 ? undefined as T : await response.json() as T
  })
}

/** 读取正文也在超时范围内，调用方按端点语义处理 304 与空正文。 */
async function requestWithTimeout<T>(path: string, init: RequestInit, read: (response: Response, signal: AbortSignal) => Promise<T>): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const controller = new AbortController()
  let timedOut = false
  const timeoutId = startTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT_MS)
  const forwardAbort = () => controller.abort()
  if (init.signal) {
    if (init.signal.aborted) controller.abort()
    else init.signal.addEventListener('abort', forwardAbort, { once: true })
  }
  try {
    const response = await fetch(getApiUrl(path), {
      ...init,
      signal: controller.signal,
      headers,
      credentials: init.credentials ?? 'include',
      cache: init.cache ?? (init.method && init.method !== 'GET' ? 'no-store' : 'no-cache'),
    })
    return await read(response, controller.signal)
  } catch (error) {
    if (timedOut) throw new ApiResponseError(getT()('common.net.requestTimeout'), 'REQUEST_TIMEOUT')
    throw error
  } finally {
    stopTimeout(timeoutId)
    init.signal?.removeEventListener('abort', forwardAbort)
  }
}

/**
 * HTTP 玩家命令通道（WebSocket 之外的兜底/管理面路径）。
 * requestId 同时放入信封顶层与 payload 内供服务端幂等关联；
 * expectedStateVersion 为乐观并发校验（0 表示不校验）。
 */
export function postPlayerCommand<TPayload extends object, TResult = unknown>(
  playerId: string,
  command: string,
  payload: TPayload,
  expectedStateVersion = 0,
  requestId = createRequestId(),
): Promise<TResult> {
  return requestJson<TResult>(`/api/v1/players/${encodeURIComponent(playerId)}/commands`, {
    method: 'POST',
    body: JSON.stringify({
      requestId,
      command,
      payload: { ...payload, requestId },
      expectedStateVersion,
    }),
  })
}

/**
 * 每个私有端点仅保留最近一份已映射结果。完整 URL 区分筛选条件，登录世代隔离重登。
 * 关闭浏览器持久缓存，304 只复用发起该次请求的基线，避免并发查询串用其他页面的数据。
 */
function createPrivatePollingReader<Dto, Result>() {
  let cached: { generation: number; path: string; sequence: number; etag: string | null; value: Result } | null = null
  let latest = 0
  return (path: string, signal: AbortSignal | undefined, project: (dto: Dto) => Result): Promise<Result> => {
    const generation = getSessionGeneration()
    if (cached?.generation !== generation) cached = null
    const baseline = cached?.path === path && cached.etag ? cached : null
    const sequence = ++latest
    const headers = new Headers()
    if (baseline?.etag) headers.set('If-None-Match', baseline.etag)
    return requestWithTimeout(path, { signal, headers, cache: 'no-store' }, async (response, requestSignal) => {
      const hit = response.status === 304 && baseline
      if (!hit && !response.ok) throw await parseError(response)
      const value = hit ? hit.value : project(await response.json() as Dto)
      if (requestSignal.aborted || generation !== getSessionGeneration()) throw new DOMException('', 'AbortError')
      if (cached?.path === path && cached.sequence > sequence) return cached.value
      if (sequence === latest) {
        cached = { generation, path, sequence, etag: hit ? hit.etag : response.headers.get('ETag'), value }
      }
      return value
    })
  }
}

interface MarketBookDto {
  assetId: string
  variant: string | null
  asks: MarketBook['asks']
  bids: MarketBook['bids']
  version: number
}

const readMarketBook = createPrivatePollingReader<MarketBookDto, MarketBook>()

/** 拉取指定标的盘口深度（wire 的 assetId/variant 映射为 itemId/enhancementLevel，version 映射为 sequence） */
export async function fetchMarketBook(
  itemId: string,
  enhancementLevel = 0,
  depth = 20,
  signal?: AbortSignal,
): Promise<MarketBook> {
  // 基础变体在服务端归一为空串：挂单 market.place 以 variant=null 落在 (itemId, "") 簿上，
  // 这里若发 "0" 会查询到一本不存在的幽灵盘口（还会向 _books 插入空簿），永远显示空深度。
  // 强化变体必须与钱包资产键同构发送 "+N"（EnhancementRules.ParseLevel 只认 '+' 前缀）。
  const query = new URLSearchParams({ assetId: itemId, depth: String(depth) })
  if (enhancementLevel > 0) query.set('variant', `+${enhancementLevel}`)
  return readMarketBook(`/api/v1/market/book?${query.toString()}`, signal, dto => ({
    itemId: dto.assetId,
    enhancementLevel: parseNumericVariant(dto.variant, enhancementLevel),
    asks: dto.asks,
    bids: dto.bids,
    activeOrderCount: dto.asks.reduce((count, level) => count + level.orderCount, 0)
      + dto.bids.reduce((count, level) => count + level.orderCount, 0),
    sequence: dto.version,
  }))
}

interface MarketVariantDto {
  variant: string | null
  bestAsk: number | null
  bestBid: number | null
}

const readMarketVariants = createPrivatePollingReader<MarketVariantDto[], MarketVariantSummary[]>()

/**
 * 拉取指定标的存在活动挂单（买或卖任一侧）的全部资产变体摘要。
 * 服务端只回有挂单的变体簿；variant 为 "+N"/null，经 parseNumericVariant 归一为强化等级（基础=0）。
 */
export async function fetchMarketVariants(itemId: string, signal?: AbortSignal): Promise<MarketVariantSummary[]> {
  const query = new URLSearchParams({ assetId: itemId })
  return readMarketVariants(`/api/v1/market/variants?${query.toString()}`, signal, rows => rows.map(row => ({
    enhancementLevel: parseNumericVariant(row.variant, 0),
    bestAsk: row.bestAsk,
    bestBid: row.bestBid,
  })))
}

interface MarketItemStatsDto {
  assetId: string
  variant: string | null
  referencePrice?: number | null
  bestAskPrice: number | null
  askQuantity: number
  bestBidPrice: number | null
  bidQuantity: number
  dayVolume: number
  weekVolume: number
}
/** 行情统计缓存键：`itemId|强化等级`，与服务端 (asset_id, variant) 变体簿一一对应（基础簿=0）。 */
export function marketStatsKey(itemId: string, enhancementLevel: number): string {
  return `${itemId}|${enhancementLevel}`
}

/**
 * 拉取全部品种行情统计（服务端 market.item_stats 小表全量读）。
 * 按 `itemId|level` 键入缓存，悬浮「市场价格」副卡渲染时 O(1) 查表、不再产生逐项请求。
 */
let cachedMarketStatsETag: string | null = null
let cachedMarketStatsMap: Record<string, MarketItemStats> | null = null
let cachedMarketStatsGeneration = -1

function mapMarketStatsRows(rows: readonly MarketItemStatsDto[]): Record<string, MarketItemStats> {
  const map: Record<string, MarketItemStats> = {}
  for (const row of rows) {
    const enhancementLevel = parseNumericVariant(row.variant, 0)
    map[marketStatsKey(row.assetId, enhancementLevel)] = {
      itemId: row.assetId,
      enhancementLevel,
      referencePrice: row.referencePrice ?? null,
      bestAskPrice: row.bestAskPrice,
      askQuantity: row.askQuantity,
      bestBidPrice: row.bestBidPrice,
      bidQuantity: row.bidQuantity,
      dayVolume: row.dayVolume,
      weekVolume: row.weekVolume,
    }
  }
  return map
}

/**
 * 带 If-None-Match 协商拉取全表行情：服务端返回 304 Not Modified 时直接返回 null，
 * 免除重复下载 JSON 正文与无变化的 Zustand 引用更新。
 */
export async function fetchMarketStatsIfModified(signal?: AbortSignal): Promise<Record<string, MarketItemStats> | null> {
  const generation = getSessionGeneration()
  if (generation !== cachedMarketStatsGeneration) {
    cachedMarketStatsGeneration = generation
    cachedMarketStatsETag = null
    cachedMarketStatsMap = null
  }
  const headers = new Headers({ Accept: 'application/json' })
  if (cachedMarketStatsETag && cachedMarketStatsMap !== null) {
    headers.set('If-None-Match', cachedMarketStatsETag)
  }
  return requestWithTimeout('/api/v1/market/stats', { method: 'GET', headers, signal }, async (response, requestSignal) => {
    if (response.status === 304 && cachedMarketStatsMap !== null) {
      return null
    }
    if (!response.ok) throw await parseError(response)
    const rows = (await response.json()) as MarketItemStatsDto[]
    // 同一账号重连不更换登录世代。被旧连接取消的请求即使迟到，也不能改写新连接的 ETag。
    if (requestSignal.aborted || generation !== getSessionGeneration()) return null
    const map = mapMarketStatsRows(rows)
    cachedMarketStatsETag = response.headers.get('ETag')
    cachedMarketStatsMap = map
    return map
  })
}

export async function fetchMarketStats(signal?: AbortSignal): Promise<Record<string, MarketItemStats>> {
  const generation = getSessionGeneration()
  const updated = await fetchMarketStatsIfModified(signal)
  if (updated !== null) return updated
  return cachedMarketStatsGeneration === generation ? (cachedMarketStatsMap ?? {}) : {}
}

/** wire 下发的挂单状态枚举（snake_case，经 mapMarketOrderStatus 归一化为前端 kebab-case） */
type MarketOrderStatusWire = 'active' | 'partially_filled' | 'filled' | 'cancelled' | 'expired'

interface MarketNpcOfferDto {
  orderId: string
  status: 'pending' | 'accepting'
  npcName: string
  side: 'buy' | 'sell'
  quotedPrice: number
  maxQuantity: number
  message: string
  createdAt: string
  expiresAt: string
  acceptedAt: string | null
  settleAt: string | null
  serverNow: string
}

interface MarketNpcOfferSettleDto {
  settled: boolean
  filledQuantity: number
  executionPrice: number
  message: string
  offer?: MarketNpcOfferDto | null
}

function mapMarketNpcOffer(dto: MarketNpcOfferDto | null | undefined, receivedAtMs: number): MarketNpcOffer | null {
  if (!dto) return null
  return {
    orderId: dto.orderId,
    status: dto.status,
    npcName: dto.npcName,
    side: dto.side,
    quotedPrice: dto.quotedPrice,
    maxQuantity: dto.maxQuantity,
    message: dto.message,
    createdAt: dto.createdAt,
    expiresAt: dto.expiresAt,
    acceptedAt: dto.acceptedAt,
    settleAt: dto.settleAt,
    serverNow: dto.serverNow,
    receivedAtMs,
  }
}

interface MarketOrderDto {
  orderId: string
  ownerId: string
  assetId: string
  variant: string | null
  side: 'buy' | 'sell'
  price: number
  originalQuantity: number
  remainingQuantity: number
  status: MarketOrderStatusWire
  sequence: number
  createdAt: string
  expiresAt: string | null
  npcOffer?: MarketNpcOfferDto | null
}

function mapMarketOrderStatus(status: MarketOrderStatusWire): MarketOrder['status'] {
  switch (status) {
    case 'active': return 'active'
    case 'partially_filled': return 'partially-filled'
    case 'filled': return 'filled'
    case 'cancelled': return 'cancelled'
    case 'expired': return 'expired'
  }
}

/** 拉取系统商店货架状态（商品、官价与当日限购进度）；价格与限购由服务端裁决，客户端只读 */
export async function fetchShopState(playerId: string, signal?: AbortSignal): Promise<ShopState> {
  const state = await requestJson<ShopState>(`/api/v1/players/${encodeURIComponent(playerId)}/shop`, { signal })
  return {
    dayIndex: state.dayIndex,
    weekIndex: state.weekIndex,
    offers: (state.offers ?? []).map(offer => ({
      offerId: offer.offerId,
      itemId: offer.itemId,
      unitPrice: offer.unitPrice,
      dailyLimit: offer.dailyLimit ?? null,
      purchasedToday: offer.purchasedToday ?? 0,
      weeklyLimit: offer.weeklyLimit ?? null,
      purchasedThisWeek: offer.purchasedThisWeek ?? 0,
      baseDailyLimit: offer.baseDailyLimit ?? null,
      baseWeeklyLimit: offer.baseWeeklyLimit ?? null,
    })),
  }
}

const readMarketOrders = createPrivatePollingReader<MarketOrderDto[], MarketOrder[]>()

function mapMarketOrders(rows: MarketOrderDto[]): MarketOrder[] {
  const receivedAtMs = Date.now()
  return rows.map(row => ({
    orderId: row.orderId,
    itemId: row.assetId,
    enhancementLevel: parseNumericVariant(row.variant, 0),
    side: row.side,
    price: row.price,
    originalQuantity: row.originalQuantity,
    remainingQuantity: row.remainingQuantity,
    filledQuantity: Math.max(0, row.originalQuantity - row.remainingQuantity),
    status: mapMarketOrderStatus(row.status),
    sequence: row.sequence,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    npcOffer: mapMarketNpcOffer(row.npcOffer, receivedAtMs),
  }))
}

/** 拉取指定玩家的全部挂单，附带云游散修传音议价。 */
export async function fetchMarketOrders(playerId: string, signal?: AbortSignal): Promise<MarketOrder[]> {
  return readMarketOrders(`/api/v1/players/${encodeURIComponent(playerId)}/market/orders`, signal, mapMarketOrders)
}

const auctionReaders = {
  guild: createPrivatePollingReader<AuctionLot[], AuctionLot[]>(),
  players: createPrivatePollingReader<AuctionLot[], AuctionLot[]>(),
  mine: createPrivatePollingReader<AuctionLot[], AuctionLot[]>(),
}

export async function fetchAuctionLots(source: 'guild' | 'players', signal?: AbortSignal): Promise<AuctionLot[]> {
  return auctionReaders[source](`/api/v1/auction/lots?source=${source}`, signal, rows => rows)
}

export async function fetchAuctionMine(playerId: string, signal?: AbortSignal): Promise<AuctionLot[]> {
  return auctionReaders.mine(`/api/v1/players/${encodeURIComponent(playerId)}/auction/mine`, signal, rows => rows)
}

export async function createAuctionLot(input: { requestId: string; assetId: string; variant: string; quantity: number; startingPrice: number; durationHours: number }): Promise<AuctionLot> {
  return requestJson<AuctionLot>('/api/v1/auction/lots', { method: 'POST', body: JSON.stringify(input) })
}

export async function bidAuctionLot(lotId: string, amount: number): Promise<AuctionLot> {
  return requestJson<AuctionLot>(`/api/v1/auction/lots/${encodeURIComponent(lotId)}/bids`, { method: 'POST', body: JSON.stringify({ amount }) })
}

/** 拉取玩家坊市云游散修传音议价红点摘要 */
export async function fetchMarketNpcOfferSummary(playerId: string, signal?: AbortSignal): Promise<MarketNpcOfferSummary> {
  return requestJson<MarketNpcOfferSummary>(`/api/v1/players/${encodeURIComponent(playerId)}/market/npc-offers/summary`, { signal })
}

/** 同意云游散修传音议价，开启 5 秒持续进度交割 */
export async function acceptMarketNpcOffer(orderId: string): Promise<MarketNpcOffer> {
  const dto = await requestJson<MarketNpcOfferDto>(`/api/v1/market/npc-offers/${encodeURIComponent(orderId)}/accept`, {
    method: 'POST',
  })
  return mapMarketNpcOffer(dto, Date.now())!
}

/** 到达 5 秒交割时刻后幂等触发云游散修最终交割 */
export async function settleMarketNpcOffer(orderId: string): Promise<MarketNpcOfferSettleResult> {
  const dto = await requestJson<MarketNpcOfferSettleDto>(`/api/v1/market/npc-offers/${encodeURIComponent(orderId)}/settle`, {
    method: 'POST',
  })
  const receivedAtMs = Date.now()
  return {
    settled: dto.settled,
    filledQuantity: dto.filledQuantity,
    executionPrice: dto.executionPrice,
    message: dto.message,
    offer: mapMarketNpcOffer(dto.offer, receivedAtMs),
  }
}

/** 婉拒云游散修传音议价，关闭红点并继续等待真实玩家 */
export async function declineMarketNpcOffer(orderId: string): Promise<void> {
  await requestJson<{ declined: boolean }>(`/api/v1/market/npc-offers/${encodeURIComponent(orderId)}/decline`, {
    method: 'POST',
  })
}

export function fetchSimulatorProfile(playerId: string, targetPlayerId?: string, signal?: AbortSignal): Promise<SimulatorProfileDto> {
  const query = targetPlayerId && targetPlayerId !== playerId ? `?targetPlayerId=${encodeURIComponent(targetPlayerId)}` : ''
  return requestJson<SimulatorProfileDto>(`/api/v1/players/${encodeURIComponent(playerId)}/simulator-profile${query}`, { signal })
}

export function fetchSimulatorEnvironment(playerId: string, signal?: AbortSignal): Promise<SimulatorEnvironmentDto> {
  return requestJson<SimulatorEnvironmentDto>(`/api/v1/players/${encodeURIComponent(playerId)}/simulator-environment`, { signal })
}

/** 服务端战内实时属性查询目标阵营。 */
export type CombatStatsSide = 'self' | 'ally' | 'enemy'

/** 服务端 `GET /api/v1/players/{playerId}/combat-stats` 返回的实时属性载荷。 */
export interface LiveCombatStatsResponse {
  side: CombatStatsSide
  index: number
  inCombat: boolean
  phase: ExpeditionPhase | null
  battleElapsedSeconds: number
  serverTimeUnixMilliseconds: number
  unit: {
    name: string
    playerId: string | null
    enemyId: string | null
    hitpoints: number
    maxHitpoints: number
    manapoints: number
    maxManapoints: number
    shield: number
    effectiveThreat: number
  }
  baseAttributes: CombatAttributes
  effectiveAttributes: CombatAttributes
  buffs: CombatBuffEntry[] | null
}

/**
 * 拉取玩家自身或当前战斗中指定盟友/敌怪的基础面板与战内实时折叠面板（点击瞬间权威快照）。
 * 脱战时 `inCombat` 为 false，`effectiveAttributes` 与外部固定面板口径一致。
 */
export async function fetchLiveCombatStats(
  playerId: string,
  options?: { side?: CombatStatsSide; index?: number },
  signal?: AbortSignal,
): Promise<LiveCombatStatsResponse> {
  const params = new URLSearchParams()
  if (options?.side && options.side !== 'self') params.set('side', options.side)
  if (options?.index !== undefined && options.index !== 0) params.set('index', String(options.index))
  const qs = params.toString()
  const url = `/api/v1/players/${encodeURIComponent(playerId)}/combat-stats${qs ? `?${qs}` : ''}`
  const raw = await requestJson<Record<string, unknown>>(url, { signal })
  const unit = (raw.unit ?? {}) as Record<string, unknown>
  return {
    side: (raw.side === 'ally' || raw.side === 'enemy' ? raw.side : 'self') as CombatStatsSide,
    index: typeof raw.index === 'number' && Number.isFinite(raw.index) ? raw.index : 0,
    inCombat: Boolean(raw.inCombat),
    phase: typeof raw.phase === 'string' ? raw.phase as ExpeditionPhase : null,
    battleElapsedSeconds: typeof raw.battleElapsedSeconds === 'number' && Number.isFinite(raw.battleElapsedSeconds) ? raw.battleElapsedSeconds : 0,
    serverTimeUnixMilliseconds: typeof raw.serverTimeUnixMilliseconds === 'number' && Number.isFinite(raw.serverTimeUnixMilliseconds) ? raw.serverTimeUnixMilliseconds : Date.now(),
    unit: {
      name: typeof unit.name === 'string' ? unit.name : '',
      playerId: typeof unit.playerId === 'string' ? unit.playerId : null,
      enemyId: typeof unit.enemyId === 'string' ? unit.enemyId : null,
      hitpoints: typeof unit.hitpoints === 'number' && Number.isFinite(unit.hitpoints) ? unit.hitpoints : 0,
      maxHitpoints: typeof unit.maxHitpoints === 'number' && Number.isFinite(unit.maxHitpoints) ? unit.maxHitpoints : 1,
      manapoints: typeof unit.manapoints === 'number' && Number.isFinite(unit.manapoints) ? unit.manapoints : 0,
      maxManapoints: typeof unit.maxManapoints === 'number' && Number.isFinite(unit.maxManapoints) ? unit.maxManapoints : 1,
      shield: typeof unit.shield === 'number' && Number.isFinite(unit.shield) ? unit.shield : 0,
      effectiveThreat: typeof unit.effectiveThreat === 'number' && Number.isFinite(unit.effectiveThreat) ? unit.effectiveThreat : 0,
    },
    baseAttributes: mapCombatAttributes(raw.baseAttributes, 'combat-stats.baseAttributes'),
    effectiveAttributes: mapCombatAttributes(raw.effectiveAttributes, 'combat-stats.effectiveAttributes'),
    buffs: mapCombatBuffs(raw.buffs, 'combat-stats.buffs'),
  }
}

/** 排行榜 HTTP 接口异常（保留 HTTP 状态码与服务端错误标题，便于 UI 精确区分 503 整点凝练等待态与 404/401） */
export class LeaderboardApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly retryAfterSeconds?: number

  constructor(message: string, status: number, code?: string, retryAfterSeconds?: number) {
    super(message)
    this.name = 'LeaderboardApiError'
    this.status = status
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
  }
}

interface LeaderboardEtagCacheEntry<T> {
  etag: string
  data: T
}

let leaderboardCacheViewerKey = ''
const leaderboardEtagCache = new Map<string, LeaderboardEtagCacheEntry<unknown>>()

async function fetchLeaderboardWithEtag<T>(
  path: string,
  viewerId: string,
  signal?: AbortSignal,
): Promise<T> {
  const requestGen = getSessionGeneration()
  if (viewerId !== leaderboardCacheViewerKey) {
    leaderboardCacheViewerKey = viewerId
    leaderboardEtagCache.clear()
  }

  const cached = leaderboardEtagCache.get(path) as LeaderboardEtagCacheEntry<T> | undefined
  const controller = new AbortController()
  let timedOut = false
  const timeoutId = startTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT_MS)
  const forwardAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', forwardAbort, { once: true })
  }

  const headers = new Headers()
  if (cached?.etag) headers.set('If-None-Match', cached.etag)

  try {
    const response = await fetch(getApiUrl(path), {
      method: 'GET',
      signal: controller.signal,
      headers,
      credentials: 'include',
      cache: 'no-cache',
    })
    if (response.status === 304 && cached) {
      return cached.data
    }
    if (!response.ok) {
      const retryRaw = response.headers.get('Retry-After')
      const retrySeconds = retryRaw ? Number.parseInt(retryRaw, 10) : undefined
      let message = getT()('common.net.requestFailedStatus', { status: response.status })
      let code: string | undefined
      try {
        const payload = await response.clone().json() as ProblemDetailsLike
        message = payload.detail ?? payload.message ?? payload.title ?? message
        code = typeof payload.code === 'string' ? payload.code : typeof payload.title === 'string' ? payload.title : undefined
      } catch {
        if (response.status === 429) {
          message = getT()('common.net.rateLimited')
          code = 'TOO_MANY_REQUESTS'
        } else if (response.status === 503) {
          message = getT()('common.net.serverUpdating')
          code = 'SERVER_UPDATING'
        } else if (response.status === 502 || response.status === 504) {
          message = getT()('common.net.serverUnavailable')
          code = 'SERVER_UNAVAILABLE'
        }
      }
      if (!code && response.status === 429) {
        code = 'TOO_MANY_REQUESTS'
      }
      throw new LeaderboardApiError(
        message,
        response.status,
        code,
        Number.isFinite(retrySeconds) ? retrySeconds : undefined,
      )
    }

    const data = await response.json() as T
    const etag = response.headers.get('ETag')
    const sessionPlayerId = getSessionAccount()?.playerId ?? ''
    if (
      etag
      && getSessionGeneration() === requestGen
      && leaderboardCacheViewerKey === viewerId
      && sessionPlayerId === viewerId
    ) {
      leaderboardEtagCache.set(path, { etag, data })
    }
    return data
  } catch (error) {
    if (timedOut) throw new ApiResponseError(getT()('common.net.requestTimeout'), 'REQUEST_TIMEOUT')
    throw error
  } finally {
    stopTimeout(timeoutId)
    signal?.removeEventListener('abort', forwardAbort)
  }
}

/** 拉取全服排行榜目录（12 张榜单元信息 + 当前与下一次整点刷新时间；支持 If-None-Match / 304 复用） */
export function fetchLeaderboardIndex(viewerId = '', signal?: AbortSignal): Promise<LeaderboardIndexDto> {
  return fetchLeaderboardWithEtag<LeaderboardIndexDto>('/api/v1/leaderboards', viewerId, signal)
}

/** 拉取指定全服排行榜 Top 50 与当前登录角色个人名次（含防串号 ETag / 304 复用） */
export function fetchLeaderboardBoard(
  boardId: string,
  viewerId = '',
  signal?: AbortSignal,
): Promise<LeaderboardSnapshotDto> {
  return fetchLeaderboardWithEtag<LeaderboardSnapshotDto>(
    `/api/v1/leaderboards/${encodeURIComponent(boardId)}`,
    viewerId,
    signal,
  )
}

/** 拉取玩家可见邮件列表（列表投影不含正文 body）与摘要计数 */
const readMailList = createPrivatePollingReader<MailListResponseDto, MailListResponseDto>()

export function fetchMailList(signal?: AbortSignal): Promise<MailListResponseDto> {
  return readMailList('/api/v1/mails', signal, list => list)
}

export function fetchMailSummary(signal?: AbortSignal): Promise<MailSummaryDto> {
  return requestJson<MailSummaryDto>('/api/v1/mails/summary', { signal, cache: 'no-store' })
}

/** 阅信和写操作的 HTTP 回执已包含摘要，避免向本连接再次推送并触发整箱刷新。 */
function requestMailChange<T>(path: string, method: 'GET' | 'POST' | 'DELETE', signal?: AbortSignal): Promise<T> {
  const hello = getReplyHelloId()
  return requestJson<T>(path, {
    method, signal, cache: 'no-store',
    headers: hello ? { 'X-DaoHua-Hello': hello } : undefined,
  })
}

/** 按需拉取单封邮件详情（首次打开未读邮件时服务端同步落库已读并返回最新摘要） */
export function fetchMailDetail(mailKey: string, signal?: AbortSignal): Promise<MailDetailResponseDto> {
  return requestMailChange(`/api/v1/mails/${encodeURIComponent(mailKey)}`, 'GET', signal)
}

/** 显式标记指定邮件为已读 */
export function markMailRead(mailKey: string): Promise<MailReadResponseDto> {
  return requestMailChange(`/api/v1/mails/${encodeURIComponent(mailKey)}/read`, 'POST')
}

/** 领取单封邮件全部附件（幂等 + Serializable 经济入账） */
export function claimMailAttachments(mailKey: string): Promise<MailClaimResponseDto> {
  return requestMailChange(`/api/v1/mails/${encodeURIComponent(mailKey)}/claim`, 'POST')
}

/** 一键领取当前所有可领邮件附件 */
export function claimAllMailAttachments(): Promise<MailClaimResponseDto> {
  return requestMailChange('/api/v1/mails/claim-all', 'POST')
}

/** 删除单封已无未领附件的邮件 */
export function deleteMail(mailKey: string): Promise<MailDeleteResponseDto> {
  return requestMailChange(`/api/v1/mails/${encodeURIComponent(mailKey)}`, 'DELETE')
}

/** 批量删除已读且无可领附件的邮件 */
export function deleteReadMails(): Promise<MailDeleteResponseDto> {
  return requestMailChange('/api/v1/mails/delete-read', 'POST')
}

/** 查询当前角色每日签到状态（含连续签到、当日可签状态与期望均值预览） */
export function fetchCheckinStatus(signal?: AbortSignal): Promise<CheckinStatusDto> {
  return requestJson<CheckinStatusDto>('/api/v1/checkin', { signal })
}

/** 领取今日每日签到绑定功德奖励（服务端原子入账与防重） */
export function claimDailyCheckin(): Promise<CheckinClaimResponseDto> {
  return requestJson<CheckinClaimResponseDto>('/api/v1/checkin/claim', {
    method: 'POST',
  })
}

/** 提交兑换码核销并直接入账背包 */
export function redeemGiftCode(code: string): Promise<RedeemCodeResponseDto> {
  return requestJson<RedeemCodeResponseDto>('/api/v1/redeem', {
    method: 'POST',
    body: JSON.stringify({ code }),
  })
}

/** 拉取道友论坛未读提问红点摘要 */
export function fetchForumSummary(signal?: AbortSignal): Promise<ForumSummaryDto> {
  return requestJson<ForumSummaryDto>('/api/v1/guides/summary', { signal })
}

// 首屏和详情各保留一份同登录世代的协商基线。翻页不挤掉首屏，详情即使未变也须让服务端核验权限并标记已读。
const readForumFirstPage = createPrivatePollingReader<GuideListResponseDto, GuideListResponseDto>()
const readForumDetail = createPrivatePollingReader<GuidePostDetailDto, GuidePostDetailDto>()

/** 拉取道友论坛指定板块列表（支持攻略/提问/Bug/交易及排序/状态/买卖筛选） */
export function fetchGuideList(
  sort: 'hot' | 'reward' | 'latest',
  mineOnly = false,
  limit = 50,
  offset = 0,
  signal?: AbortSignal,
  board: ForumBoard = 'guide',
  status = 'all',
  tradeSide = 'all',
): Promise<GuideListResponseDto> {
  const query = new URLSearchParams()
  if (board !== 'guide') query.set('board', board)
  if (sort !== (board === 'guide' ? 'hot' : 'latest')) query.set('sort', sort)
  if (status !== 'all') query.set('status', status)
  if (tradeSide !== 'all') query.set('tradeSide', tradeSide)
  if (mineOnly) query.set('mine', 'true')
  if (limit !== 50) query.set('limit', String(limit))
  if (offset !== 0) query.set('offset', String(offset))
  const search = query.toString()
  const path = search ? `/api/v1/guides?${search}` : '/api/v1/guides'
  return offset === 0
    ? readForumFirstPage(path, signal, page => page)
    : requestJson<GuideListResponseDto>(path, { signal, cache: 'no-store' })
}

/** 拉取单篇攻略详情（已解锁时服务端自动去重记录阅读） */
export function fetchGuideDetail(postId: string, signal?: AbortSignal): Promise<GuidePostDetailDto> {
  return readForumDetail(`/api/v1/guides/${encodeURIComponent(postId)}`, signal, detail => detail)
}

/** 发布新攻略（要求个人榜 Top 50 且当日未发帖） */
export function createGuidePost(payload: GuidePostUpsertPayload): Promise<GuidePostDetailDto> {
  return requestJson<GuidePostDetailDto>('/api/v1/guides', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/** 编辑本人已发布的攻略 */
export function updateGuidePost(postId: string, payload: GuidePostUpsertPayload): Promise<GuidePostDetailDto> {
  return requestJson<GuidePostDetailDto>(`/api/v1/guides/${encodeURIComponent(postId)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

/** 删除本人已发布的攻略（当日已耗额度不退回） */
export function deleteGuidePost(postId: string): Promise<{ deleted: boolean; postId: string }> {
  return requestJson<{ deleted: boolean; postId: string }>(`/api/v1/guides/${encodeURIComponent(postId)}`, {
    method: 'DELETE',
  })
}

/** 点赞或取消点赞攻略 */
export function setGuidePostLike(postId: string, liked: boolean): Promise<SetGuideLikeResponseDto> {
  return requestJson<SetGuideLikeResponseDto>(`/api/v1/guides/${encodeURIComponent(postId)}/like`, {
    method: 'POST',
    body: JSON.stringify({ liked }),
  })
}

/** 支付灵石永久解锁付费攻略正文 */
export function unlockGuidePost(postId: string, expectedPrice: number): Promise<GuidePostDetailDto> {
  return requestJson<GuidePostDetailDto>(`/api/v1/guides/${encodeURIComponent(postId)}/unlock`, {
    method: 'POST',
    body: JSON.stringify({ requestId: createRequestId(), expectedPrice }),
  })
}

/** 向攻略打赏灵石 */
export function tipGuidePost(postId: string, amount: number): Promise<TipGuidePostResponseDto> {
  return requestJson<TipGuidePostResponseDto>(`/api/v1/guides/${encodeURIComponent(postId)}/tip`, {
    method: 'POST',
    body: JSON.stringify({ requestId: createRequestId(), amount }),
  })
}

/** 在论坛帖子下发表评论（单条 1..300 字） */
export function createForumComment(postId: string, body: string): Promise<ForumCommentDto> {
  return requestJson<ForumCommentDto>(`/api/v1/guides/${encodeURIComponent(postId)}/comments`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
}

/** 删除本人未被采纳的论坛评论 */
export function deleteForumComment(postId: string, commentId: string): Promise<{ deleted: boolean; postId: string; commentId: string }> {
  return requestJson<{ deleted: boolean; postId: string; commentId: string }>(
    `/api/v1/guides/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
    { method: 'DELETE' },
  )
}

/** 提问帖主采纳回答并结帖（系统发 10 绑定功德且同两人每日限 1 次 + 可选流通功德打赏） */
export function acceptQuestionComment(
  postId: string,
  commentId: string,
  tipMeritAmount = 0,
): Promise<AcceptQuestionCommentResponseDto> {
  return requestJson<AcceptQuestionCommentResponseDto>(`/api/v1/guides/${encodeURIComponent(postId)}/accept`, {
    method: 'POST',
    body: JSON.stringify({ commentId, requestId: createRequestId(), tipMeritAmount }),
  })
}

/** 提问帖主向非本人回答单独打赏流通功德（严禁绑定功德，10% 系统手续费） */
export function tipForumCommentMerit(
  postId: string,
  commentId: string,
  amount: number,
): Promise<TipForumCommentMeritResponseDto> {
  return requestJson<TipForumCommentMeritResponseDto>(
    `/api/v1/guides/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}/tip-merit`,
    {
      method: 'POST',
      body: JSON.stringify({ requestId: createRequestId(), amount }),
    },
  )
}

/** 交易帖主手动切换关闭/开启状态 */
export function setTradePostStatus(postId: string, closed: boolean): Promise<GuidePostDetailDto> {
  return requestJson<GuidePostDetailDto>(`/api/v1/guides/${encodeURIComponent(postId)}/close`, {
    method: 'POST',
    body: JSON.stringify({ closed }),
  })
}

/** 支付灵石解锁查阅目标玩家的角色名片配装（维持至北京时间当日结束零点） */
export function unlockPlayerCardLoadout(
  targetPlayerId: string,
  expectedPrice: number,
): Promise<UnlockPlayerLoadoutResponseDto> {
  return requestJson<UnlockPlayerLoadoutResponseDto>(
    `/api/v1/players/${encodeURIComponent(targetPlayerId)}/unlock-loadout`,
    {
      method: 'POST',
      body: JSON.stringify({ requestId: createRequestId(), expectedPrice }),
    },
  )
}
