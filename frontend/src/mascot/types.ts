/**
 * 青玉莲灯少女（Live2D 看板娘）核心数据类型定义
 */

/** 四元组归一化图集 UV 矩形：[u0, v0, width, height] */
export type AtlasUvRect = readonly [number, number, number, number]

/** 二维点坐标 [x, y] */
export type Vec2 = readonly [number, number]

/** 眼部参数化曲线锚点配置 */
export interface MascotEyeAnchor {
  readonly side: 'R' | 'L'
  readonly cx: number
  readonly cy: number
  readonly halfW: number
  readonly topArch: number
  readonly botDrop: number
  readonly irisCenter: Vec2
}

/** 嘴部参数化曲线锚点配置 */
export interface MascotMouthAnchor {
  readonly cx: number
  readonly cy: number
  readonly halfW: number
  readonly maxOpenH: number
}

/** 骨骼与关键部件锚点集合 */
export interface MascotAnchors {
  readonly neck: Vec2
  readonly neckBase?: Vec2
  readonly headCenter: Vec2
  readonly shoulderR: Vec2
  readonly elbowR: Vec2
  readonly handR: Vec2
  readonly sleeveOrnR?: Vec2
  readonly shoulderL: Vec2
  readonly elbowL: Vec2
  readonly wristL?: Vec2
  readonly handL: Vec2
  readonly sleeveOrnL?: Vec2
  readonly rodButt?: Vec2
  readonly rodTip?: Vec2
  readonly waist: Vec2
  readonly eyeR: MascotEyeAnchor
  readonly eyeL: MascotEyeAnchor
  readonly mouth: MascotMouthAnchor
  readonly hook: Vec2
  readonly lanternTop: Vec2
  readonly lanternCenter: Vec2
  readonly tasselTop: Vec2
}

/** 单个可驱动参数的边界与默认值 */
export interface MascotParameterSpec {
  readonly id: string
  readonly min: number
  readonly max: number
  readonly default: number
}

/** 表情预设（参数键值覆写表） */
export interface MascotExpressionSpec {
  readonly id: MascotExpressionId
  readonly params: Readonly<Record<string, number>>
}

/** 单个物理通道配置 */
export interface MascotSpringConfig {
  readonly stiffness?: number
  readonly damping?: number
  readonly inertia?: number
  readonly maxVal?: number
}

/** 图集化后的单层网格配置 */
export interface MascotLayerSpec {
  readonly id: string
  readonly group: string
  readonly defaultVisible: boolean
  readonly pivot: Vec2
  readonly bbox: readonly [number, number, number, number]
  readonly meshType: string
  readonly bendAxis: string
  readonly zOrder: number
  readonly uv: AtlasUvRect
  readonly nuv?: AtlasUvRect
}

/** 前端消费的紧凑图集化模型清单（由 scripts/pack-mascot-atlas.py 生成） */
export interface MascotAtlasModelData {
  readonly version: string
  readonly canvas: { readonly width: number; readonly height: number }
  readonly atlases: {
    readonly diffuse: { readonly width: number; readonly height: number }
    readonly normal: { readonly width: number; readonly height: number }
  }
  readonly anchors: MascotAnchors
  readonly parameters: readonly MascotParameterSpec[]
  readonly expressions: readonly MascotExpressionSpec[]
  readonly physics: Readonly<Record<string, MascotSpringConfig>>
  readonly layers: readonly MascotLayerSpec[]
}

/** 看板娘表情标识 */
export type MascotExpressionId =
  | 'default'
  | 'wink'
  | 'tongue_play'
  | 'puff_pout'
  | 'happy'
  | 'gentle'
  | 'shy'
  | 'surprised'
  | 'calm'
  | 'lean_in'

/** 看板娘动作标识 */
export type MascotMotionId =
  | 'idle'
  | 'wave_hello'
  | 'lantern_lift'
  | 'breeze'
  | 'joyful_arms'
  | 'lean_closer'

/** 看板娘可点击互动部位 */
export type MascotHitZone =
  | 'lantern'
  | 'head'
  | 'cheek'
  | 'right_arm'
  | 'left_arm'
  | 'skirt'
  | 'background'

/** 53 通道弹簧物理输出字典 */
export type MascotPhysicsOutput = Record<string, number>

/** 实时驱动参数字典 */
export type MascotParamMap = Record<string, number>

/** 播报气泡语义配色 */
export type MascotBubbleTone = 'jade' | 'gold' | 'rose'

/** 播报气泡内嵌的系统原生物品高亮引用（复用 ItemReference 展示品质色、图标与详情悬浮卡） */
export interface MascotBroadcastItemRef {
  readonly itemId: string
  readonly enhancementLevel?: number
  readonly amount?: number
  readonly label?: string
}

/** 点击播报气泡时可选执行的快捷直达动作 */
export type MascotBroadcastAction =
  | { readonly type: 'open-mail' }
  | { readonly type: 'open-checkin' }
  | { readonly type: 'open-market-orders' }
  | { readonly type: 'open-insight' }
  | { readonly type: 'open-combat' }
  | { readonly type: 'open-exploration' }
  | { readonly type: 'open-inventory' }
  | { readonly type: 'locate-inventory-item'; readonly itemId: string; readonly enhancementLevel?: number }
  | { readonly type: 'open-social'; readonly subTab: 'party' | 'guide' }
  | { readonly type: 'open-chat'; readonly channel: 'world' | 'nearby' | 'party' | 'friend' | 'sect'; readonly friendId?: string }

/** 看板娘播报气泡队列条目 */
export interface MascotBroadcastBubble {
  readonly id: number
  readonly kind: string
  readonly badgeText: string
  readonly text: string
  /** 携带原生物品高亮引用时的结构化模板（含哨兵标记，渲染期替换为 ItemReference） */
  readonly itemRef?: MascotBroadcastItemRef
  readonly tone: MascotBubbleTone
  readonly durationMs: number
  readonly createdAtMs: number
  readonly phase: 'active' | 'exiting'
  readonly action?: MascotBroadcastAction
}
