import {
  reportCdnAssetLoadFailure,
  reportCdnAssetLoadSuccess,
  resolveCdnAssetUrl,
} from '../game/cdnAssets'
import type { Live2DPhysicsSystem } from './physics'
import type {
  AtlasUvRect,
  MascotAtlasModelData,
  MascotEyeAnchor,
  MascotHitZone,
  MascotLayerSpec,
  MascotMouthAnchor,
  MascotParamMap,
  MascotPhysicsOutput,
} from './types'

/** 蜜蜂图床 CDN 资源键与同源标清兜底路径（双档共享完全一致的归一化图集 UV） */
export const MASCOT_DIFFUSE_CDN_KEY = 'mascot:qingdeng-diffuse'
export const MASCOT_NORMAL_CDN_KEY = 'mascot:qingdeng-normal'
export const MASCOT_DIFFUSE_LOCAL_URL = '/mascot/qingdeng-diffuse.webp'
export const MASCOT_NORMAL_LOCAL_URL = '/mascot/qingdeng-normal.webp'

const VERT_SRC = `#version 300 es
precision highp float;
in vec2 a_pos;
in vec2 a_uv;
in vec2 a_canvasUv;
uniform vec2 u_resolution;
uniform vec2 u_pan;
uniform float u_zoom;
uniform vec4 u_texRect;
uniform vec4 u_normRect;
out vec2 v_texUv;
out vec2 v_normUv;
out vec2 v_canvasUv;
void main() {
  vec2 centered = (a_pos - 512.0) * u_zoom + u_pan;
  vec2 clip = (centered / (u_resolution * 0.5)) * vec2(1.0, -1.0);
  gl_Position = vec4(clip, 0.0, 1.0);
  v_texUv = u_texRect.xy + a_uv * u_texRect.zw;
  v_normUv = u_normRect.xy + a_uv * u_normRect.zw;
  v_canvasUv = a_canvasUv;
}
`

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_texUv;
in vec2 v_normUv;
in vec2 v_canvasUv;
uniform sampler2D u_tex;
uniform sampler2D u_normalTex;
uniform float u_useNormalMap;
uniform vec2 u_headRot;
uniform float u_clothMat;
uniform float u_normStrength;
uniform float u_lanternGlow;
uniform float u_opacity;
uniform float u_turnShade;
uniform float u_pitchShade;
out vec4 outColor;
void main() {
  vec4 c = texture(u_tex, v_texUv);
  if (c.a < 0.004) discard;
  vec3 rgb = c.rgb;

  if (u_useNormalMap > 0.5) {
    vec3 nTex = texture(u_normalTex, v_normUv).rgb;
    vec3 n0 = normalize(nTex * 2.0 - 1.0);
    float cy = cos(u_headRot.x), sy = sin(u_headRot.x);
    float cp = cos(u_headRot.y), sp = sin(u_headRot.y);
    float x1 =  n0.x * cy + n0.z * sy;
    float z1 = -n0.x * sy + n0.z * cy;
    float y2 =  n0.y * cp - z1   * sp;
    float z2 =  n0.y * sp + z1   * cp;
    vec3 nr = normalize(vec3(x1, y2, z2));

    vec3 Lkey = normalize(vec3(-0.26, -0.40, 0.87));
    float wrapK = mix(0.52, 0.44, u_clothMat);
    float w0 = clamp((dot(n0, Lkey) + wrapK) / (1.0 + wrapK), 0.0, 1.0);
    float wr = clamp((dot(nr, Lkey) + wrapK) / (1.0 + wrapK), 0.0, 1.0);
    float dLit = (wr - w0) * max(0.2, u_normStrength);
    if (dLit >= 0.0) {
      vec3 hiTint = mix(vec3(0.24, 0.21, 0.17), vec3(0.26, 0.29, 0.26), u_clothMat);
      rgb *= (1.0 + dLit * hiTint);
    } else {
      vec3 shTint = mix(vec3(0.24, 0.40, 0.32), vec3(0.42, 0.29, 0.26), u_clothMat);
      rgb *= clamp(1.0 + dLit * shTint, vec3(0.62), vec3(1.0));
    }

    vec3 Llan = normalize(vec3(0.84, 0.22, 0.49));
    float rim0 = pow(clamp(dot(n0, Llan), 0.0, 1.0), 2.3);
    float rimR = pow(clamp(dot(nr, Llan), 0.0, 1.0), 2.3);
    float fresnel = pow(clamp(1.0 - max(0.0, nr.z), 0.0, 1.0), 1.8);
    float lanBounce = max(0.0, (rimR - rim0) * 0.62 + rimR * fresnel * 0.24) * clamp(u_lanternGlow, 0.0, 1.5);
    float bounceScale = mix(0.22, 0.32, u_clothMat);
    rgb += vec3(0.18, 0.44, 0.33) * lanBounce * bounceScale;
  } else {
    if (abs(u_turnShade) > 0.005) {
      float side = clamp((v_canvasUv.x - 0.472) * 5.2, -1.0, 1.0);
      float lit = 1.0 - side * u_turnShade * 0.11;
      rgb *= clamp(lit, 0.84, 1.05);
    }
    if (abs(u_pitchShade) > 0.005) {
      float vOff = clamp((v_canvasUv.y - 0.255) * 9.0, -1.0, 1.0);
      float pLit = 1.0 + vOff * u_pitchShade * 0.085;
      rgb *= clamp(pLit, 0.86, 1.05);
    }
  }

  outColor = vec4(rgb, c.a * u_opacity);
}
`

const FRAG_CLIPPED_SRC = `#version 300 es
precision highp float;
in vec2 v_texUv;
uniform sampler2D u_tex;
uniform sampler2D u_maskTex;
uniform vec2 u_viewport;
uniform float u_opacity;
out vec4 outColor;
void main() {
  vec4 c = texture(u_tex, v_texUv);
  vec2 screenUV = gl_FragCoord.xy / u_viewport;
  float maskA = texture(u_maskTex, screenUV).a;
  float a = c.a * maskA * u_opacity;
  if (a < 0.004) discard;
  outColor = vec4(c.rgb, a);
}
`

const MASK_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_canvasUv;
out vec4 outColor;
void main() {
  float eu = clamp(min(v_canvasUv.x * 28.0, (1.0 - v_canvasUv.x) * 28.0), 0.0, 1.0);
  float ev = clamp(min(v_canvasUv.y * 28.0, (1.0 - v_canvasUv.y) * 28.0), 0.0, 1.0);
  outColor = vec4(1.0, 1.0, 1.0, eu * ev);
}
`

interface ProgramUniforms {
  readonly prog: WebGLProgram
  readonly aPos: number
  readonly aUv: number
  readonly aCanvasUv: number
  readonly uResolution: WebGLUniformLocation | null
  readonly uPan: WebGLUniformLocation | null
  readonly uZoom: WebGLUniformLocation | null
  readonly uTexRect: WebGLUniformLocation | null
  readonly uNormRect: WebGLUniformLocation | null
  readonly uTex: WebGLUniformLocation | null
  readonly uNormalTex: WebGLUniformLocation | null
  readonly uMaskTex: WebGLUniformLocation | null
  readonly uViewport: WebGLUniformLocation | null
  readonly uUseNormalMap: WebGLUniformLocation | null
  readonly uHeadRot: WebGLUniformLocation | null
  readonly uClothMat: WebGLUniformLocation | null
  readonly uNormStrength: WebGLUniformLocation | null
  readonly uLanternGlow: WebGLUniformLocation | null
  readonly uOpacity: WebGLUniformLocation | null
  readonly uTurnShade: WebGLUniformLocation | null
  readonly uPitchShade: WebGLUniformLocation | null
}

interface GridMesh {
  readonly cols: number
  readonly rows: number
  readonly basePos: Float32Array
  readonly defPos: Float32Array
  readonly posBuf: WebGLBuffer
  readonly uvBuf: WebGLBuffer
  readonly canvasUvBuf: WebGLBuffer
  readonly triBuf: WebGLBuffer
  readonly triCount: number
}

interface RuntimeLayer extends MascotLayerSpec {
  visible: boolean
  opacity: number
  readonly mesh: GridMesh
}

interface LanternParticle {
  angle: number
  radius: number
  speed: number
  driftY: number
  phase: number
  size: number
}

const IDENTITY_RECT: AtlasUvRect = [0, 0, 1, 1]
const EYE_R_CLIP_IDS = new Set(['eye_R_iris', 'eye_R_pupil', 'eye_R_glow', 'eye_R_hi_main', 'eye_R_hi_sub'])
const EYE_L_CLIP_IDS = new Set(['eye_L_iris', 'eye_L_pupil', 'eye_L_glow', 'eye_L_hi_main', 'eye_L_hi_sub'])
const MOUTH_CLIP_IDS = new Set(['mouth_cavity', 'mouth_teeth_upper', 'mouth_teeth_lower'])

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)
  if (!s) throw new Error('WebGL2 createShader failed')
  gl.shaderSource(s, src)
  gl.compileShader(s)
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(s) || 'unknown shader error'
    gl.deleteShader(s)
    throw new Error(`Mascot shader error: ${info}`)
  }
  return s
}

function createProgramInfo(gl: WebGL2RenderingContext, vs: string, fs: string): ProgramUniforms {
  const prog = gl.createProgram()
  if (!prog) throw new Error('WebGL2 createProgram failed')
  const vShader = compileShader(gl, gl.VERTEX_SHADER, vs)
  const fShader = compileShader(gl, gl.FRAGMENT_SHADER, fs)
  gl.attachShader(prog, vShader)
  gl.attachShader(prog, fShader)
  gl.linkProgram(prog)
  gl.deleteShader(vShader)
  gl.deleteShader(fShader)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'unknown link error'
    gl.deleteProgram(prog)
    throw new Error(`Mascot link error: ${info}`)
  }
  return {
    prog,
    aPos: gl.getAttribLocation(prog, 'a_pos'),
    aUv: gl.getAttribLocation(prog, 'a_uv'),
    aCanvasUv: gl.getAttribLocation(prog, 'a_canvasUv'),
    uResolution: gl.getUniformLocation(prog, 'u_resolution'),
    uPan: gl.getUniformLocation(prog, 'u_pan'),
    uZoom: gl.getUniformLocation(prog, 'u_zoom'),
    uTexRect: gl.getUniformLocation(prog, 'u_texRect'),
    uNormRect: gl.getUniformLocation(prog, 'u_normRect'),
    uTex: gl.getUniformLocation(prog, 'u_tex'),
    uNormalTex: gl.getUniformLocation(prog, 'u_normalTex'),
    uMaskTex: gl.getUniformLocation(prog, 'u_maskTex'),
    uViewport: gl.getUniformLocation(prog, 'u_viewport'),
    uUseNormalMap: gl.getUniformLocation(prog, 'u_useNormalMap'),
    uHeadRot: gl.getUniformLocation(prog, 'u_headRot'),
    uClothMat: gl.getUniformLocation(prog, 'u_clothMat'),
    uNormStrength: gl.getUniformLocation(prog, 'u_normStrength'),
    uLanternGlow: gl.getUniformLocation(prog, 'u_lanternGlow'),
    uOpacity: gl.getUniformLocation(prog, 'u_opacity'),
    uTurnShade: gl.getUniformLocation(prog, 'u_turnShade'),
    uPitchShade: gl.getUniformLocation(prog, 'u_pitchShade'),
  }
}

function rotPt(x: number, y: number, px: number, py: number, rad: number): [number, number] {
  const dx = x - px
  const dy = y - py
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  return [px + dx * c - dy * s, py + dx * s + dy * c]
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}

function closestPtOnSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): [number, number, number] {
  const vx = bx - ax
  const vy = by - ay
  const lenSq = vx * vx + vy * vy
  if (lenSq < 1e-6) {
    return [ax, ay, Math.hypot(px - ax, py - ay)]
  }
  const t = clamp(((px - ax) * vx + (py - ay) * vy) / lenSq, 0, 1)
  const cx = ax + vx * t
  const cy = ay + vy * t
  return [cx, cy, Math.hypot(px - cx, py - cy)]
}

/** 加载单张跨域安全图像；超时或出错抛出异常由上层触发同源兜底。 */
function loadImageElement(url: string, crossOrigin: boolean, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'))
      return
    }
    const img = new Image()
    if (crossOrigin) img.crossOrigin = 'anonymous'
    let settled = false

    const cleanup = (): void => {
      img.onload = null
      img.onerror = null
      signal?.removeEventListener('abort', onAbort)
      window.clearTimeout(timeoutId)
    }

    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      img.src = ''
      reject(new Error('Aborted'))
    }

    const timeoutId = window.setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      img.src = ''
      reject(new Error(`Timeout loading mascot atlas: ${url}`))
    }, 12_000)

    signal?.addEventListener('abort', onAbort, { once: true })
    img.onload = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve(img)
    }
    img.onerror = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`Failed to load mascot atlas: ${url}`))
    }
    img.src = url
  })
}

/** CDN HD 优先加载图集，任一异常自动上报熔断器并无缝切换同源标清兜底。 */
async function loadAtlasImageWithFallback(
  cdnKey: string,
  localUrl: string,
  signal?: AbortSignal,
): Promise<{ img: HTMLImageElement; usedCdn: boolean }> {
  const cdnUrl = resolveCdnAssetUrl(cdnKey, localUrl)
  if (cdnUrl) {
    try {
      const img = await loadImageElement(cdnUrl, true, signal)
      reportCdnAssetLoadSuccess(cdnUrl)
      return { img, usedCdn: true }
    } catch (err) {
      if (signal?.aborted) throw err
      reportCdnAssetLoadFailure(cdnUrl)
    }
  }
  const localImg = await loadImageElement(localUrl, false, signal)
  return { img: localImg, usedCdn: false }
}

/**
 * 青玉莲灯少女图集版 WebGL2 看板娘渲染引擎：
 * - 全部 76 层网格仅绑定 2 张合图（Diffuse Atlas + Normal Atlas），GPU 显存降低 95%；
 * - 保留 4 个硬件裁剪 FBO、双关节平滑弯曲手臂、三级莲花灯碰撞求解、3D 雕刻法线光照与青玉萤火粒子；
 * - 内部施加 <= 15° 黄金视觉角度硬护栏，确保在任何状态叠加下都优雅自然零畸变；
 * - 提供完整 `dispose()` 清理所有 WebGL 资源。
 */
export class Live2DAtlasEngine {
  readonly canvas: HTMLCanvasElement
  readonly overlay: HTMLCanvasElement
  private readonly octx: CanvasRenderingContext2D | null
  private readonly gl: WebGL2RenderingContext

  private readonly progMain: ProgramUniforms
  private readonly progClip: ProgramUniforms
  private readonly progMask: ProgramUniforms

  private readonly maskFBO_R: WebGLFramebuffer
  private readonly maskTex_R: WebGLTexture
  private readonly maskFBO_L: WebGLFramebuffer
  private readonly maskTex_L: WebGLTexture
  private readonly maskFBO_M: WebGLFramebuffer
  private readonly maskTex_M: WebGLTexture
  private readonly maskFBO_Face: WebGLFramebuffer
  private readonly maskTex_Face: WebGLTexture

  private fboW = 0
  private fboH = 0
  private diffuseTex: WebGLTexture | null = null
  private normalTex: WebGLTexture | null = null
  private model: MascotAtlasModelData | null = null
  private layers: RuntimeLayer[] = []
  private layerMap = new Map<string, RuntimeLayer>()
  private mouthMaskMesh: GridMesh | null = null
  private disposed = false

  zoom = 1.0
  panX = 0
  panY = 0
  dpr = 1
  enableNormalMap = true
  usedCdnAtlas = false

  private time = 0
  private _bodyTurnNorm = 0
  private _headTurnNorm = 0
  private _headPitchNorm = 0
  private _bodyYawRad = 0
  private _hipYawRad = 0
  private _bodyLeanRad = 0
  private _headYawRad = 0
  private _headPitchRad = 0
  private _armRRad = 0
  private _armLRad = 0
  private _tongueOut = 0
  private _effMouthOpen = 0

  private readonly particles: LanternParticle[] = Array.from({ length: 24 }, (_, i) => ({
    angle: Math.random() * Math.PI * 2,
    radius: 24 + Math.random() * 105,
    speed: 0.35 + Math.random() * 0.65,
    driftY: Math.random() * 120,
    phase: Math.random() * Math.PI * 2 + i,
    size: 1.3 + Math.random() * 2.4,
  }))

  private readonly worldAnchors: {
    headCenter: [number, number]
    cheekCenter: [number, number]
    lanternCenter: [number, number]
    rightArmCenter: [number, number]
    leftArmCenter: [number, number]
  } = {
    headCenter: [483.5, 224],
    cheekCenter: [483.5, 265],
    lanternCenter: [790, 636],
    rightArmCenter: [330, 520],
    leftArmCenter: [625, 520],
  }

  constructor(glCanvas: HTMLCanvasElement, overlayCanvas: HTMLCanvasElement) {
    this.canvas = glCanvas
    this.overlay = overlayCanvas
    this.octx = overlayCanvas.getContext('2d')

    const gl = glCanvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: true,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
    })
    if (!gl) {
      throw new Error('WebGL2 unavailable')
    }
    this.gl = gl

    this.progMain = createProgramInfo(gl, VERT_SRC, FRAG_SRC)
    this.progClip = createProgramInfo(gl, VERT_SRC, FRAG_CLIPPED_SRC)
    this.progMask = createProgramInfo(gl, VERT_SRC, MASK_FRAG_SRC)

    const createFboPair = (): [WebGLFramebuffer, WebGLTexture] => {
      const fbo = gl.createFramebuffer()
      const tex = gl.createTexture()
      if (!fbo || !tex) throw new Error('Failed to allocate mascot FBO')
      return [fbo, tex]
    }
    ;[this.maskFBO_R, this.maskTex_R] = createFboPair()
    ;[this.maskFBO_L, this.maskTex_L] = createFboPair()
    ;[this.maskFBO_M, this.maskTex_M] = createFboPair()
    ;[this.maskFBO_Face, this.maskTex_Face] = createFboPair()
  }

  /** 按容器 CSS 尺寸与 DPR 调整画布和 4 个硬件裁剪 FBO。 */
  resize(width: number, height: number, dpr = Math.min(window.devicePixelRatio || 1, 2)): void {
    if (this.disposed) return
    const safeDpr = Math.max(1, Math.min(2, dpr))
    const w = Math.max(1, Math.round(width * safeDpr))
    const h = Math.max(1, Math.round(height * safeDpr))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
      this.overlay.width = w
      this.overlay.height = h
      this.dpr = safeDpr
      this._ensureFBOs(w, h)
    }
  }

  private _initFBO(fbo: WebGLFramebuffer, tex: WebGLTexture, w: number, h: number): void {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
  }

  private _ensureFBOs(w: number, h: number): void {
    if (this.fboW === w && this.fboH === h) return
    this.fboW = w
    this.fboH = h
    this._initFBO(this.maskFBO_R, this.maskTex_R, w, h)
    this._initFBO(this.maskFBO_L, this.maskTex_L, w, h)
    this._initFBO(this.maskFBO_M, this.maskTex_M, w, h)
    this._initFBO(this.maskFBO_Face, this.maskTex_Face, w, h)
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null)
  }

  private _uploadAtlasTexture(img: HTMLImageElement): WebGLTexture {
    const gl = this.gl
    const tex = gl.createTexture()
    if (!tex) throw new Error('WebGL2 createTexture failed')
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return tex
  }

  private _buildGridMesh(
    cols: number,
    rows: number,
    uvMode: 'canvas' | 'unit',
    bbox: readonly [number, number, number, number] = [0, 0, 1024, 1024],
  ): GridMesh {
    const gl = this.gl
    // canvas 层的 bbox 已在打包期精确对齐至偶数裁剪盒（含原 pad=4），直接作为网格起止边界
    const [ax0, ay0, ax1, ay1] = bbox
    const numVerts = (cols + 1) * (rows + 1)
    const basePos = new Float32Array(numVerts * 2)
    const defPos = new Float32Array(numVerts * 2)
    const uvs = new Float32Array(numVerts * 2)
    const canvasUvs = new Float32Array(numVerts * 2)

    let vi = 0
    for (let r = 0; r <= rows; r++) {
      const rv = r / rows
      const y = ay0 + (ay1 - ay0) * rv
      for (let c = 0; c <= cols; c++) {
        const cu = c / cols
        const x = ax0 + (ax1 - ax0) * cu
        basePos[vi * 2] = x
        basePos[vi * 2 + 1] = y
        defPos[vi * 2] = x
        defPos[vi * 2 + 1] = y
        uvs[vi * 2] = cu
        uvs[vi * 2 + 1] = rv
        if (uvMode === 'unit') {
          canvasUvs[vi * 2] = cu
          canvasUvs[vi * 2 + 1] = rv
        } else {
          canvasUvs[vi * 2] = x / 1024.0
          canvasUvs[vi * 2 + 1] = y / 1024.0
        }
        vi++
      }
    }

    const triIndices: number[] = []
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i0 = r * (cols + 1) + c
        const i1 = i0 + 1
        const i2 = i0 + cols + 1
        const i3 = i2 + 1
        triIndices.push(i0, i1, i2, i1, i3, i2)
      }
    }

    const posBuf = gl.createBuffer()
    const uvBuf = gl.createBuffer()
    const canvasUvBuf = gl.createBuffer()
    const triBuf = gl.createBuffer()
    if (!posBuf || !uvBuf || !canvasUvBuf || !triBuf) {
      throw new Error('Failed to allocate mascot mesh buffers')
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf)
    gl.bufferData(gl.ARRAY_BUFFER, defPos, gl.DYNAMIC_DRAW)
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf)
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW)
    gl.bindBuffer(gl.ARRAY_BUFFER, canvasUvBuf)
    gl.bufferData(gl.ARRAY_BUFFER, canvasUvs, gl.STATIC_DRAW)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triBuf)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(triIndices), gl.STATIC_DRAW)

    return {
      cols,
      rows,
      basePos,
      defPos,
      posBuf,
      uvBuf,
      canvasUvBuf,
      triBuf,
      triCount: triIndices.length,
    }
  }

  private _buildLayerMesh(ls: MascotLayerSpec): GridMesh {
    const t = ls.meshType
    if (t === 'param_eye_sclera') return this._buildGridMesh(20, 10, 'unit')
    if (t === 'param_eye_upper') return this._buildGridMesh(24, 4, 'unit')
    if (t === 'param_eye_wing') return this._buildGridMesh(10, 4, 'unit')
    if (t === 'param_eye_lower') return this._buildGridMesh(18, 4, 'unit')
    if (t === 'param_eye_fold') return this._buildGridMesh(18, 3, 'unit')
    if (t === 'param_mouth_cavity') return this._buildGridMesh(16, 10, 'unit')
    if (t === 'param_mouth_teeth_upper') return this._buildGridMesh(14, 6, 'unit')
    if (t === 'param_mouth_teeth_lower') return this._buildGridMesh(14, 6, 'unit')
    if (t === 'param_mouth_tongue') return this._buildGridMesh(14, 10, 'unit')
    if (t === 'param_mouth_upper') return this._buildGridMesh(24, 4, 'unit')
    if (t === 'param_mouth_lower') return this._buildGridMesh(24, 4, 'unit')
    if (t === 'brow') return this._buildGridMesh(14, 4, 'canvas', ls.bbox)
    if (t === 'chest' || t === 'lapel') return this._buildGridMesh(12, 14, 'canvas', ls.bbox)
    if (ls.id === 'collar_back') return this._buildGridMesh(8, 6, 'canvas', ls.bbox)
    if (ls.id === 'waist_flower_knot') return this._buildGridMesh(8, 8, 'canvas', ls.bbox)
    if (t === 'arm_2bone') return this._buildGridMesh(20, 26, 'canvas', ls.bbox)
    if (t === 'hand_cuff') return this._buildGridMesh(12, 12, 'canvas', ls.bbox)
    if (t === 'neck') return this._buildGridMesh(10, 14, 'canvas', ls.bbox)
    if (t === 'hair_full') return this._buildGridMesh(18, 20, 'canvas', ls.bbox)
    if (t === 'hair_buns') return this._buildGridMesh(16, 14, 'canvas', ls.bbox)
    if (t === 'skirt_layer') return this._buildGridMesh(14, 20, 'canvas', ls.bbox)
    if (t === 'dress') return this._buildGridMesh(20, 22, 'canvas', ls.bbox)
    if (t === 'hair' || t === 'ribbon') return this._buildGridMesh(14, 18, 'canvas', ls.bbox)
    if (t === 'tassel') return this._buildGridMesh(6, 12, 'canvas', ls.bbox)
    if (t === 'head') return this._buildGridMesh(18, 18, 'canvas', ls.bbox)
    if (t === 'eye') return this._buildGridMesh(10, 10, 'canvas', ls.bbox)
    return this._buildGridMesh(6, 6, 'canvas', ls.bbox)
  }

  /** 并行拉取双图集（CDN HD 优先、同源 SD 兜底）并构建全部 76 层 ArtMesh。 */
  async loadModel(modelData: MascotAtlasModelData, signal?: AbortSignal): Promise<void> {
    const [diffuseRes, normalRes] = await Promise.all([
      loadAtlasImageWithFallback(MASCOT_DIFFUSE_CDN_KEY, MASCOT_DIFFUSE_LOCAL_URL, signal),
      loadAtlasImageWithFallback(MASCOT_NORMAL_CDN_KEY, MASCOT_NORMAL_LOCAL_URL, signal).catch(() => null),
    ])

    if (this.disposed || signal?.aborted) return

    this.model = modelData
    this.usedCdnAtlas = diffuseRes.usedCdn
    this.diffuseTex = this._uploadAtlasTexture(diffuseRes.img)
    this.normalTex = normalRes ? this._uploadAtlasTexture(normalRes.img) : null

    this.mouthMaskMesh = this._buildGridMesh(20, 10, 'unit')
    const builtLayers: RuntimeLayer[] = modelData.layers.map(ls => ({
      ...ls,
      visible: ls.defaultVisible,
      opacity: 1.0,
      mesh: this._buildLayerMesh(ls),
    }))
    builtLayers.sort((a, b) => a.zOrder - b.zOrder)
    this.layers = builtLayers
    this.layerMap.clear()
    for (const l of builtLayers) this.layerMap.set(l.id, l)
  }

  private _evalEyeCurves(
    eyeSpec: MascotEyeAnchor,
    open: number,
    smile: number,
    u: number,
    lashPhys = 0,
    pitchNorm = 0,
  ): { x: number; yTopLive: number; yBotLive: number } {
    const { side, cx, cy, halfW, topArch, botDrop } = eyeSpec
    const sign = side === 'R' ? 1.0 : -1.0
    const x = cx + sign * u * halfW

    const uCl = clamp(u, -1.0, 1.0)
    const t01 = (uCl + 1.0) * 0.5
    const cornerY = cy + -0.8 * (1.0 - t01) + 2.2 * t01
    const pitchDrop = Math.max(0, -pitchNorm) * 2.2 * Math.pow(Math.max(0.0, 1.0 - uCl * uCl), 0.7) * open
    const lashLagY = lashPhys * 0.42 * Math.pow(Math.max(0.0, 1.0 - uCl * uCl), 0.65)

    let yTopOpen: number
    if (u < -1.0) yTopOpen = cornerY - (-1.0 - u) * 4.2
    else if (u > 1.0) yTopOpen = cornerY + (u - 1.0) * 1.8
    else yTopOpen = cornerY - Math.pow(Math.max(0.0, 1.0 - u * u), 0.72) * topArch

    const yBotOpen = cornerY + Math.pow(Math.max(0.0, 1.0 - uCl * uCl), 0.78) * botDrop

    const calmDip = Math.pow(Math.max(0.0, 1.0 - uCl * uCl), 0.85) * 2.8
    const yCloseCalm = cy + 4.4 + calmDip + (u < -1.0 ? -(-1.0 - u) * 1.0 : 0)

    const smileArch = Math.pow(Math.max(0.0, 1.0 - uCl * uCl), 0.78) * 6.2
    const yCloseSmile = cy + 3.2 - smileArch + (u < -1.0 ? (-1.0 - u) * 1.2 : 0)

    const yMeet = lerp(yCloseCalm, yCloseSmile, smile)

    const flatCheekBot = cy + 6.2 + Math.pow(Math.max(0.0, 1.0 - uCl * uCl), 0.9) * 1.6
    const yBotSmileOpen = lerp(yBotOpen, flatCheekBot, smile * 0.72)

    const upperT = Math.pow(open, 0.96)
    const yTopLive = lerp(yMeet, yTopOpen, upperT) + pitchDrop + lashLagY

    const lowerT = Math.pow(open, 0.52)
    const yBotRaw = lerp(yMeet, yBotSmileOpen, lowerT)
    const yBotLive = Math.max(yTopLive, yBotRaw)

    return { x, yTopLive, yBotLive }
  }

  private _evalMouthCurves(
    mSpec: MascotMouthAnchor,
    openY: number,
    form: number,
    mouthX: number,
    funnel: number,
    tongueOut: number,
    lipBounce: number,
    u: number,
  ): { x: number; yTop: number; yBot: number; hw: number; effOpen: number } {
    const { cx, cy, halfW, maxOpenH } = mSpec
    const effOpen = clamp(Math.max(openY, tongueOut * 0.48) + lipBounce * 0.035, 0, 1.08)
    const effForm = clamp(form + lipBounce * 0.04, -1.05, 1.05)
    const smilePos = Math.max(0, effForm)
    const poutNeg = Math.max(0, -effForm)

    const baseW = 0.94 + 0.22 * smilePos - 0.12 * poutNeg + 0.12 * effOpen * smilePos - 0.18 * effOpen * poutNeg
    const hw = halfW * baseW * lerp(1.0, 0.56, funnel) * lerp(1.0, 0.82, tongueOut)
    const xShift = mouthX * 5.2
    const skewScale = 1.0 + mouthX * u * 0.12
    const x = cx + xShift + u * hw * skewScale

    const u2 = Math.min(1.0, u * u)
    const smileLiftAmp = lerp(2.8, 1.65, smoothstep(0.0, 0.65, effOpen))
    const cornerLift = -effForm * smileLiftAmp * (u2 - 0.35) * (1.0 - funnel * 0.7) - mouthX * u * 1.2
    const yMid = cy + cornerLift + poutNeg * 1.0 + funnel * 0.85

    const openH = effOpen * maxOpenH * (0.84 + 0.14 * smilePos + 0.14 * funnel)
    const apTop = Math.pow(Math.max(0.0, 1.0 - u2), lerp(0.76, 0.5, funnel))
    const apBot = Math.pow(Math.max(0.0, 1.0 - u2), lerp(0.82, 0.48, funnel))
    const topRatio = lerp(0.16, 0.38, funnel) + poutNeg * 0.16
    const botRatio = lerp(0.92, 0.8, funnel) - poutNeg * 0.16

    const yTop = yMid - openH * topRatio * apTop
    const yBot = yMid + openH * botRatio * apBot

    return { x, yTop, yBot: Math.max(yTop, yBot), hw, effOpen }
  }

  private _writeParamRibbon(
    mesh: GridMesh,
    uMin: number,
    uMax: number,
    evalCenterFn: (u: number) => [number, number],
    vAbove: number,
    vBelow: number,
    transformFn: (px: number, py: number) => [number, number],
  ): void {
    const { cols, rows, defPos, posBuf } = mesh
    const cxArr = new Float32Array(cols + 1)
    const cyArr = new Float32Array(cols + 1)
    for (let c = 0; c <= cols; c++) {
      const u = lerp(uMin, uMax, c / cols)
      const pt = evalCenterFn(u)
      cxArr[c] = pt[0]
      cyArr[c] = pt[1]
    }

    let vi = 0
    for (let r = 0; r <= rows; r++) {
      const vOff = lerp(-vAbove, vBelow, r / rows)
      for (let c = 0; c <= cols; c++) {
        const cPrev = Math.max(0, c - 1)
        const cNext = Math.min(cols, c + 1)
        const dx = cxArr[cNext] - cxArr[cPrev]
        const dy = cyArr[cNext] - cyArr[cPrev]
        let nx = -dy
        let ny = dx
        if (ny < 0) {
          nx = -nx
          ny = -ny
        }
        const len = Math.max(Math.hypot(nx, ny), 1e-4)
        nx /= len
        ny /= len

        const [tx, ty] = transformFn(cxArr[c] + nx * vOff, cyArr[c] + ny * vOff)
        defPos[vi * 2] = tx
        defPos[vi * 2 + 1] = ty
        vi++
      }
    }
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, defPos)
  }

  private _deformAll(params: MascotParamMap, phys: MascotPhysicsOutput, physicsSys: Live2DPhysicsSystem | null): void {
    if (!this.model || !this.mouthMaskMesh) return
    const A = this.model.anchors

    // 渲染层二次安全护栏：头/身所有转动角严守 <= 15° 视觉甜区
    const pAngleX = clamp(params.ParamAngleX || 0, -14.0, 14.0)
    const pAngleY = clamp(params.ParamAngleY || 0, -12.0, 12.0)
    const pAngleZ = clamp(params.ParamAngleZ || 0, -11.0, 11.0)
    const pBodyX = clamp(params.ParamBodyAngleX || 0, -10.0, 10.0)
    const pBodyZ = clamp(params.ParamBodyAngleZ || 0, -7.0, 7.0)
    const pBreath = (params.ParamBreath ?? 0.5) - 0.5

    const pArmR = params.ParamArmRightRaise || 0
    const pArmRElbow = params.ParamArmRightElbow || 0
    const pArmL = params.ParamArmLeftRaise || 0
    const pArmLElbow = params.ParamArmLeftElbow || 0

    const pEyeOpen = clamp(params.ParamEyeOpen ?? 1, 0, 1)
    const pEyeROpen = clamp(params.ParamEyeROpen ?? pEyeOpen, 0, 1)
    const pEyeLOpen = clamp(params.ParamEyeLOpen ?? pEyeOpen, 0, 1)
    const pEyeSmile = clamp(params.ParamEyeSmile ?? 0, 0, 1)
    const pEyeShock = clamp(params.ParamEyeShock ?? 0, 0, 1)
    const pBallX = clamp(params.ParamEyeBallX || 0, -1, 1)
    const pBallY = clamp(params.ParamEyeBallY || 0, -1, 1)
    const pBrowY = clamp(params.ParamBrowY || 0, -1, 1)
    const pBrowAng = clamp(params.ParamBrowAngle || 0, -1, 1)
    const pBrowForm = clamp(params.ParamBrowForm || 0, -1, 1)
    const pMouthOpen = clamp(params.ParamMouthOpenY ?? 0, 0, 1)
    const pMouthForm = clamp(params.ParamMouthForm ?? 0.25, -1, 1)
    const pMouthX = clamp(params.ParamMouthX || 0, -1, 1)
    const pMouthFun = clamp(params.ParamMouthFunnel || 0, 0, 1)
    const pTongueOut = clamp(params.ParamTongueOut || 0, 0, 1)
    const pCheekPuff = clamp(params.ParamCheekPuff || 0, 0, 1)
    const pBlush = clamp(Math.max(params.ParamBlush ?? 0, pCheekPuff * 0.55), 0, 1)
    const pWind = params.ParamWind || 0
    const effMouthOpen = clamp(Math.max(pMouthOpen, pTongueOut * 0.48), 0, 1)
    this._tongueOut = pTongueOut
    this._effMouthOpen = effMouthOpen

    const cxBody = A.neck[0]
    const hipPivot: [number, number] = [cxBody, 925]
    const bodyRot = ((pBodyZ * 0.65) * Math.PI) / 180
    const breathY = -pBreath * 7.5

    const bodyYawDeg = clamp(phys.bodyYaw ?? pBodyX, -11.0, 11.0)
    const hipYawDeg = clamp(phys.hipYaw ?? pBodyX * 0.78, -10.0, 10.0)
    const leanVal = clamp(phys.bodyLean ?? (params.ParamBodyLean || 0), -10.0, 13.0)
    const leanLag = clamp(phys.bodyLeanLag ?? leanVal, -10.0, 13.0)
    const shTiltDeg = clamp(phys.shoulderZ ?? 0, -8.0, 8.0)

    this._bodyTurnNorm = clamp(bodyYawDeg / 30.0, -0.5, 0.5)
    this._headTurnNorm = clamp((pAngleX + bodyYawDeg * 0.25) / 30.0, -0.5, 0.5)

    const leanRad = ((leanVal * 0.88) * Math.PI) / 180
    const sLean = Math.sin(leanRad)
    this._bodyYawRad = clamp(bodyYawDeg / 30.0, -0.5, 0.5) * 0.48
    this._hipYawRad = clamp(hipYawDeg / 30.0, -0.5, 0.5) * 0.48
    this._bodyLeanRad = -leanRad * 0.92
    const leanPivotY = 565.0
    const camDist = 1020.0
    const camCy = 448.0

    const bodyCylRadius = (y: number): number => {
      if (y <= 475) return lerp(68.0, 64.0, smoothstep(330, 475, y))
      return lerp(64.0, 215.0, smoothstep(475, 950, y))
    }

    const projectBody3D = (
      x: number,
      y: number,
      zLayer = 0.0,
      breathW = 1.0,
      mode: 'cyl' | 'offset' = 'cyl',
      zPerspExtra = 0.0,
    ): [number, number, number] => {
      const upperW = smoothstep(790, 445, y)
      const skT = smoothstep(475, 950, y)
      const localYawDeg = lerp(hipYawDeg, bodyYawDeg, upperW)
      const yawNorm = clamp(localYawDeg / 30.0, -0.5, 0.5)
      const localYaw = ((localYawDeg * 0.85) * Math.PI) / 180
      const cY = Math.cos(localYaw)
      const sY = Math.sin(localYaw)

      const localLeanFrac = lerp(leanLag, leanVal, smoothstep(760, 420, y))
      const localLeanNorm = clamp(localLeanFrac / 28.0, -0.55, 0.55)

      const dx0 = x - cxBody
      const R = bodyCylRadius(y)
      let xYaw: number
      let zYaw: number
      let yYawOff: number

      if (mode === 'cyl') {
        const neckRingT = smoothstep(340, 405, y)
        const upperWarp = lerp(0.055, 0.36, neckRingT)
        const sWarp = yawNorm * lerp(0.36, upperWarp, upperW)
        const uRaw = dx0 / R
        if (Math.abs(uRaw) <= 1.0) {
          const uWrap = (uRaw + sWarp) / (1.0 + uRaw * sWarp)
          const uSq = uWrap * uWrap
          const ellipSlim = 1.0 - (0.095 * upperW * lerp(0.35, 1.0, neckRingT) + 0.055 * skT) * yawNorm * yawNorm
          xYaw = uWrap * R * ellipSlim + zLayer * sY * 1.18
          const zCyl = Math.sqrt(Math.max(0.04, 1.0 - uSq)) * R * lerp(0.78, 0.62, skT)
          zYaw = zCyl * 0.58 - uWrap * R * sY * 0.78 + zLayer * cY + zPerspExtra
          const yConeLean = (13.5 * (1.0 - uSq) - 6.0 * uSq) * localLeanNorm * skT
          const yConeYaw = -uWrap * sY * 13.5 * skT
          yYawOff =
            -(1.0 - uSq) * Math.abs(yawNorm) * 4.0 * upperW * neckRingT -
            uWrap * sY * 6.5 * upperW * lerp(0.35, 1.0, neckRingT) +
            dx0 * Math.sin((shTiltDeg * Math.PI) / 180) * 0.09 * smoothstep(520, 355, y) +
            yConeLean +
            yConeYaw
        } else {
          const sgn = Math.sign(uRaw)
          const extra = (Math.abs(uRaw) - 1.0) * R
          const ellipSlim = 1.0 - (0.095 * upperW * lerp(0.35, 1.0, neckRingT) + 0.055 * skT) * yawNorm * yawNorm
          const edgeSlope = (1.0 - sWarp * sWarp) / Math.pow(1.0 + sgn * sWarp, 2)
          xYaw = (sgn * R + sgn * extra * clamp(edgeSlope, 0.45, 1.35)) * ellipSlim + zLayer * sY * 1.18
          zYaw = -dx0 * sY * 0.85 + zLayer * cY + zPerspExtra
          yYawOff = -dx0 * sY * 0.07 * upperW - 6.0 * localLeanNorm * skT - sgn * sY * 13.5 * skT
        }
      } else {
        xYaw = dx0 * cY + zLayer * sY * 1.18
        zYaw = -dx0 * sY * 0.92 + zLayer * cY + zPerspExtra
        const backHemLift = zLayer < -25.0 ? -7.0 * localLeanNorm * skT : 0.0
        yYawOff =
          -dx0 * sY * 0.075 * upperW +
          dx0 * Math.sin((shTiltDeg * Math.PI) / 180) * 0.09 * smoothstep(520, 355, y) +
          backHemLift
      }

      const hFrac = clamp((965 - y) / 680, 0, 1)
      const angZ = bodyRot * Math.pow(hFrac, 0.85)
      let [rx, ry] = rotPt(cxBody + xYaw, y + yYawOff, hipPivot[0], hipPivot[1], angZ)
      rx += bodyYawDeg * 0.35 * hFrac
      ry += breathY * breathW * hFrac

      const lRad = ((localLeanFrac * 0.88) * Math.PI) / 180
      const cL = Math.cos(lRad)
      const sL = Math.sin(lRad)
      const dyLean = leanPivotY - ry
      const dyAfter = dyLean * cL - zYaw * sL * 0.18
      const zAfter = clamp(dyLean * sL + zYaw * cL, -320.0, 360.0)

      const persp = clamp(camDist / Math.max(480.0, camDist - zAfter * 0.78), 0.76, 1.36)
      const sx = cxBody + (rx - cxBody) * persp
      const sy = camCy + (leanPivotY - dyAfter - camCy) * persp + localLeanFrac * 0.45
      return [sx, sy, persp]
    }

    const transformBody = (
      x: number,
      y: number,
      breathW = 1.0,
      zLayer = 0.0,
      mode: 'cyl' | 'offset' = 'cyl',
    ): [number, number] => {
      const p = projectBody3D(x, y, zLayer, breathW, mode)
      return [p[0], p[1]]
    }

    const neckRest = A.neck
    const neckBaseRest = A.neckBase || ([483.5, 344.0] as const)
    const neckProj = projectBody3D(neckRest[0], neckRest[1], 0.0, 1.0, 'offset')
    const neckWorld: [number, number] = [neckProj[0], neckProj[1]]
    const neckPersp = neckProj[2]
    const headRoll = ((pAngleZ * 0.82 + pBodyZ * 0.48) * Math.PI) / 180

    // 右臂（画面左侧）双关节平滑弯曲
    const shR = A.shoulderR
    const elR = A.elbowR
    const hdR = A.handR
    const shRBase3D = projectBody3D(418.0, 372.0, 6.0, 1.0, 'cyl')
    const shROffRef = projectBody3D(418.0, 372.0, 6.0, 1.0, 'offset')
    const leanArmComp = leanVal * 0.22
    const shRRot = ((pArmR + pBodyZ * 0.42 + pBreath * 1.8 + leanArmComp * 0.25) * Math.PI) / 180
    const elRRot = ((pArmRElbow + leanArmComp * 0.35) * Math.PI) / 180
    const uRVec: [number, number] = [elR[0] - shR[0], elR[1] - shR[1]]
    const uRLen = Math.hypot(uRVec[0], uRVec[1])
    const uRDir: [number, number] = [uRVec[0] / uRLen, uRVec[1] / uRLen]

    const deformRightArmLocal = (bx: number, by: number, isHandLayer = false, backPhase = 0): [number, number] => {
      const wShX = smoothstep(436, 386, bx)
      const wShY = smoothstep(408, 472, by)
      const wShoulder = lerp(0.16, 1.0, wShX + (1.0 - wShX) * wShY)
      const sProj = (bx - shR[0]) * uRDir[0] + (by - shR[1]) * uRDir[1]
      const wElbow = isHandLayer
        ? smoothstep(uRLen * 0.28, uRLen * 1.02, sProj)
        : smoothstep(uRLen * 0.4, uRLen * 1.25, sProj)

      let lx = bx
      let ly = by
      if (!isHandLayer) {
        const drT = smoothstep(458, 745, by)
        const drSq = drT * drT
        const gravCounter = -(shRRot * 0.44 + elRRot * wElbow * 0.48) * drSq
        const wave =
          (((phys.sleeveR || 0) * 0.85 + Math.sin(this.time * 2.15 - drT * 2.5 + backPhase) * (2.2 + Math.abs(pWind) * 4.5)) *
            Math.PI) /
          180 *
          drSq
        if (drT > 0.001) [lx, ly] = rotPt(lx, ly, elR[0], elR[1], gravCounter + wave)
      }
      const [ex, ey] = rotPt(lx, ly, elR[0], elR[1], elRRot * wElbow)
      return rotPt(ex, ey, shR[0], shR[1], shRRot * wShoulder)
    }

    const armRNearT = clamp(bodyYawDeg / 30.0, -0.5, 0.5)
    const leanArmNorm = clamp(leanVal / 28.0, -0.55, 0.55)
    this._armRRad = shRRot + elRRot * 0.45

    const transformRightArm3D = (bx: number, by: number, layerRole: 'front' | 'back' | 'hand' = 'front'): [number, number, number] => {
      const isHandL = layerRole === 'hand'
      const backPh = layerRole === 'back' ? 0.45 : 0.0
      const [ax, ay] = deformRightArmLocal(bx, by, isHandL, backPh)
      const nearT = Math.max(0, armRNearT)
      const farT = Math.max(0, -armRNearT)
      const outW = smoothstep(426, 386, bx)
      const armReachW = smoothstep(372, 620, ay)
      const sleeveDrapeT = smoothstep(480, 660, ay)

      const axisRX = lerp(410.0, 344.0, smoothstep(365, 620, ay))
      const rTubeR = lerp(36.0, 58.0, smoothstep(420, 620, ay))
      const uArm = Math.tanh((ax - axisRX) / (rTubeR * 1.15))
      const sArm = armRNearT * 0.3 * outW
      const uWrap = (uArm + sArm) / (1.0 + uArm * sArm)
      const zTube = Math.sqrt(Math.max(0.06, 1.0 - uWrap * uWrap)) * rTubeR * 0.48
      const rollDx =
        layerRole === 'front' ? (uWrap - uArm) * rTubeR * 0.46 : layerRole === 'hand' ? (uWrap - uArm) * rTubeR * 0.2 : 0.0

      const cavityW = smoothstep(495, 585, ay) * (1.0 - smoothstep(668, 750, ay))
      let roleDx = 0.0
      let zRolePersp = 0.0
      if (layerRole === 'front') {
        roleDx = armRNearT * 6.5 * cavityW
        zRolePersp = 16.0 * cavityW + zTube * 0.55 * outW
      } else if (layerRole === 'back') {
        roleDx = -armRNearT * 8.0 * cavityW
        zRolePersp = -18.0 * cavityW - zTube * 0.25 * outW
      } else {
        zRolePersp = 2.0 + zTube * 0.18 * outW
      }

      const scaleX = 1.0 + 0.06 * nearT - 0.16 * farT
      const ax3 = 418.0 + (ax + rollDx - 418.0) * lerp(1.0, scaleX, outW) - (nearT * 5.5 + farT * 3.0) * outW + roleDx
      const ay3 = ay + (isHandL ? 0.0 : leanArmNorm * 7.5 * sleeveDrapeT * outW)
      const zPersp =
        (nearT * 54.0 - farT * 38.0) * outW * lerp(0.65, 1.12, armReachW) + leanArmNorm * 22.0 * outW * sleeveDrapeT + zRolePersp
      const pV = projectBody3D(ax3, ay3, 6.0, 1.02, 'offset', zPersp)
      return [shRBase3D[0] + (pV[0] - shROffRef[0]), shRBase3D[1] + (pV[1] - shROffRef[1]), pV[2]]
    }

    const transformRightArm2Bone = (bx: number, by: number, layerRole: 'front' | 'back' | 'hand' = 'front'): [number, number] => {
      const p = transformRightArm3D(bx, by, layerRole)
      return [p[0], p[1]]
    }

    const elRWorld = transformRightArm2Bone(elR[0], elR[1], 'hand')
    const hdRWorld = transformRightArm2Bone(hdR[0], hdR[1], 'hand')
    const ornRRest = A.sleeveOrnR || ([377.4, 397.0] as const)
    const ornRProj = transformRightArm3D(ornRRest[0], ornRRest[1], 'front')
    const ornRWorld: [number, number] = [ornRProj[0], ornRProj[1]]
    const ornRPersp = ornRProj[2]

    // 左臂（画面右侧，执灯手）双关节平滑弯曲 + 正运动学联动青竹灯竿
    const shL = A.shoulderL
    const elL = A.elbowL
    const wrL = A.wristL || ([616, 474] as const)
    const hdL = A.handL
    const shLBase3D = projectBody3D(550.0, 372.0, 6.0, 1.0, 'cyl')
    const shLOffRef = projectBody3D(550.0, 372.0, 6.0, 1.0, 'offset')
    const shLWorld: [number, number] = [shLBase3D[0], shLBase3D[1]]
    const leftStraightenDeg = Math.max(0, -pArmLElbow)
    const shLRot = ((-pArmL - leftStraightenDeg * 0.24 + pBodyZ * 0.42 - pBreath * 1.8 - leanArmComp * 0.2) * Math.PI) / 180
    const elLRot = ((-pArmLElbow - leanArmComp * 0.3) * Math.PI) / 180
    const uLVec: [number, number] = [elL[0] - shL[0], elL[1] - shL[1]]
    const uLLen = Math.hypot(uLVec[0], uLVec[1])
    const uLDir: [number, number] = [uLVec[0] / uLLen, uLVec[1] / uLLen]

    const straightFactor = smoothstep(0.0, 0.72, elLRot)
    const rodFollow = lerp(0.28, 0.72, straightFactor)
    const targetRodRot = clamp((shLRot + elLRot) * rodFollow, -0.36, 0.86)
    const wristLRot = targetRodRot - (shLRot + elLRot)
    const armLNearT = clamp(-bodyYawDeg / 30.0, -0.5, 0.5)

    const deformLeftWristLocal = (bx: number, by: number): [number, number] => {
      const [wx, wy] = rotPt(bx, by, wrL[0], wrL[1], wristLRot)
      const [ex, ey] = rotPt(wx, wy, elL[0], elL[1], elLRot)
      return rotPt(ex, ey, shL[0], shL[1], shLRot)
    }

    const deformLeftArmLocal = (bx: number, by: number, isHandLayer = false, backPhase = 0): [number, number] => {
      const wShX = smoothstep(532, 580, bx)
      const wShY = smoothstep(408, 472, by)
      const wShoulder = lerp(0.16, 1.0, wShX + (1.0 - wShX) * wShY)
      const sProj = (bx - shL[0]) * uLDir[0] + (by - shL[1]) * uLDir[1]
      let lx = bx
      let ly = by

      if (isHandLayer) {
        const wElbow = smoothstep(uLLen * 0.25, uLLen * 0.96, sProj)
        const wWrist = smoothstep(596, 636, bx)
        const [wx, wy] = rotPt(lx, ly, wrL[0], wrL[1], wristLRot * wWrist)
        const [ex, ey] = rotPt(wx, wy, elL[0], elL[1], elLRot * wElbow)
        return rotPt(ex, ey, shL[0], shL[1], shLRot * wShoulder)
      }

      const wElbow = smoothstep(uLLen * 0.36, uLLen * 1.18, sProj)
      const drT = smoothstep(452, 725, by)
      const drSq = drT * drT
      const elbowGrav = elLRot > 0 ? -elLRot * wElbow * lerp(0.28, 0.88, drT) : -elLRot * wElbow * 0.5 * drSq
      const shGrav = -shLRot * 0.44 * drSq
      const wave =
        (((phys.sleeveL || 0) * 0.85 + Math.sin(this.time * 2.3 - drT * 2.5 + 1.3 + backPhase) * (2.2 + Math.abs(pWind) * 4.5)) *
          Math.PI) /
        180 *
        drSq
      if (drT > 0.001) [lx, ly] = rotPt(lx, ly, elL[0], elL[1], shGrav + elbowGrav + wave)
      if (elLRot > 0.005) {
        const strFollow = elLRot * 16.0 * smoothstep(460, 610, by) * (1.0 - 0.45 * drSq)
        lx += strFollow
        ly += elLRot * 10.0 * smoothstep(480, 660, by) * (1.0 - 0.35 * drSq)
      }
      const [ex, ey] = rotPt(lx, ly, elL[0], elL[1], elLRot * wElbow)
      return rotPt(ex, ey, shL[0], shL[1], shLRot * wShoulder)
    }

    this._armLRad = shLRot + elLRot * 0.45
    const transformLeftArm3D = (bx: number, by: number, layerRole: 'front' | 'back' | 'hand' = 'front'): [number, number, number] => {
      const isHandL = layerRole === 'hand'
      const backPh = layerRole === 'back' ? 0.45 : 0.0
      const [ax, ay] = deformLeftArmLocal(bx, by, isHandL, backPh)
      const nearT = Math.max(0, armLNearT)
      const farT = Math.max(0, -armLNearT)
      const outW = smoothstep(542, 582, bx)
      const armReachW = smoothstep(372, 620, ay)
      const sleeveDrapeT = smoothstep(480, 660, ay)

      const axisLX = lerp(558.0, 620.0, smoothstep(365, 620, ay))
      const rTubeL = lerp(36.0, 58.0, smoothstep(420, 600, ay))
      const uArm = Math.tanh((ax - axisLX) / (rTubeL * 1.15))
      const yawNormL = -armLNearT
      const sArm = yawNormL * 0.3 * outW
      const uWrap = (uArm + sArm) / (1.0 + uArm * sArm)
      const zTube = Math.sqrt(Math.max(0.06, 1.0 - uWrap * uWrap)) * rTubeL * 0.48
      const rollDx =
        layerRole === 'front' ? (uWrap - uArm) * rTubeL * 0.46 : layerRole === 'hand' ? (uWrap - uArm) * rTubeL * 0.2 : 0.0

      const cavityW = smoothstep(420, 505, ay) * (1.0 - smoothstep(642, 725, ay))
      let roleDx = 0.0
      let zRolePersp = 0.0
      if (layerRole === 'front') {
        roleDx = yawNormL * 6.5 * cavityW
        zRolePersp = 16.0 * cavityW + zTube * 0.55 * outW
      } else if (layerRole === 'back') {
        roleDx = -yawNormL * 8.0 * cavityW
        zRolePersp = -18.0 * cavityW - zTube * 0.25 * outW
      } else {
        zRolePersp = 2.0 + zTube * 0.18 * outW
      }

      const scaleX = 1.0 + 0.06 * nearT - 0.16 * farT
      const ax3 = 550.0 + (ax + rollDx - 550.0) * lerp(1.0, scaleX, outW) + (nearT * 5.5 + farT * 3.0) * outW + roleDx
      const ay3 = ay + (isHandL ? 0.0 : leanArmNorm * 7.5 * sleeveDrapeT * outW)
      const zPersp =
        (nearT * 56.0 - farT * 38.0) * outW * lerp(0.65, 1.12, armReachW) + leanArmNorm * 22.0 * outW * sleeveDrapeT + zRolePersp
      const pV = projectBody3D(ax3, ay3, 6.0, 1.02, 'offset', zPersp)
      return [shLBase3D[0] + (pV[0] - shLOffRef[0]), shLBase3D[1] + (pV[1] - shLOffRef[1]), pV[2]]
    }

    const transformLeftArm2Bone = (bx: number, by: number, layerRole: 'front' | 'back' | 'hand' = 'front'): [number, number] => {
      const p = transformLeftArm3D(bx, by, layerRole)
      return [p[0], p[1]]
    }

    const hdLDefLoc = deformLeftWristLocal(hdL[0], hdL[1])
    const hdLRef3D = transformLeftArm3D(hdL[0], hdL[1], 'hand')
    const rodYawRad = clamp(bodyYawDeg / 30.0, -0.5, 0.5) * 0.3
    const cRodY = Math.cos(rodYawRad)
    const sRodY = Math.sin(rodYawRad)
    const transformLeftWristRigid3D = (bx: number, by: number): [number, number, number] => {
      const [ax, ay] = deformLeftWristLocal(bx, by)
      const dxR = ax - hdLDefLoc[0]
      const dyR = ay - hdLDefLoc[1]
      const pScale = hdLRef3D[2]
      return [hdLRef3D[0] + dxR * cRodY * pScale, hdLRef3D[1] + (dyR - dxR * sRodY * 0.14) * pScale, pScale]
    }
    const transformLeftWristRigid = (bx: number, by: number): [number, number] => {
      const p = transformLeftWristRigid3D(bx, by)
      return [p[0], p[1]]
    }

    const elLWorld = transformLeftArm2Bone(elL[0], elL[1], 'hand')
    const wrLWorld = transformLeftWristRigid(wrL[0], wrL[1])
    const hdLWorld = transformLeftWristRigid(hdL[0], hdL[1])
    const ornLRest = A.sleeveOrnL || ([588.3, 397.0] as const)
    const ornLProj = transformLeftArm3D(ornLRest[0], ornLRest[1], 'front')
    const ornLWorld: [number, number] = [ornLProj[0], ornLProj[1]]
    const ornLPersp = ornLProj[2]

    // 飘带弯曲与三层包裹式汉服长裙物理耦合
    const bendVertical = (
      x: number,
      y: number,
      px: number,
      py: number,
      deg: number,
      waveAmp = 0,
      freq = 3.0,
      phase = 0,
    ): [number, number] => {
      const dist = Math.max(0, y - py)
      const t = Math.min(1.45, dist / Math.max(150, dist + 95))
      const localDeg = deg * Math.pow(t, 1.32) + Math.sin(this.time * freq - t * 3.6 + phase) * waveAmp * t * t
      return rotPt(x, y, px, py, (localDeg * Math.PI) / 180)
    }

    const underDeg = clamp((phys.skirtUnder || 0) * 0.72, -12, 12)
    const rawOverR = (phys.skirtOverR || 0) * 0.92
    const rawOverL = (phys.skirtOverL || 0) * 0.92
    const rawFront = (phys.skirtFront || 0) * 0.85

    const deltaR = rawOverR - underDeg
    const overRRel = deltaR >= 0 ? clamp(deltaR * 0.62, 0, 7.5) : Math.max(-1.2, deltaR * 0.16)
    const pressInR = clamp(-deltaR / 14.0, 0, 1)

    const deltaL = rawOverL - underDeg
    const overLRel = deltaL <= 0 ? clamp(deltaL * 0.62, -7.5, 0) : Math.min(1.2, deltaL * 0.16)
    const pressInL = clamp(deltaL / 14.0, 0, 1)

    const frontDeg = underDeg + clamp((rawFront - underDeg) * 0.55, -6.5, 6.5)

    const transformWrapSkirtLayer = (
      bx: number,
      by: number,
      baseDeg: number,
      relLiftDeg: number,
      pressIn: number,
      waveAmp: number,
      freq: number,
      phase: number,
      sideSign: number,
    ): [number, number] => {
      const hipT = smoothstep(488, 945, by)
      const hemT = Math.pow(smoothstep(535, 845, by), 1.35)
      const wrapAng = ((baseDeg * hipT) * Math.PI) / 180
      let [sx, sy] = rotPt(bx, by, 483.5, 488.0, wrapAng)

      const localWave = Math.sin(this.time * freq - hemT * 3.1 + phase) * waveAmp * (1.0 - pressIn * 0.65) * hemT
      const layerAng = ((relLiftDeg * hemT + localWave) * Math.PI) / 180
      const pivX = sideSign < 0 ? 434.0 : sideSign > 0 ? 534.0 : 483.5
      ;[sx, sy] = rotPt(sx, sy, pivX, 490.0, layerAng)

      if (sideSign !== 0 && pressIn > 0.01) {
        sx -= sideSign * pressIn * 6.5 * hemT
      }
      let zSk = 22.0
      if (sideSign < 0) {
        zSk = lerp(6.0, 20.0, Math.max(0, armRNearT)) - 16.0 * Math.max(0, -armRNearT)
      } else if (sideSign > 0) {
        zSk = lerp(6.0, 20.0, Math.max(0, armLNearT)) - 16.0 * Math.max(0, -armLNearT)
      }
      return transformBody(sx, sy, 1.0, zSk)
    }

    // 三级青玉莲花灯 FK 与 2D 防穿透碰撞求解
    const hookRest = A.hook
    const ltRest = A.lanternTop
    const lcRest = A.lanternCenter
    const ttRest = A.tasselTop
    const rodButtRest = A.rodButt || ([573, 523] as const)

    const hookProj = transformLeftWristRigid3D(hookRest[0], hookRest[1])
    const hookWorld: [number, number] = [hookProj[0], hookProj[1]]
    const hookPersp = hookProj[2]
    const rodButtWorld = transformLeftWristRigid(rodButtRest[0], rodButtRest[1])
    const rodStopWorld: [number, number] = [lerp(rodButtWorld[0], hookWorld[0], 0.86), lerp(rodButtWorld[1], hookWorld[1], 0.86)]

    const skCore0 = transformBody(544, 435, 1.0, 0.0)
    const skCore1 = transformBody(552, 540, 1.0, 0.0)
    const skCore2 = transformBody(568, 675, 1.0, 0.0)

    const colliders = [
      { ax: hdLWorld[0], ay: hdLWorld[1], bx: hdLWorld[0], by: hdLWorld[1], r: 22 * hookPersp, sideGuard: true },
      { ax: wrLWorld[0], ay: wrLWorld[1], bx: hdLWorld[0], by: hdLWorld[1], r: 19 * hookPersp, sideGuard: true },
      { ax: elLWorld[0], ay: elLWorld[1], bx: wrLWorld[0], by: wrLWorld[1], r: 18 * hookPersp, sideGuard: true },
      { ax: shLWorld[0], ay: shLWorld[1], bx: elLWorld[0], by: elLWorld[1], r: 20 * hookPersp, sideGuard: true },
      { ax: skCore0[0], ay: skCore0[1], bx: skCore1[0], by: skCore1[1], r: 16 * hookPersp, sideGuard: true },
      { ax: skCore1[0], ay: skCore1[1], bx: skCore2[0], by: skCore2[1], r: 14 * hookPersp, sideGuard: true },
      { ax: rodButtWorld[0], ay: rodButtWorld[1], bx: rodStopWorld[0], by: rodStopWorld[1], r: 8 * hookPersp, sideGuard: false },
    ]

    const origChainRot = ((phys.lanternChain || 0) * Math.PI) / 180
    const origBodyLRot = ((phys.lanternBody || 0) * Math.PI) / 180
    const origTasselRot = ((phys.lanternTassel || 0) * Math.PI) / 180
    let chainRot = origChainRot
    let bodyLRot = origBodyLRot
    let tasselRot = origTasselRot

    const lenChain = Math.hypot(ltRest[0] - hookRest[0], ltRest[1] - hookRest[1]) * hookPersp
    const lenCrown = 44.0 * hookPersp
    const lenBulb = Math.hypot(lcRest[0] - ltRest[0], lcRest[1] - ltRest[1]) * hookPersp
    const lenPetals = 178.0 * hookPersp
    const lenTasMid = 62.0 * hookPersp

    const computeLanternChainPts = () => {
      const ltRel = rotPt((ltRest[0] - hookRest[0]) * hookPersp, (ltRest[1] - hookRest[1]) * hookPersp, 0, 0, chainRot)
      const ltW: [number, number] = [hookWorld[0] + ltRel[0], hookWorld[1] + ltRel[1]]
      const crRel = rotPt(0, lenCrown, 0, 0, bodyLRot)
      const lcRel = rotPt((lcRest[0] - ltRest[0]) * hookPersp, (lcRest[1] - ltRest[1]) * hookPersp, 0, 0, bodyLRot)
      const ptRel = rotPt(0, lenPetals, 0, 0, bodyLRot)
      const ttRel = rotPt((ttRest[0] - ltRest[0]) * hookPersp, (ttRest[1] - ltRest[1]) * hookPersp, 0, 0, bodyLRot)
      const ttW: [number, number] = [ltW[0] + ttRel[0], ltW[1] + ttRel[1]]
      const tmRel = rotPt(0, lenTasMid, 0, 0, tasselRot)
      return {
        ltW,
        crownW: [ltW[0] + crRel[0], ltW[1] + crRel[1]] as [number, number],
        lcW: [ltW[0] + lcRel[0], ltW[1] + lcRel[1]] as [number, number],
        petalW: [ltW[0] + ptRel[0], ltW[1] + ptRel[1]] as [number, number],
        ttW,
        tmW: [ttW[0] + tmRel[0], ttW[1] + tmRel[1]] as [number, number],
      }
    }

    let collided = false
    for (let iter = 0; iter < 6; iter++) {
      const pts = computeLanternChainPts()
      const spheres = [
        { p: pts.crownW, r: 28 * hookPersp, lever: lenChain + lenCrown, kind: 'body' as const },
        { p: pts.lcW, r: 56 * hookPersp, lever: lenChain + lenBulb, kind: 'body' as const },
        { p: pts.petalW, r: 38 * hookPersp, lever: lenChain + lenPetals, kind: 'body' as const },
        { p: pts.tmW, r: 14 * hookPersp, lever: lenTasMid + 40, kind: 'tassel' as const },
      ]
      let iterHit = false
      for (const s of spheres) {
        for (const c of colliders) {
          const [cx, cy, dist] = closestPtOnSeg(s.p[0], s.p[1], c.ax, c.ay, c.bx, c.by)
          const minD = s.r + c.r + 2
          let pen = minD - dist
          if (c.sideGuard && s.p[0] < cx && Math.abs(s.p[1] - cy) < minD * 1.08) {
            pen = Math.max(pen, minD + (cx - s.p[0]))
          }
          if (pen > 0.2) {
            iterHit = true
            collided = true
            const dTheta = -(pen / Math.max(s.lever, 48)) * 1.12
            if (s.kind === 'body') {
              chainRot = Math.max(-1.15, chainRot + dTheta * 0.56)
              bodyLRot = Math.max(-1.25, bodyLRot + dTheta * 0.94)
              tasselRot = Math.max(-1.35, tasselRot + dTheta * 0.94)
            } else {
              tasselRot = Math.max(-1.35, tasselRot + dTheta * 1.05)
              bodyLRot = Math.max(-1.25, bodyLRot + dTheta * 0.22)
            }
          }
        }
      }
      const relDiff = bodyLRot - chainRot
      if (relDiff > 0.42) bodyLRot = chainRot + 0.42
      else if (relDiff < -0.52) bodyLRot = chainRot - 0.52
      if (!iterHit) break
    }

    if (collided && physicsSys?.channels) {
      const chC = physicsSys.channels.lanternChain
      const chB = physicsSys.channels.lanternBody
      const chT = physicsSys.channels.lanternTassel
      if (chainRot < origChainRot - 0.002 && chC) {
        chC.value = (chainRot * 180) / Math.PI
        if (chC.velocity > 0) chC.velocity *= -0.26
      }
      if (bodyLRot < origBodyLRot - 0.002 && chB) {
        chB.value = (bodyLRot * 180) / Math.PI
        if (chB.velocity > 0) chB.velocity *= -0.26
      }
      if (tasselRot < origTasselRot - 0.002 && chT) {
        chT.value = (tasselRot * 180) / Math.PI
        if (chT.velocity > 0) chT.velocity *= -0.22
      }
    }

    const finalLantern = computeLanternChainPts()
    const ltWorld = finalLantern.ltW
    const ttWorld = finalLantern.ttW
    this.worldAnchors.lanternCenter = finalLantern.lcW
    this.worldAnchors.headCenter = [neckWorld[0], neckWorld[1] - 84]
    this.worldAnchors.cheekCenter = [neckWorld[0], neckWorld[1] - 42]
    this.worldAnchors.rightArmCenter = [lerp(elRWorld[0], hdRWorld[0], 0.45), lerp(elRWorld[1], hdRWorld[1], 0.45)]
    this.worldAnchors.leftArmCenter = [lerp(elLWorld[0], hdLWorld[0], 0.45), lerp(elLWorld[1], hdLWorld[1], 0.45)]

    // 多平面 3D 头部旋转投影（合成有效偏转角二次硬限 <= 14.5°）
    const hCx = A.headCenter[0]
    const hCy = A.headCenter[1]
    const hR = 84.0
    const effAngleX = clamp(pAngleX + bodyYawDeg * 0.28, -14.5, 14.5)
    const effAngleY = clamp(pAngleY + leanVal * 0.24, -12.5, 12.5)
    const hYawNorm = clamp(effAngleX / 30.0, -0.5, 0.5)
    const hPitchNorm = clamp(effAngleY / 30.0, -0.45, 0.45)
    this._headPitchNorm = hPitchNorm
    const yawRad = hYawNorm * 0.44
    const pitchRad = hPitchNorm * 0.38
    this._headYawRad = yawRad
    this._headPitchRad = pitchRad
    const cyaw = Math.cos(yawRad)
    const syaw = Math.sin(yawRad)
    const cpitch = Math.cos(pitchRad)
    const spitch = Math.sin(pitchRad)

    const cheekWigX = (phys.cheekWiggleX || 0) * 0.95
    const cheekWigY = (phys.cheekWiggleY || 0) * 0.95

    const projectHead = (x: number, y: number, zPlane = 0.0, isFaceShell = false): [number, number] => {
      const x0 = x - hCx
      const y0 = y - hCy
      const u = x0 / hR
      const v = y0 / hR

      const gentleDome = isFaceShell ? Math.max(0.0, 1.0 - (u * u * 0.24 + v * v * 0.18)) * 8.0 : 0.0
      const z0 = zPlane * hR + gentleDome

      const x1 = x0 * cyaw + z0 * syaw
      const z1 = -x0 * syaw + z0 * cyaw
      const y2 = y0 * cpitch - z1 * spitch
      const z2 = y0 * spitch + z1 * cpitch

      const camHead = 660.0
      const persp = clamp(camHead / Math.max(380.0, camHead - z2), 0.84, 1.22)

      let sculptDx = 0
      let sculptDy = 0
      if (isFaceShell) {
        if (Math.abs(hYawNorm) > 0.01) {
          const cheekBand = Math.exp(-Math.pow((y - 266) / 26.0, 2))
          const farWeight = u * hYawNorm > 0.0 ? smoothstep(0.0, 0.9, Math.abs(u)) : 0.0
          sculptDx += farWeight * cheekBand * hYawNorm * 4.2
        }
        const lowerCheekW = Math.exp(-Math.pow((y - 274) / 22.0, 2)) * smoothstep(0.18, 0.65, Math.abs(u))
        if (pCheekPuff > 0.005 || Math.abs(cheekWigX) > 0.02 || Math.abs(cheekWigY) > 0.02) {
          sculptDx += Math.sign(u) * (pCheekPuff * 7.8) * lowerCheekW + cheekWigX * lowerCheekW * 0.9
          sculptDy += (pCheekPuff * 1.8 + cheekWigY * 0.85) * lowerCheekW
        }
        const broadJawW = smoothstep(262, 308, y) * Math.cos(clamp(u, -1.0, 1.0) * 1.35)
        sculptDy += effMouthOpen * 4.4 * Math.max(0, broadJawW)
      }

      const px = hCx + x1 * persp + sculptDx
      const py = hCy + y2 * persp + sculptDy
      const [rx, ry] = rotPt(px, py, neckRest[0], neckRest[1], headRoll)
      const dh = Math.max(-40, neckRest[1] - ry)
      const leanCrownBoost = 1.0 + clamp((dh * sLean * 0.44) / camDist, -0.08, 0.1)
      const totalScale = neckPersp * leanCrownBoost
      return [neckWorld[0] + (rx - neckRest[0]) * totalScale, neckWorld[1] + (ry - neckRest[1]) * totalScale]
    }

    const lipB = phys.lipBounce || 0
    const tongB = phys.tongueBounce || 0

    // 更新口腔硬件裁剪蒙版网格
    {
      const mMesh = this.mouthMaskMesh
      const { cols, rows, defPos, posBuf } = mMesh
      const seamPad = 0.38 * smoothstep(0.02, 0.15, effMouthOpen)
      let vi = 0
      for (let r = 0; r <= rows; r++) {
        const vf = r / rows
        for (let c = 0; c <= cols; c++) {
          const u = lerp(-0.985, 0.985, c / cols)
          const { x, yTop, yBot } = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, u)
          const [tx, ty] = projectHead(x, lerp(yTop - seamPad, yBot + seamPad, vf), 0.24)
          defPos[vi * 2] = tx
          defPos[vi * 2 + 1] = ty
          vi++
        }
      }
      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, posBuf)
      this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, defPos)
    }

    const lanternGlow = clamp(params.ParamLanternGlow ?? 0.9, 0, 1.5)

    // 逐层更新全部 76 层网格形变
    for (let li = 0; li < this.layers.length; li++) {
      const layer = this.layers[li]
      const id = layer.id
      layer.visible = true
      layer.opacity = 1.0

      if (id === 'blush_extra') {
        layer.opacity = pBlush
        layer.visible = pBlush > 0.01
      } else if (id === 'bangs_shadow') {
        layer.opacity = clamp(0.92 - hPitchNorm * 0.22, 0.55, 1.15)
      } else if (id.startsWith('eye_R_') && !id.includes('lash') && !id.includes('fold')) {
        layer.visible = pEyeROpen > 0.005
        if (id === 'eye_R_glow') {
          layer.opacity = clamp(0.68 + hPitchNorm * 0.22 + pBallY * 0.14 + lanternGlow * 0.18 + Math.abs(phys.eyeJellyRY || 0) * 0.1, 0.35, 1.15)
        }
      } else if (id.startsWith('eye_L_') && !id.includes('lash') && !id.includes('fold')) {
        layer.visible = pEyeLOpen > 0.005
        if (id === 'eye_L_glow') {
          layer.opacity = clamp(0.68 + hPitchNorm * 0.22 + pBallY * 0.14 + lanternGlow * 0.18 + Math.abs(phys.eyeJellyLY || 0) * 0.1, 0.35, 1.15)
        }
      } else if (id === 'mouth_cavity') {
        layer.visible = effMouthOpen > 0.008
      } else if (id === 'mouth_teeth_upper') {
        const teethFade = (1.0 - pMouthFun * 0.65) * (1.0 - pTongueOut * 0.92) * clamp(0.65 + pMouthForm * 0.45, 0.15, 1.0)
        layer.visible = effMouthOpen > 0.06 && teethFade > 0.05
        layer.opacity = clamp((effMouthOpen - 0.05) * 4.5, 0, 1) * teethFade
      } else if (id === 'mouth_teeth_lower') {
        const isTightGrinI = pMouthForm > 0.68 && effMouthOpen > 0.18 && effMouthOpen < 0.44 && pMouthFun < 0.15 && pTongueOut < 0.05
        layer.visible = isTightGrinI
        layer.opacity = isTightGrinI ? 0.48 * Math.sin(clamp((effMouthOpen - 0.18) / 0.26, 0, 1) * Math.PI) : 0.0
      } else if (id === 'mouth_tongue') {
        layer.visible = effMouthOpen > 0.08 || pTongueOut > 0.04
      } else if (id === 'mouth_lip_lower') {
        layer.opacity = lerp(0.32, 0.96, smoothstep(0.02, 0.18, effMouthOpen))
      }

      if (!layer.visible) continue

      // 参数化眼部网格
      if (layer.meshType === 'param_eye_sclera') {
        const isR = layer.bendAxis === 'R'
        const sp = isR ? A.eyeR : A.eyeL
        const eOpen = isR ? pEyeROpen : pEyeLOpen
        const lashP = isR ? phys.eyeLashR || 0 : phys.eyeLashL || 0
        const { cols, rows, defPos, posBuf } = layer.mesh
        let vi = 0
        for (let r = 0; r <= rows; r++) {
          const vf = r / rows
          for (let c = 0; c <= cols; c++) {
            const u = lerp(-1.0, 1.0, c / cols)
            const { x, yTopLive, yBotLive } = this._evalEyeCurves(sp, eOpen, pEyeSmile, u, lashP, hPitchNorm)
            const [tx, ty] = projectHead(x, lerp(yTopLive, yBotLive, vf), 0.19)
            defPos[vi * 2] = tx
            defPos[vi * 2 + 1] = ty
            vi++
          }
        }
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, posBuf)
        this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, defPos)
        continue
      }

      if (layer.meshType === 'param_eye_upper') {
        const isR = layer.bendAxis === 'R'
        const sp = isR ? A.eyeR : A.eyeL
        const eOpen = isR ? pEyeROpen : pEyeLOpen
        const lashP = isR ? phys.eyeLashR || 0 : phys.eyeLashL || 0
        const thickScale = lerp(0.76, 1.0, eOpen)
        this._writeParamRibbon(
          layer.mesh,
          -1.14,
          1.04,
          u => {
            const c = this._evalEyeCurves(sp, eOpen, pEyeSmile, u, lashP, hPitchNorm)
            return [c.x, c.yTopLive]
          },
          5.0 * thickScale,
          5.0 * thickScale,
          (px, py) => projectHead(px, py, 0.22),
        )
        continue
      }

      if (layer.meshType === 'param_eye_wing') {
        const isR = layer.bendAxis === 'R'
        const sp = isR ? A.eyeR : A.eyeL
        const eOpen = isR ? pEyeROpen : pEyeLOpen
        const lashP = isR ? phys.eyeLashR || 0 : phys.eyeLashL || 0
        const signOut = isR ? -1.0 : 1.0
        const cOut = this._evalEyeCurves(sp, eOpen, pEyeSmile, -1.0, lashP, hPitchNorm)
        const wingLen = lerp(6.8, 9.4, eOpen)
        const wingTilt = (-0.28 * eOpen + 0.16 * (1.0 - eOpen) * (1.0 - pEyeSmile * 1.4) + lashP * 0.09) * signOut
        const { cols, rows, defPos, posBuf } = layer.mesh
        let vi = 0
        for (let r = 0; r <= rows; r++) {
          const vf = lerp(-3.6, 3.6, r / rows) * lerp(0.75, 1.0, eOpen)
          for (let c = 0; c <= cols; c++) {
            const uf = c / cols
            const lx = cOut.x + signOut * uf * wingLen
            const ly = cOut.yTopLive + vf
            const [rx, ry] = rotPt(lx, ly, cOut.x, cOut.yTopLive, wingTilt * Math.pow(uf, 0.85))
            const [tx, ty] = projectHead(rx, ry, 0.22)
            defPos[vi * 2] = tx
            defPos[vi * 2 + 1] = ty
            vi++
          }
        }
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, posBuf)
        this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, defPos)
        continue
      }

      if (layer.meshType === 'param_eye_lower') {
        const isR = layer.bendAxis === 'R'
        const sp = isR ? A.eyeR : A.eyeL
        const eOpen = isR ? pEyeROpen : pEyeLOpen
        const lashP = isR ? phys.eyeLashR || 0 : phys.eyeLashL || 0
        const visScale = clamp(eOpen * 1.4 + pEyeSmile * 0.35, 0, 1)
        this._writeParamRibbon(
          layer.mesh,
          -0.96,
          0.96,
          u => {
            const c = this._evalEyeCurves(sp, eOpen, pEyeSmile, u, lashP, hPitchNorm)
            return [c.x, c.yBotLive + 0.6]
          },
          2.4 * visScale,
          (3.8 + pEyeSmile * 1.4) * visScale,
          (px, py) => projectHead(px, py, 0.2),
        )
        continue
      }

      if (layer.meshType === 'param_eye_fold') {
        const isR = layer.bendAxis === 'R'
        const sp = isR ? A.eyeR : A.eyeL
        const eOpen = isR ? pEyeROpen : pEyeLOpen
        const lashP = isR ? phys.eyeLashR || 0 : phys.eyeLashL || 0
        const foldGap = 5.2 + 2.2 * eOpen + hPitchNorm * 0.8
        const hFold = 2.2 * (0.45 + 0.55 * eOpen)
        this._writeParamRibbon(
          layer.mesh,
          -0.88,
          0.88,
          u => {
            const c = this._evalEyeCurves(sp, eOpen, pEyeSmile, u, lashP, hPitchNorm)
            return [c.x, c.yTopLive - foldGap]
          },
          hFold,
          hFold,
          (px, py) => projectHead(px, py, 0.21),
        )
        continue
      }

      // VBridger 6 层参数化嘴部网格
      if (layer.meshType === 'param_mouth_cavity') {
        const { cols, rows, defPos, posBuf } = layer.mesh
        const cLeft = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, -1.0)
        const cRight = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, 1.0)
        const cMid = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, 0.0)
        let vi = 0
        for (let r = 0; r <= rows; r++) {
          const vf = r / rows
          for (let c = 0; c <= cols; c++) {
            const uf = c / cols
            const [tx, ty] = projectHead(lerp(cLeft.x - 2.5, cRight.x + 2.5, uf), lerp(cMid.yTop - 2.0, cMid.yBot + 2.0, vf), 0.24)
            defPos[vi * 2] = tx
            defPos[vi * 2 + 1] = ty
            vi++
          }
        }
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, posBuf)
        this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, defPos)
        continue
      }

      if (layer.meshType === 'param_mouth_teeth_upper') {
        const { cols, rows, defPos, posBuf } = layer.mesh
        const cLeft = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, -1.0)
        const cRight = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, 1.0)
        const cMid = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, 0.0)
        const teethH = 2.4 + Math.max(0, pMouthForm) * 0.65 + effMouthOpen * 0.65
        let vi = 0
        for (let r = 0; r <= rows; r++) {
          const vf = r / rows
          for (let c = 0; c <= cols; c++) {
            const uf = c / cols
            const u = lerp(-1.06, 1.06, uf)
            const mc = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, clamp(u, -1.0, 1.0))
            const yTopClean = lerp(mc.yTop, cMid.yTop, 0.38)
            const yU = lerp(yTopClean - 1.6, yTopClean + teethH, vf)
            const [tx, ty] = projectHead(lerp(cLeft.x - 1.6, cRight.x + 1.6, uf), yU, 0.245)
            defPos[vi * 2] = tx
            defPos[vi * 2 + 1] = ty
            vi++
          }
        }
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, posBuf)
        this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, defPos)
        continue
      }

      if (layer.meshType === 'param_mouth_teeth_lower') {
        const { cols, rows, defPos, posBuf } = layer.mesh
        const cLeft = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, -0.9)
        const cRight = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, 0.9)
        const teethH = 2.0 + effMouthOpen * 0.8
        let vi = 0
        for (let r = 0; r <= rows; r++) {
          const vf = r / rows
          for (let c = 0; c <= cols; c++) {
            const uf = c / cols
            const u = lerp(-0.9, 0.9, uf)
            const mc = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, u)
            const yL = lerp(mc.yBot - teethH, mc.yBot + 1.2, vf)
            const [tx, ty] = projectHead(lerp(cLeft.x, cRight.x, uf), yL, 0.245)
            defPos[vi * 2] = tx
            defPos[vi * 2 + 1] = ty
            vi++
          }
        }
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, posBuf)
        this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, defPos)
        continue
      }

      if (layer.meshType === 'param_mouth_tongue') {
        const { cols, rows, defPos, posBuf } = layer.mesh
        const cMid = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, 0.0)
        const tWidthBase = cMid.hw * lerp(0.92, 0.68, pTongueOut) * (1.0 + tongB * 0.025)
        const tTop = lerp(cMid.yBot - (cMid.yBot - cMid.yTop) * 0.62, cMid.yTop + 0.4, pTongueOut)
        const tBot = lerp(cMid.yBot + 2.8, cMid.yBot + 6.4, pTongueOut) + tongB * 0.55
        const tCenterX = cMid.x + pMouthX * 1.4
        const zTong = lerp(0.245, 0.285, pTongueOut)
        let vi = 0
        for (let r = 0; r <= rows; r++) {
          const vf = r / rows
          const tipTaper = 1.0 - pTongueOut * 0.2 * vf * vf
          const tipShiftX = pTongueOut * (pMouthX * 2.2 + 0.8) * vf * vf + tongB * 0.35 * vf
          for (let c = 0; c <= cols; c++) {
            const uf = c / cols
            const sx = tCenterX + lerp(-tWidthBase, tWidthBase, uf) * tipTaper + tipShiftX
            const sy = lerp(tTop, tBot, vf)
            const [tx, ty] = projectHead(sx, sy, zTong)
            defPos[vi * 2] = tx
            defPos[vi * 2 + 1] = ty
            vi++
          }
        }
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, posBuf)
        this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, defPos)
        continue
      }

      if (layer.meshType === 'param_mouth_upper') {
        const halfThick = 2.6 + effMouthOpen * 0.7
        this._writeParamRibbon(
          layer.mesh,
          -1.02,
          1.02,
          u => {
            const m = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, u)
            return [m.x, m.yTop]
          },
          halfThick,
          halfThick,
          (px, py) => projectHead(px, py, 0.255),
        )
        continue
      }

      if (layer.meshType === 'param_mouth_lower') {
        const halfThick = 2.5 + effMouthOpen * 0.75
        this._writeParamRibbon(
          layer.mesh,
          -0.96,
          0.96,
          u => {
            const m = this._evalMouthCurves(A.mouth, pMouthOpen, pMouthForm, pMouthX, pMouthFun, pTongueOut, lipB, u)
            return [m.x, m.yBot]
          },
          halfThick,
          halfThick,
          (px, py) => projectHead(px, py, 0.25),
        )
        continue
      }

      // 其余 59 层常规画布坐标网格变形
      const { basePos, defPos, posBuf } = layer.mesh
      const nVerts = basePos.length / 2
      for (let i = 0; i < nVerts; i++) {
        const bx = basePos[i * 2]
        const by = basePos[i * 2 + 1]
        let x = bx
        let y = by

        if (id === 'back_ribbons') {
          const sideT = smoothstep(420, 545, bx)
          const swayDeg = lerp(phys.backRibbonR || 0, phys.backRibbonL || 0, sideT)
          const phase = lerp(0.3, 1.8, sideT)
          const pivX = lerp(355, 610, sideT)
          const tailW = smoothstep(515, 620, by)
          const [rx, ry] = bendVertical(bx, by, pivX, 515, swayDeg * 0.9 * tailW, (4.8 + Math.abs(pWind) * 5.5) * tailW, 2.5, phase)
          ;[x, y] = transformBody(rx, ry, 0.96, -85.0, 'offset')
        } else if (id === 'back_hair_complete') {
          const sideT = smoothstep(380, 585, bx)
          const swayDeg = lerp(phys.hairBackR || 0, phys.hairBackL || 0, sideT)
          const phase = lerp(0.0, 1.5, sideT)
          const flowW = smoothstep(235, 345, by)
          const [fx, fy] = bendVertical(bx, by, lerp(420, 545, sideT), 235, swayDeg * 0.92 * flowW, (4.2 + Math.abs(pWind) * 4.8) * flowW, 2.35, phase)
          const lowerW = smoothstep(310, 560, by)
          const backTurnShift = -bodyYawDeg * 0.65 * lowerW
          ;[x, y] = projectHead(fx + backTurnShift, fy, -0.62)
        } else if (id === 'hair_buns_crown') {
          const sideT = smoothstep(440, 526, bx)
          const bunW = smoothstep(168, 92, by) * (1.0 - Math.exp(-Math.pow((bx - 483.5) / 48.0, 2)) * 0.72)
          const bunSpr = lerp(phys.hairBunR || 0, phys.hairBunL || 0, sideT)
          const bunPivX = lerp(420, 546, sideT)
          const [brx, bry] = rotPt(bx, by, bunPivX, 152, ((bunSpr * 0.42 * bunW) * Math.PI) / 180)
          ;[x, y] = projectHead(brx, bry + bunSpr * 0.24 * bunW, -0.18)
        } else if (id === 'head_ribbon_R') {
          const [fx, fy] = bendVertical(bx, by, layer.pivot[0], layer.pivot[1], (phys.headRibbonR || 0) * 0.92, 4.0 + Math.abs(pWind) * 4.8, 2.8, 0.5)
          ;[x, y] = projectHead(fx, fy, -0.2)
        } else if (id === 'head_ribbon_L') {
          const [fx, fy] = bendVertical(bx, by, layer.pivot[0], layer.pivot[1], (phys.headRibbonL || 0) * 0.92, 4.0 + Math.abs(pWind) * 4.8, 2.95, 1.9)
          ;[x, y] = projectHead(fx, fy, -0.2)
        } else if (id === 'head_bud_R') {
          const spr = phys.headBudR || 0
          const [rx, ry] = rotPt(bx, by, layer.pivot[0], layer.pivot[1], ((spr * 0.95) * Math.PI) / 180)
          ;[x, y] = projectHead(rx + spr * 0.16, ry - Math.abs(spr) * 0.12, -0.1)
        } else if (id === 'head_bud_L') {
          const spr = phys.headBudL || 0
          const [rx, ry] = rotPt(bx, by, layer.pivot[0], layer.pivot[1], ((spr * 0.95) * Math.PI) / 180)
          ;[x, y] = projectHead(rx + spr * 0.16, ry - Math.abs(spr) * 0.12, -0.1)
        } else if (id === 'head_flowers_R') {
          const spr = phys.headFlowerR || 0
          const [rx, ry] = rotPt(bx, by, layer.pivot[0], layer.pivot[1], ((spr * 0.72) * Math.PI) / 180)
          ;[x, y] = projectHead(rx + spr * 0.14, ry + spr * 0.1, -0.08)
        } else if (id === 'head_flowers_L') {
          const spr = phys.headFlowerL || 0
          const [rx, ry] = rotPt(bx, by, layer.pivot[0], layer.pivot[1], ((spr * 0.72) * Math.PI) / 180)
          ;[x, y] = projectHead(rx + spr * 0.14, ry - spr * 0.1, -0.08)
        } else if (id === 'crown_flower_center') {
          const spr = phys.crownFlower || 0
          const [rx, ry] = rotPt(bx, by, layer.pivot[0], layer.pivot[1], ((spr * 0.58) * Math.PI) / 180)
          ;[x, y] = projectHead(rx + spr * 0.12, ry - Math.abs(spr) * 0.16, -0.06)
        } else if (id === 'collar_back') {
          ;[x, y] = transformBody(bx, by, 1.0, -22.0, 'offset')
        } else if (id === 'skirt_back_lining') {
          const skT = smoothstep(488, 945, by)
          const skAng = ((underDeg * skT * 0.85) * Math.PI) / 180
          const [srx, sry] = rotPt(bx, by, 483.5, 488.0, skAng)
          ;[x, y] = transformBody(srx, sry, 0.98, -58.0, 'offset')
        } else if (id === 'neck_base') {
          const bendT = smoothstep(352, 294, by)
          const [nrx, nry] = rotPt(bx, by, neckBaseRest[0], neckBaseRest[1], headRoll * 0.42 * bendT)
          ;[x, y] = transformBody(nrx + pAngleX * 0.14 * bendT, nry - pAngleY * 0.14 * bendT, 1.0, 0.0, 'offset')
        } else if (id === 'torso_dress') {
          const skT = smoothstep(488, 945, by)
          const skAng = ((underDeg * skT) * Math.PI) / 180
          const [srx, sry] = rotPt(bx, by, 483.5, 488.0, skAng)
          ;[x, y] = transformBody(srx, sry, 1.0, 0.0)
          const hemT = Math.pow(smoothstep(540, 960, by), 1.4)
          x += Math.sin(this.time * 1.85 - hemT * 2.4 + (bx - 483.5) * 0.008) * (2.6 + Math.abs(pWind) * 5.8) * hemT
        } else if (id === 'skirt_over_R') {
          ;[x, y] = transformWrapSkirtLayer(bx, by, underDeg, overRRel, pressInR, 2.4 + Math.abs(pWind) * 3.2, 2.35, 0.35, -1)
        } else if (id === 'skirt_over_L') {
          ;[x, y] = transformWrapSkirtLayer(bx, by, underDeg, overLRel, pressInL, 2.4 + Math.abs(pWind) * 3.2, 2.48, 1.65, 1)
        } else if (id === 'skirt_front_apron') {
          ;[x, y] = transformWrapSkirtLayer(bx, by, underDeg, frontDeg - underDeg, 0, 1.8 + Math.abs(pWind) * 2.6, 2.15, 1.05, 0)
        } else if (id === 'chest_center') {
          const chestScrollX = clamp(bodyYawDeg / 30.0, -0.5, 0.5) * 7.5
          ;[x, y] = transformBody(bx + chestScrollX, by, 1.0, 10.0, 'cyl')
        } else if (id === 'collar_lapel_R' || id === 'collar_lapel_L') {
          const zLap = lerp(2.5, 7.5, smoothstep(332, 415, by))
          ;[x, y] = transformBody(bx, by, 1.0, zLap, 'cyl')
        } else if (id === 'waist_flower_knot') {
          ;[x, y] = transformBody(bx, by, 1.0, 22.0)
        } else if (id === 'waist_jade_tassel') {
          const [rx, ry] = bendVertical(bx, by, layer.pivot[0], layer.pivot[1], (phys.waistTassel || 0) * 0.9, 2.0 + Math.abs(pWind) * 2.5, 3.0, 0.4)
          ;[x, y] = transformBody(rx, ry, 1.0, 20.0)
        } else if (id === 'waist_ribbon_R') {
          const [rx, ry] = bendVertical(bx, by, layer.pivot[0], layer.pivot[1], (phys.waistRibbonR || 0) * 0.9, 3.2 + Math.abs(pWind) * 4.0, 2.7, 0.9)
          ;[x, y] = transformBody(rx, ry, 1.0, 16.0)
        } else if (id === 'waist_ribbon_L') {
          const [rx, ry] = bendVertical(bx, by, layer.pivot[0], layer.pivot[1], (phys.waistRibbonL || 0) * 0.9, 3.2 + Math.abs(pWind) * 4.0, 2.85, 2.1)
          ;[x, y] = transformBody(rx, ry, 1.0, 16.0)
        } else if (id === 'right_sleeve_back') {
          ;[x, y] = transformRightArm2Bone(bx, by, 'back')
        } else if (id === 'right_hand_cuff') {
          ;[x, y] = transformRightArm2Bone(bx, by, 'hand')
        } else if (id === 'right_arm_sleeve') {
          ;[x, y] = transformRightArm2Bone(bx, by, 'front')
        } else if (id === 'sleeve_ornament_R') {
          const distK = Math.max(0, by - ornRRest[1])
          const tipT = smoothstep(38, 102, distK)
          const gravSettle = -clamp(shRRot, 0, 1.0) * 0.36
          const pendRad = gravSettle + ((phys.sleeveOrnR || 0) * Math.PI) / 180
          const tailWave =
            (((Math.sin(this.time * 3.3 - tipT * 2.5 + 0.4) * (3.2 + Math.abs(pWind) * 5.0) + (phys.sleeveOrnR || 0) * 0.28) *
              Math.PI) /
              180) *
            tipT
          const [rx, ry] = rotPt(bx, by, ornRRest[0], ornRRest[1], pendRad + tailWave)
          x = ornRWorld[0] + (rx - ornRRest[0]) * ornRPersp
          y = ornRWorld[1] + (ry - ornRRest[1]) * ornRPersp
        } else if (id === 'left_sleeve_back') {
          ;[x, y] = transformLeftArm2Bone(bx, by, 'back')
        } else if (id === 'left_hand_cuff') {
          ;[x, y] = transformLeftArm2Bone(bx, by, 'hand')
        } else if (id === 'left_arm_sleeve') {
          ;[x, y] = transformLeftArm2Bone(bx, by, 'front')
        } else if (id === 'sleeve_ornament_L') {
          const distK = Math.max(0, by - ornLRest[1])
          const tipT = smoothstep(38, 102, distK)
          const gravSettle = -clamp(shLRot, -1.0, 0) * 0.36
          const pendRad = gravSettle + ((phys.sleeveOrnL || 0) * Math.PI) / 180
          const tailWave =
            (((Math.sin(this.time * 3.45 - tipT * 2.5 + 1.8) * (3.2 + Math.abs(pWind) * 5.0) + (phys.sleeveOrnL || 0) * 0.28) *
              Math.PI) /
              180) *
            tipT
          const [rx, ry] = rotPt(bx, by, ornLRest[0], ornLRest[1], pendRad + tailWave)
          x = ornLWorld[0] + (rx - ornLRest[0]) * ornLPersp
          y = ornLWorld[1] + (ry - ornLRest[1]) * ornLPersp
        } else if (id === 'bamboo_rod' || id === 'left_hand_fingers') {
          ;[x, y] = transformLeftWristRigid(bx, by)
        } else if (id === 'lantern_chain') {
          const [rx, ry] = rotPt((bx - hookRest[0]) * hookPersp, (by - hookRest[1]) * hookPersp, 0, 0, chainRot)
          x = hookWorld[0] + rx
          y = hookWorld[1] + ry
        } else if (id === 'lantern_body') {
          const [rx, ry] = rotPt((bx - ltRest[0]) * hookPersp, (by - ltRest[1]) * hookPersp, 0, 0, bodyLRot)
          x = ltWorld[0] + rx
          y = ltWorld[1] + ry
        } else if (id === 'lantern_tassel') {
          const tasLag = (((tasselRot - bodyLRot) * 180) / Math.PI) * 0.45
          const [fx, fy] = bendVertical(bx, by, ttRest[0], ttRest[1], tasLag, 3.6, 3.6, 2.2)
          const [rx, ry] = rotPt((fx - ttRest[0]) * hookPersp, (fy - ttRest[1]) * hookPersp, 0, 0, tasselRot)
          x = ttWorld[0] + rx
          y = ttWorld[1] + ry
        } else if (id === 'ear_R') {
          const nearGuard = hYawNorm > 0 ? hYawNorm * 5.2 : 0.0
          const puffClear = -pCheekPuff * 2.2 * (hYawNorm >= 0 ? 1.0 : 0.35)
          ;[x, y] = projectHead(bx + nearGuard + puffClear, by, -0.22)
        } else if (id === 'ear_L') {
          const nearGuard = hYawNorm < 0 ? hYawNorm * 5.2 : 0.0
          const puffClear = pCheekPuff * 2.2 * (hYawNorm <= 0 ? 1.0 : 0.35)
          ;[x, y] = projectHead(bx + nearGuard + puffClear, by, -0.22)
        } else if (id === 'head_base') {
          ;[x, y] = projectHead(bx, by, 0.0, true)
        } else if (id === 'earring_R') {
          const nearGuard = hYawNorm > 0 ? hYawNorm * 5.2 : 0.0
          const puffClear = -pCheekPuff * 2.2 * (hYawNorm >= 0 ? 1.0 : 0.35)
          const [rx, ry] = rotPt(bx, by, layer.pivot[0], layer.pivot[1], ((phys.earringR || 0) * Math.PI) / 180)
          ;[x, y] = projectHead(rx + nearGuard + puffClear, ry, -0.22)
        } else if (id === 'earring_L') {
          const nearGuard = hYawNorm < 0 ? hYawNorm * 5.2 : 0.0
          const puffClear = pCheekPuff * 2.2 * (hYawNorm <= 0 ? 1.0 : 0.35)
          const [rx, ry] = rotPt(bx, by, layer.pivot[0], layer.pivot[1], ((phys.earringL || 0) * Math.PI) / 180)
          ;[x, y] = projectHead(rx + nearGuard + puffClear, ry, -0.22)
        } else if (id === 'blush_extra') {
          const sideSign = bx < 483.5 ? -1.0 : 1.0
          ;[x, y] = projectHead(bx + sideSign * pCheekPuff * 4.5 + cheekWigX * 0.5, by + cheekWigY * 0.5, 0.14)
        } else if (id === 'bangs_shadow') {
          const [fx, fy] = bendVertical(bx, by, 483.5, 130, (phys.hairFront || 0) * 0.72, 1.8 + Math.abs(pWind) * 2.5, 3.1, 0.3)
          ;[x, y] = projectHead(fx - hYawNorm * 1.8, fy - hPitchNorm * 2.0 + 1.5, 0.12)
        } else if (id === 'nose_3d') {
          ;[x, y] = projectHead(bx, by, 0.44)
        } else if (id === 'eye_R_iris' || id === 'eye_L_iris') {
          const isR = id === 'eye_R_iris'
          const eOpen = isR ? pEyeROpen : pEyeLOpen
          const sp = isR ? A.eyeR : A.eyeL
          const icx = sp.irisCenter[0]
          const icy = sp.irisCenter[1]
          const jx = isR ? phys.eyeJellyRX || 0 : phys.eyeJellyLX || 0
          const jy = isR ? phys.eyeJellyRY || 0 : phys.eyeJellyLY || 0
          const squintY = (1.0 - eOpen) * (1.2 - pEyeSmile * 1.8)
          const sx = 1.0 - clamp(jy * 0.025, -0.06, 0.06)
          const sy = 1.0 + clamp(jy * 0.038, -0.08, 0.08)
          const lx = icx + (bx - icx) * sx + pBallX * 5.8 + jx * 0.85
          const ly = icy + (by - icy) * sy - pBallY * 4.8 + squintY + jy * 0.95
          ;[x, y] = projectHead(lx, ly, 0.19)
        } else if (id === 'eye_R_pupil' || id === 'eye_L_pupil') {
          const isR = id === 'eye_R_pupil'
          const eOpen = isR ? pEyeROpen : pEyeLOpen
          const sp = isR ? A.eyeR : A.eyeL
          const pcx = sp.irisCenter[0]
          const pcy = sp.irisCenter[1] - 2.2
          const jx = isR ? phys.eyeJellyRX || 0 : phys.eyeJellyLX || 0
          const jy = isR ? phys.eyeJellyRY || 0 : phys.eyeJellyLY || 0
          const squintY = (1.0 - eOpen) * (1.2 - pEyeSmile * 1.8)
          const shockScale = lerp(1.0, 0.62, pEyeShock)
          const lx = pcx + (bx - pcx) * shockScale + pBallX * 6.9 + hYawNorm * 0.85 + jx * 1.25
          const ly = pcy + (by - pcy) * shockScale - pBallY * 5.6 - hPitchNorm * 0.75 + squintY + jy * 1.3
          ;[x, y] = projectHead(lx, ly, 0.195)
        } else if (id === 'eye_R_glow' || id === 'eye_L_glow') {
          const isR = id === 'eye_R_glow'
          const eOpen = isR ? pEyeROpen : pEyeLOpen
          const jx = isR ? phys.eyeJellyRX || 0 : phys.eyeJellyLX || 0
          const jy = isR ? phys.eyeJellyRY || 0 : phys.eyeJellyLY || 0
          const squintY = (1.0 - eOpen) * (1.2 - pEyeSmile * 1.8)
          ;[x, y] = projectHead(bx + pBallX * 5.2 - jx * 0.65, by - pBallY * 4.2 + squintY - jy * 0.75, 0.195)
        } else if (id === 'eye_R_hi_main' || id === 'eye_L_hi_main') {
          const isR = id === 'eye_R_hi_main'
          const eOpen = isR ? pEyeROpen : pEyeLOpen
          const hi1 = isR ? phys.eyeHiR1 || 0 : phys.eyeHiL1 || 0
          const jx = isR ? phys.eyeJellyRX || 0 : phys.eyeJellyLX || 0
          const squintY = (1.0 - eOpen) * (1.0 - pEyeSmile * 1.5)
          const hiScale = 1.0 + clamp(hi1 * 0.035, -0.08, 0.12) - pEyeShock * 0.18
          const cxH = layer.pivot[0]
          const cyH = layer.pivot[1]
          const lx = cxH + (bx - cxH) * hiScale + pBallX * 3.6 + jx * 1.35 + hi1 * 0.45
          const ly = cyH + (by - cyH) * hiScale - pBallY * 2.9 + squintY + hi1 * 1.05
          ;[x, y] = projectHead(lx, ly, 0.21)
        } else if (id === 'eye_R_hi_sub' || id === 'eye_L_hi_sub') {
          const isR = id === 'eye_R_hi_sub'
          const eOpen = isR ? pEyeROpen : pEyeLOpen
          const hi2 = isR ? phys.eyeHiR2 || 0 : phys.eyeHiL2 || 0
          const jy = isR ? phys.eyeJellyRY || 0 : phys.eyeJellyLY || 0
          const squintY = (1.0 - eOpen) * (1.0 - pEyeSmile * 1.5)
          const lx = bx + pBallX * 4.2 + hi2 * 0.85
          const ly = by - pBallY * 3.4 + squintY - hi2 * 0.95 + jy * 0.65
          ;[x, y] = projectHead(lx, ly, 0.21)
        } else if (id === 'eyebrow_R' || id === 'eyebrow_L') {
          const isR = id === 'eyebrow_R'
          const sign = isR ? 1.0 : -1.0
          const eOpen = isR ? pEyeROpen : pEyeLOpen
          const bLag = isR ? phys.browLagR || 0 : phys.browLagL || 0
          const bu = clamp(((bx - layer.pivot[0]) / 16.0) * sign, -1.0, 1.0)
          const archCurve = (1.0 - bu * bu) * (-pBrowForm * 3.8)
          const worryInner = smoothstep(0.0, 1.0, bu) * (Math.max(0, -pBrowForm) * -3.4)
          const tiltY = bu * pBrowAng * -4.2
          const shiftY = -pBrowY * 7.0 + (1.0 - eOpen) * 2.4 + bLag * 0.75 + archCurve + worryInner + tiltY
          ;[x, y] = projectHead(bx, by + shiftY, 0.23)
        } else if (id === 'side_hair_R') {
          const cheekPush = -pCheekPuff * 4.2 * smoothstep(255, 295, by) * (1.0 - 0.35 * smoothstep(320, 440, by))
          const [fx, fy] = bendVertical(bx, by, layer.pivot[0], layer.pivot[1], (phys.sideHairR || 0) * 0.9, 3.0 + Math.abs(pWind) * 3.5, 2.7, 0.6)
          ;[x, y] = projectHead(fx + cheekPush, fy, -0.06)
        } else if (id === 'side_hair_L') {
          const cheekPush = pCheekPuff * 4.2 * smoothstep(255, 295, by) * (1.0 - 0.35 * smoothstep(320, 440, by))
          const [fx, fy] = bendVertical(bx, by, layer.pivot[0], layer.pivot[1], (phys.sideHairL || 0) * 0.9, 3.0 + Math.abs(pWind) * 3.5, 2.85, 1.9)
          ;[x, y] = projectHead(fx + cheekPush, fy, -0.06)
        } else if (id === 'front_bangs') {
          const templeW = smoothstep(245, 286, by) * smoothstep(52, 74, Math.abs(bx - 483.5))
          const templePush = Math.sign(bx - 483.5) * pCheekPuff * 4.5 * templeW
          const [fx, fy] = bendVertical(bx, by, layer.pivot[0], 130, (phys.hairFront || 0) * 0.72, 1.8 + Math.abs(pWind) * 2.5, 3.1, 0.3)
          ;[x, y] = projectHead(fx + templePush, fy, 0.21)
        }

        defPos[i * 2] = x
        defPos[i * 2 + 1] = y
      }

      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, posBuf)
      this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, defPos)
    }
  }

  private _drawMesh(
    mesh: GridMesh,
    texRect: AtlasUvRect,
    normRect: AtlasUvRect,
    opacity: number,
    pInfo: ProgramUniforms,
    extraSetup?: (p: ProgramUniforms) => void,
  ): void {
    const gl = this.gl
    gl.useProgram(pInfo.prog)
    if (pInfo.uResolution) gl.uniform2f(pInfo.uResolution, this.canvas.width, this.canvas.height)
    if (pInfo.uPan) gl.uniform2f(pInfo.uPan, this.panX * this.dpr, this.panY * this.dpr)
    if (pInfo.uZoom) gl.uniform1f(pInfo.uZoom, this.zoom * this.dpr)
    if (pInfo.uTexRect) gl.uniform4f(pInfo.uTexRect, texRect[0], texRect[1], texRect[2], texRect[3])
    if (pInfo.uNormRect) gl.uniform4f(pInfo.uNormRect, normRect[0], normRect[1], normRect[2], normRect[3])
    if (pInfo.uOpacity) gl.uniform1f(pInfo.uOpacity, opacity)
    if (pInfo.uTurnShade) gl.uniform1f(pInfo.uTurnShade, 0)
    if (pInfo.uPitchShade) gl.uniform1f(pInfo.uPitchShade, 0)
    if (pInfo.uUseNormalMap) gl.uniform1f(pInfo.uUseNormalMap, 0)
    if (pInfo.uHeadRot) gl.uniform2f(pInfo.uHeadRot, 0, 0)
    if (pInfo.uClothMat) gl.uniform1f(pInfo.uClothMat, 0)
    if (pInfo.uNormStrength) gl.uniform1f(pInfo.uNormStrength, 1.0)
    if (pInfo.uLanternGlow) gl.uniform1f(pInfo.uLanternGlow, 0.9)
    if (pInfo.uTex) gl.uniform1i(pInfo.uTex, 0)
    if (pInfo.uNormalTex) gl.uniform1i(pInfo.uNormalTex, 2)

    if (extraSetup) extraSetup(pInfo)

    if (pInfo.aPos >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.posBuf)
      gl.enableVertexAttribArray(pInfo.aPos)
      gl.vertexAttribPointer(pInfo.aPos, 2, gl.FLOAT, false, 0, 0)
    }
    if (pInfo.aUv >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.uvBuf)
      gl.enableVertexAttribArray(pInfo.aUv)
      gl.vertexAttribPointer(pInfo.aUv, 2, gl.FLOAT, false, 0, 0)
    }
    if (pInfo.aCanvasUv >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.canvasUvBuf)
      gl.enableVertexAttribArray(pInfo.aCanvasUv)
      gl.vertexAttribPointer(pInfo.aCanvasUv, 2, gl.FLOAT, false, 0, 0)
    }

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.triBuf)
    gl.drawElements(gl.TRIANGLES, mesh.triCount, gl.UNSIGNED_SHORT, 0)
  }

  modelToScreen(mx: number, my: number): [number, number] {
    const cx = this.canvas.width * 0.5
    const cy = this.canvas.height * 0.5
    return [
      cx + (mx - 512.0) * this.zoom * this.dpr + this.panX * this.dpr,
      cy + (my - 512.0) * this.zoom * this.dpr + this.panY * this.dpr,
    ]
  }

  screenToModel(clientX: number, clientY: number): [number, number] {
    const rect = this.canvas.getBoundingClientRect()
    const sx = (clientX - rect.left) * this.dpr
    const sy = (clientY - rect.top) * this.dpr
    const cx = this.canvas.width * 0.5
    const cy = this.canvas.height * 0.5
    return [
      (sx - cx - this.panX * this.dpr) / (this.zoom * this.dpr) + 512.0,
      (sy - cy - this.panY * this.dpr) / (this.zoom * this.dpr) + 512.0,
    ]
  }

  /** 判断视口点击坐标落在看板娘的哪个可互动部位（透明区返回 `'background'`）。 */
  hitTest(clientX: number, clientY: number): MascotHitZone {
    const [mx, my] = this.screenToModel(clientX, clientY)
    if (Math.hypot(mx - this.worldAnchors.lanternCenter[0], my - this.worldAnchors.lanternCenter[1]) < 95) return 'lantern'
    if (Math.hypot(mx - this.worldAnchors.cheekCenter[0], my - this.worldAnchors.cheekCenter[1]) < 48) return 'cheek'
    if (Math.hypot(mx - this.worldAnchors.headCenter[0], my - this.worldAnchors.headCenter[1]) < 120) return 'head'
    if (Math.hypot(mx - this.worldAnchors.rightArmCenter[0], my - this.worldAnchors.rightArmCenter[1]) < 105) return 'right_arm'
    if (Math.hypot(mx - this.worldAnchors.leftArmCenter[0], my - this.worldAnchors.leftArmCenter[1]) < 105) return 'left_arm'
    if (my > 520 && my < 960 && mx > 290 && mx < 680) return 'skirt'
    return 'background'
  }

  /** 单帧渲染：变形 → 4 裁剪 FBO → 76 层合图绘制 → 莲花灯青玉流萤叠加层。 */
  render(dt: number, params: MascotParamMap, phys: MascotPhysicsOutput, physicsSys: Live2DPhysicsSystem | null): void {
    if (this.disposed || !this.layers.length || !this.diffuseTex || !this.mouthMaskMesh) return
    this.time += dt
    this._deformAll(params, phys, physicsSys)

    const gl = this.gl
    const W = this.canvas.width
    const H = this.canvas.height
    if (W <= 0 || H <= 0) return

    // 绑定双图集到固定纹理单元（整帧零切换！）
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.diffuseTex)
    if (this.normalTex) {
      gl.activeTexture(gl.TEXTURE2)
      gl.bindTexture(gl.TEXTURE_2D, this.normalTex)
    }

    const drawMaskFBO = (fbo: WebGLFramebuffer, mesh: GridMesh | undefined, active: boolean): void => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.viewport(0, 0, W, H)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      if (active && mesh) {
        gl.enable(gl.BLEND)
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        this._drawMesh(mesh, IDENTITY_RECT, IDENTITY_RECT, 1.0, this.progMask)
      }
    }

    const eyeRSc = this.layerMap.get('eye_R_sclera')
    const eyeLSc = this.layerMap.get('eye_L_sclera')
    const headLyr = this.layerMap.get('head_base')
    drawMaskFBO(this.maskFBO_R, eyeRSc?.mesh, Boolean(eyeRSc?.visible))
    drawMaskFBO(this.maskFBO_L, eyeLSc?.mesh, Boolean(eyeLSc?.visible))
    drawMaskFBO(this.maskFBO_M, this.mouthMaskMesh, this._effMouthOpen > 0.008)

    // 脸底剪影蒙版（裁剪前发刘海投影）
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskFBO_Face)
    gl.viewport(0, 0, W, H)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (headLyr?.visible) {
      gl.enable(gl.BLEND)
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      this._drawMesh(headLyr.mesh, headLyr.uv, IDENTITY_RECT, 1.0, this.progMain)
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, W, H)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

    const bodyTurn = this._bodyTurnNorm
    const headTurn = this._headTurnNorm
    const headPitch = this._headPitchNorm
    const tongueOut = this._tongueOut

    const lowerLipLayer = this.layerMap.get('mouth_lip_lower')
    const tonguePopZ = lowerLipLayer ? lowerLipLayer.zOrder + 0.5 : 72.5
    const drawList = this.layers
      .map(layer => ({ layer, dynZ: tongueOut > 0.14 && layer.id === 'mouth_tongue' ? tonguePopZ : layer.zOrder }))
      .sort((a, b) => a.dynZ - b.dynZ)

    const curGlow = Math.max(0, params.ParamLanternGlow ?? 0.9)

    for (const { layer } of drawList) {
      if (!layer.visible || layer.opacity <= 0.004) continue

      let layerShade = 0.0
      let pitchShade = 0.0
      if (layer.group === 'Skirt' || layer.group === 'Body' || layer.group === 'Arms') {
        layerShade = bodyTurn * 0.85
        if (layer.id === 'neck_base') pitchShade = headPitch * 0.95
      } else if (
        layer.id === 'head_base' ||
        layer.id === 'ear_R' ||
        layer.id === 'ear_L' ||
        layer.id === 'hair_buns_crown' ||
        layer.id === 'front_bangs'
      ) {
        layerShade = headTurn * 0.55
        if (layer.id === 'head_base') pitchShade = headPitch * 0.65
      }

      const isEyeGlow = layer.id === 'eye_R_glow' || layer.id === 'eye_L_glow'
      const useMouthClip = MOUTH_CLIP_IDS.has(layer.id) || (layer.id === 'mouth_tongue' && tongueOut <= 0.14)
      let clipMaskTex: WebGLTexture | null = null
      if (EYE_R_CLIP_IDS.has(layer.id)) clipMaskTex = this.maskTex_R
      else if (EYE_L_CLIP_IDS.has(layer.id)) clipMaskTex = this.maskTex_L
      else if (useMouthClip) clipMaskTex = this.maskTex_M
      else if (layer.id === 'bangs_shadow') clipMaskTex = this.maskTex_Face

      if (isEyeGlow) {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE)
      }

      if (clipMaskTex) {
        this._drawMesh(layer.mesh, layer.uv, IDENTITY_RECT, layer.opacity, this.progClip, p => {
          gl.activeTexture(gl.TEXTURE1)
          gl.bindTexture(gl.TEXTURE_2D, clipMaskTex)
          if (p.uMaskTex) gl.uniform1i(p.uMaskTex, 1)
          if (p.uViewport) gl.uniform2f(p.uViewport, W, H)
        })
      } else {
        const useNorm = Boolean(this.enableNormalMap && this.normalTex && layer.nuv)
        const bYawR = this._bodyYawRad
        const hYawR = this._hipYawRad
        const bLeanR = this._bodyLeanRad
        let normYaw = this._headYawRad
        let normPitch = this._headPitchRad
        let clothMat = 0.0
        let normStrength = 1.0

        if (layer.id === 'neck_base') {
          normYaw = bYawR * 0.45 + this._headYawRad * 0.35
          normPitch = this._headPitchRad * 0.55 + bLeanR * 0.4
          clothMat = 0.0
        } else if (
          layer.id === 'chest_center' ||
          layer.id === 'collar_lapel_R' ||
          layer.id === 'collar_lapel_L' ||
          layer.id === 'waist_flower_knot'
        ) {
          normYaw = bYawR * 1.12
          normPitch = bLeanR * 0.95
          clothMat = 1.0
          normStrength = 1.18
        } else if (layer.id === 'right_arm_sleeve' || layer.id === 'right_sleeve_back' || layer.id === 'right_hand_cuff') {
          normYaw = bYawR * 1.28
          normPitch = bLeanR * 0.88 - this._armRRad * 0.42
          clothMat = layer.id === 'right_hand_cuff' ? 0.45 : 1.0
          normStrength = layer.id === 'right_sleeve_back' ? 1.38 : 1.28
        } else if (layer.id === 'left_arm_sleeve' || layer.id === 'left_sleeve_back' || layer.id === 'left_hand_cuff') {
          normYaw = bYawR * 1.28
          normPitch = bLeanR * 0.88 + this._armLRad * 0.42
          clothMat = layer.id === 'left_hand_cuff' ? 0.45 : 1.0
          normStrength = layer.id === 'left_sleeve_back' ? 1.38 : 1.28
        } else if (
          layer.id === 'torso_dress' ||
          layer.id === 'skirt_over_R' ||
          layer.id === 'skirt_over_L' ||
          layer.id === 'skirt_front_apron'
        ) {
          normYaw = hYawR * 1.25
          normPitch = bLeanR * 1.08
          clothMat = 1.0
          normStrength = 1.28
        }

        this._drawMesh(layer.mesh, layer.uv, layer.nuv ?? IDENTITY_RECT, layer.opacity, this.progMain, p => {
          if (p.uTurnShade) gl.uniform1f(p.uTurnShade, layerShade)
          if (p.uPitchShade) gl.uniform1f(p.uPitchShade, pitchShade)
          if (useNorm) {
            if (p.uUseNormalMap) gl.uniform1f(p.uUseNormalMap, 1.0)
            if (p.uHeadRot) gl.uniform2f(p.uHeadRot, normYaw, normPitch)
            if (p.uClothMat) gl.uniform1f(p.uClothMat, clothMat)
            if (p.uNormStrength) gl.uniform1f(p.uNormStrength, normStrength)
            if (p.uLanternGlow) gl.uniform1f(p.uLanternGlow, curGlow)
          }
        })
      }

      if (isEyeGlow) {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      }
    }

    this._renderOverlay(dt, params)
  }

  private _renderOverlay(dt: number, params: MascotParamMap): void {
    const ctx = this.octx
    if (!ctx) return
    const W = this.overlay.width
    const H = this.overlay.height
    ctx.clearRect(0, 0, W, H)

    const glow = Math.max(0, params.ParamLanternGlow ?? 0.9)
    if (glow <= 0.02) return

    const [lx, ly] = this.modelToScreen(this.worldAnchors.lanternCenter[0], this.worldAnchors.lanternCenter[1])
    const pulse = 0.88 + 0.12 * Math.sin(this.time * 2.6) + 0.05 * Math.sin(this.time * 5.9)
    const rOuter = (135 + glow * 48) * this.zoom * this.dpr * pulse
    ctx.save()
    ctx.globalCompositeOperation = 'lighter'
    const grad = ctx.createRadialGradient(lx, ly, 3 * this.dpr, lx, ly, rOuter)
    grad.addColorStop(0.0, `rgba(215, 255, 232, ${0.38 * glow * pulse})`)
    grad.addColorStop(0.28, `rgba(125, 240, 195, ${0.22 * glow * pulse})`)
    grad.addColorStop(0.65, `rgba(72, 198, 165, ${0.07 * glow})`)
    grad.addColorStop(1.0, 'rgba(40, 140, 120, 0)')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(lx, ly, rOuter, 0, Math.PI * 2)
    ctx.fill()

    const windX = (params.ParamWind || 0) * 26
    for (const p of this.particles) {
      p.angle += dt * p.speed * 0.45
      p.driftY = (p.driftY + dt * (10 + p.speed * 13)) % 170
      const px = lx + (Math.cos(p.angle + p.phase) * p.radius + windX * (p.driftY / 170)) * this.zoom * this.dpr
      const py = ly + (36 - p.driftY + Math.sin(p.angle * 2) * 12) * this.zoom * this.dpr
      const alpha =
        Math.max(0, 0.5 + 0.5 * Math.sin(this.time * (2.5 + p.speed * 2) + p.phase)) *
        Math.sin((p.driftY / 170) * Math.PI) *
        0.82 *
        Math.min(1.2, glow)
      if (alpha > 0.03) {
        ctx.fillStyle = `rgba(200, 255, 224, ${alpha})`
        ctx.beginPath()
        ctx.arc(px, py, p.size * this.zoom * this.dpr, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    ctx.restore()
  }

  /** 彻底释放所有 WebGL 缓冲、纹理、FBO 与着色器程序，防止关闭或切屏时显存泄漏。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const gl = this.gl

    const deleteMesh = (mesh: GridMesh | null): void => {
      if (!mesh) return
      gl.deleteBuffer(mesh.posBuf)
      gl.deleteBuffer(mesh.uvBuf)
      gl.deleteBuffer(mesh.canvasUvBuf)
      gl.deleteBuffer(mesh.triBuf)
    }
    for (const l of this.layers) deleteMesh(l.mesh)
    deleteMesh(this.mouthMaskMesh)
    this.layers = []
    this.layerMap.clear()
    this.mouthMaskMesh = null

    if (this.diffuseTex) gl.deleteTexture(this.diffuseTex)
    if (this.normalTex) gl.deleteTexture(this.normalTex)
    this.diffuseTex = null
    this.normalTex = null

    gl.deleteFramebuffer(this.maskFBO_R)
    gl.deleteFramebuffer(this.maskFBO_L)
    gl.deleteFramebuffer(this.maskFBO_M)
    gl.deleteFramebuffer(this.maskFBO_Face)
    gl.deleteTexture(this.maskTex_R)
    gl.deleteTexture(this.maskTex_L)
    gl.deleteTexture(this.maskTex_M)
    gl.deleteTexture(this.maskTex_Face)

    gl.deleteProgram(this.progMain.prog)
    gl.deleteProgram(this.progClip.prog)
    gl.deleteProgram(this.progMask.prog)
  }
}
