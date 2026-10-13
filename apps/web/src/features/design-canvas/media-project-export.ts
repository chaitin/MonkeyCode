import type { CanvasTextStyle, MediaProjectCanvasNode, MediaProjectMediaClip, MediaProjectTrack } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'

export type MediaProjectVideoFormat = 'webm' | 'mp4'
export interface MediaProjectExportProgress { phase: 'loading' | 'mixing' | 'rendering' | 'encoding'; progress: number }
interface ExportOptions { signal?: AbortSignal; onProgress?(value: MediaProjectExportProgress): void }

const abortError = () => new DOMException('导出已取消', 'AbortError')
const checkAbort = (signal?: AbortSignal) => { if (signal?.aborted) throw abortError() }
const emit = (options: ExportOptions, phase: MediaProjectExportProgress['phase'], progress: number) => options.onProgress?.({ phase, progress: Math.max(0, Math.min(1, progress)) })
const durationOf = (tracks: MediaProjectTrack[]) => tracks.flatMap(track => track.clips).reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)

async function workspaceUrls(sessionId: string, designPath: string, paths: string[], signal?: AbortSignal) {
  const agent = await connect()
  const unique = [...new Set(paths)]
  const entries = await Promise.all(unique.map(async path => {
    checkAbort(signal)
    const result = await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path: `${designPath}/${path}` })
    return [path, result.url] as const
  }))
  return new Map(entries)
}

export function encodeWav(buffer: Pick<AudioBuffer, 'numberOfChannels' | 'length' | 'sampleRate' | 'getChannelData'>): Blob {
  const channels = Math.min(2, Math.max(1, buffer.numberOfChannels))
  const bytesPerSample = 2
  const dataBytes = buffer.length * channels * bytesPerSample
  const output = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(output)
  const text = (offset: number, value: string) => { for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index)) }
  text(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true); view.setUint32(24, buffer.sampleRate, true)
  view.setUint32(28, buffer.sampleRate * channels * bytesPerSample, true); view.setUint16(32, channels * bytesPerSample, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, dataBytes, true)
  const samples = Array.from({ length: channels }, (_, index) => buffer.getChannelData(Math.min(index, buffer.numberOfChannels - 1)))
  let offset = 44
  for (let frame = 0; frame < buffer.length; frame++) for (let channel = 0; channel < channels; channel++) {
    const sample = Math.max(-1, Math.min(1, samples[channel]![frame] ?? 0))
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
    offset += bytesPerSample
  }
  return new Blob([output], { type: 'audio/wav' })
}

export async function exportMediaProjectWav(sessionId: string, designPath: string, node: MediaProjectCanvasNode, options: ExportOptions = {}): Promise<Blob> {
  const durationMs = durationOf(node.tracks)
  if (!durationMs) throw new Error('媒体工程没有可导出的片段')
  if (durationMs > 10 * 60_000) throw new Error('当前 WAV 导出最长支持 10 分钟')
  const clips = node.tracks.filter(track => track.kind === 'audio' && !track.muted && !track.hidden).flatMap(track => track.clips.filter((clip): clip is MediaProjectMediaClip => clip.kind === 'audio').map(clip => ({ track, clip })))
  if (!clips.length) throw new Error('音频工程没有可导出的音频轨道')
  emit(options, 'loading', 0)
  const urls = await workspaceUrls(sessionId, designPath, clips.map(item => item.clip.source), options.signal)
  const sampleRate = 44_100
  const context = new OfflineAudioContext(2, Math.ceil(durationMs / 1000 * sampleRate), sampleRate)
  for (let index = 0; index < clips.length; index++) {
    checkAbort(options.signal)
    const { clip } = clips[index]!
    const response = await fetch(urls.get(clip.source)!, { signal: options.signal })
    if (!response.ok) throw new Error(`读取 ${clip.title || '音频片段'} 失败：HTTP ${response.status}`)
    const decoded = await context.decodeAudioData(await response.arrayBuffer())
    const source = context.createBufferSource(), gain = context.createGain()
    source.buffer = decoded
    gain.gain.value = Math.max(0, Math.min(2, clip.volume ?? 1))
    source.connect(gain).connect(context.destination)
    const offset = (clip.sourceStartMs ?? 0) / 1000
    const duration = Math.min(clip.durationMs / 1000, Math.max(0, decoded.duration - offset))
    if (duration > 0) source.start(clip.startMs / 1000, offset, duration)
    emit(options, 'loading', (index + 1) / clips.length)
  }
  checkAbort(options.signal)
  emit(options, 'mixing', 0)
  const rendered = await context.startRendering()
  checkAbort(options.signal)
  emit(options, 'encoding', .5)
  const result = encodeWav(rendered)
  emit(options, 'encoding', 1)
  return result
}

function waitForMedia(element: HTMLMediaElement | HTMLImageElement, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const ready = element instanceof HTMLImageElement ? element.complete && element.naturalWidth > 0 : element.readyState >= 1
    if (ready) { resolve(); return }
    const success = element instanceof HTMLImageElement ? 'load' : 'loadedmetadata'
    const cleanup = () => { clearTimeout(timer); element.removeEventListener(success, done); element.removeEventListener('error', failed); signal?.removeEventListener('abort', cancelled) }
    const done = () => { cleanup(); resolve() }, failed = () => { cleanup(); reject(new Error('媒体素材加载失败')) }, cancelled = () => { cleanup(); reject(abortError()) }
    const timer = window.setTimeout(() => { cleanup(); reject(new Error('媒体素材加载超时')) }, 30_000)
    element.addEventListener(success, done, { once: true }); element.addEventListener('error', failed, { once: true }); signal?.addEventListener('abort', cancelled, { once: true })
  })
}

export function supportedVideoExportMime(format: MediaProjectVideoFormat): string | undefined {
  const candidates = format === 'mp4' ? ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4'] : ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
  return candidates.find(candidate => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(candidate))
}

export function drawSubtitle(ctx: CanvasRenderingContext2D, text: string, style: CanvasTextStyle, width: number, height: number) {
  const fontSize = Math.max(12, Math.min(height / 4, style.fontSize))
  ctx.save()
  ctx.font = `${style.fontWeight} ${fontSize}px ${style.fontFamily}`
  ctx.textAlign = style.textAlign
  ctx.textBaseline = 'middle'
  ctx.fillStyle = style.color
  ctx.globalAlpha = style.opacity ?? 1
  const lines = text.split(/\r?\n/).slice(0, 6)
  const lineHeight = fontSize * style.lineHeight
  const x = style.textAlign === 'left' ? width * .08 : style.textAlign === 'right' ? width * .92 : width / 2
  const totalHeight = lines.length * lineHeight
  if (style.backgroundColor) {
    const widest = Math.max(...lines.map(line => ctx.measureText(line).width), 0)
    ctx.fillStyle = style.backgroundColor
    ctx.fillRect(x - (style.textAlign === 'center' ? widest / 2 : style.textAlign === 'right' ? widest : 0) - 10, height * .87 - totalHeight / 2 - 5, widest + 20, totalHeight + 10)
    ctx.fillStyle = style.color
  }
  lines.forEach((line, index) => ctx.fillText(line, x, height * .87 - totalHeight / 2 + lineHeight * (index + .5)))
  ctx.restore()
}

interface LoadedClip { track: MediaProjectTrack; clip: MediaProjectMediaClip; element: HTMLMediaElement | HTMLImageElement }

export async function exportMediaProjectVideo(sessionId: string, designPath: string, node: MediaProjectCanvasNode, format: MediaProjectVideoFormat, options: ExportOptions = {}): Promise<Blob> {
  if (node.projectKind !== 'video') throw new Error('只有视频工程可以导出视频')
  const durationMs = durationOf(node.tracks)
  if (!durationMs) throw new Error('视频工程没有可导出的片段')
  if (durationMs > 10 * 60_000) throw new Error('当前视频导出最长支持 10 分钟')
  const mimeType = supportedVideoExportMime(format)
  if (!mimeType) throw new Error(`当前环境不支持 ${format.toUpperCase()} 编码，请改用${format === 'mp4' ? ' WebM' : ' MP4'}`)
  const media = node.tracks.filter(track => !track.hidden).flatMap(track => track.clips.filter((clip): clip is MediaProjectMediaClip => clip.kind !== 'text').map(clip => ({ track, clip })))
  const urls = await workspaceUrls(sessionId, designPath, media.map(item => item.clip.source), options.signal)
  const loaded: LoadedClip[] = []
  emit(options, 'loading', 0)
  for (let index = 0; index < media.length; index++) {
    checkAbort(options.signal)
    const item = media[index]!, url = urls.get(item.clip.source)!
    let element: HTMLMediaElement | HTMLImageElement
    if (item.clip.kind === 'image') { const image = new Image(); image.crossOrigin = 'anonymous'; image.src = url; element = image }
    else { const av = document.createElement(item.clip.kind === 'video' ? 'video' : 'audio'); av.crossOrigin = 'anonymous'; av.preload = 'auto'; av.src = url; element = av }
    await waitForMedia(element, options.signal)
    loaded.push({ ...item, element })
    emit(options, 'loading', (index + 1) / Math.max(1, media.length))
  }
  const scale = Math.min(1, 1920 / node.width, 1080 / node.height, Math.sqrt(2_000_000 / (node.width * node.height)))
  const canvas = document.createElement('canvas'); canvas.width = Math.max(2, Math.round(node.width * scale)); canvas.height = Math.max(2, Math.round(node.height * scale))
  const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('无法创建视频合成画布')
  const canvasStream = canvas.captureStream(30)
  const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  const audioContext = AudioContextClass ? new AudioContextClass() : undefined
  const destination = audioContext?.createMediaStreamDestination()
  if (!audioContext) for (const item of loaded) if (item.element instanceof HTMLMediaElement) item.element.muted = true
  if (audioContext && destination) for (const item of loaded) if (item.element instanceof HTMLMediaElement) {
    const source = audioContext.createMediaElementSource(item.element), gain = audioContext.createGain()
    gain.gain.value = item.track.muted ? 0 : Math.max(0, Math.min(2, item.clip.volume ?? 1))
    source.connect(gain).connect(destination)
  }
  const stream = new MediaStream([...canvasStream.getVideoTracks(), ...(destination?.stream.getAudioTracks() ?? [])])
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 192_000 })
  const chunks: BlobPart[] = []
  recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
  await audioContext?.resume()
  recorder.start(1_000)
  const startedAt = performance.now()
  try {
    await new Promise<void>((resolve, reject) => {
      let frame = 0
      const cancel = () => { cancelAnimationFrame(frame); reject(abortError()) }
      options.signal?.addEventListener('abort', cancel, { once: true })
      const draw = (now: number) => {
        const currentMs = Math.min(durationMs, now - startedAt)
        ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, canvas.width, canvas.height)
        for (const item of loaded) {
          const active = currentMs >= item.clip.startMs && currentMs < item.clip.startMs + item.clip.durationMs
          if (item.element instanceof HTMLMediaElement) {
            if (active) {
              const expected = ((item.clip.sourceStartMs ?? 0) + currentMs - item.clip.startMs) / 1000
              if (Math.abs(item.element.currentTime - expected) > .25) item.element.currentTime = expected
              if (item.element.paused) void item.element.play().catch(reject)
            } else if (!item.element.paused) item.element.pause()
          }
          if (active && item.track.kind === 'video') {
            const source = item.element as HTMLVideoElement | HTMLImageElement
            const sourceWidth = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth, sourceHeight = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight
            if (sourceWidth && sourceHeight) {
              const fit = Math.min(canvas.width / sourceWidth, canvas.height / sourceHeight), width = sourceWidth * fit, height = sourceHeight * fit
              ctx.drawImage(source, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
            }
          }
        }
        for (const track of node.tracks.filter(candidate => !candidate.hidden && candidate.kind === 'subtitle')) for (const clip of track.clips) if (clip.kind === 'text' && currentMs >= clip.startMs && currentMs < clip.startMs + clip.durationMs) drawSubtitle(ctx, clip.text, clip.style, canvas.width, canvas.height)
        emit(options, 'rendering', currentMs / durationMs)
        if (currentMs >= durationMs) { options.signal?.removeEventListener('abort', cancel); resolve(); return }
        frame = requestAnimationFrame(draw)
      }
      frame = requestAnimationFrame(draw)
    })
    emit(options, 'encoding', .8)
    await new Promise<void>((resolve, reject) => { recorder.onstop = () => resolve(); recorder.onerror = () => reject(new Error('视频编码失败')); recorder.stop() })
    emit(options, 'encoding', 1)
    return new Blob(chunks, { type: mimeType.split(';')[0] })
  } finally {
    for (const item of loaded) if (item.element instanceof HTMLMediaElement) { item.element.pause(); item.element.removeAttribute('src'); item.element.load() }
    stream.getTracks().forEach(track => track.stop()); canvasStream.getTracks().forEach(track => track.stop()); if (recorder.state !== 'inactive') recorder.stop(); await audioContext?.close()
  }
}

export function downloadMediaProject(blob: Blob, title: string, extension: string) {
  const url = URL.createObjectURL(blob), anchor = document.createElement('a')
  anchor.href = url; anchor.download = `${(title.trim() || '媒体工程').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')}.${extension}`
  document.body.append(anchor); anchor.click(); anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
