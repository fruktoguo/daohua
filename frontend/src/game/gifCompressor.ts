/**
 * 零依赖浏览器端动画 GIF 压缩与重编码器 (GIF89a + 6x6x6 调色板 + LZW)
 *
 * 用于在月卡会员传音通道中对任意动画 GIF 强制执行缩尺、抽帧与色板量化，
 * 在保留动态效果的前提下将体积压至严格 ≤ 1 MB；无法压缩至阈值或运行环境不支持
 * ImageDecoder 时返回 null，交由上层自动降级为静态 WebP 压缩。
 */

export interface GifEncodeFrame {
  width: number
  height: number
  /** RGBA 像素缓冲（长度 = width * height * 4） */
  rgba: Uint8ClampedArray
  /** 帧延迟（百分之一秒，最小 2，即 20ms） */
  delayCs: number
}

/** 构造固定 256 色全局调色板：0..215 为 6×6×6 均匀 RGB 立方体，216 为透明保留色，其余填充 0。 */
function buildWebSafePalette(): Uint8Array {
  const palette = new Uint8Array(256 * 3)
  let idx = 0
  const levels = [0, 51, 102, 153, 204, 255]
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        palette[idx++] = levels[r]
        palette[idx++] = levels[g]
        palette[idx++] = levels[b]
      }
    }
  }
  return palette
}

const TRANSPARENT_INDEX = 216
const GLOBAL_PALETTE = buildWebSafePalette()

/** 将 RGBA 缓冲量化到 6×6×6 调色板索引（alpha < 128 映射至透明索引）。 */
function quantizeRgbaToIndices(rgba: Uint8ClampedArray, pixelCount: number): Uint8Array {
  const indices = new Uint8Array(pixelCount)
  for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
    if (rgba[p + 3] < 128) {
      indices[i] = TRANSPARENT_INDEX
      continue
    }
    const r = Math.round((rgba[p] * 5) / 255)
    const g = Math.round((rgba[p + 1] * 5) / 255)
    const b = Math.round((rgba[p + 2] * 5) / 255)
    indices[i] = r * 36 + g * 6 + b
  }
  return indices
}

/** 标准 GIF LZW 压缩编码（minCodeSize = 8），输出分块后的字节流（含结尾 0x00 块终止符）。 */
function lzwEncode(indices: Uint8Array, minCodeSize = 8): Uint8Array {
  const clearCode = 1 << minCodeSize
  const eoiCode = clearCode + 1
  const out: number[] = []
  const subBlock: number[] = []

  let bitBuffer = 0
  let bitCount = 0

  const flushSubBlock = () => {
    if (subBlock.length === 0) return
    out.push(subBlock.length)
    for (let i = 0; i < subBlock.length; i++) out.push(subBlock[i])
    subBlock.length = 0
  }

  const pushByte = (byte: number) => {
    subBlock.push(byte & 0xff)
    if (subBlock.length === 255) flushSubBlock()
  }

  const writeCode = (code: number, codeSize: number) => {
    bitBuffer |= code << bitCount
    bitCount += codeSize
    while (bitCount >= 8) {
      pushByte(bitBuffer & 0xff)
      bitBuffer >>>= 8
      bitCount -= 8
    }
  }

  out.push(minCodeSize)

  // 使用定长哈希表（12-bit 字典最多 4096 项）避免每像素字符串拼接与 GC 抖动
  const tableSize = 8192
  const keys = new Int32Array(tableSize)
  const vals = new Int16Array(tableSize)
  const resetTable = () => {
    keys.fill(-1)
  }

  let codeSize = minCodeSize + 1
  let nextCode = eoiCode + 1
  resetTable()
  writeCode(clearCode, codeSize)

  if (indices.length > 0) {
    let prefix = indices[0]
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i]
      const combined = (prefix << 8) | k
      let slot = ((combined * 2654435761) >>> 19) & (tableSize - 1)
      let found = -1
      while (keys[slot] !== -1) {
        if (keys[slot] === combined) {
          found = vals[slot]
          break
        }
        slot = (slot + 1) & (tableSize - 1)
      }

      if (found !== -1) {
        prefix = found
      } else {
        writeCode(prefix, codeSize)
        if (nextCode < 4096) {
          keys[slot] = combined
          vals[slot] = nextCode++
          if (nextCode > (1 << codeSize) && codeSize < 12) {
            codeSize++
          }
        } else {
          writeCode(clearCode, codeSize)
          resetTable()
          codeSize = minCodeSize + 1
          nextCode = eoiCode + 1
        }
        prefix = k
      }
    }
    writeCode(prefix, codeSize)
  }

  writeCode(eoiCode, codeSize)
  if (bitCount > 0) pushByte(bitBuffer & 0xff)
  flushSubBlock()
  out.push(0x00)
  return new Uint8Array(out)
}

/** 将多帧 RGBA 像素编码为标准循环播放的 GIF89a 二进制数据。 */
export function encodeAnimatedGif(frames: readonly GifEncodeFrame[]): Uint8Array {
  if (frames.length === 0) return new Uint8Array(0)
  const width = Math.max(1, Math.min(65535, Math.round(frames[0].width)))
  const height = Math.max(1, Math.min(65535, Math.round(frames[0].height)))

  const chunks: Uint8Array[] = []
  const pushBytes = (bytes: number[] | Uint8Array) => {
    chunks.push(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
  }

  // GIF89a Header + Logical Screen Descriptor (Global Color Table 256 colors)
  pushBytes([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    width & 0xff, (width >> 8) & 0xff,
    height & 0xff, (height >> 8) & 0xff,
    0xf7, // Global Color Table Flag=1, Color Res=7, Sort=0, Size=7 (256)
    TRANSPARENT_INDEX,
    0x00,
  ])
  pushBytes(GLOBAL_PALETTE)

  // NETSCAPE2.0 Application Extension：无限循环播放
  pushBytes([
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
    0x03, 0x01, 0x00, 0x00, 0x00,
  ])

  const pixelCount = width * height
  for (const frame of frames) {
    const delay = Math.max(2, Math.min(65535, Math.round(frame.delayCs)))
    // Graphic Control Extension：disposal=2（恢复背景）+ 启用透明索引
    pushBytes([
      0x21, 0xf9, 0x04,
      0x09, // disposal=2 (010 << 2) | transparent flag (1)
      delay & 0xff, (delay >> 8) & 0xff,
      TRANSPARENT_INDEX,
      0x00,
    ])
    // Image Descriptor
    pushBytes([
      0x2c,
      0x00, 0x00, 0x00, 0x00,
      width & 0xff, (width >> 8) & 0xff,
      height & 0xff, (height >> 8) & 0xff,
      0x00,
    ])
    const indices = quantizeRgbaToIndices(frame.rgba, pixelCount)
    pushBytes(lzwEncode(indices, 8))
  }

  // Trailer
  pushBytes([0x3b])

  let totalLength = 0
  for (const c of chunks) totalLength += c.byteLength
  const merged = new Uint8Array(totalLength)
  let offset = 0
  for (const c of chunks) {
    merged.set(c, offset)
    offset += c.byteLength
  }
  return merged
}

interface ImageDecoderLike {
  tracks: {
    ready: Promise<void>
    selectedTrack: { frameCount: number } | null
  }
  decode(options?: { frameIndex?: number }): Promise<{
    image: CanvasImageSource & {
      displayWidth?: number
      displayHeight?: number
      codedWidth?: number
      codedHeight?: number
      duration?: number | null
      close?: () => void
    }
  }>
  close?: () => void
}

type ImageDecoderCtor = new (init: { data: ArrayBuffer | Uint8Array; type: string }) => ImageDecoderLike

interface DecodedSourceFrame {
  canvas: HTMLCanvasElement
  delayCs: number
}

/**
 * 浏览器端动画 GIF 强制压缩：
 * 1. 通过原生 ImageDecoder 逐帧解码，并按目标尺寸与帧率档位逐级压缩；
 * 2. 一旦命中 <= maxBytes 且为有效多帧动图即返回压缩后的 image/gif Blob；
 * 3. 单帧 GIF 或不支持 ImageDecoder 或所有档位仍超限时返回 null（交由上层转静态 WebP）。
 */
export async function compressAnimatedGif(sourceBlob: Blob, maxBytes: number): Promise<Blob | null> {
  if (typeof document === 'undefined' || typeof globalThis === 'undefined') return null
  const Decoder = (globalThis as { ImageDecoder?: ImageDecoderCtor }).ImageDecoder
  if (typeof Decoder !== 'function') return null

  const rawBuffer = await sourceBlob.arrayBuffer()
  let decoder: ImageDecoderLike | null = null
  const decodedFrames: DecodedSourceFrame[] = []
  let workCanvas: HTMLCanvasElement | null = null
  let naturalWidth = 0
  let naturalHeight = 0

  const releaseCanvases = () => {
    for (let i = 0; i < decodedFrames.length; i++) {
      decodedFrames[i].canvas.width = 0
      decodedFrames[i].canvas.height = 0
    }
    decodedFrames.length = 0
    if (workCanvas) {
      workCanvas.width = 0
      workCanvas.height = 0
      workCanvas = null
    }
  }

  try {
    try {
      decoder = new Decoder({ data: rawBuffer, type: 'image/gif' })
      await decoder.tracks.ready
      const frameCount = decoder.tracks.selectedTrack?.frameCount ?? 0
      if (frameCount <= 1) {
        // 单帧 GIF 走静态 WebP 压缩体积更小、画质更好
        return null
      }

      // 上限抽样最多解码 90 帧以防恶意超长动图卡死主线程
      const rawStep = Math.max(1, Math.ceil(frameCount / 90))
      for (let i = 0; i < frameCount; i += rawStep) {
        const { image } = await decoder.decode({ frameIndex: i })
        try {
          const w = image.displayWidth || image.codedWidth || 0
          const h = image.displayHeight || image.codedHeight || 0
          if (w <= 0 || h <= 0) continue
          if (naturalWidth === 0) {
            naturalWidth = w
            naturalHeight = h
          }
          const frameCanvas = document.createElement('canvas')
          frameCanvas.width = naturalWidth
          frameCanvas.height = naturalHeight
          const fctx = frameCanvas.getContext('2d')
          if (!fctx) {
            frameCanvas.width = 0
            frameCanvas.height = 0
            return null
          }
          fctx.clearRect(0, 0, naturalWidth, naturalHeight)
          fctx.drawImage(image, 0, 0, naturalWidth, naturalHeight)

          // ImageDecoder duration 单位为微秒，转换为百分之一秒（并叠加跳帧补偿）
          const durationUs = typeof image.duration === 'number' && image.duration > 0 ? image.duration : 100_000
          const delayCs = Math.max(4, Math.round((durationUs * rawStep) / 10_000))
          decodedFrames.push({ canvas: frameCanvas, delayCs })
        } finally {
          image.close?.()
        }
      }
    } catch {
      return null
    } finally {
      decoder?.close?.()
    }

    if (decodedFrames.length <= 1 || naturalWidth <= 0 || naturalHeight <= 0) return null

    // 压缩档位：从清晰适中到紧凑逐级尝试，确保体积明显压缩且严格 <= maxBytes
    const profiles: ReadonlyArray<{ maxEdge: number; maxFrames: number }> = [
      { maxEdge: 300, maxFrames: 36 },
      { maxEdge: 240, maxFrames: 28 },
      { maxEdge: 192, maxFrames: 22 },
      { maxEdge: 144, maxFrames: 16 },
    ]

    workCanvas = document.createElement('canvas')
    const workCtx = workCanvas.getContext('2d', { willReadFrequently: true })
    if (!workCtx) return null

    for (const profile of profiles) {
      const scale = Math.min(1, profile.maxEdge / Math.max(naturalWidth, naturalHeight))
      const width = Math.max(1, Math.round(naturalWidth * scale))
      const height = Math.max(1, Math.round(naturalHeight * scale))
      workCanvas.width = width
      workCanvas.height = height

      const stride = Math.max(1, Math.ceil(decodedFrames.length / profile.maxFrames))
      const encodeFrames: GifEncodeFrame[] = []
      for (let i = 0; i < decodedFrames.length; i += stride) {
        let mergedDelay = 0
        for (let j = i; j < Math.min(decodedFrames.length, i + stride); j++) {
          mergedDelay += decodedFrames[j].delayCs
        }
        workCtx.clearRect(0, 0, width, height)
        workCtx.drawImage(decodedFrames[i].canvas, 0, 0, width, height)
        const imgData = workCtx.getImageData(0, 0, width, height)
        encodeFrames.push({
          width,
          height,
          rgba: imgData.data,
          delayCs: Math.max(5, mergedDelay),
        })
      }

      const encodedBytes = encodeAnimatedGif(encodeFrames)
      if (encodedBytes.byteLength > 0 && encodedBytes.byteLength <= maxBytes) {
        // 若原图已足够小（<= 256 KB 且长边未超当前档位）且重编码反而变大，保留原图以省空间
        if (
          sourceBlob.size <= maxBytes
          && sourceBlob.size <= 256 * 1024
          && Math.max(naturalWidth, naturalHeight) <= profile.maxEdge
          && encodedBytes.byteLength >= sourceBlob.size
        ) {
          return sourceBlob
        }
        return new Blob([encodedBytes.buffer as ArrayBuffer], { type: 'image/gif' })
      }
    }

    return null
  } finally {
    releaseCanvases()
  }
}
