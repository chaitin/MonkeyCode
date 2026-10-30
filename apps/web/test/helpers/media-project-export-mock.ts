/**
 * [INPUT]: 依赖媒体导出的视频配置、音量调度契约与 DOM canvas。
 * [OUTPUT]: 提供 createMediaProjectExportMock 与 createMediaProjectGainMock，记录帧、资源释放、音量调度与增益连接。
 * [POS]: 媒体工程导出的编解码与增益替身；两个导出测试共用音频参数契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MediaProjectVideoSettings } from '../../src/features/design-canvas/media-project-export.ts'
import type { MediaProjectVolumeAutomation } from '../../src/features/design-canvas/media-project-volume.ts'

/** 分别记录音量排程和输出连接，供测试核对音量、时刻与目标节点。 */
export function createMediaProjectGainMock(onSchedule: (value: number, time: number) => void = () => {}) {
  const connections: unknown[] = []
  return {
    connections,
    gain: {
      setValueAtTime: onSchedule,
      linearRampToValueAtTime: onSchedule,
      cancelScheduledValues() {},
    } satisfies MediaProjectVolumeAutomation,
    connect(destination: unknown) { connections.push(destination) },
  }
}

/** 逐帧导出替身：记录提交的时间戳，并允许模拟异步解码与编码背压。 */
export function createMediaProjectExportMock(options: {
  empty?: boolean
  onFrame?(timestamp: number): void | Promise<void>
  onDecode?(timestamp: number, inputId: number): Promise<void>
} = {}) {
  const events: string[] = []
  const frames: Array<{ timestamp: number; duration: number; width: number; height: number }> = []
  const configs: Array<Pick<MediaProjectVideoSettings, 'codec' | 'bitrate'>> = []
  let nextInput = 0
  class BufferTarget { buffer: ArrayBuffer | null = null }
  class Output {
    state = 'pending'
    target: BufferTarget
    audioTracks = 0
    constructor(options: { target: BufferTarget }) { this.target = options.target }
    addVideoTrack() {}
    addAudioTrack() { this.audioTracks++; events.push('audio-track') }
    async start() { this.state = 'started'; events.push('start') }
    async finalize() { this.state = 'finalized'; events.push('finalize'); this.target.buffer = new ArrayBuffer(options.empty ? 0 : 8) }
    async cancel() { this.state = 'canceled'; events.push('cancel') }
  }
  class Format {
    getSupportedVideoCodecs() { return ['avc', 'vp9', 'vp8'] }
    getSupportedAudioCodecs() { return ['aac', 'opus'] }
  }
  class Input {
    id = ++nextInput
    constructor(_options: unknown) {}
    async getPrimaryVideoTrack() { return { inputId: this.id, getFirstTimestamp: async () => 0, canDecode: async () => true, canBeTransparent: async () => false } }
    async getPrimaryAudioTrack() { return null }
    dispose() { events.push(`input-dispose:${this.id}`) }
  }
  const bunny = {
    ALL_FORMATS: [], BufferTarget, Output, Input,
    BlobSource: class { constructor(_blob: Blob) {} },
    Mp4OutputFormat: Format, WebMOutputFormat: Format,
    getFirstEncodableVideoCodec: async (codecs: string[]) => codecs[0],
    getFirstEncodableAudioCodec: async (codecs: string[]) => codecs[0],
    CanvasSource: class {
      canvas: HTMLCanvasElement
      constructor(canvas: HTMLCanvasElement, config: Pick<MediaProjectVideoSettings, 'codec' | 'bitrate'>) { this.canvas = canvas; configs.push(config) }
      async add(timestamp: number, duration: number) {
        events.push('encode')
        frames.push({ timestamp, duration, width: this.canvas.width, height: this.canvas.height })
        await options.onFrame?.(timestamp)
      }
      close() { events.push('video-close') }
    },
    CanvasSink: class {
      inputId: number
      constructor(track: { inputId: number }) { this.inputId = track.inputId }
      async *canvasesAtTimestamps(timestamps: Iterable<number>) {
        try {
          for (const timestamp of timestamps) {
            await options.onDecode?.(timestamp, this.inputId)
            const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360
            canvas.dataset.sourceTime = String(timestamp); canvas.dataset.inputId = String(this.inputId)
            events.push(`decoded:${this.inputId}:${timestamp}`)
            yield { canvas, timestamp, duration: 1 / 30 }
          }
        } finally { events.push(`decoder-close:${this.inputId}`) }
      }
    },
  }
  return { bunny, events, frames, configs }
}
