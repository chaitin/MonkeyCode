/**
 * [INPUT]: 读取工程蒙版和原素材尺寸。
 * [OUTPUT]: 提供形状清单、初始控制点、边缘扩展和蒙版栅格化。
 * [POS]: 预览和导出按原素材坐标合成蒙版，界面按形状标识取词。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MediaProjectMask } from '@monkeyai/protocol'

export const MEDIA_PROJECT_MASK_SHAPES = ['rectangle', 'ellipse', 'polygon'] as const
export function createMediaProjectMask(shape: MediaProjectMask['shape'], id = crypto.randomUUID()): MediaProjectMask {
  const points = shape === 'rectangle' ? [{ x: .25, y: .25 }, { x: .75, y: .75 }] : shape === 'ellipse' ? [{ x: .5, y: .5 }, { x: .75, y: .75 }] : [{ x: .5, y: .2 }, { x: .8, y: .5 }, { x: .5, y: .8 }, { x: .2, y: .5 }]
  return { id, shape, points, feathering: 0, expansion: 0, opacity: 1, inverted: false }
}

// 一维平方欧氏距离变换；两遍计算圆盘邻域，避免原版逐像素扫描半径平方的开销。
function distanceLine(input: Float64Array, output: Float64Array, size: number, vertices: Int32Array, bounds: Float64Array) {
  let k = 0
  vertices[0] = 0; bounds[0] = -Infinity; bounds[1] = Infinity
  for (let q = 1; q < size; q++) {
    let v = vertices[k]!, intersection = (input[q]! + q * q - input[v]! - v * v) / (2 * (q - v))
    while (intersection <= bounds[k]!) { k--; v = vertices[k]!; intersection = (input[q]! + q * q - input[v]! - v * v) / (2 * (q - v)) }
    k++; vertices[k] = q; bounds[k] = intersection; bounds[k + 1] = Infinity
  }
  k = 0
  for (let q = 0; q < size; q++) { while (bounds[k + 1]! < q) k++; const v = vertices[k]!; output[q] = (q - v) ** 2 + input[v]! }
}

/** 与原版一致：羽化后以 Alpha >128/<128 的圆盘邻域膨胀/收缩；不把画布外当作种子。 */
export function expandMediaProjectMaskAlpha(data: Uint8ClampedArray, width: number, height: number, expansion: number) {
  if (expansion === 0) return
  const size = Math.max(width, height), input = new Float64Array(size), output = new Float64Array(size), vertices = new Int32Array(size), bounds = new Float64Array(size + 1)
  const distances = new Float32Array(width * height), grow = expansion > 0
  let seeds = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) { const alpha = data[(y * width + x) * 4 + 3]!, seed = grow ? alpha > 128 : alpha < 128; input[x] = seed ? 0 : 1e10; if (seed) seeds++ }
    distanceLine(input, output, width, vertices, bounds)
    for (let x = 0; x < width; x++) distances[y * width + x] = output[x]!
  }
  if (!seeds) return
  const radiusSquared = expansion * expansion
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) input[y] = distances[y * width + x]!
    distanceLine(input, output, height, vertices, bounds)
    for (let y = 0; y < height; y++) if (output[y]! <= radiusSquared) data[(y * width + x) * 4 + 3] = grow ? 255 : 0
  }
}

/** 蒙版只在参数/尺寸变化时栅格化；视频帧直接复用 GPU 纹理。 */
export class MediaProjectMaskRasterizer {
  private combined = document.createElement('canvas')
  private shape = document.createElement('canvas')
  private blurred = document.createElement('canvas')

  render(masks: MediaProjectMask[], width: number, height: number, sourceScale: number): HTMLCanvasElement {
    for (const canvas of [this.combined, this.shape, this.blurred]) if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
    const combined = this.combined.getContext('2d'), ctx = this.shape.getContext('2d', { willReadFrequently: true }), blurred = this.blurred.getContext('2d')
    if (!combined || !ctx || !blurred) throw new Error('无法创建蒙版合成画布')
    combined.clearRect(0, 0, width, height); combined.fillStyle = '#ffffff'; combined.fillRect(0, 0, width, height)
    for (const mask of masks) {
      ctx.clearRect(0, 0, width, height); ctx.fillStyle = '#ffffff'
      if (mask.inverted) { ctx.fillRect(0, 0, width, height); ctx.globalCompositeOperation = 'destination-out' }
      ctx.beginPath()
      const first = mask.points[0]!, second = mask.points[1]!
      if (mask.shape === 'rectangle') ctx.rect(Math.min(first.x, second.x) * width, Math.min(first.y, second.y) * height, Math.abs(second.x - first.x) * width, Math.abs(second.y - first.y) * height)
      else if (mask.shape === 'ellipse') ctx.ellipse(first.x * width, first.y * height, Math.abs(second.x - first.x) * width, Math.abs(second.y - first.y) * height, 0, 0, Math.PI * 2)
      else { ctx.moveTo(first.x * width, first.y * height); for (const point of mask.points.slice(1)) ctx.lineTo(point.x * width, point.y * height) }
      ctx.closePath(); ctx.fill(); ctx.globalCompositeOperation = 'source-over'
      if (mask.feathering > 0) {
        blurred.clearRect(0, 0, width, height); blurred.filter = `blur(${mask.feathering * sourceScale}px)`; blurred.drawImage(this.shape, 0, 0); blurred.filter = 'none'
        ctx.clearRect(0, 0, width, height); ctx.drawImage(this.blurred, 0, 0)
      }
      if (mask.expansion !== 0) { const image = ctx.getImageData(0, 0, width, height); expandMediaProjectMaskAlpha(image.data, width, height, mask.expansion * sourceScale); ctx.putImageData(image, 0, 0) }
      combined.globalCompositeOperation = 'destination-in'; combined.globalAlpha = mask.opacity; combined.drawImage(this.shape, 0, 0); combined.globalAlpha = 1; combined.globalCompositeOperation = 'source-over'
    }
    return this.combined
  }
  dispose() { for (const canvas of [this.combined, this.shape, this.blurred]) canvas.width = canvas.height = 1 }
}
