import { create } from 'zustand'

/** 竖屏/窄屏默认收起为青玉莲灯浮标的媒体查询口径 */
const MASCOT_MOBILE_MEDIA_QUERY = '(max-width: 960px), (orientation: portrait)'

/** 本地存储键名：看板娘用户偏好（JSON 序列化） */
export const MASCOT_PREFS_STORAGE_KEY = 'daohua.mascotPrefs.v1'

/** 看板娘缩放倍率合法边界 */
export const MASCOT_MIN_SCALE = 0.65
export const MASCOT_MAX_SCALE = 1.45
export const MASCOT_DEFAULT_SCALE = 1.0

/** 看板娘停靠位置（相对视口左上角坐标；null 表示使用当前布局的默认停靠点） */
export interface MascotPosition {
  readonly x: number
  readonly y: number
}

interface StoredMascotPrefs {
  enabled?: boolean
  collapsed?: boolean
  position?: MascotPosition | null
  scale?: number
  pointerFollow?: boolean
  eventsEnabled?: boolean
}

export interface MascotStore {
  /** 全局看板娘总开关（关闭后完全卸载 WebGL 引擎与动画循环，零资源占用） */
  enabled: boolean
  /** 当前是否收起为青玉莲灯小浮标 */
  collapsed: boolean
  /** 自定义拖动位置（null 时自动避开移动端的传音入口） */
  position: MascotPosition | null
  /** 显示缩放倍率（0.65 ~ 1.45） */
  scale: number
  /** 是否开启全局鼠标眼神与微倾跟随 */
  pointerFollow: boolean
  /** 是否开启游戏内事件深度联动（突破、稀世掉落、传书、战况等） */
  eventsEnabled: boolean

  setEnabled: (enabled: boolean) => void
  setCollapsed: (collapsed: boolean) => void
  toggleCollapsed: () => void
  setPosition: (position: MascotPosition | null) => void
  setScale: (scale: number) => void
  adjustScale: (delta: number) => void
  setPointerFollow: (follow: boolean) => void
  setEventsEnabled: (enabled: boolean) => void
  resetLayout: () => void
}

/** 限制缩放倍率并保留两位小数，避免浮点累积误差。 */
export function clampMascotScale(raw: number): number {
  if (!Number.isFinite(raw)) return MASCOT_DEFAULT_SCALE
  const clamped = Math.max(MASCOT_MIN_SCALE, Math.min(MASCOT_MAX_SCALE, raw))
  return Math.round(clamped * 100) / 100
}

/** 检测当前是否处于竖屏/窄屏移动布局，用于计算首次访问时的默认折叠态。 */
function isDefaultMobileViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia(MASCOT_MOBILE_MEDIA_QUERY).matches
  } catch {
    return false
  }
}

/** 从本地存储读取看板娘偏好；缺省时桌面端默认展开、竖屏端默认折叠为青玉莲灯浮标。 */
export function readStoredMascotPrefs(
  storage?: Pick<Storage, 'getItem'> | null,
  mobileDefault = isDefaultMobileViewport(),
): Required<StoredMascotPrefs> {
  const defaults: Required<StoredMascotPrefs> = {
    enabled: true,
    collapsed: mobileDefault,
    position: null,
    scale: MASCOT_DEFAULT_SCALE,
    pointerFollow: true,
    eventsEnabled: true,
  }
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
    const raw = target?.getItem(MASCOT_PREFS_STORAGE_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as StoredMascotPrefs | null
    if (!parsed || typeof parsed !== 'object') return defaults

    const pos = parsed.position
    const validPos =
      pos && typeof pos.x === 'number' && Number.isFinite(pos.x) && typeof pos.y === 'number' && Number.isFinite(pos.y)
        ? { x: Math.round(pos.x), y: Math.round(pos.y) }
        : null

    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : defaults.enabled,
      collapsed: typeof parsed.collapsed === 'boolean' ? parsed.collapsed : defaults.collapsed,
      position: validPos,
      scale: typeof parsed.scale === 'number' ? clampMascotScale(parsed.scale) : defaults.scale,
      pointerFollow: typeof parsed.pointerFollow === 'boolean' ? parsed.pointerFollow : defaults.pointerFollow,
      eventsEnabled: typeof parsed.eventsEnabled === 'boolean' ? parsed.eventsEnabled : defaults.eventsEnabled,
    }
  } catch {
    return defaults
  }
}

/** 将看板娘偏好持久化写入 localStorage；隐私模式等不可用场景静默忽略。 */
export function persistMascotPrefs(
  prefs: Required<StoredMascotPrefs>,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
    target?.setItem(MASCOT_PREFS_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // 隐私模式或存储受限时保持内存态生效
  }
}

function snapshotPrefs(state: MascotStore): Required<StoredMascotPrefs> {
  return {
    enabled: state.enabled,
    collapsed: state.collapsed,
    position: state.position,
    scale: state.scale,
    pointerFollow: state.pointerFollow,
    eventsEnabled: state.eventsEnabled,
  }
}

const initialPrefs = readStoredMascotPrefs()

/** 青玉莲灯少女看板娘全局 UI 偏好状态库（纯前端持久化，不触碰服务端存档）。 */
export const useMascotStore = create<MascotStore>((set, get) => ({
  ...initialPrefs,

  setEnabled: enabled => {
    set({ enabled })
    persistMascotPrefs(snapshotPrefs(get()))
  },

  setCollapsed: collapsed => {
    set({ collapsed })
    persistMascotPrefs(snapshotPrefs(get()))
  },

  toggleCollapsed: () => {
    set(state => ({ collapsed: !state.collapsed }))
    persistMascotPrefs(snapshotPrefs(get()))
  },

  setPosition: position => {
    const normalized = position ? { x: Math.round(position.x), y: Math.round(position.y) } : null
    set({ position: normalized })
    persistMascotPrefs(snapshotPrefs(get()))
  },

  setScale: scale => {
    set({ scale: clampMascotScale(scale) })
    persistMascotPrefs(snapshotPrefs(get()))
  },

  adjustScale: delta => {
    set(state => ({ scale: clampMascotScale(state.scale + delta) }))
    persistMascotPrefs(snapshotPrefs(get()))
  },

  setPointerFollow: pointerFollow => {
    set({ pointerFollow })
    persistMascotPrefs(snapshotPrefs(get()))
  },

  setEventsEnabled: eventsEnabled => {
    set({ eventsEnabled })
    persistMascotPrefs(snapshotPrefs(get()))
  },

  resetLayout: () => {
    set({
      position: null,
      scale: MASCOT_DEFAULT_SCALE,
      collapsed: false,
      enabled: true,
    })
    persistMascotPrefs(snapshotPrefs(get()))
  },
}))
