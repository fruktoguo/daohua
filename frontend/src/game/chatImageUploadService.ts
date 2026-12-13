import { getSessionGeneration } from '../network/sessionState.ts'
import { getApiUrl } from '../network/apiUrl.ts'
import { isCdnAssetUrl } from './cdnAssets.ts'
import { isExternalLocaleActive } from './entityNames.ts'
import { compressAnimatedGif } from './gifCompressor.ts'

/**
 * 传音图片与表情包压缩、分流上传及拉取服务
 *
 * 核心职责：
 * 1. 全类型自动压缩，硬性限制单张 ≤ 1 MB（静态图强制压缩，月卡会员通道 GIF 缩尺抽帧保动画，超限降级静态 WebP）；
 * 2. 双通道分流：
 *    - `mode: 'temp'`（聊天框复制粘贴发送 / 论坛与攻略插图）：一律走 1 小时临时游客图床；
 *    - `mode: 'sticker'`（添加到表情包 / 表情包面板上传 / 收藏过期重传）：有效月卡玩家且服务端启用托管时走
 *      `POST /api/v1/chat/image-upload`（200 MB FIFO 托管 + 5/分 60/时 120/天 频控），否则平滑回退临时游客图床；
 * 3. 提供浏览器 CORS 优先 + 服务端无状态防 SSRF 中继兜底的图片二进制拉取能力，
 *    配合本地 IndexedDB 强落盘与过期自动重传机制，无论临时 1 小时过期或 200 MB 顺序淘汰均可无缝自愈。
 */

const BEEIMG_GROUP_ENDPOINT = 'https://www.beeimg.cn/api/v2/group'
const BEEIMG_UPLOAD_ENDPOINT = 'https://www.beeimg.cn/api/v2/upload'
const MEMBER_CAPABILITY_ENDPOINT = '/api/v1/chat/image-upload/capability'
const MEMBER_UPLOAD_ENDPOINT = '/api/v1/chat/image-upload'

const GROUP_CACHE_TTL_MS = 10 * 60 * 1000
const CAPABILITY_CACHE_TTL_MS = 30 * 1000
const IMAGE_HOST_UPLOAD_TIMEOUT_MS = 30_000
const IMAGE_FETCH_TIMEOUT_MS = 10_000

/** 全通道单张图片硬性体积上限：1 MB */
export const MAX_CHAT_IMAGE_UPLOAD_BYTES = 1 * 1024 * 1024
const FALLBACK_GUEST_STORAGE_ID = '4'

export type ChatImageUploadMode = 'temp' | 'sticker'
export type ChatImageStorageTier = 'temp' | 'member'

export interface UploadChatImageOptions {
  /** 'temp' 走 1 小时临时游客图床；'sticker' 在有效月卡且服务端启用时走会员 200 MB 托管，否则回退临时图床 */
  mode?: ChatImageUploadMode
  /** 过期自愈重传时设为 true，要求服务端穿透既有 SHA-256 缓存重新上传 */
  forceReupload?: boolean
}

export interface ChatImageUploadCapability {
  enabled: boolean
  eligible: boolean
  monthlyCardActive: boolean
  maxFileBytes: number
  limits: {
    perMinute: number
    perHour: number
    perDay: number
  }
}

export type ChatImageUploadErrorCode =
  | 'EMPTY_IMAGE'
  | 'IMAGE_TOO_LARGE'
  | 'UNSUPPORTED_IMAGE_FORMAT'
  | 'CHAT_IMAGE_RATE_LIMITED'
  | 'UPLOAD_HOST_ERROR'
  | 'INVALID_UPLOAD_URL'

/** 传音图片上传结构化错误（携带稳定错误码与服务端限流提示文案）。 */
export class ChatImageUploadError extends Error {
  readonly code: ChatImageUploadErrorCode
  readonly detail?: string
  readonly window?: string
  readonly limit?: number
  readonly retryAfterSeconds?: number

  constructor(
    code: ChatImageUploadErrorCode,
    detail?: string,
    meta?: { window?: string; limit?: number; retryAfterSeconds?: number },
  ) {
    super(detail || code)
    this.name = 'ChatImageUploadError'
    this.code = code
    this.detail = detail
    this.window = meta?.window
    this.limit = meta?.limit
    this.retryAfterSeconds = meta?.retryAfterSeconds
  }
}

interface BeeimgGroupResponse {
  status: 'success' | 'error'
  data?: {
    group?: {
      options?: {
        max_upload_size?: number
        allow_file_types?: string[]
      }
    }
    storages?: Array<{
      id: number | string
      name?: string
    }>
  }
}

interface BeeimgUploadResponse {
  status: 'success' | 'error'
  message?: string
  data?: {
    public_url?: string
  }
}

interface MemberUploadApiResponse {
  url?: string
  sha256?: string
  mime?: string
  sizeBytes?: number
  storage?: string
  deduplicated?: boolean
  code?: string
  detail?: string
  window?: string
  limit?: number
  retryAfterSeconds?: number
}

export interface UploadChatImageResult {
  url: string
  sha256: string
  mime: string
  blob: Blob
  cached: boolean
  storage: ChatImageStorageTier
  transcodedFromGif?: boolean
}

const DEFAULT_ALLOWED_TYPES = ['jpg', 'jpeg', 'png'] as const
const MEMBER_ALLOWED_TYPES = new Set<string>(['webp', 'gif', 'png', 'jpg', 'jpeg'])

let cachedStorageId: string | null = null
let cachedMaxUploadBytes = MAX_CHAT_IMAGE_UPLOAD_BYTES
let cachedAllowedTypes = new Set<string>(DEFAULT_ALLOWED_TYPES)
let groupFetchedAt = 0

let cachedCapability: ChatImageUploadCapability | null = null
let cachedCapabilityAt = 0
let cachedCapabilityGeneration = -1

/** 串行队列尾节点：兼顾游客策略并发 1 限制并避免瞬间多图并发拥堵 */
let uploadQueueTail: Promise<void> = Promise.resolve()

function enqueueUpload<T>(task: () => Promise<T>): Promise<T> {
  const run = uploadQueueTail.then(task, task)
  uploadQueueTail = run.then(() => undefined, () => undefined)
  return run
}

/** 计算 Blob / File 的 SHA-256 小写十六进制摘要 */
export async function computeBlobSha256(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

/** 计算字符串的 SHA-256 小写十六进制摘要 */
export async function computeTextSha256(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', encoded)
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

/** 推断图片文件的合法扩展名 */
export function inferImageExtension(blob: Blob): string {
  if (typeof File !== 'undefined' && blob instanceof File && blob.name) {
    const match = blob.name.match(/\.([a-zA-Z0-9]+)$/)
    if (match) {
      const ext = match[1].toLowerCase()
      if (['png', 'gif', 'webp', 'jpg', 'jpeg'].includes(ext)) {
        return ext === 'jpeg' ? 'jpg' : ext
      }
    }
  }

  const mime = (blob.type || '').toLowerCase()
  if (mime.includes('gif')) return 'gif'
  if (mime.includes('webp')) return 'webp'
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg'
  return 'png'
}

/** 从二进制魔数识别安全的常见光栅图片 MIME（PNG/JPEG/GIF/WebP） */
export async function detectRasterImageMime(blob: Blob): Promise<string | null> {
  if (!blob || blob.size < 4) return null
  try {
    const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
    if (
      header.length >= 8
      && header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47
      && header[4] === 0x0d && header[5] === 0x0a && header[6] === 0x1a && header[7] === 0x0a
    ) {
      return 'image/png'
    }
    if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
      return 'image/jpeg'
    }
    if (
      header.length >= 6
      && header[0] === 0x47 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x38
      && (header[4] === 0x37 || header[4] === 0x39) && header[5] === 0x61
    ) {
      return 'image/gif'
    }
    if (
      header.length >= 12
      && header[0] === 0x52 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x46
      && header[8] === 0x57 && header[9] === 0x45 && header[10] === 0x42 && header[11] === 0x50
    ) {
      return 'image/webp'
    }
  } catch {
    return null
  }
  return null
}

/** 查询当前登录角色是否具备月卡会员表情包托管资格（按会话代次短缓存，出错时安全回退为 false）。 */
export async function fetchMemberUploadCapability(forceRefresh = false): Promise<ChatImageUploadCapability | null> {
  if (typeof fetch === 'undefined') return null
  const generation = getSessionGeneration()
  const now = Date.now()
  if (
    !forceRefresh
    && cachedCapability !== null
    && cachedCapabilityGeneration === generation
    && now - cachedCapabilityAt < CAPABILITY_CACHE_TTL_MS
  ) {
    return cachedCapability
  }

  try {
    const res = await fetch(getApiUrl(MEMBER_CAPABILITY_ENDPOINT), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    })
    if (generation !== getSessionGeneration()) return null
    if (!res.ok) {
      cachedCapability = null
      cachedCapabilityAt = now
      cachedCapabilityGeneration = generation
      return null
    }
    const json = (await res.json()) as Partial<ChatImageUploadCapability>
    const normalized: ChatImageUploadCapability = {
      enabled: Boolean(json.enabled),
      eligible: Boolean(json.eligible),
      monthlyCardActive: Boolean(json.monthlyCardActive),
      maxFileBytes: typeof json.maxFileBytes === 'number' && json.maxFileBytes > 0
        ? Math.min(json.maxFileBytes, MAX_CHAT_IMAGE_UPLOAD_BYTES)
        : MAX_CHAT_IMAGE_UPLOAD_BYTES,
      limits: {
        perMinute: json.limits?.perMinute ?? 5,
        perHour: json.limits?.perHour ?? 60,
        perDay: json.limits?.perDay ?? 120,
      },
    }
    cachedCapability = normalized
    cachedCapabilityAt = now
    cachedCapabilityGeneration = generation
    return normalized
  } catch {
    return null
  }
}

/** 当前会话是否具备走月卡会员表情包托管的资格。 */
export async function isMemberStickerUploadEligible(forceRefresh = false): Promise<boolean> {
  const cap = await fetchMemberUploadCapability(forceRefresh)
  return Boolean(cap?.enabled && cap?.eligible)
}

/** 清空会员上传能力缓存（如开通/续期月卡或服务端返回 403/503 后即时刷新）。 */
export function invalidateMemberUploadCapability(): void {
  cachedCapability = null
  cachedCapabilityAt = 0
}

/** 动态拉取蜜蜂图床当前可用的游客 storage_id 与限制策略（上限恒钳制至 ≤ 1 MB） */
async function resolveBeeimgStrategy(forceRefresh = false): Promise<{
  storageId: string
  maxUploadBytes: number
  allowedTypes: Set<string>
}> {
  const now = Date.now()
  if (!forceRefresh && cachedStorageId && now - groupFetchedAt < GROUP_CACHE_TTL_MS) {
    return {
      storageId: cachedStorageId,
      maxUploadBytes: Math.min(cachedMaxUploadBytes, MAX_CHAT_IMAGE_UPLOAD_BYTES),
      allowedTypes: cachedAllowedTypes,
    }
  }

  try {
    const res = await fetch(BEEIMG_GROUP_ENDPOINT, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    })
    if (res.ok) {
      const json = (await res.json()) as BeeimgGroupResponse
      const storageId = json.data?.storages?.[0]?.id
      if (storageId !== undefined && storageId !== null && String(storageId).trim() !== '') {
        cachedStorageId = String(storageId)
        groupFetchedAt = now
      }
      const maxKb = json.data?.group?.options?.max_upload_size
      if (typeof maxKb === 'number' && maxKb > 128) {
        cachedMaxUploadBytes = Math.min(Math.floor(maxKb * 1024 * 0.94), MAX_CHAT_IMAGE_UPLOAD_BYTES)
      }
      const allowTypes = json.data?.group?.options?.allow_file_types
      if (Array.isArray(allowTypes) && allowTypes.length > 0) {
        cachedAllowedTypes = new Set(allowTypes.map(item => String(item).toLowerCase()))
      }
    }
  } catch {
    // 探测失败时回退既有缓存或默认 ID
  }

  return {
    storageId: cachedStorageId ?? FALLBACK_GUEST_STORAGE_ID,
    maxUploadBytes: Math.min(cachedMaxUploadBytes, MAX_CHAT_IMAGE_UPLOAD_BYTES),
    allowedTypes: cachedAllowedTypes,
  }
}

/** 将静态图片（或需降级静态的动图）强制在浏览器内缩尺并压缩为目标格式，严格不超过 maxBytes（≤ 1 MB） */
async function transcodeForUpload(
  blob: Blob,
  maxBytes: number,
  allowedTypes: Set<string>,
  magicMime: string | null,
  normalizedExt: string,
): Promise<{ blob: Blob; ext: string; mime: string } | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
    return null
  }
  const target = allowedTypes.has('webp')
    ? { mime: 'image/webp', ext: 'webp' }
    : allowedTypes.has('jpg') || allowedTypes.has('jpeg') || allowedTypes.size === 0
      ? { mime: 'image/jpeg', ext: 'jpg' }
      : allowedTypes.has('png')
        ? { mime: 'image/png', ext: 'png' }
        : { mime: 'image/jpeg', ext: 'jpg' }

  const objectUrl = URL.createObjectURL(blob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('image_decode_failed'))
      el.src = objectUrl
    })
    const naturalW = img.naturalWidth || img.width || 0
    const naturalH = img.naturalHeight || img.height || 0
    if (naturalW <= 0 || naturalH <= 0) return null

    const maxEdges = target.mime === 'image/png' ? [768, 512, 384, 256] : [800, 640, 512, 384]
    const qualities = target.mime === 'image/png' ? [undefined] : [0.80, 0.68, 0.56, 0.44, 0.34]
    const sourceAlreadyAllowed = magicMime !== null
      && (allowedTypes.has(normalizedExt) || (normalizedExt === 'jpg' && allowedTypes.has('jpeg')))
      && blob.size <= maxBytes

    for (const maxEdge of maxEdges) {
      const scale = Math.min(1, maxEdge / Math.max(naturalW, naturalH))
      const width = Math.max(1, Math.round(naturalW * scale))
      const height = Math.max(1, Math.round(naturalH * scale))

      const canvas = document.createElement('canvas')
      try {
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) return null
        if (target.mime === 'image/jpeg') {
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, width, height)
        }
        ctx.drawImage(img, 0, 0, width, height)

        for (const quality of qualities) {
          const encoded = await new Promise<Blob | null>(resolve => {
            canvas.toBlob(result => resolve(result), target.mime, quality)
          })
          if (encoded && encoded.size > 0 && encoded.size <= maxBytes) {
            // 防极小图反膨胀：原图尺寸未超首档上限、格式合规且重编码体积反而比原图更大时取更小者
            if (
              sourceAlreadyAllowed
              && magicMime !== 'image/gif'
              && scale === 1
              && encoded.size >= blob.size
              && blob.size <= 64 * 1024
            ) {
              return { blob, ext: normalizedExt, mime: magicMime }
            }
            return { blob: encoded, ext: target.ext, mime: target.mime }
          }
        }
      } finally {
        canvas.width = 0
        canvas.height = 0
      }
    }
    return null
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

/**
 * 全类型强制压缩准备载荷（硬性限制 ≤ 1 MB）：
 * - 非 GIF 静态图：一律过浏览器压缩转码，优先 WebP（会员）或游客白名单格式；
 * - GIF 动图：会员通道优先用动画 GIF 压缩器缩尺抽帧保动画，超限/不支持时降级静态 WebP；游客通道转静态压缩；
 * - 无 DOM 单测环境：校验魔数与 ≤ 1 MB 硬上限后透传。
 */
async function prepareUploadPayload(
  sourceBlob: Blob,
  maxUploadBytes: number,
  allowedTypes: Set<string>,
  preferAnimatedGif: boolean,
): Promise<{ blob: Blob; ext: string; mime: string; transcodedFromGif: boolean }> {
  const effectiveMaxBytes = Math.min(maxUploadBytes, MAX_CHAT_IMAGE_UPLOAD_BYTES)
  const magicMime = await detectRasterImageMime(sourceBlob)
  const inferredExt = magicMime
    ? (magicMime === 'image/jpeg' ? 'jpg' : magicMime.replace('image/', ''))
    : inferImageExtension(sourceBlob)
  const normalizedExt = inferredExt === 'jpeg' ? 'jpg' : inferredExt

  const isGif = magicMime === 'image/gif' || normalizedExt === 'gif'
  const hasBrowserDom = typeof document !== 'undefined' && typeof Image !== 'undefined' && typeof URL !== 'undefined'

  // 1. 会员通道下的 GIF 动图：优先执行动画压缩保留动态效果，且严格 ≤ 1 MB
  if (isGif && preferAnimatedGif && allowedTypes.has('gif') && hasBrowserDom) {
    const compressedGif = await compressAnimatedGif(sourceBlob, effectiveMaxBytes)
    if (compressedGif && compressedGif.size > 0 && compressedGif.size <= effectiveMaxBytes) {
      return {
        blob: compressedGif,
        ext: 'gif',
        mime: 'image/gif',
        transcodedFromGif: false,
      }
    }
  }

  // 2. 浏览器环境下无论类型与原体积，一律执行压缩（含 GIF 降级静态压缩）
  if (hasBrowserDom) {
    const transcoded = await transcodeForUpload(sourceBlob, effectiveMaxBytes, allowedTypes, magicMime, normalizedExt)
    if (transcoded && transcoded.blob.size <= effectiveMaxBytes) {
      return {
        blob: transcoded.blob,
        ext: transcoded.ext,
        mime: transcoded.mime,
        transcodedFromGif: isGif && transcoded.mime !== 'image/gif',
      }
    }
  }

  // 3. 无 DOM 运行环境（Node 单测）或编码器不可用时的严格兜底门禁
  if (sourceBlob.size > effectiveMaxBytes) {
    throw new ChatImageUploadError('IMAGE_TOO_LARGE', '图片压缩后仍超过 1 MB 上限。')
  }
  if (magicMime === null) {
    throw new ChatImageUploadError('UNSUPPORTED_IMAGE_FORMAT', '不支持的图片格式。')
  }

  const isTypeAllowed = allowedTypes.has(normalizedExt) || (normalizedExt === 'jpg' && allowedTypes.has('jpeg'))
  if (!isTypeAllowed && hasBrowserDom) {
    throw new ChatImageUploadError('UNSUPPORTED_IMAGE_FORMAT', '当前图床不支持该图片格式。')
  }

  return {
    blob: sourceBlob,
    ext: normalizedExt,
    mime: magicMime,
    transcodedFromGif: false,
  }
}

async function postToMemberProxy(
  blob: Blob,
  ext: string,
  forceReupload: boolean,
): Promise<{ outcome: 'ok'; data: MemberUploadApiResponse } | { outcome: 'fallback' }> {
  const formData = new FormData()
  formData.append('file', blob, `sticker.${ext}`)
  if (forceReupload) {
    formData.append('forceReupload', '1')
  }

  const res = await fetch(getApiUrl(MEMBER_UPLOAD_ENDPOINT), {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(IMAGE_HOST_UPLOAD_TIMEOUT_MS),
    body: formData,
  })

  const json = (await res.json().catch(() => ({}))) as MemberUploadApiResponse
  if (res.ok && json.url) {
    return { outcome: 'ok', data: json }
  }

  // 未开启服务端会员图床、未登录或月卡已过期：清能力缓存并平滑退回临时游客图床
  if (res.status === 401 || res.status === 403 || res.status === 503) {
    invalidateMemberUploadCapability()
    return { outcome: 'fallback' }
  }

  if (res.status === 429 || json.code === 'CHAT_IMAGE_RATE_LIMITED') {
    throw new ChatImageUploadError(
      'CHAT_IMAGE_RATE_LIMITED',
      json.detail || '表情包上传过于频繁，请稍后再试。',
      {
        window: json.window,
        limit: json.limit,
        retryAfterSeconds: json.retryAfterSeconds,
      },
    )
  }

  if (res.status === 413 || json.code === 'IMAGE_TOO_LARGE') {
    throw new ChatImageUploadError('IMAGE_TOO_LARGE', json.detail || '单张图片不得超过 1 MB。')
  }

  if (res.status === 415 || json.code === 'UNSUPPORTED_IMAGE_FORMAT') {
    throw new ChatImageUploadError('UNSUPPORTED_IMAGE_FORMAT', json.detail || '不支持的图片格式。')
  }

  throw new ChatImageUploadError('UPLOAD_HOST_ERROR', json.detail || `UPLOAD_HTTP_${res.status}`)
}

async function postToBeeimg(blob: Blob, ext: string, storageId: string): Promise<BeeimgUploadResponse> {
  const formData = new FormData()
  formData.append('file', blob, `sticker.${ext}`)
  formData.append('storage_id', storageId)

  const uploadRes = await fetch(BEEIMG_UPLOAD_ENDPOINT, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(IMAGE_HOST_UPLOAD_TIMEOUT_MS),
    body: formData,
  })

  if (!uploadRes.ok) {
    const errText = await uploadRes.text().catch(() => '')
    throw new Error(`UPLOAD_HTTP_${uploadRes.status}: ${errText || 'rejected'}`)
  }

  return (await uploadRes.json()) as BeeimgUploadResponse
}

/**
 * 上传传音图片或表情包（全类型强制压缩 ≤ 1 MB + 串行排队）：
 * - `mode: 'temp'`（默认）：聊天粘贴发送等场景，一律走 1 小时临时游客图床；
 * - `mode: 'sticker'`：表情包收藏/面板上传/过期重传，有效月卡且服务端启用时走会员 200 MB FIFO 托管，
 *   否则自动平滑退回临时游客图床；遭遇 429 限流时明确报错提示，不绕过频控。
 */
export async function uploadChatImage(
  sourceBlob: Blob,
  options?: UploadChatImageOptions,
): Promise<UploadChatImageResult> {
  if (!sourceBlob || sourceBlob.size === 0) {
    throw new ChatImageUploadError('EMPTY_IMAGE', '上传图片为空。')
  }

  const mode: ChatImageUploadMode = options?.mode ?? 'temp'
  const forceReupload = Boolean(options?.forceReupload)
  const generation = getSessionGeneration()
  const requireCurrentSession = () => {
    if (generation !== getSessionGeneration()) throw new DOMException('账号会话已切换。', 'AbortError')
  }

  return enqueueUpload(async () => {
    requireCurrentSession()

    // 1. 表情包模式：先判定是否具备月卡会员托管资格
    if (mode === 'sticker') {
      const capability = await fetchMemberUploadCapability(false)
      requireCurrentSession()
      if (capability?.enabled && capability.eligible) {
        const preparedMember = await prepareUploadPayload(
          sourceBlob,
          capability.maxFileBytes,
          MEMBER_ALLOWED_TYPES,
          true,
        )
        requireCurrentSession()
        const memberResult = await postToMemberProxy(preparedMember.blob, preparedMember.ext, forceReupload)
        requireCurrentSession()
        if (memberResult.outcome === 'ok') {
          const directUrl = (memberResult.data.url ?? '').trim()
          if (!directUrl.startsWith('https://') && !directUrl.startsWith('http://')) {
            throw new ChatImageUploadError('INVALID_UPLOAD_URL', '服务端返回的图片链接无效。')
          }
          const sha256 = memberResult.data.sha256 && /^[0-9a-f]{64}$/i.test(memberResult.data.sha256)
            ? memberResult.data.sha256.toLowerCase()
            : await computeBlobSha256(preparedMember.blob)
          requireCurrentSession()
          return {
            url: directUrl,
            sha256,
            mime: memberResult.data.mime || preparedMember.mime,
            blob: preparedMember.blob,
            cached: Boolean(memberResult.data.deduplicated),
            storage: 'member',
            transcodedFromGif: preparedMember.transcodedFromGif,
          }
        }
      }
    }

    // 2. 临时游客图床通道（1 小时自动过期，全类型同样强制压缩 ≤ 1 MB）
    const strategy = await resolveBeeimgStrategy(false)
    requireCurrentSession()
    let prepared = await prepareUploadPayload(sourceBlob, strategy.maxUploadBytes, strategy.allowedTypes, false)
    let sha256 = await computeBlobSha256(prepared.blob)
    requireCurrentSession()

    let uploadJson: BeeimgUploadResponse
    try {
      uploadJson = await postToBeeimg(prepared.blob, prepared.ext, strategy.storageId)
    } catch (err) {
      requireCurrentSession()
      if (err instanceof Error && err.message.startsWith('UPLOAD_HTTP_422:')) {
        const refreshed = await resolveBeeimgStrategy(true)
        requireCurrentSession()
        prepared = await prepareUploadPayload(sourceBlob, refreshed.maxUploadBytes, refreshed.allowedTypes, false)
        sha256 = await computeBlobSha256(prepared.blob)
        requireCurrentSession()
        uploadJson = await postToBeeimg(prepared.blob, prepared.ext, refreshed.storageId)
      } else {
        throw err
      }
    }
    requireCurrentSession()
    if (uploadJson.status !== 'success' && uploadJson.message?.includes('储存驱动')) {
      const refreshed = await resolveBeeimgStrategy(true)
      requireCurrentSession()
      uploadJson = await postToBeeimg(prepared.blob, prepared.ext, refreshed.storageId)
      requireCurrentSession()
    }

    const directUrl = uploadJson.data?.public_url?.trim() ?? ''
    if (uploadJson.status !== 'success' || !directUrl) {
      throw new ChatImageUploadError('UPLOAD_HOST_ERROR', uploadJson.message || 'UPLOAD_HOST_ERROR')
    }
    if (!directUrl.startsWith('https://') && !directUrl.startsWith('http://')) {
      throw new ChatImageUploadError('INVALID_UPLOAD_URL', 'INVALID_UPLOAD_URL')
    }

    return {
      url: directUrl,
      sha256,
      mime: prepared.mime,
      blob: prepared.blob,
      cached: false,
      storage: 'temp',
      transcodedFromGif: prepared.transcodedFromGif,
    }
  })
}

export interface ChatImageRateLimitMeta {
  detail?: string
  window?: string
  limit?: number
  retryAfterSeconds?: number
}

/** 按当前语言格式化表情包上传 429 频控提示；外语激活时绝不回退服务端硬编码中文 detail。 */
export function formatChatImageRateLimitMessage(
  t: (key: string, params?: Record<string, string | number>) => string,
  meta?: ChatImageRateLimitMeta | null,
): string {
  const windowName = meta?.window?.toLowerCase()
  const limit = meta?.limit
  if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
    const seconds = Math.max(1, Math.ceil(meta?.retryAfterSeconds ?? 1))
    if (windowName === 'minute') {
      return t('combat.chat.uploadRateLimitedMinute', { limit, seconds })
    }
    if (windowName === 'hour') {
      return t('combat.chat.uploadRateLimitedHour', { limit, seconds })
    }
    if (windowName === 'day') {
      return t('combat.chat.uploadRateLimitedDay', { limit, seconds })
    }
  }
  if (!isExternalLocaleActive() && meta?.detail) {
    return meta.detail
  }
  return t('combat.chat.uploadRateLimited')
}

/** 统一解析上传错误对应的用户提示文案。 */
export function resolveChatImageUploadErrorMessage(
  err: unknown,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (err instanceof ChatImageUploadError) {
    if (err.code === 'CHAT_IMAGE_RATE_LIMITED') {
      return formatChatImageRateLimitMessage(t, err)
    }
    if (err.code === 'IMAGE_TOO_LARGE') {
      return t('combat.chat.uploadImageTooLarge')
    }
  }
  const msg = err instanceof Error ? err.message : ''
  if (msg === 'IMAGE_TOO_LARGE') return t('combat.chat.uploadImageTooLarge')
  return t('combat.chat.uploadFailed')
}

const MAX_CACHED_IMAGE_BYTES = 10 * 1024 * 1024

/** Content-Length 仅用于提前拒绝；分块或解压后的实际字节仍逐块计数。 */
export async function readChatImageBody(response: Response): Promise<Blob | null> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks: ArrayBuffer[] = []
  let size = 0
  try {
    if (Number(response.headers.get('content-length')) > MAX_CACHED_IMAGE_BYTES) {
      void reader.cancel().catch(() => undefined)
      return null
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_CACHED_IMAGE_BYTES) {
        void reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value.slice().buffer)
    }
    return size ? new Blob(chunks, { type: response.headers.get('content-type') ?? '' }) : null
  } finally {
    reader.releaseLock()
  }
}

/**
 * 拉取图片原始二进制 Blob 用于写入本地 IndexedDB：
 * 1. 优先尝试浏览器直连 CORS fetch；
 * 2. 若第三方图床未开放 CORS 头导致拦截，自动回退至服务端无状态防 SSRF 中继接口。
 */
export async function fetchImageBlobForCaching(
  rawUrl: string,
  options?: { allowServerProxy?: boolean },
): Promise<{ blob: Blob; mime: string } | null> {
  const generation = getSessionGeneration()
  const trimmed = rawUrl.trim()
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return null
  }
  if (typeof fetch === 'undefined') {
    return null
  }

  // 1. 浏览器直连 CORS 拉取
  try {
    const resp = await fetch(trimmed, {
      mode: 'cors',
      cache: 'no-store',
      signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS),
    })
    if (resp.ok) {
      const blob = await readChatImageBody(resp)
      if (!blob) return null
      const detectedMime = await detectRasterImageMime(blob)
      if (detectedMime) {
        return { blob, mime: detectedMime }
      }
    }
  } catch {
    // 跨域无 CORS 或网络受限时按选项决定是否降级走中继
  }

  // 2. 服务端无状态防 SSRF 中继拉取（仅支持 HTTPS 外链，内置静态 CDN 资源显式禁穿服务端代理）
  const allowProxy = options?.allowServerProxy !== false && !isCdnAssetUrl(trimmed)
  if (allowProxy && generation === getSessionGeneration() && trimmed.startsWith('https://')) {
    try {
      const proxyUrl = getApiUrl(`/api/v1/chat/sticker-fetch?url=${encodeURIComponent(trimmed)}`)
      const resp = await fetch(proxyUrl, {
        credentials: 'include',
        cache: 'no-store',
        signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS),
      })
      if (resp.ok) {
        const blob = await readChatImageBody(resp)
        if (!blob) return null
        const detectedMime = await detectRasterImageMime(blob)
        if (detectedMime) {
          return { blob, mime: detectedMime }
        }
      }
    } catch {
      // 中继不可用或外链已过期
    }
  }

  return null
}

/** 重置图床策略与会员能力缓存（仅测试辅助使用） */
export function _resetImageUploadStateForTest(): void {
  cachedStorageId = null
  cachedMaxUploadBytes = MAX_CHAT_IMAGE_UPLOAD_BYTES
  cachedAllowedTypes = new Set<string>(DEFAULT_ALLOWED_TYPES)
  groupFetchedAt = 0
  cachedCapability = null
  cachedCapabilityAt = 0
  cachedCapabilityGeneration = -1
  uploadQueueTail = Promise.resolve()
}
