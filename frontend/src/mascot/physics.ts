import type { MascotParamMap, MascotPhysicsOutput, MascotSpringConfig } from './types'

/**
 * 单个二阶弹簧-阻尼物理通道
 * 使用 2 子步显式积分保证帧率波动时数值稳定，并对极端冲量做软反弹限幅。
 */
export class SpringChannel {
  stiffness: number
  damping: number
  inertia: number
  maxVal: number
  value = 0
  velocity = 0

  constructor({ stiffness = 18, damping = 2.4, inertia = 1.0, maxVal = 35 }: MascotSpringConfig = {}) {
    this.stiffness = stiffness
    this.damping = damping
    this.inertia = inertia
    this.maxVal = maxVal
  }

  /** 施加瞬时角速度/位移冲量（用于部位点击交互与大动作起势）。 */
  impulse(dv: number): void {
    this.velocity += dv
  }

  /** 推进物理状态并返回当前通道输出值。 */
  step(dt: number, target: number, accelInput = 0): number {
    const subSteps = 2
    const h = Math.min(dt, 0.05) / subSteps
    for (let i = 0; i < subSteps; i++) {
      const force = this.stiffness * (target - this.value) - this.damping * this.velocity + accelInput * this.inertia
      this.velocity += force * h
      this.value += this.velocity * h
      if (this.value > this.maxVal) {
        this.value = this.maxVal
        this.velocity *= -0.3
      } else if (this.value < -this.maxVal) {
        this.value = -this.maxVal
        this.velocity *= -0.3
      }
    }
    return this.value
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/**
 * 青玉莲灯少女 53 通道二阶弹簧-阻尼物理系统：
 * - 16 通道面部果冻与微表情物理（虹膜果冻、双层浮动高光、睫毛羽颤、眉弓滞后、脸颊软体、唇舌弹动）；
 * - 5 通道九轴微转滞后（限幅在 <= 13° 视觉黄金甜区内，彻底避免大角度转身过冲变形）；
 * - 3 级青玉莲花灯级联摆动（链条 → 灯身 → 底部流苏）；
 * - 发丝、双发髻、五枚梅花/花骨朵头饰、双耳坠、腰后披帛、四层汉服长裙与双袖独立重力流苏。
 */
export class Live2DPhysicsSystem {
  enabled = true
  time = 0
  readonly channels: Record<string, SpringChannel>
  readonly out: MascotPhysicsOutput = {}

  private prevParams: Record<string, number> = {
    ParamAngleX: 0,
    ParamAngleY: 0,
    ParamAngleZ: 0,
    ParamBodyAngleX: 0,
    ParamBodyLean: 0,
    ParamBodyAngleZ: 0,
    ParamArmRightRaise: 0,
    ParamArmRightElbow: 0,
    ParamArmLeftRaise: 0,
    ParamArmLeftElbow: 0,
    ParamEyeROpen: 1,
    ParamEyeLOpen: 1,
    ParamEyeBallX: 0,
    ParamEyeBallY: 0,
    ParamBrowY: 0,
    ParamMouthOpenY: 0,
    ParamMouthForm: 0.25,
    ParamMouthX: 0,
    ParamCheekPuff: 0,
    ParamTongueOut: 0,
  }

  constructor(config: Readonly<Record<string, MascotSpringConfig>> = {}) {
    const mk = (key: string, defaults: MascotSpringConfig): SpringChannel =>
      new SpringChannel({ ...defaults, ...(config[key] || {}) })

    this.channels = {
      // 16 通道面部五官果冻与高光物理
      eyeJellyRX: mk('eyeJellyRX', { stiffness: 62, damping: 3.8, inertia: 1.0, maxVal: 1.8 }),
      eyeJellyRY: mk('eyeJellyRY', { stiffness: 66, damping: 3.6, inertia: 1.1, maxVal: 2.2 }),
      eyeJellyLX: mk('eyeJellyLX', { stiffness: 62, damping: 3.8, inertia: 1.0, maxVal: 1.8 }),
      eyeJellyLY: mk('eyeJellyLY', { stiffness: 66, damping: 3.6, inertia: 1.1, maxVal: 2.2 }),
      eyeHiR1: mk('eyeHiR1', { stiffness: 76, damping: 3.1, inertia: 1.25, maxVal: 2.6 }),
      eyeHiR2: mk('eyeHiR2', { stiffness: 54, damping: 2.6, inertia: 1.45, maxVal: 3.0 }),
      eyeHiL1: mk('eyeHiL1', { stiffness: 76, damping: 3.1, inertia: 1.25, maxVal: 2.6 }),
      eyeHiL2: mk('eyeHiL2', { stiffness: 54, damping: 2.6, inertia: 1.45, maxVal: 3.0 }),
      eyeLashR: mk('eyeLashR', { stiffness: 68, damping: 4.1, inertia: 1.15, maxVal: 3.0 }),
      eyeLashL: mk('eyeLashL', { stiffness: 68, damping: 4.1, inertia: 1.15, maxVal: 3.0 }),
      browLagR: mk('browLagR', { stiffness: 42, damping: 4.8, inertia: 0.9, maxVal: 2.5 }),
      browLagL: mk('browLagL', { stiffness: 42, damping: 4.8, inertia: 0.9, maxVal: 2.5 }),
      cheekWiggleX: mk('cheekWiggleX', { stiffness: 48, damping: 4.0, inertia: 1.0, maxVal: 2.6 }),
      cheekWiggleY: mk('cheekWiggleY', { stiffness: 46, damping: 3.8, inertia: 1.05, maxVal: 2.6 }),
      lipBounce: mk('lipBounce', { stiffness: 58, damping: 4.2, inertia: 0.9, maxVal: 1.8 }),
      tongueBounce: mk('tongueBounce', { stiffness: 44, damping: 3.2, inertia: 1.3, maxVal: 2.6 }),

      // 5 通道身体微转与前倾次级滞后（严格限幅在 <= 13° 内防止超过 15° 变形）
      bodyYaw: mk('bodyYaw', { stiffness: 36, damping: 9.6, inertia: 0.38, maxVal: 11 }),
      hipYaw: mk('hipYaw', { stiffness: 22, damping: 7.8, inertia: 0.3, maxVal: 10 }),
      bodyLean: mk('bodyLean', { stiffness: 32, damping: 9.0, inertia: 0.35, maxVal: 13 }),
      bodyLeanLag: mk('bodyLeanLag', { stiffness: 18, damping: 6.8, inertia: 0.3, maxVal: 13 }),
      shoulderZ: mk('shoulderZ', { stiffness: 28, damping: 7.4, inertia: 0.45, maxVal: 8 }),

      // 三级青玉莲花灯级联摆动
      lanternChain: mk('lanternChain', { stiffness: 22, damping: 2.3, inertia: 1.4, maxVal: 32 }),
      lanternBody: mk('lanternBody', { stiffness: 15, damping: 1.8, inertia: 1.7, maxVal: 42 }),
      lanternTassel: mk('lanternTassel', { stiffness: 12, damping: 1.5, inertia: 2.1, maxVal: 55 }),

      // 头发、弹性双发髻与五枚独立头饰/花骨朵
      hairBackR: mk('hairBackR', { stiffness: 16, damping: 2.4, inertia: 1.25, maxVal: 24 }),
      hairBackL: mk('hairBackL', { stiffness: 16.5, damping: 2.5, inertia: 1.25, maxVal: 24 }),
      hairFront: mk('hairFront', { stiffness: 28, damping: 3.3, inertia: 0.85, maxVal: 12 }),
      hairBunR: mk('hairBunR', { stiffness: 34, damping: 3.0, inertia: 1.15, maxVal: 12 }),
      hairBunL: mk('hairBunL', { stiffness: 35, damping: 3.0, inertia: 1.15, maxVal: 12 }),
      crownFlower: mk('crownFlower', { stiffness: 38, damping: 2.6, inertia: 1.45, maxVal: 14 }),
      headBudR: mk('headBudR', { stiffness: 30, damping: 2.2, inertia: 1.65, maxVal: 22 }),
      headBudL: mk('headBudL', { stiffness: 31, damping: 2.2, inertia: 1.65, maxVal: 22 }),
      headFlowerR: mk('headFlowerR', { stiffness: 34, damping: 2.5, inertia: 1.5, maxVal: 16 }),
      headFlowerL: mk('headFlowerL', { stiffness: 35, damping: 2.5, inertia: 1.5, maxVal: 16 }),
      sideHairR: mk('sideHairR', { stiffness: 20, damping: 2.4, inertia: 1.3, maxVal: 18 }),
      sideHairL: mk('sideHairL', { stiffness: 20.5, damping: 2.4, inertia: 1.3, maxVal: 18 }),
      headRibbonR: mk('headRibbonR', { stiffness: 14, damping: 2.0, inertia: 1.55, maxVal: 28 }),
      headRibbonL: mk('headRibbonL', { stiffness: 14.5, damping: 2.0, inertia: 1.55, maxVal: 28 }),
      earringR: mk('earringR', { stiffness: 30, damping: 2.4, inertia: 1.6, maxVal: 28 }),
      earringL: mk('earringL', { stiffness: 30, damping: 2.4, inertia: 1.6, maxVal: 28 }),

      // 披帛、腰饰与四层独立汉服长裙
      backRibbonR: mk('backRibbonR', { stiffness: 13, damping: 1.9, inertia: 1.6, maxVal: 30 }),
      backRibbonL: mk('backRibbonL', { stiffness: 13.5, damping: 1.9, inertia: 1.6, maxVal: 30 }),
      waistTassel: mk('waistTassel', { stiffness: 19, damping: 2.3, inertia: 1.35, maxVal: 20 }),
      waistRibbonR: mk('waistRibbonR', { stiffness: 15, damping: 2.1, inertia: 1.45, maxVal: 22 }),
      waistRibbonL: mk('waistRibbonL', { stiffness: 15.5, damping: 2.1, inertia: 1.45, maxVal: 22 }),
      skirtUnder: mk('skirtUnder', { stiffness: 11.5, damping: 2.3, inertia: 1.2, maxVal: 15 }),
      skirtOverR: mk('skirtOverR', { stiffness: 14.5, damping: 1.85, inertia: 1.65, maxVal: 28 }),
      skirtOverL: mk('skirtOverL', { stiffness: 15.0, damping: 1.85, inertia: 1.65, maxVal: 28 }),
      skirtFront: mk('skirtFront', { stiffness: 17.5, damping: 2.0, inertia: 1.5, maxVal: 22 }),

      // 宽大广袖与双袖独立青玉流苏垂摆
      sleeveR: mk('sleeveR', { stiffness: 16, damping: 2.4, inertia: 1.25, maxVal: 24 }),
      sleeveL: mk('sleeveL', { stiffness: 16, damping: 2.4, inertia: 1.25, maxVal: 24 }),
      sleeveOrnR: mk('sleeveOrnR', { stiffness: 20, damping: 1.75, inertia: 2.1, maxVal: 42 }),
      sleeveOrnL: mk('sleeveOrnL', { stiffness: 20.5, damping: 1.75, inertia: 2.1, maxVal: 42 }),
    }

    for (const k of Object.keys(this.channels)) {
      this.out[k] = 0
    }
  }

  /** 轻戳莲花灯：触发三级级联晃动。 */
  pokeLantern(strength = 85): void {
    this.channels.lanternChain.impulse(strength * 0.65)
    this.channels.lanternBody.impulse(strength * 1.05)
    this.channels.lanternTassel.impulse(strength * 1.45)
  }

  /** 轻抚发顶：激发发髻、花饰、飘带、耳坠与眼眸高光弹性。 */
  pokeHead(strength = 45): void {
    this.channels.hairBackR.impulse(strength * 0.65)
    this.channels.hairBackL.impulse(strength * 0.55)
    this.channels.hairFront.impulse(strength * 0.45)
    this.channels.hairBunR.impulse(strength * 0.72)
    this.channels.hairBunL.impulse(-strength * 0.68)
    this.channels.crownFlower.impulse(strength * 0.95)
    this.channels.headBudR.impulse(strength * 1.35)
    this.channels.headBudL.impulse(-strength * 1.28)
    this.channels.headFlowerR.impulse(strength * 1.05)
    this.channels.headFlowerL.impulse(-strength * 1.0)
    this.channels.sideHairR.impulse(strength * 0.75)
    this.channels.sideHairL.impulse(strength * 0.75)
    this.channels.headRibbonR.impulse(strength * 1.05)
    this.channels.headRibbonL.impulse(strength * 0.95)
    this.channels.earringR.impulse(strength * 1.25)
    this.channels.earringL.impulse(strength * 1.25)
    this.channels.eyeHiR1.impulse(strength * 0.22)
    this.channels.eyeHiL1.impulse(strength * 0.22)
    this.channels.eyeHiR2.impulse(-strength * 0.28)
    this.channels.eyeHiL2.impulse(-strength * 0.28)
    this.channels.cheekWiggleY.impulse(strength * 0.16)
  }

  /** 轻戳脸颊：触发脸颊软体弹动与眼眸高光震颤。 */
  pokeCheek(strength = 55): void {
    this.channels.cheekWiggleX.impulse(strength * 0.32)
    this.channels.cheekWiggleY.impulse(-strength * 0.24)
    this.channels.lipBounce.impulse(strength * 0.18)
    this.channels.eyeHiR1.impulse(strength * 0.25)
    this.channels.eyeHiL1.impulse(strength * 0.25)
    this.channels.eyeJellyRY.impulse(strength * 0.18)
    this.channels.eyeJellyLY.impulse(strength * 0.18)
  }

  /** 轻牵右袖：激发广袖与流苏垂摆。 */
  pokeRightArm(strength = 60): void {
    this.channels.sleeveR.impulse(strength * 1.05)
    this.channels.sleeveOrnR.impulse(strength * 1.85)
    this.channels.skirtOverR.impulse(strength * 0.82)
    this.channels.backRibbonR.impulse(strength * 0.75)
    this.channels.hairBackR.impulse(strength * 0.45)
  }

  /** 轻触左袖：联动灯竿与莲花灯轻摇。 */
  pokeLeftArm(strength = 60): void {
    this.channels.sleeveL.impulse(strength * 1.05)
    this.channels.sleeveOrnL.impulse(-strength * 1.85)
    this.channels.skirtOverL.impulse(-strength * 0.82)
    this.channels.backRibbonL.impulse(strength * 0.65)
    this.channels.lanternChain.impulse(strength * 0.55)
    this.channels.lanternBody.impulse(strength * 0.75)
  }

  /** 轻拂裙裾：激发四层汉服长裙与腰间流苏飘动。 */
  pokeSkirt(strength = 80): void {
    this.channels.skirtUnder.impulse(strength * 0.55)
    this.channels.skirtOverR.impulse(strength * 1.35)
    this.channels.skirtOverL.impulse(-strength * 1.25)
    this.channels.skirtFront.impulse(strength * 1.15)
    this.channels.waistRibbonR.impulse(strength * 1.25)
    this.channels.waistRibbonL.impulse(strength * 1.1)
    this.channels.waistTassel.impulse(strength * 1.05)
    this.channels.backRibbonR.impulse(strength * 0.9)
    this.channels.backRibbonL.impulse(-strength * 0.85)
  }

  /** 每帧更新全部 53 通道弹簧物理输出。 */
  update(dt: number, params: MascotParamMap): MascotPhysicsOutput {
    this.time += dt
    if (!this.enabled) {
      for (const k of Object.keys(this.channels)) {
        if (k === 'bodyYaw') this.out[k] = params.ParamBodyAngleX || 0
        else if (k === 'hipYaw') this.out[k] = (params.ParamBodyAngleX || 0) * 0.78
        else if (k === 'bodyLean') this.out[k] = params.ParamBodyLean || 0
        else if (k === 'bodyLeanLag') this.out[k] = params.ParamBodyLean || 0
        else if (k === 'shoulderZ') this.out[k] = (params.ParamBodyAngleZ || 0) * 0.4
        else this.out[k] = this.channels[k].step(dt, 0, 0)
      }
      return this.out
    }

    const safeDt = Math.max(dt, 1 / 120)
    const vHeadX = ((params.ParamAngleX ?? 0) - this.prevParams.ParamAngleX) / safeDt
    const vHeadY = ((params.ParamAngleY ?? 0) - this.prevParams.ParamAngleY) / safeDt
    const vHeadZ = ((params.ParamAngleZ ?? 0) - this.prevParams.ParamAngleZ) / safeDt
    const vBodyX = ((params.ParamBodyAngleX ?? 0) - this.prevParams.ParamBodyAngleX) / safeDt
    const vLean = ((params.ParamBodyLean ?? 0) - this.prevParams.ParamBodyLean) / safeDt
    const vBodyZ = ((params.ParamBodyAngleZ ?? 0) - this.prevParams.ParamBodyAngleZ) / safeDt
    const vArmR = ((params.ParamArmRightRaise ?? 0) - this.prevParams.ParamArmRightRaise) / safeDt
    const vElbR = ((params.ParamArmRightElbow ?? 0) - this.prevParams.ParamArmRightElbow) / safeDt
    const vArmL = ((params.ParamArmLeftRaise ?? 0) - this.prevParams.ParamArmLeftRaise) / safeDt
    const vElbL = ((params.ParamArmLeftElbow ?? 0) - this.prevParams.ParamArmLeftElbow) / safeDt

    const eyeROpenNow = params.ParamEyeROpen ?? params.ParamEyeOpen ?? 1
    const eyeLOpenNow = params.ParamEyeLOpen ?? params.ParamEyeOpen ?? 1
    const vEyeR = (eyeROpenNow - this.prevParams.ParamEyeROpen) / safeDt
    const vEyeL = (eyeLOpenNow - this.prevParams.ParamEyeLOpen) / safeDt
    const vBallX = ((params.ParamEyeBallX ?? 0) - this.prevParams.ParamEyeBallX) / safeDt
    const vBallY = ((params.ParamEyeBallY ?? 0) - this.prevParams.ParamEyeBallY) / safeDt
    const vBrowY = ((params.ParamBrowY ?? 0) - this.prevParams.ParamBrowY) / safeDt
    const vMOpen = ((params.ParamMouthOpenY ?? 0) - this.prevParams.ParamMouthOpenY) / safeDt
    const vMForm = ((params.ParamMouthForm ?? 0.25) - this.prevParams.ParamMouthForm) / safeDt
    const vMX = ((params.ParamMouthX ?? 0) - this.prevParams.ParamMouthX) / safeDt
    const vPuff = ((params.ParamCheekPuff ?? 0) - this.prevParams.ParamCheekPuff) / safeDt
    const vTong = ((params.ParamTongueOut ?? 0) - this.prevParams.ParamTongueOut) / safeDt

    for (const k of Object.keys(this.prevParams)) {
      if (k === 'ParamEyeROpen') this.prevParams[k] = eyeROpenNow
      else if (k === 'ParamEyeLOpen') this.prevParams[k] = eyeLOpenNow
      else this.prevParams[k] = params[k] ?? 0
    }

    // 1. 面部五官 16 通道果冻与高光物理
    const shock = clamp(params.ParamEyeShock || 0, 0, 1)
    const shockTrem = shock * (Math.sin(this.time * 42.0) * 0.55 + Math.cos(this.time * 67.0) * 0.35)

    this.out.eyeJellyRX = this.channels.eyeJellyRX.step(dt, 0, clamp(vBallX * 4.2 + vHeadX * 0.14 + shockTrem * 14.0, -28, 28))
    this.out.eyeJellyRY = this.channels.eyeJellyRY.step(dt, 0, clamp(vEyeR * 3.8 + vBallY * 4.0 + vHeadY * 0.14 + shockTrem * 12.0, -32, 32))
    this.out.eyeJellyLX = this.channels.eyeJellyLX.step(dt, 0, clamp(vBallX * 4.2 + vHeadX * 0.14 - shockTrem * 14.0, -28, 28))
    this.out.eyeJellyLY = this.channels.eyeJellyLY.step(dt, 0, clamp(vEyeL * 3.8 + vBallY * 4.0 + vHeadY * 0.14 + shockTrem * 12.0, -32, 32))

    const hiIdle = Math.sin(this.time * 2.4) * 0.08
    this.out.eyeHiR1 = this.channels.eyeHiR1.step(dt, hiIdle, clamp(vEyeR * 5.2 - vBallY * 4.8 + vHeadX * 0.18 + shockTrem * 24.0, -42, 42))
    this.out.eyeHiR2 = this.channels.eyeHiR2.step(dt, -hiIdle * 1.2, clamp(-vEyeR * 4.6 + vBallX * 5.2 - vHeadY * 0.18 - shockTrem * 28.0, -46, 46))
    this.out.eyeHiL1 = this.channels.eyeHiL1.step(dt, hiIdle, clamp(vEyeL * 5.2 - vBallY * 4.8 + vHeadX * 0.18 - shockTrem * 24.0, -42, 42))
    this.out.eyeHiL2 = this.channels.eyeHiL2.step(dt, -hiIdle * 1.2, clamp(-vEyeL * 4.6 + vBallX * 5.2 - vHeadY * 0.18 + shockTrem * 28.0, -46, 46))

    this.out.eyeLashR = this.channels.eyeLashR.step(dt, 0, clamp(-vEyeR * 5.6 - vHeadZ * 0.35, -40, 40))
    this.out.eyeLashL = this.channels.eyeLashL.step(dt, 0, clamp(-vEyeL * 5.6 + vHeadZ * 0.35, -40, 40))

    this.out.browLagR = this.channels.browLagR.step(dt, 0, clamp(-vBrowY * 4.0 - vEyeR * 1.6, -26, 26))
    this.out.browLagL = this.channels.browLagL.step(dt, 0, clamp(-vBrowY * 4.0 - vEyeL * 1.6, -26, 26))

    this.out.cheekWiggleX = this.channels.cheekWiggleX.step(dt, 0, clamp(vMX * 5.5 + vMForm * 3.8 + vPuff * 5.2 - vHeadX * 0.18, -36, 36))
    this.out.cheekWiggleY = this.channels.cheekWiggleY.step(dt, 0, clamp(-vMOpen * 5.2 + vPuff * 4.8 - vHeadY * 0.22, -36, 36))
    this.out.lipBounce = this.channels.lipBounce.step(dt, 0, clamp(vMOpen * 4.5 + vMForm * 3.2, -32, 32))
    this.out.tongueBounce = this.channels.tongueBounce.step(dt, 0, clamp(vTong * 6.5 + vMOpen * 3.4 - vHeadY * 0.2, -38, 38))

    // 2. 九轴身体微转与前倾次级滞后（收敛至安全幅度，确保合成转角不超过 15°）
    const targetBodyYaw = clamp((params.ParamBodyAngleX || 0) + (params.ParamAngleX || 0) * 0.12, -10.5, 10.5)
    const targetLean = clamp(params.ParamBodyLean || 0, -10.0, 13.0)
    this.out.bodyYaw = this.channels.bodyYaw.step(dt, targetBodyYaw, 0)
    this.out.hipYaw = this.channels.hipYaw.step(dt, this.out.bodyYaw * 0.78, 0)
    this.out.bodyLean = this.channels.bodyLean.step(dt, targetLean, 0)
    this.out.bodyLeanLag = this.channels.bodyLeanLag.step(dt, this.out.bodyLean, 0)
    this.out.shoulderZ = this.channels.shoulderZ.step(dt, (params.ParamBodyAngleZ || 0) * 0.5 - this.out.bodyYaw * 0.1, -vBodyZ * 0.35)

    // 3. 自然风场与三级青玉莲花灯级联摆动
    const windBase = params.ParamWind ?? 0.28
    const gust =
      windBase * (1.0 + 0.44 * Math.sin(this.time * 1.35) + 0.26 * Math.sin(this.time * 2.85 + 1.1) + 0.14 * Math.cos(this.time * 4.6))
    const gust2 = windBase * (1.0 + 0.42 * Math.sin(this.time * 1.52 + 0.9) + 0.24 * Math.cos(this.time * 3.1))
    const gust3 = windBase * (1.0 + 0.46 * Math.sin(this.time * 1.72 + 2.2) + 0.22 * Math.sin(this.time * 3.55 + 0.4))

    const armLAcc = clamp((vArmL + vElbL * 0.75) * 1.8 + vBodyZ * 1.2 - vBodyX * 0.75 + vLean * 0.55, -200, 200)
    const chainVal = this.channels.lanternChain.step(dt, gust * 11.5 - (params.ParamBodyAngleZ || 0) * 0.6 + Math.sin(this.time * 2.3) * 0.8, armLAcc)
    const lanternBodyAcc = clamp(((chainVal - this.out.lanternChain) / safeDt) * 0.65 + armLAcc * 0.5, -220, 220)
    const bodyVal = this.channels.lanternBody.step(dt, chainVal * 1.22 + gust * 5.8, lanternBodyAcc)
    const tasAcc = clamp(((bodyVal - this.out.lanternBody) / safeDt) * 0.75, -260, 260)
    const tasselVal = this.channels.lanternTassel.step(dt, bodyVal * 1.28 + gust * 9.5 + Math.sin(this.time * 3.1 + 0.8) * 2.2, tasAcc)

    this.out.lanternChain = chainVal
    this.out.lanternBody = bodyVal
    this.out.lanternTassel = tasselVal

    // 4. 发丝、双发髻与五枚头饰花苞弹簧
    const headAcc = clamp(-vHeadZ * 1.65 - vHeadX * 0.85 - vBodyZ * 1.1 - vBodyX * 0.65, -180, 180)
    const headVertAcc = clamp(-vHeadY * 1.45 + vHeadZ * 0.6 + vLean * 1.1, -180, 180)
    const angleZ = params.ParamAngleZ || 0

    this.out.hairBackR = this.channels.hairBackR.step(dt, gust * 13.5 - angleZ * 0.42 + Math.sin(this.time * 1.7) * 1.8, headAcc * 0.75 - vArmR * 0.25)
    this.out.hairBackL = this.channels.hairBackL.step(dt, gust2 * 13.5 - angleZ * 0.42 + Math.sin(this.time * 1.85 + 1.2) * 1.8, headAcc * 0.75 + vArmL * 0.25)
    this.out.hairFront = this.channels.hairFront.step(dt, gust * 4.5 - angleZ * 0.18 + Math.sin(this.time * 2.3 + 0.4) * 0.8, headAcc * 0.42)
    this.out.hairBunR = this.channels.hairBunR.step(dt, gust * 3.2 - angleZ * 0.22 + Math.sin(this.time * 2.5 + 0.3) * 0.9, headAcc * 0.55 + headVertAcc * 0.45)
    this.out.hairBunL = this.channels.hairBunL.step(dt, gust2 * 3.2 - angleZ * 0.22 + Math.sin(this.time * 2.65 + 1.7) * 0.9, headAcc * 0.55 - headVertAcc * 0.45)

    this.out.crownFlower = this.channels.crownFlower.step(dt, gust * 4.2 - angleZ * 0.26 + Math.sin(this.time * 2.9 + 0.2) * 1.1, headAcc * 0.72 + headVertAcc * 0.85)
    this.out.headBudR = this.channels.headBudR.step(dt, gust * 7.8 - angleZ * 0.42 + Math.sin(this.time * 3.3 + 0.7) * 1.9, headAcc * 1.05 + headVertAcc * 0.75)
    this.out.headBudL = this.channels.headBudL.step(dt, gust3 * 7.8 - angleZ * 0.42 + Math.sin(this.time * 3.45 + 2.1) * 1.9, headAcc * 1.05 - headVertAcc * 0.75)
    this.out.headFlowerR = this.channels.headFlowerR.step(dt, gust * 5.6 - angleZ * 0.32 + Math.sin(this.time * 3.05 + 1.1) * 1.4, headAcc * 0.88 + headVertAcc * 0.62)
    this.out.headFlowerL = this.channels.headFlowerL.step(dt, gust2 * 5.6 - angleZ * 0.32 + Math.sin(this.time * 3.15 + 2.5) * 1.4, headAcc * 0.88 - headVertAcc * 0.62)

    this.out.sideHairR = this.channels.sideHairR.step(dt, gust * 8.5 - angleZ * 0.5 + Math.sin(this.time * 2.0 + 0.6) * 1.1, headAcc * 0.72)
    this.out.sideHairL = this.channels.sideHairL.step(dt, gust2 * 8.5 - angleZ * 0.5 + Math.sin(this.time * 2.15 + 1.8) * 1.1, headAcc * 0.72)
    this.out.headRibbonR = this.channels.headRibbonR.step(dt, gust * 17.5 - angleZ * 0.52 + Math.sin(this.time * 2.4 + 0.2) * 2.2, headAcc * 0.95)
    this.out.headRibbonL = this.channels.headRibbonL.step(dt, gust2 * 17.5 - angleZ * 0.52 + Math.sin(this.time * 2.55 + 1.4) * 2.2, headAcc * 0.95)
    this.out.earringR = this.channels.earringR.step(dt, gust * 8.5 - angleZ * 0.85 + Math.sin(this.time * 2.9 + 0.5) * 1.1, headAcc * 1.2)
    this.out.earringL = this.channels.earringL.step(dt, gust2 * 8.5 - angleZ * 0.85 + Math.sin(this.time * 2.75 + 1.7) * 1.1, headAcc * 1.2)

    // 5. 披帛、腰饰与四层独立汉服长裙
    const torsoAcc = clamp(-vBodyZ * 1.55 - vBodyX * 0.95, -180, 180)
    const leanSwing = vLean * 0.42
    const bodyAngleZ = params.ParamBodyAngleZ || 0

    this.out.backRibbonR = this.channels.backRibbonR.step(dt, gust * 18.0 - this.out.bodyYaw * 0.25 + Math.sin(this.time * 2.05 + 0.5) * 2.5, torsoAcc * 0.85 - vArmR * 0.35 - leanSwing)
    this.out.backRibbonL = this.channels.backRibbonL.step(dt, gust2 * 18.0 - this.out.bodyYaw * 0.25 + Math.sin(this.time * 2.2 + 1.7) * 2.5, torsoAcc * 0.85 + vArmL * 0.35 + leanSwing)

    this.out.skirtUnder = this.channels.skirtUnder.step(dt, gust * 9.5 - bodyAngleZ * 0.62 - this.out.bodyYaw * 0.14 + Math.sin(this.time * 1.72) * 1.2, torsoAcc * 0.85)
    this.out.skirtOverR = this.channels.skirtOverR.step(dt, gust2 * 13.5 - bodyAngleZ * 0.72 - this.out.bodyYaw * 0.18 + Math.sin(this.time * 2.2 + 0.55) * 1.8, torsoAcc * 1.08 - vArmR * 0.36 - leanSwing * 0.6)
    this.out.skirtOverL = this.channels.skirtOverL.step(dt, gust3 * 13.5 - bodyAngleZ * 0.72 - this.out.bodyYaw * 0.18 + Math.sin(this.time * 2.32 + 1.85) * 1.8, torsoAcc * 1.08 + vArmL * 0.36 + leanSwing * 0.6)
    this.out.skirtFront = this.channels.skirtFront.step(dt, gust * 11.2 - bodyAngleZ * 0.68 - this.out.bodyYaw * 0.16 + Math.sin(this.time * 2.02 + 1.15) * 1.5, torsoAcc * 1.02)

    this.out.waistTassel = this.channels.waistTassel.step(dt, gust2 * 9.2 - bodyAngleZ * 0.78 + Math.sin(this.time * 2.15 + 0.9) * 1.4, torsoAcc * 1.25)
    this.out.waistRibbonR = this.channels.waistRibbonR.step(dt, gust * 12.8 - bodyAngleZ * 0.7 + Math.sin(this.time * 2.35 + 0.3) * 1.8, torsoAcc * 1.12 - vArmR * 0.25 - leanSwing * 0.5)
    this.out.waistRibbonL = this.channels.waistRibbonL.step(dt, gust3 * 12.8 - bodyAngleZ * 0.7 + Math.sin(this.time * 2.5 + 1.6) * 1.8, torsoAcc * 1.12 + vArmL * 0.25 + leanSwing * 0.5)

    // 6. 宽大广袖与双袖独立重力青玉流苏
    const ornRAcc = clamp(-(vArmR * 1.75 + vElbR * 0.65) - vBodyZ * 1.35 - vBodyX * 0.65 - leanSwing * 0.9, -240, 240)
    const ornLAcc = clamp((vArmL * 1.75 + vElbL * 0.65) - vBodyZ * 1.35 - vBodyX * 0.65 + leanSwing * 0.9, -240, 240)
    this.out.sleeveR = this.channels.sleeveR.step(dt, gust * 8.8 + Math.sin(this.time * 1.85 + 0.4) * 1.6, -(vArmR + vElbR * 0.85) * 1.35 - vBodyZ * 0.8)
    this.out.sleeveL = this.channels.sleeveL.step(dt, gust2 * 8.8 + Math.sin(this.time * 1.95 + 1.5) * 1.6, (vArmL + vElbL * 0.85) * 1.35 - vBodyZ * 0.8)
    this.out.sleeveOrnR = this.channels.sleeveOrnR.step(dt, gust * 14.0 - bodyAngleZ * 0.85 + Math.sin(this.time * 2.75 + 0.5) * 2.4, ornRAcc)
    this.out.sleeveOrnL = this.channels.sleeveOrnL.step(dt, gust3 * 14.0 - bodyAngleZ * 0.85 + Math.sin(this.time * 2.85 + 1.9) * 2.4, ornLAcc)

    return this.out
  }
}
