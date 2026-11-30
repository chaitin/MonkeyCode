/**
 * [INPUT]: 依赖调色参数、蒙版栅格与 WebGL 2。
 * [OUTPUT]: 提供预览与导出共用的 GPU 帧渲染器，失败时报告设备、帧或纹理原因。
 * [POS]: 将调色数据映射到着色器；调用方决定如何显示错误。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MediaProjectMask, VideoColorGrading, VideoColorLut } from '@monkeyai/protocol'
import { MediaProjectMaskRasterizer } from './media-project-masks'
import { ColorGradingError, DEFAULT_COLOR_GRADING } from './color-grading'

const EFFECT_UNIFORM_DEFAULTS = {
  fxInvert: 0, fxMotionBlur: 0, fxRadialBlur: 0, fxChromatic: 0, fxShadow: 0,
  fxBlurRadius: -1, fxSharpenRadius: -1, fxSharpenGain: 1, fxGrainSize: -1,
  fxVignetteMidpoint: .18, fxVignetteFeather: .54, fxGlowRadius: -1, fxGlowGain: 1,
  fxMotionAngle: 0, fxMotionDistance: -1, fxRadialCenterX: .5, fxRadialCenterY: .5,
  fxChromaticAmount: -1, fxChromaticAngle: 0, fxShadowX: 0, fxShadowY: 0,
  fxShadowBlur: 0, fxShadowOpacity: 1, fxShadowCustom: 0,
  fxKeyEnabled: 0, fxKeyR: 0, fxKeyG: 1, fxKeyB: 0, fxKeyTolerance: .3, fxKeySoftness: .1, fxKeySpill: .5,
}

const VERTEX_SHADER = `#version 300 es
in vec2 position;
out vec2 uv;
void main() { uv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5); gl_Position = vec4(position, 0.0, 1.0); }
`
const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 uv;
out vec4 outputColor;
uniform sampler2D source;
uniform sampler2D maskTexture;
uniform bool useMask;
uniform sampler3D lut;
uniform bool useLut;
uniform vec3 domainMin, domainMax;
uniform float lutSize, time;
uniform vec2 pixel, sourcePixel;
uniform bool preserveAlpha;
${Object.keys(EFFECT_UNIFORM_DEFAULTS).map(key => `uniform float ${key};`).join('\n')}
${Object.keys(DEFAULT_COLOR_GRADING).map(key => `uniform float ${key === 'smooth' ? 'smoothing' : key};`).join('\n')}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// 原版 kD：RGB 欧氏距离、1.732 倍容差、线性柔边，不能换成 smoothstep。
float keyMatte(vec3 c) {
  if (fxKeyEnabled < 0.5) return 1.0;
  float d = distance(c, vec3(fxKeyR, fxKeyG, fxKeyB));
  float threshold = fxKeyTolerance * 1.732, edge = fxKeySoftness * 0.5;
  if (d <= threshold - edge) return 0.0;
  if (d >= threshold + edge) return 1.0;
  return (d - threshold + edge) / (2.0 * edge);
}
vec3 sampleSource(vec2 p) {
  vec3 c = texture(source, clamp(p, vec2(0.0), vec2(1.0))).rgb;
  if (fxKeyEnabled > 0.5 && fxKeySpill > 0.0) {
    float matte = keyMatte(c);
    if (matte > 0.0 && matte < 1.0) {
      float amount = fxKeySpill * (1.0 - matte);
      if (fxKeyG >= fxKeyR && fxKeyG >= fxKeyB) c.g -= max(0.0, c.g - (c.r + c.b) * 0.5) * amount;
      else if (fxKeyB >= fxKeyR) c.b -= max(0.0, c.b - (c.r + c.g) * 0.5) * amount;
      else c.r -= max(0.0, c.r - (c.g + c.b) * 0.5) * amount;
      c = floor(clamp(c, 0.0, 1.0) * 255.0 + 0.5) / 255.0;
    }
  }
  return c;
}
float sampleAlpha(vec2 p) {
  if (any(lessThan(p, vec2(0.0))) || any(greaterThan(p, vec2(1.0)))) return 0.0;
  vec4 c = texture(source, p);
  // 保留原素材透明度，不能像原版 CPU 实现那样将透明 PNG 重新变为不透明。
  return c.a * keyMatte(c.rgb) * (useMask ? texture(maskTexture, p).a : 1.0);
}
float effectRadius(float radius) { return radius * sourcePixel.x / pixel.x; }
float shadowAlphaAt(vec2 p) {
  vec2 d = sourcePixel * fxShadowBlur;
  return sampleAlpha(p) * 0.25
    + (sampleAlpha(p + vec2(d.x, 0.0)) + sampleAlpha(p - vec2(d.x, 0.0))
    + sampleAlpha(p + vec2(0.0, d.y)) + sampleAlpha(p - vec2(0.0, d.y))) * 0.125
    + (sampleAlpha(p + d) + sampleAlpha(p - d)
    + sampleAlpha(p + vec2(d.x, -d.y)) + sampleAlpha(p + vec2(-d.x, d.y))) * 0.0625;
}
vec3 soften(float radius) {
  vec2 d = pixel * radius;
  return sampleSource(uv) * 0.25
    + (sampleSource(uv + vec2(d.x, 0.0)) + sampleSource(uv - vec2(d.x, 0.0))
    + sampleSource(uv + vec2(0.0, d.y)) + sampleSource(uv - vec2(0.0, d.y))) * 0.125
    + (sampleSource(uv + d) + sampleSource(uv - d)
    + sampleSource(uv + vec2(d.x, -d.y)) + sampleSource(uv + vec2(-d.x, d.y))) * 0.0625;
}
void main() {
  vec3 c = sampleSource(uv);
  if (sharpen > 0.0) c += (c - soften(fxSharpenRadius < 0.0 ? 1.5 : effectRadius(fxSharpenRadius))) * sharpen * fxSharpenGain * 2.0;
  if (clarity != 0.0) c += (c - soften(12.0)) * clarity;
  if (smoothing > 0.0) { vec3 s = soften(3.0); c = mix(c, s, smoothing * (1.0 - smoothstep(0.02, 0.2, length(c - s)))); }
  if (blur > 0.0 && fxBlurRadius != 0.0) c = mix(c, soften(fxBlurRadius < 0.0 ? 1.0 + blur * 16.0 : effectRadius(fxBlurRadius)), blur);
  if (bloom > 0.0) { vec3 glow = soften(fxGlowRadius < 0.0 ? 16.0 : effectRadius(fxGlowRadius)); c += glow * smoothstep(0.5, 1.0, luma(glow)) * bloom * fxGlowGain * 0.65; }
  if (fxMotionBlur > 0.0 && fxMotionDistance != 0.0) {
    vec2 direction = vec2(cos(fxMotionAngle), sin(fxMotionAngle));
    vec2 distance = fxMotionDistance < 0.0 ? vec2(0.06) : sourcePixel * fxMotionDistance;
    vec3 sum = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float offset = (float(i) / 7.0 - 0.5) * fxMotionBlur;
      sum += sampleSource(uv + direction * distance * offset);
    }
    c = mix(c, sum / 8.0, clamp(fxMotionBlur, 0.0, 1.0));
  }
  if (fxRadialBlur > 0.0) {
    // 由中心向外采样，形成缩放拖影。
    vec2 center = vec2(fxRadialCenterX, fxRadialCenterY);
    vec2 direction = uv - center;
    vec3 sum = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float scale = 1.0 + (float(i) / 7.0) * fxRadialBlur * 0.08;
      sum += sampleSource(center + direction * scale);
    }
    c = mix(c, sum / 8.0, clamp(fxRadialBlur, 0.0, 1.0));
  }
  if (fxChromatic > 0.0 && fxChromaticAmount != 0.0) {
    // 红蓝通道反向偏移，做出镜头色散。
    vec2 shift = fxChromaticAmount < 0.0 ? (uv - vec2(0.5)) * fxChromatic * 0.02
      : vec2(cos(fxChromaticAngle), sin(fxChromaticAngle)) * sourcePixel * fxChromaticAmount * fxChromatic;
    c = vec3(sampleSource(uv + shift).r, c.g, sampleSource(uv - shift).b);
  }
  // 先完成空间采样再统一调色，避免拖影/色差把已经调整的颜色覆盖回原图。
  if (useLut) {
    vec3 p = clamp((c - domainMin) / (domainMax - domainMin), 0.0, 1.0);
    p = (p * (lutSize - 1.0) + 0.5) / lutSize;
    c = mix(c, texture(lut, p).rgb, lutIntensity);
  }
  c *= exp2(exposure * 3.0);
  c += brightness * 0.3;
  float y = clamp(luma(c), 0.0, 1.0);
  c += shadows * pow(1.0 - y, 2.0) * 0.35 + highlights * y * y * 0.35;
  c += blacks * pow(1.0 - y, 4.0) * 0.25 + whites * pow(y, 4.0) * 0.25;
  c = (c - 0.5) * exp2(contrast * 1.5) + 0.5;
  c *= vec3(1.0 + temperature * 0.25, 1.0 - abs(temperature) * 0.04, 1.0 - temperature * 0.25);
  c += tint * vec3(0.08, -0.08, 0.08);
  float angle = hue * 3.14159265;
  // Rotate chrominance around the neutral gray axis without moving neutral colors.
  vec3 axis = vec3(0.577350269);
  c = c * cos(angle) + cross(axis, c) * sin(angle) + axis * dot(axis, c) * (1.0 - cos(angle));
  y = luma(c);
  float chroma = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  c = mix(vec3(y), c, max(0.0, 1.0 + saturation) * max(0.0, 1.0 + vibrance * (1.0 - clamp(chroma, 0.0, 1.0))));
  c = (c - dehaze * 0.12) / (1.0 - dehaze * 0.25);
  c = mix(c, c * vec3(1.04, 1.015, 0.96) + vec3(0.02, 0.01, 0.025), atmosphere * 0.6);
  float edge = smoothstep(fxVignetteMidpoint, fxVignetteMidpoint + max(0.0001, fxVignetteFeather), length((uv - 0.5) * vec2(1.0, 0.85)));
  c *= 1.0 - vignette * edge * 0.75;
  vec2 grainPixel = fxGrainSize < 0.0 ? pixel : sourcePixel * fxGrainSize;
  float noise = fract(sin(dot(floor(uv / grainPixel) + floor(time * 24.0), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  c += noise * grain * 0.16;
  if (fxInvert > 0.0) c = mix(c, 1.0 - c, clamp(fxInvert, 0.0, 1.0));
  float alpha = preserveAlpha ? sampleAlpha(uv) : 1.0;
  float shadow = 0.0;
  if (fxShadow > 0.0) {
    vec2 offset = fxShadowCustom > 0.0 ? sourcePixel * vec2(fxShadowX, fxShadowY) : vec2(0.012, 0.014) * fxShadow;
    shadow = shadowAlphaAt(uv - offset) * fxShadow * fxShadowOpacity * (1.0 - alpha);
  }
  float outputAlpha = alpha + shadow;
  outputColor = vec4(clamp(c, 0.0, 1.0) * alpha / max(outputAlpha, 0.0001), outputAlpha);
}
`

/** 媒体工程效果专属的着色器通道，与调色参数分开传，避免污染既有调色功能。 */
export type MediaProjectEffectUniforms = Partial<typeof EFFECT_UNIFORM_DEFAULTS>

/** 预览与导出共用同一着色器，避免只给 DOM 加滤镜而丢失下载效果。 */
export interface ColorGradingOptions {
  /** 导出要把画布像素交给编码器，必须保留绘制缓冲；直接显示在屏幕上的预览不需要，去掉可省掉每帧一次拷贝。 */
  preserveDrawingBuffer?: boolean
  /** 图片片段需要保留透明区域，投影才会叠加到下面的轨道而不是黑色底板。 */
  preserveAlpha?: boolean
  /** 每帧校验 GL 错误会让 CPU 等待 GPU；播放预览只在换帧尺寸时校验，导出与调色工具仍逐帧校验，失败依然明确抛出。 */
  verify?: 'always' | 'on-change'
}

export class ColorGradingRenderer {
  private gl: WebGL2RenderingContext
  private program: WebGLProgram
  private textures: WebGLTexture[] = []
  private buffer: WebGLBuffer
  private locations = new Map<string, WebGLUniformLocation | null>()
  private currentLut?: VideoColorLut
  private maxWidth: number
  private maxHeight: number
  private verify: ColorGradingOptions['verify']
  private sourceCanvas?: HTMLCanvasElement
  private preserveAlpha: boolean
  private maskRasterizer?: MediaProjectMaskRasterizer
  private maskTextures = new Map<string, WebGLTexture>()

  constructor(private canvas: HTMLCanvasElement | OffscreenCanvas, options: ColorGradingOptions = {}) {
    this.verify = options.verify ?? 'always'
    this.preserveAlpha = options.preserveAlpha ?? false
    const gl = canvas.getContext('webgl2', { alpha: this.preserveAlpha, premultipliedAlpha: false, antialias: false, preserveDrawingBuffer: options.preserveDrawingBuffer ?? true }) as WebGL2RenderingContext | null
    if (!gl) throw new ColorGradingError('gpuUnavailable')
    this.gl = gl
    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    const maxBuffer = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array
    this.maxWidth = Math.min(maxTexture, maxBuffer, viewport[0]!)
    this.maxHeight = Math.min(maxTexture, maxBuffer, viewport[1]!)
    const shaders: WebGLShader[] = []
    const program = gl.createProgram()!
    try {
      for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX_SHADER], [gl.FRAGMENT_SHADER, FRAGMENT_SHADER]] as const) {
        const shader = gl.createShader(type)!
        shaders.push(shader)
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new ColorGradingError('gpuInit')
        gl.attachShader(program, shader)
      }
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new ColorGradingError('gpuInit')
    } catch (error) {
      gl.deleteProgram(program)
      throw error
    } finally { shaders.forEach(shader => gl.deleteShader(shader)) }
    this.program = program
    gl.useProgram(program)
    this.buffer = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW)
    const position = gl.getAttribLocation(program, 'position')
    gl.enableVertexAttribArray(position)
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
    for (let index = 0; index < 3; index++) {
      const texture = gl.createTexture()!
      this.textures.push(texture)
      const target = index === 1 ? gl.TEXTURE_3D : gl.TEXTURE_2D
      gl.activeTexture(gl.TEXTURE0 + index)
      gl.bindTexture(target, texture)
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      if (index === 2) gl.texImage2D(target, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]))
      if (index === 1) {
        gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE)
        gl.texImage3D(target, 0, gl.RGB16F, 1, 1, 1, 0, gl.RGB, gl.FLOAT, new Float32Array([0, 0, 0]))
      }
    }
    gl.uniform1i(this.location('source'), 0)
    gl.uniform1i(this.location('lut'), 1)
    gl.uniform1i(this.location('maskTexture'), 2)
  }

  private location(name: string) {
    if (!this.locations.has(name)) this.locations.set(name, this.gl.getUniformLocation(this.program, name))
    return this.locations.get(name)!
  }

  private maskTexture(masks: MediaProjectMask[], width: number, height: number, scale: number): WebGLTexture {
    const key = JSON.stringify([width, height, scale, masks]), gl = this.gl
    const cached = this.maskTextures.get(key)
    if (cached) { this.maskTextures.delete(key); this.maskTextures.set(key, cached); return cached }
    const canvas = (this.maskRasterizer ??= new MediaProjectMaskRasterizer()).render(masks, width, height, scale)
    const texture = gl.createTexture()
    if (!texture) throw new ColorGradingError('maskTexture')
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas)
      if (gl.getError() !== gl.NO_ERROR) throw new ColorGradingError('maskTexture')
    } catch (error) { gl.deleteTexture(texture); throw error }
    // 控制缓存数量，避免拖动参数不断积累 GPU 纹理；复用片段时无需重新栅格化。
    if (this.maskTextures.size >= 4) { const oldest = this.maskTextures.entries().next().value!; gl.deleteTexture(oldest[1]); this.maskTextures.delete(oldest[0]) }
    this.maskTextures.set(key, texture)
    return texture
  }

  render(source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas, width: number, height: number, grading: VideoColorGrading, time = 0, maxSize = Infinity, extras?: MediaProjectEffectUniforms, masks?: MediaProjectMask[]) {
    const gl = this.gl
    if (gl.isContextLost()) throw new ColorGradingError('gpuLost')
    // 预览可以降采样；导出不能静默降分辨率或返回黑帧。
    if (!Number.isFinite(maxSize) && (width > this.maxWidth || height > this.maxHeight)) throw new ColorGradingError('gpuSize')
    const ratio = Math.min(1, maxSize / Math.max(width, height), this.maxWidth / width, this.maxHeight / height)
    const targetWidth = Math.max(1, Math.round(width * ratio)), targetHeight = Math.max(1, Math.round(height * ratio))
    const resized = this.canvas.width !== targetWidth || this.canvas.height !== targetHeight
    if (resized) { this.canvas.width = targetWidth; this.canvas.height = targetHeight }
    const strict = this.verify === 'always' || resized
    gl.viewport(0, 0, targetWidth, targetHeight)
    gl.useProgram(this.program)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.textures[0]!)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    let textureSource = source
    if (targetWidth !== width || targetHeight !== height) {
      const downsampled = this.sourceCanvas ??= document.createElement('canvas')
      if (downsampled.width !== targetWidth || downsampled.height !== targetHeight) { downsampled.width = targetWidth; downsampled.height = targetHeight }
      const context = downsampled.getContext('2d')
      if (!context) throw new ColorGradingError('gpuInit')
      context.clearRect(0, 0, targetWidth, targetHeight)
      context.drawImage(source, 0, 0, targetWidth, targetHeight)
      textureSource = downsampled
    }
    // 带 Alpha 上传：投影效果需要读取源透明度，否则透明 SVG 无法产生投影。
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textureSource)
    if (strict && gl.getError() !== gl.NO_ERROR) throw new ColorGradingError('gpuFrame')
    if (grading.lut && this.currentLut !== grading.lut) {
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_3D, this.textures[1]!)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, grading.lut.size, grading.lut.size, grading.lut.size, 0, gl.RGB, gl.FLOAT, new Float32Array(grading.lut.data))
      this.currentLut = grading.lut
    }
    gl.activeTexture(gl.TEXTURE0 + 2)
    gl.bindTexture(gl.TEXTURE_2D, masks?.length ? this.maskTexture(masks, targetWidth, targetHeight, ratio) : this.textures[2]!)
    gl.uniform1i(this.location('useMask'), masks?.length ? 1 : 0)
    gl.uniform1i(this.location('useLut'), grading.lut ? 1 : 0)
    gl.uniform1f(this.location('lutSize'), grading.lut?.size ?? 1)
    gl.uniform3fv(this.location('domainMin'), grading.lut?.domainMin ?? [0, 0, 0])
    gl.uniform3fv(this.location('domainMax'), grading.lut?.domainMax ?? [1, 1, 1])
    gl.uniform2f(this.location('pixel'), 1 / targetWidth, 1 / targetHeight)
    gl.uniform2f(this.location('sourcePixel'), 1 / width, 1 / height)
    gl.uniform1i(this.location('preserveAlpha'), this.preserveAlpha ? 1 : 0)
    gl.uniform1f(this.location('time'), time)
    for (const key of Object.keys(DEFAULT_COLOR_GRADING) as Array<keyof typeof DEFAULT_COLOR_GRADING>) {
      if (key !== 'lut') gl.uniform1f(this.location(key === 'smooth' ? 'smoothing' : key), grading[key] / 100)
    }
    for (const key of Object.keys(EFFECT_UNIFORM_DEFAULTS) as Array<keyof MediaProjectEffectUniforms>) gl.uniform1f(this.location(key), extras?.[key] ?? EFFECT_UNIFORM_DEFAULTS[key])
    gl.drawArrays(gl.TRIANGLES, 0, 6)
    if (strict && gl.getError() !== gl.NO_ERROR) throw new ColorGradingError('gpuFrame')
    return this.canvas
  }

  dispose() {
    if (this.sourceCanvas) this.sourceCanvas.width = this.sourceCanvas.height = 1
    this.maskRasterizer?.dispose()
    this.maskTextures.forEach(texture => this.gl.deleteTexture(texture)); this.maskTextures.clear()
    this.textures.forEach(texture => this.gl.deleteTexture(texture))
    this.gl.deleteBuffer(this.buffer)
    this.gl.deleteProgram(this.program)
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
