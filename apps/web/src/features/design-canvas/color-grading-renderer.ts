import type { VideoColorGrading, VideoColorLut } from '@monkeyai/protocol'
import { DEFAULT_COLOR_GRADING } from './color-grading'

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
uniform sampler3D lut;
uniform bool useLut;
uniform vec3 domainMin, domainMax;
uniform float lutSize, time;
uniform vec2 pixel;
${Object.keys(DEFAULT_COLOR_GRADING).map(key => `uniform float ${key === 'smooth' ? 'smoothing' : key};`).join('\n')}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 sampleSource(vec2 p) { return texture(source, clamp(p, vec2(0.0), vec2(1.0))).rgb; }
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
  if (sharpen > 0.0) c += (c - soften(1.5)) * sharpen * 2.0;
  if (clarity != 0.0) c += (c - soften(12.0)) * clarity;
  if (smoothing > 0.0) { vec3 s = soften(3.0); c = mix(c, s, smoothing * (1.0 - smoothstep(0.02, 0.2, length(c - s)))); }
  if (blur > 0.0) c = mix(c, soften(1.0 + blur * 16.0), blur);
  if (bloom > 0.0) { vec3 glow = soften(16.0); c += glow * smoothstep(0.5, 1.0, luma(glow)) * bloom * 0.65; }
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
  float edge = smoothstep(0.18, 0.72, length((uv - 0.5) * vec2(1.0, 0.85)));
  c *= 1.0 - vignette * edge * 0.75;
  float noise = fract(sin(dot(floor(uv / pixel) + floor(time * 24.0), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  c += noise * grain * 0.16;
  outputColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`

/** 预览与导出共用同一着色器，避免只给 DOM 加滤镜而丢失下载效果。 */
export class ColorGradingRenderer {
  private gl: WebGL2RenderingContext
  private program: WebGLProgram
  private textures: WebGLTexture[] = []
  private buffer: WebGLBuffer
  private locations = new Map<string, WebGLUniformLocation | null>()
  private currentLut?: VideoColorLut
  private maxWidth: number
  private maxHeight: number
  private sourceCanvas?: HTMLCanvasElement

  constructor(private canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null
    if (!gl) throw new Error('当前设备不支持 GPU 调色，请启用硬件加速')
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
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('无法初始化 GPU 调色着色器')
        gl.attachShader(program, shader)
      }
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('无法初始化 GPU 调色程序')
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
    for (let index = 0; index < 2; index++) {
      const texture = gl.createTexture()!
      this.textures.push(texture)
      const target = index === 0 ? gl.TEXTURE_2D : gl.TEXTURE_3D
      gl.activeTexture(gl.TEXTURE0 + index)
      gl.bindTexture(target, texture)
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      if (index === 1) {
        gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE)
        gl.texImage3D(target, 0, gl.RGB16F, 1, 1, 1, 0, gl.RGB, gl.FLOAT, new Float32Array([0, 0, 0]))
      }
    }
    gl.uniform1i(this.location('source'), 0)
    gl.uniform1i(this.location('lut'), 1)
  }

  private location(name: string) {
    if (!this.locations.has(name)) this.locations.set(name, this.gl.getUniformLocation(this.program, name))
    return this.locations.get(name)!
  }

  render(source: HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas, width: number, height: number, grading: VideoColorGrading, time = 0, maxSize = Infinity) {
    const gl = this.gl
    if (gl.isContextLost()) throw new Error('GPU 调色上下文已丢失，请重新打开调色工具')
    // 预览可以降采样；导出不能静默降分辨率或返回黑帧。
    if (!Number.isFinite(maxSize) && (width > this.maxWidth || height > this.maxHeight)) throw new Error('视频分辨率超过当前设备的 GPU 调色上限，请在支持该分辨率的设备上导出')
    const ratio = Math.min(1, maxSize / Math.max(width, height), this.maxWidth / width, this.maxHeight / height)
    const targetWidth = Math.max(1, Math.round(width * ratio)), targetHeight = Math.max(1, Math.round(height * ratio))
    if (this.canvas.width !== targetWidth || this.canvas.height !== targetHeight) { this.canvas.width = targetWidth; this.canvas.height = targetHeight }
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
      if (!context) throw new Error('无法初始化调色预览画布')
      context.drawImage(source, 0, 0, targetWidth, targetHeight)
      textureSource = downsampled
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, textureSource)
    if (gl.getError() !== gl.NO_ERROR) throw new Error('视频帧上传失败，当前设备无法处理该分辨率')
    if (grading.lut && this.currentLut !== grading.lut) {
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_3D, this.textures[1]!)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, grading.lut.size, grading.lut.size, grading.lut.size, 0, gl.RGB, gl.FLOAT, new Float32Array(grading.lut.data))
      this.currentLut = grading.lut
    }
    gl.uniform1i(this.location('useLut'), grading.lut ? 1 : 0)
    gl.uniform1f(this.location('lutSize'), grading.lut?.size ?? 1)
    gl.uniform3fv(this.location('domainMin'), grading.lut?.domainMin ?? [0, 0, 0])
    gl.uniform3fv(this.location('domainMax'), grading.lut?.domainMax ?? [1, 1, 1])
    gl.uniform2f(this.location('pixel'), 1 / targetWidth, 1 / targetHeight)
    gl.uniform1f(this.location('time'), time)
    for (const key of Object.keys(DEFAULT_COLOR_GRADING) as Array<keyof typeof DEFAULT_COLOR_GRADING>) {
      if (key !== 'lut') gl.uniform1f(this.location(key === 'smooth' ? 'smoothing' : key), grading[key] / 100)
    }
    gl.drawArrays(gl.TRIANGLES, 0, 6)
    if (gl.getError() !== gl.NO_ERROR) throw new Error('GPU 调色渲染失败，未生成不完整画面')
    return this.canvas
  }

  dispose() {
    if (this.sourceCanvas) this.sourceCanvas.width = this.sourceCanvas.height = 1
    this.textures.forEach(texture => this.gl.deleteTexture(texture))
    this.gl.deleteBuffer(this.buffer)
    this.gl.deleteProgram(this.program)
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
