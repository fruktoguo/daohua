import type { Live2DPhysicsSystem } from './physics'
import type {
  MascotAtlasModelData,
  MascotExpressionId,
  MascotHitZone,
  MascotMotionId,
  MascotParamMap,
} from './types'

/** 单个预设动作曲线定义 */
export interface MascotMotionDef {
  readonly id: MascotMotionId
  readonly duration: number
  readonly eval: (t: number) => Partial<MascotParamMap>
}

/**
 * 看板娘精简动作库（所有头/身转动与前倾均温和收敛至 <= 14° 黄金视觉甜区，零穿帮变形）。
 */
export const MASCOT_MOTIONS: readonly MascotMotionDef[] = [
  {
    id: 'idle',
    duration: Infinity,
    eval(t) {
      return {
        ParamAngleX: Math.sin(t * 0.46) * 3.2,
        ParamAngleY: Math.sin(t * 0.62 + 0.7) * 2.2,
        ParamAngleZ: Math.sin(t * 0.4 + 1.3) * 2.1,
        ParamBodyAngleX: Math.sin(t * 0.34) * 2.8,
        ParamBodyLean: Math.sin(t * 0.52 + 0.4) * 1.6,
        ParamBodyAngleZ: Math.sin(t * 0.42 + 0.5) * 1.4,
        ParamArmRightRaise: 2.5 + Math.sin(t * 0.88) * 2.6,
        ParamArmRightElbow: 4.0 + Math.sin(t * 0.88 - 0.6) * 3.8,
        ParamArmLeftRaise: Math.sin(t * 0.8 + 0.8) * 2.0,
        ParamArmLeftElbow: Math.sin(t * 0.8 + 0.2) * 2.8,
      }
    },
  },
  {
    id: 'wave_hello',
    duration: 4.2,
    eval(t) {
      const p = Math.min(1, t / 4.2)
      const env = Math.sin(p * Math.PI)
      const elbowWave = Math.sin(t * 5.6) * 18.0 * env
      return {
        ParamArmRightRaise: 29 * env,
        ParamArmRightElbow: 36 * env + elbowWave,
        ParamArmLeftRaise: 6 * env,
        ParamArmLeftElbow: 8 * env,
        ParamAngleZ: 6.2 * env + Math.sin(t * 2.6) * 2.2 * env,
        ParamAngleY: 3.5 * env,
        ParamBodyAngleZ: 3.2 * env,
        ParamEyeOpen: 1.0 - 0.94 * Math.sin(Math.min(1, p * 1.25) * Math.PI),
        ParamEyeSmile: 0.92 * env,
        ParamMouthForm: 0.25 + 0.72 * env,
        ParamBlush: 0.62 * env,
      }
    },
  },
  {
    id: 'lantern_lift',
    duration: 4.4,
    eval(t) {
      const p = Math.min(1, t / 4.4)
      const env = Math.sin(p * Math.PI)
      const sway = Math.sin(t * 2.2)
      return {
        ParamArmLeftRaise: (14 + sway * 5) * env,
        ParamArmLeftElbow: (22 + sway * 9) * env,
        ParamArmRightRaise: (10 - sway * 4) * env,
        ParamArmRightElbow: (18 - sway * 6) * env,
        ParamBodyAngleZ: (-2.4 + sway * 1.8) * env,
        ParamAngleX: 7.5 * env,
        ParamAngleY: (4.5 + Math.sin(t * 1.9) * 2.2) * env,
        ParamAngleZ: -4.2 * env,
        ParamEyeBallX: 0.52 * env,
        ParamEyeBallY: 0.12 * env,
        ParamLanternGlow: 0.9 + 0.52 * env,
      }
    },
  },
  {
    id: 'breeze',
    duration: 4.8,
    eval(t) {
      const p = Math.min(1, t / 4.8)
      const env = Math.sin(p * Math.PI)
      const closeEnv = Math.sin(Math.max(0, Math.min(1, (p - 0.1) / 0.78)) * Math.PI)
      return {
        ParamWind: 0.28 + 0.72 * env,
        ParamArmRightRaise: 13 * env,
        ParamArmLeftRaise: 5 * env,
        ParamAngleY: 5.2 * env,
        ParamAngleZ: -4.8 * env,
        ParamBodyAngleZ: -2.4 * env,
        ParamEyeOpen: 1.0 - closeEnv,
        ParamEyeSmile: 0.35 * closeEnv,
        ParamMouthForm: 0.25 + 0.45 * env,
        ParamBlush: 0.28 * env,
      }
    },
  },
  {
    id: 'joyful_arms',
    duration: 3.6,
    eval(t) {
      const p = Math.min(1, t / 3.6)
      const env = Math.sin(p * Math.PI)
      return {
        ParamArmRightRaise: 32 * env,
        ParamArmRightElbow: 42 * env,
        ParamArmLeftRaise: 17 * env,
        ParamArmLeftElbow: 23 * env,
        ParamAngleY: 4.8 * env,
        ParamAngleZ: Math.sin(t * 4.0) * 4.8 * env,
        ParamEyeOpen: 1.0 - env,
        ParamEyeSmile: env,
        ParamMouthForm: 1.0,
        ParamBlush: 0.72 * env,
        ParamLanternGlow: 0.9 + 0.45 * env,
      }
    },
  },
  {
    id: 'lean_closer',
    duration: 4.4,
    eval(t) {
      const p = Math.min(1, t / 4.4)
      const env = Math.sin(p * Math.PI)
      const sway = Math.sin(t * 2.0)
      return {
        ParamBodyLean: 12.0 * env,
        ParamBodyAngleX: sway * 6.0 * env,
        ParamBodyAngleZ: sway * 2.4 * env,
        ParamAngleX: sway * 7.5 * env,
        ParamAngleY: 4.8 * env,
        ParamAngleZ: (4.0 + sway * 2.4) * env,
        ParamArmRightRaise: 12.0 * env,
        ParamArmRightElbow: 18.0 * env,
        ParamArmLeftRaise: 8.0 * env,
        ParamArmLeftElbow: 14.0 * env,
        ParamEyeOpen: 0.58 + 0.42 * (1 - env * 0.72),
        ParamEyeSmile: 0.52 * env,
        ParamMouthForm: 0.25 + 0.6 * env,
        ParamBlush: 0.48 * env,
        ParamLanternGlow: 0.9 + 0.48 * env,
      }
    },
  },
]

interface HitReactionState {
  type: Exclude<MascotHitZone, 'background'>
  t: number
  duration: number
}

interface TempExpressionState {
  expiresAt: number
}

const OVERRIDE_MOTION_KEYS = new Set([
  'ParamEyeOpen',
  'ParamEyeROpen',
  'ParamEyeLOpen',
  'ParamEyeSmile',
  'ParamEyeShock',
  'ParamMouthOpenY',
  'ParamMouthForm',
  'ParamMouthX',
  'ParamMouthFunnel',
  'ParamTongueOut',
  'ParamCheekPuff',
  'ParamBrowForm',
  'ParamBlush',
  'ParamLanternGlow',
  'ParamWind',
])

/**
 * 青玉莲灯少女看板娘动画控制器：
 * - 统一调度常驻表情、事件临时表情、预设动作、自然眨眼、自然呼吸、全局温和视线追踪与说话口型；
 * - 所有头部/身体转向系数与参数输出均严格收束在 <= 15° 视觉甜区以内。
 */
export class Live2DAnimator {
  readonly model: MascotAtlasModelData
  readonly physics: Live2DPhysicsSystem

  readonly params: MascotParamMap = {}
  readonly baseParams: MascotParamMap = {}
  exprTarget: MascotParamMap = {}
  exprCurrent: MascotParamMap = {}

  activeExpression: MascotExpressionId = 'default'
  private persistentExpression: MascotExpressionId = 'default'
  private tempExpression: TempExpressionState | null = null

  autoBreath = true
  autoBlink = true
  pointerFollow = true

  pointerX = 0
  pointerY = 0
  private smoothPtrX = 0
  private smoothPtrY = 0

  private blinkTimer = 2.4
  private blinkPhase = 0
  private doubleBlink = false

  activeMotion: MascotMotionDef = MASCOT_MOTIONS[0]
  motionTime = 0
  globalTime = 0
  private reaction: HitReactionState | null = null

  private speakRemaining = 0
  private speakLevel = 0

  constructor(modelData: MascotAtlasModelData, physics: Live2DPhysicsSystem) {
    this.model = modelData
    this.physics = physics

    for (const p of modelData.parameters) {
      this.params[p.id] = p.default
      this.baseParams[p.id] = p.default
    }
  }

  /** 切换常驻表情（由玩家手动点选触发）。 */
  setExpression(exprId: MascotExpressionId): void {
    this.persistentExpression = exprId
    this.tempExpression = null
    this.applyExpressionTarget(exprId)
  }

  /** 触发一段自动回落的临时表情（供游戏事件联动调用，结束后自动回到用户常驻表情）。 */
  triggerTemporaryExpression(exprId: MascotExpressionId, durationSec = 4.2): void {
    this.applyExpressionTarget(exprId)
    this.tempExpression = { expiresAt: this.globalTime + Math.max(0.8, durationSec) }
  }

  private applyExpressionTarget(exprId: MascotExpressionId): void {
    const found = this.model.expressions.find(e => e.id === exprId)
    if (!found) return
    this.activeExpression = exprId
    this.exprTarget = { ...found.params }
    for (const p of this.model.parameters) {
      if (
        !(p.id in this.exprTarget) &&
        (p.id.startsWith('ParamEye') ||
          p.id.startsWith('ParamMouth') ||
          p.id.startsWith('ParamBrow') ||
          p.id === 'ParamTongueOut' ||
          p.id === 'ParamCheekPuff' ||
          p.id === 'ParamBlush' ||
          p.id === 'ParamAngleX' ||
          p.id === 'ParamAngleY' ||
          p.id === 'ParamAngleZ' ||
          p.id === 'ParamBodyLean' ||
          p.id === 'ParamBodyAngleX' ||
          p.id.startsWith('ParamArm') ||
          p.id === 'ParamLanternGlow')
      ) {
        this.exprTarget[p.id] = p.default
      }
    }
  }

  /** 播放指定动作并注入配套物理起势冲量。 */
  playMotion(motionId: MascotMotionId): void {
    const found = MASCOT_MOTIONS.find(x => x.id === motionId)
    if (!found) return
    this.activeMotion = found
    this.motionTime = 0
    if (motionId === 'lantern_lift') this.physics.pokeLeftArm(60)
    if (motionId === 'wave_hello') this.physics.pokeRightArm(65)
    if (motionId === 'breeze') {
      this.physics.pokeHead(40)
      this.physics.pokeSkirt(70)
    }
    if (motionId === 'joyful_arms') {
      this.physics.pokeRightArm(60)
      this.physics.pokeLeftArm(55)
      this.physics.pokeSkirt(60)
    }
  }

  /** 当前是否处于播报说话口型激活态。 */
  get isSpeaking(): boolean {
    return this.speakLevel > 0.01
  }

  /**
   * 驱动播报口型动画（唯一允许张嘴的通道）：
   * 仅在有高价值提醒气泡入队播报时调用；多条连发时平滑续期。
   */
  speakFor(durationSec = 2.0): void {
    const safeDur = Math.min(4.0, Math.max(0.8, durationSec))
    this.speakRemaining = Math.min(4.5, Math.max(this.speakRemaining, safeDur))
  }

  /** 主动停止播报并平滑合嘴（如手动清空气泡或收起看板娘时调用）。 */
  stopSpeaking(): void {
    this.speakRemaining = 0
  }

  /** 响应部位点击交互：施加物理冲量并触发柔和部位反应。 */
  triggerHit(zone: MascotHitZone): Exclude<MascotHitZone, 'background'> | null {
    if (zone === 'background') return null
    if (zone === 'lantern') {
      this.physics.pokeLantern(110 * (Math.random() > 0.5 ? 1 : -1))
      this.reaction = { type: 'lantern', t: 0, duration: 1.7 }
      return 'lantern'
    }
    if (zone === 'head') {
      this.physics.pokeHead(58)
      this.reaction = { type: 'head', t: 0, duration: 2.1 }
      return 'head'
    }
    if (zone === 'cheek') {
      this.physics.pokeHead(-40)
      this.physics.pokeCheek(60)
      this.reaction = { type: 'cheek', t: 0, duration: 1.9 }
      return 'cheek'
    }
    if (zone === 'right_arm') {
      this.physics.pokeRightArm(80)
      this.reaction = { type: 'right_arm', t: 0, duration: 2.1 }
      return 'right_arm'
    }
    if (zone === 'left_arm') {
      this.physics.pokeLeftArm(80)
      this.reaction = { type: 'left_arm', t: 0, duration: 1.9 }
      return 'left_arm'
    }
    this.physics.pokeSkirt(88 * (Math.random() > 0.5 ? 1 : -1))
    this.reaction = { type: 'skirt', t: 0, duration: 1.8 }
    return 'skirt'
  }

  /** 每帧推进动画、视线跟随、眨眼、呼吸、点击反馈与说话口型并钳制参数边界。 */
  update(dt: number): MascotParamMap {
    const safeDt = Math.min(dt, 0.05)
    this.globalTime += safeDt
    this.motionTime += safeDt

    if (this.tempExpression && this.globalTime >= this.tempExpression.expiresAt) {
      this.tempExpression = null
      this.applyExpressionTarget(this.persistentExpression)
    }

    if (this.activeMotion.duration !== Infinity && this.motionTime >= this.activeMotion.duration) {
      this.activeMotion = MASCOT_MOTIONS[0]
      this.motionTime = 0
    }

    // 1. 表情参数平滑插值
    const lerpSpeed = Math.min(1, safeDt * 7.5)
    for (const p of this.model.parameters) {
      const target = p.id in this.exprTarget ? this.exprTarget[p.id] : this.baseParams[p.id]
      const cur = p.id in this.exprCurrent ? this.exprCurrent[p.id] : target
      const next = cur + (target - cur) * lerpSpeed
      this.exprCurrent[p.id] = next
      this.params[p.id] = next
    }

    // 2. 当前动作叠加
    const mVals = this.activeMotion.eval(this.motionTime)
    const hasExplicitRL = 'ParamEyeROpen' in mVals || 'ParamEyeLOpen' in mVals
    for (const [k, v] of Object.entries(mVals)) {
      if (v === undefined) continue
      if (OVERRIDE_MOTION_KEYS.has(k)) {
        if (this.activeMotion.id !== 'idle') {
          this.params[k] = v
          if (k === 'ParamEyeOpen' && !hasExplicitRL) {
            this.params.ParamEyeROpen = v
            this.params.ParamEyeLOpen = v
          }
        }
      } else {
        this.params[k] = (this.params[k] || 0) + v
      }
    }

    // 3. 温和视线与微倾跟随（大幅降低转头/转身倍率，保证合成视角恒 <= 14.5°）
    const pLerp = Math.min(1, safeDt * 6.5)
    const tx = this.pointerFollow ? this.pointerX : 0
    const ty = this.pointerFollow ? this.pointerY : 0
    this.smoothPtrX += (tx - this.smoothPtrX) * pLerp
    this.smoothPtrY += (ty - this.smoothPtrY) * pLerp

    if (this.pointerFollow) {
      this.params.ParamAngleX += this.smoothPtrX * 10.0
      this.params.ParamAngleY += this.smoothPtrY * 8.0
      this.params.ParamAngleZ += this.smoothPtrX * 2.8
      this.params.ParamBodyAngleX += this.smoothPtrX * 6.0
      this.params.ParamBodyLean += Math.max(-3.5, Math.min(4.5, -this.smoothPtrY * 3.8))
      this.params.ParamBodyAngleZ += this.smoothPtrX * 1.8
      this.params.ParamEyeBallX += this.smoothPtrX * 0.85
      this.params.ParamEyeBallY += this.smoothPtrY * 0.78
    }

    // 4. 自然呼吸
    if (this.autoBreath) {
      this.params.ParamBreath = 0.5 + 0.45 * Math.sin(this.globalTime * 1.85)
    }

    // 5. 线性自然眨眼（尊重单眼 Wink 表情，仅闭合睁开的眼睛）
    const maxEyeOpen = Math.max(
      this.params.ParamEyeROpen ?? this.params.ParamEyeOpen ?? 1,
      this.params.ParamEyeLOpen ?? this.params.ParamEyeOpen ?? 1,
    )
    if (this.autoBlink && maxEyeOpen > 0.45) {
      if (this.blinkPhase > 0) {
        this.blinkPhase += safeDt / 0.21
        if (this.blinkPhase >= 1.0) {
          this.blinkPhase = 0
          if (this.doubleBlink) {
            this.doubleBlink = false
            this.blinkTimer = 0.12
          } else {
            this.blinkTimer = 2.6 + Math.random() * 3.4
            this.doubleBlink = Math.random() < 0.22
          }
        } else {
          const openVal = 1.0 - Math.sin(this.blinkPhase * Math.PI)
          this.params.ParamEyeOpen = Math.min(this.params.ParamEyeOpen, openVal)
          this.params.ParamEyeROpen = Math.min(this.params.ParamEyeROpen ?? 1, openVal)
          this.params.ParamEyeLOpen = Math.min(this.params.ParamEyeLOpen ?? 1, openVal)
        }
      } else {
        this.blinkTimer -= safeDt
        if (this.blinkTimer <= 0) this.blinkPhase = 0.001
      }
    }

    // 6. 部位点击反应（所有角度增量均温和收束）
    if (this.reaction) {
      this.reaction.t += safeDt
      const p = this.reaction.t / this.reaction.duration
      if (p >= 1) {
        this.reaction = null
      } else {
        const env = Math.sin(p * Math.PI)
        if (this.reaction.type === 'head') {
          this.params.ParamEyeOpen = Math.min(this.params.ParamEyeOpen, 1.0 - env)
          this.params.ParamEyeROpen = Math.min(this.params.ParamEyeROpen ?? 1, 1.0 - env)
          this.params.ParamEyeLOpen = Math.min(this.params.ParamEyeLOpen ?? 1, 1.0 - env)
          this.params.ParamEyeSmile = Math.max(this.params.ParamEyeSmile, env)
          this.params.ParamMouthForm = Math.max(this.params.ParamMouthForm, 0.9 * env)
          this.params.ParamBlush = Math.max(this.params.ParamBlush, 0.85 * env)
          this.params.ParamAngleZ += 6.5 * env
        } else if (this.reaction.type === 'cheek') {
          this.params.ParamBlush = Math.max(this.params.ParamBlush, 1.0 * env)
          this.params.ParamCheekPuff = Math.max(this.params.ParamCheekPuff || 0, 0.88 * env)
          this.params.ParamMouthForm = Math.min(this.params.ParamMouthForm, -0.78 * env)
          this.params.ParamMouthFunnel = Math.max(this.params.ParamMouthFunnel || 0, 0.45 * env)
          this.params.ParamMouthX = 0.24 * env
          this.params.ParamBrowAngle -= 0.45 * env
          this.params.ParamAngleY -= 5.0 * env
          this.params.ParamAngleX -= 6.5 * env
          this.params.ParamEyeBallX = -0.52 * env
        } else if (this.reaction.type === 'lantern') {
          this.params.ParamLanternGlow = Math.min(1.5, (this.params.ParamLanternGlow || 0.9) + 0.6 * env)
          this.params.ParamArmLeftRaise += 8 * env
        } else if (this.reaction.type === 'right_arm') {
          this.params.ParamArmRightRaise += 26 * env
          this.params.ParamArmRightElbow += 36 * env + Math.sin(this.reaction.t * 8.5) * 14 * env
          this.params.ParamEyeSmile = Math.max(this.params.ParamEyeSmile, 0.65 * env)
          this.params.ParamAngleZ += 4.8 * env
        } else if (this.reaction.type === 'left_arm') {
          this.params.ParamArmLeftRaise += 14 * env
          this.params.ParamArmLeftElbow += 22 * env
          this.params.ParamAngleZ -= 4.2 * env
        } else if (this.reaction.type === 'skirt') {
          this.params.ParamBodyAngleZ += Math.sin(this.reaction.t * 4.5) * 4.2 * env
          this.params.ParamBodyAngleX += Math.sin(this.reaction.t * 4.5) * 3.0 * env
          this.params.ParamArmRightRaise += 12 * env
          this.params.ParamEyeSmile = Math.max(this.params.ParamEyeSmile, 0.55 * env)
        }
      }
    }

    // 7. 播报口型唯一总闸：非播报态恒强制闭嘴（禁止表情/动作/点击互动造成无故张嘴）
    this.params.ParamMouthOpenY = 0
    this.params.ParamTongueOut = 0

    if (this.speakRemaining > 0) {
      this.speakRemaining = Math.max(0, this.speakRemaining - safeDt)
      const fadeOut = Math.min(1, this.speakRemaining / 0.35)
      const raw = Math.max(0, Math.sin(this.globalTime * 8.4) * 0.42 + Math.sin(this.globalTime * 13.2) * 0.28 + 0.25)
      const pauseGate = Math.sin(this.globalTime * 1.9) > -0.42 ? 1 : 0.15
      const target = Math.min(0.78, raw * pauseGate) * fadeOut
      this.speakLevel += (target - this.speakLevel) * Math.min(1, safeDt * 18)
    } else if (this.speakLevel > 0.004) {
      this.speakLevel *= Math.max(0, 1 - safeDt * 14)
    } else {
      this.speakLevel = 0
    }

    if (this.speakLevel > 0.01 && (this.params.ParamCheekPuff || 0) < 0.35) {
      const vWave = Math.sin(this.globalTime * 3.6)
      const uWave = Math.max(0, Math.sin(this.globalTime * 2.3 + 1.1))
      this.params.ParamMouthOpenY = this.speakLevel
      this.params.ParamMouthForm = Math.max(this.params.ParamMouthForm, 0.22 + 0.38 * vWave * this.speakLevel)
      this.params.ParamMouthFunnel = Math.max(this.params.ParamMouthFunnel || 0, uWave * 0.45 * this.speakLevel)
    }

    // 8. 严格按收敛后的模型参数边界钳制输出
    for (const p of this.model.parameters) {
      this.params[p.id] = Math.max(p.min, Math.min(p.max, this.params[p.id]))
    }

    return this.params
  }
}
