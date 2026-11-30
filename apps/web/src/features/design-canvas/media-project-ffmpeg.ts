/**
 * [INPUT]: 读取媒体文件、片段区间、速度与保留音高设置，加载浏览器内的 FFmpeg。
 * [OUTPUT]: 提供保持音高的变速、加速和倒放文件；失败按操作返回原因与素材名。
 * [POS]: 串行使用同一转码实例，逐项清理临时文件。预览与导出共用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { FFmpeg } from '@ffmpeg/ffmpeg'
import { MediaExportError } from '@/shared/media-export-error'
import classWorkerURL from '@ffmpeg/ffmpeg/worker?worker&url'
import { toBlobURL } from '@ffmpeg/util'
import type { MediaProjectMediaClip } from '@monkeyai/protocol'
import type { LocalMediaProgress } from './media-project-local-media'
import { mediaProjectSpeedData } from './media-project-speed'
import { MEDIA_PROJECT_VENDOR } from './media-project-vendor'

// MiniMax 3.0.21 的 g2 常规 FFmpeg 核心：下载引擎后完全在本机 WASM 内执行，不上传素材。
let loading: Promise<FFmpeg> | undefined
let queue: Promise<unknown> = Promise.resolve()
async function load(progress?: (value: LocalMediaProgress) => void): Promise<FFmpeg> {
  if (!loading) loading = (async () => {
    progress?.({ stage: 'downloading', progress: 0 })
    const ffmpeg = new FFmpeg()
    const threaded = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated
    const root = `${MEDIA_PROJECT_VENDOR}/ffmpeg/core-${threaded ? 'mt' : 'st'}`
    const urls: string[] = []
    try {
      const [coreURL, wasmURL, workerURL] = await Promise.all([
        toBlobURL(`${root}/ffmpeg-core.js`, 'text/javascript'),
        toBlobURL(`${root}/ffmpeg-core.wasm`, 'application/wasm'),
        threaded ? toBlobURL(`${root}/ffmpeg-core.worker.js`, 'text/javascript') : undefined,
      ])
      urls.push(coreURL, wasmURL, ...(workerURL ? [workerURL] : []))
      progress?.({ stage: 'downloading', progress: .9 })
      await ffmpeg.load({ classWorkerURL, coreURL, wasmURL, ...(workerURL ? { workerURL } : {}) })
      progress?.({ stage: 'downloading', progress: 1 })
      return ffmpeg
    } catch (error) { ffmpeg.terminate(); throw error }
    // 多线程核心后续创建 pthread 时仍会读取这些 URL，成功加载后不能提前回收。
    finally { if (!ffmpeg.loaded) urls.forEach(url => URL.revokeObjectURL(url)) }
  })().catch(error => { loading = undefined; throw error })
  return loading
}
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const result = queue.then(job)
  queue = result.catch(() => {})
  return result
}
async function clean(ffmpeg: FFmpeg, names: string[]) { for (const name of names) { try { await ffmpeg.deleteFile(name) } catch { /* FFmpeg 失败时输出文件可能尚未生成。 */ } } }
// 裁剪限制必须作为输入选项，否则 reverse 会读到素材出点之外，setpts 也会把窗口按倍速放大。
const trimArgs = (clip: MediaProjectMediaClip, trimmed = false) => [...(!trimmed && clip.sourceStartMs ? ['-ss', String(clip.sourceStartMs / 1000)] : []), '-t', String(mediaProjectSpeedData(clip).originalDuration), '-i', 'input.mp4']

const atempo = (speed: number, layers = 7) => { const values: number[] = []; let remaining = speed; for (let i = 0; i < layers; i++) { const value = Math.max(.5, Math.min(2, remaining)); values.push(value); remaining /= value } return values }
export function timeStretch(blob: Blob, clip: MediaProjectMediaClip, trimmed: boolean): Promise<Blob> {
  return exclusive(async () => {
    const ffmpeg = await load(), logs: string[] = []
    const log = ({ message }: { message: string }) => { logs.push(message.slice(0, 500)); if (logs.length > 8) logs.shift() }
    ffmpeg.on('log', log)
    try {
      await ffmpeg.writeFile('input.mp4', new Uint8Array(await blob.arrayBuffer()))
      const { MediaProjectSpeedEngine } = await import('./media-project-speed')
      const engine = new MediaProjectSpeedEngine(clip)
      const speeds = engine.data.keyframes.length ? engine.data.keyframes.map(frame => frame.speed) : [engine.baseSpeed]
      const layers = Math.max(1, Math.ceil(Math.log2(Math.max(...speeds))), Math.ceil(Math.log2(1 / Math.min(...speeds))))
      const initial = atempo(engine.getSpeedAtSourceTime(0), layers)
      const filters = initial.map((value, index) => `atempo@s${index}=${value}`)
      if (engine.data.keyframes.length) {
        const commands: string[] = []
        let previous = initial
        for (let i = 1; i < 1000; i++) {
          const time = i / 1000 * engine.data.originalDuration
          const values = atempo(engine.getSpeedAtSourceTime(time), layers)
          values.forEach((value, index) => { if (Math.abs(value - previous[index]!) > .00000001) commands.push(`${time.toFixed(6)} atempo@s${index} tempo ${value.toFixed(8)}`) })
          previous = values
        }
        if (commands.length) {
          await ffmpeg.writeFile('speed-commands.txt', new TextEncoder().encode(commands.join(';\n') + ';'))
          filters.unshift('asendcmd=f=speed-commands.txt')
        }
      }
      const duration = engine.getEffectiveDuration()
      filters.push(`apad=whole_dur=${duration}`, `atrim=duration=${duration}`)
      if (await ffmpeg.exec([...trimArgs(clip, trimmed), '-vn', '-af', ['asetpts=PTS-STARTPTS', ...filters].join(','), '-ar', '48000', '-ac', '2', '-y', 'output.wav']) !== 0) throw new MediaExportError('pitch', { name: clip.title || clip.source, detail: logs.length ? '\n' + logs.join(' | ') : '' })
      const output = await ffmpeg.readFile('output.wav')
      if (typeof output === 'string' || !output.length) throw new MediaExportError('processingEmpty', { name: clip.title || clip.source })
      return new Blob([new Uint8Array(output)], { type: 'audio/wav' })
    } finally { ffmpeg.off('log', log); await clean(ffmpeg, ['input.mp4', 'output.wav', 'speed-commands.txt']) }
  })
}

export function fastForward(blob: Blob, clip: MediaProjectMediaClip, trimmed: boolean, progress?: (value: LocalMediaProgress) => void): Promise<Blob> {
  return exclusive(async () => {
    const ffmpeg = await load(progress), audio = clip.kind === 'audio', name = audio ? 'output.wav' : 'output.mp4', speed = clip.speed ?? 1
    const audioFilter = clip.speedRamp?.pitchCorrection === false ? `aresample=48000,asetrate=${48000 * speed},aresample=48000` : atempo(speed).map(value => `atempo=${value}`).join(',')
    const onProgress = ({ progress: value }: { progress: number }) => progress?.({ stage: 'retiming', progress: Math.max(0, Math.min(1, value)) })
    ffmpeg.on('progress', onProgress)
    try {
      await ffmpeg.writeFile('input.mp4', new Uint8Array(await blob.arrayBuffer()))
      // 先提高滤镜时间基，避免 100× 时所有 PTS 被整数舍入到同一帧；60fps 覆盖工程导出的最高帧率。
      const video = audio ? ['-vn'] : ['-vf', `settb=AVTB,setpts=(PTS-STARTPTS)/${speed},fps=60:round=up:eof_action=pass`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-c:a', 'aac']
      if (await ffmpeg.exec([...trimArgs(clip, trimmed), ...video, '-af', audioFilter, '-y', name]) !== 0) throw new MediaExportError('fast', { name: clip.title || clip.source })
      const output = await ffmpeg.readFile(name)
      if (typeof output === 'string' || !output.length) throw new MediaExportError('processingEmpty', { name: clip.title || clip.source })
      return new Blob([new Uint8Array(output)], { type: audio ? 'audio/wav' : 'video/mp4' })
    } finally { ffmpeg.off('progress', onProgress); await clean(ffmpeg, ['input.mp4', name]) }
  })
}

export function reverse(blob: Blob, clip: MediaProjectMediaClip, trimmed: boolean, progress?: (value: LocalMediaProgress) => void): Promise<Blob> {
  return exclusive(async () => {
    const ffmpeg = await load(progress), audio = clip.kind === 'audio', outputName = audio ? 'output.wav' : 'output.mp4'
    const onProgress = ({ progress: value }: { progress: number }) => progress?.({ stage: 'reversing', progress: Math.max(0, Math.min(1, value)) })
    ffmpeg.on('progress', onProgress)
    try {
      await ffmpeg.writeFile('input.mp4', new Uint8Array(await blob.arrayBuffer()))
      const filters = audio ? ['-vn', '-af', 'areverse'] : ['-vf', 'reverse', '-af', 'areverse', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-c:a', 'aac']
      if (await ffmpeg.exec([...trimArgs(clip, trimmed), ...filters, '-y', outputName]) !== 0) throw new MediaExportError('reverse', { name: clip.title || clip.source })
      const output = await ffmpeg.readFile(outputName)
      if (typeof output === 'string' || !output.length) throw new MediaExportError('processingEmpty', { name: clip.title || clip.source })
      return new Blob([new Uint8Array(output)], { type: audio ? 'audio/wav' : 'video/mp4' })
    } finally { ffmpeg.off('progress', onProgress); await clean(ffmpeg, ['input.mp4', outputName]) }
  })
}
