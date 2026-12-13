import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeAnimatedGif } from './gifCompressor.ts'
import { detectRasterImageMime } from './chatImageUploadService.ts'

test('gifCompressor: encodeAnimatedGif 生成标准循环 GIF89a 且通过魔数识别', async () => {
  const w = 16
  const h = 16
  const frame1 = new Uint8ClampedArray(w * h * 4)
  const frame2 = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    frame1[i * 4] = 255
    frame1[i * 4 + 3] = 255
    frame2[i * 4 + 2] = 255
    frame2[i * 4 + 3] = i % 2 === 0 ? 255 : 0
  }

  const encoded = encodeAnimatedGif([
    { width: w, height: h, rgba: frame1, delayCs: 10 },
    { width: w, height: h, rgba: frame2, delayCs: 12 },
  ])

  assert.ok(encoded.byteLength > 32)
  assert.equal(new TextDecoder().decode(encoded.slice(0, 6)), 'GIF89a')
  assert.equal(encoded[encoded.byteLength - 1], 0x3b, 'GIF 必须以 Trailer 0x3b 结束')
  assert.ok(new TextDecoder('latin1').decode(encoded).includes('NETSCAPE2.0'), '必须包含无限循环扩展块')

  const detected = await detectRasterImageMime(new Blob([encoded], { type: 'image/gif' }))
  assert.equal(detected, 'image/gif')
})
