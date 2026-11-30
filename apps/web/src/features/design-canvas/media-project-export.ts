/**
 * [INPUT]: 依赖文件协调器读取鉴权素材，复用媒体预处理、音量调度、画面效果与字幕绘制。
 * [OUTPUT]: 提供 FCPXML 序列化、WAV/视频导出、画面绘制、文件保存及导出配置类型。
 * [POS]: 媒体工程与视频容器的离线导出入口；通过 MediaBunny 和 Web Audio 合成媒体，完成或取消时释放素材代理。
 * 共用失败词条保留片段名、编码和 HTTP 状态，窗口决定展示语言。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MediaProjectClip, MediaProjectTextStyle, MediaProjectCanvasNode, MediaProjectMediaClip, MediaProjectTrack } from '@monkeyai/protocol'
import { MediaExportError } from '@/shared/media-export-error'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { ColorGradingRenderer } from './color-grading-renderer'
import { hasMediaProjectEffects, mediaProjectEffectGrading } from './media-project-effects'
import { DEFAULT_MEDIA_PROJECT_TRANSFORM, mediaProjectVisualLayout } from './media-project-adjustments'
import { mediaProjectClipSourceTime, mediaProjectTransitionRender } from './media-project-transitions'
import type { CanvasSink, Input, InputAudioTrack } from 'mediabunny'
import { mediaProjectPreparedSourceTime, resolveMediaProjectPlaybackSource } from './media-project-local-media'
import { needsMediaProjectAudioRetime, scheduleMediaProjectRetimedAudio } from './media-project-speed-audio'
import { mediaProjectClipAudible, scheduleMediaProjectVolume } from './media-project-volume'
import { waitForMediaProjectTask } from './media-project-abort'
import { mediaProjectSpeedEngine } from './media-project-speed'
import { mediaProjectFontDescriptor, prepareMediaProjectFont } from './media-project-fonts'
import { hasMediaProjectBlend, mediaProjectBlend } from './media-project-blending'
import { drawMediaProjectVideoSubtitles, prepareMediaProjectVideoSubtitles } from './media-project-subtitles'
import { drawVideoWatermark, prepareVideoWatermark } from './video-watermark'
import type { VideoWatermark } from '@monkeyai/protocol'

export type MediaProjectVideoFormat = 'webm' | 'mp4'
export interface MediaProjectExportProgress { phase: 'loading' | 'mixing' | 'rendering' | 'encoding'; progress: number }
export interface MediaProjectVideoSettings { width: number; height: number; frameRate: number; bitrate: number; codec: 'avc' | 'vp9' | 'vp8'; audioBitrate: number }
interface ExportOptions {
  /** 视频容器下载已读取的原片，避免重复获取或额外有损转码。 */
  sourceBlobs?: ReadonlyMap<string, Blob>
  watermark?: { value: VideoWatermark; width: number; height: number }
  signal?: AbortSignal
  onProgress?(value: MediaProjectExportProgress): void
  settings?: MediaProjectVideoSettings
}

const maxMinutes = 10
const maxSide = 4096
const maxFrameRate = 60

const abortError = () => new DOMException('导出已取消', 'AbortError')
const checkAbort = (signal?: AbortSignal) => { if (signal?.aborted) throw abortError() }
const emit = (options: ExportOptions, phase: MediaProjectExportProgress['phase'], progress: number) => options.onProgress?.({ phase, progress: Math.max(0, Math.min(1, progress)) })
const durationOf = (tracks: MediaProjectTrack[]) => tracks.flatMap(track => track.clips).reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
const seconds = (value: number) => `${Math.max(0, value) / 1000}s`
const xml = (value: string) => value.replace(/[<>&\"']/g, character => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '\"': '&quot;', "'": '&apos;' })[character]!)

export interface MediaProjectFcpxmlOptions {
  title: string
  width: number
  height: number
  designPath?: string
}

/** 将工程轨道导出为可被 Final Cut Pro 导入的基础 FCPXML 时间线。 */
export function serializeMediaProjectFcpxml(tracks: MediaProjectTrack[], options: MediaProjectFcpxmlOptions) {
  const media = tracks.flatMap(track => track.clips.filter((clip): clip is MediaProjectMediaClip => clip.kind !== 'text').map(clip => ({ track, clip })))
  const durationMs = durationOf(tracks)
  const frameDuration = '100/3000s'
  const formatId = 'r1'
  const assets = [...new Map(media.map(({ clip }) => [clip.source, clip])).values()]
  const sourceUrl = (source: string) => `file://localhost/${[options.designPath, source].filter(Boolean).join('/').split('/').map(encodeURIComponent).join('/')}`
  const assetXml = assets.map((clip, index) => `<asset id="r${index + 2}" name="${xml(clip.title || clip.source)}" src="${xml(sourceUrl(clip.source))}" start="0s" duration="${seconds(Math.max(...media.filter(item => item.clip.source === clip.source).map(item => item.clip.sourceEndMs ?? (item.clip.sourceStartMs ?? 0) + mediaProjectSpeedEngine(item.clip).data.originalDuration * 1000)))}" format="${formatId}" />`).join('')
  const titles = tracks.filter(track => track.kind === 'text' || track.kind === 'subtitle').flatMap(track => track.clips.filter((clip): clip is Extract<MediaProjectClip, { kind: 'text' }> => clip.kind === 'text'))
  const timeline = [
    ...media.map(item => ({ kind: 'media' as const, startMs: item.clip.startMs, trackId: item.track.id, item })),
    ...titles.map(clip => ({ kind: 'title' as const, startMs: clip.startMs, trackId: 'title', clip })),
  ].sort((left, right) => left.startMs - right.startMs || left.trackId.localeCompare(right.trackId))
  const clipsXml = timeline.map(item => {
    if (item.kind === 'title') return `<title ref="rTitle" lane="1" offset="${seconds(item.clip.startMs)}" duration="${seconds(item.clip.durationMs)}"><text><text-style ref="ts1">${xml(item.clip.text)}</text-style></text></title>`
    const { track, clip } = item.item
    const ref = `r${assets.findIndex(asset => asset.source === clip.source) + 2}`
    const lane = track.kind === 'audio' ? ' lane="-1"' : ''
    if (clip.kind !== 'image' && needsMediaProjectAudioRetime(clip)) {
      const engine = mediaProjectSpeedEngine(clip), duration = clip.durationMs / 1000
      const times = new Set([0, duration])
      for (const freeze of engine.data.freezeFrames) { times.add(freeze.startTime); times.add(freeze.startTime + freeze.duration) }
      if (engine.data.keyframes.length) for (let index = 1; index < 1000; index++) times.add(duration * index / 1000)
      const points = [...times].filter(time => time >= 0 && time <= duration).sort((a, b) => a - b).map(time => `<timept time="${seconds(time * 1000)}" value="${seconds((clip.sourceStartMs ?? 0) + engine.getSourceTimeAtPlaybackTime(time) * 1000)}" interp="linear" />`).join('')
      return `<asset-clip ref="${ref}" name="${xml(clip.title || clip.source)}" offset="${seconds(clip.startMs)}" start="0s" duration="${seconds(clip.durationMs)}"${lane}><timeMap frameSampling="floor" preservesPitch="${engine.data.pitchCorrection ? 1 : 0}">${points}</timeMap></asset-clip>`
    }
    return `<asset-clip ref="${ref}" name="${xml(clip.title || clip.source)}" offset="${seconds(clip.startMs)}" start="${seconds(clip.sourceStartMs ?? 0)}" duration="${seconds(clip.durationMs)}"${lane} />`
  }).join('')
  const titleResources = titles.length ? '<effect id="rTitle" name="Basic Title" uid="...basic-title" /><text-style-def id="ts1"><text-style fontFace="Arial" fontSize="48" /></text-style-def>' : ''
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n<fcpxml version="1.10"><resources><format id="${formatId}" name="FFVideoFormat${options.width}x${options.height}p30" frameDuration="${frameDuration}" width="${options.width}" height="${options.height}" />${assetXml}${titleResources}</resources><library><event name="${xml(options.title)}"><project name="${xml(options.title)}"><sequence format="${formatId}" duration="${seconds(durationMs)}" tcStart="0s" tcFormat="NDF"><spine>${clipsXml}</spine></sequence></project></event></library></fcpxml>`
}

async function workspaceUrls(sessionId: string, designPath: string, paths: string[], signal: AbortSignal | undefined, resourceUrls: string[]) {
  const agent = await waitForMediaProjectTask(connect(), signal)
  let failed = false
  try {
    const entries = await Promise.all([...new Set(paths)].map(async path => {
      const url = await clientFiles.resourceUrl(agent, { sessionId, path: `${designPath}/${path}` }, signal)
      if (failed) clientFiles.releaseResource(url)
      else resourceUrls.push(url)
      return [path, url] as const
    }))
    return new Map(entries)
  } catch (error) {
    failed = true
    resourceUrls.forEach(url => clientFiles.releaseResource(url))
    throw error
  }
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
  checkAbort(options.signal)
  const durationMs = durationOf(node.tracks)
  if (!durationMs) throw new MediaExportError('emptyProject')
  if (durationMs > maxMinutes * 60_000) throw new MediaExportError('duration', { format: 'WAV', minutes: maxMinutes })
  if (node.projectKind === 'video') return exportVideoProjectWav(sessionId, designPath, node, durationMs, options)
  const clips = node.tracks.filter(track => track.kind === 'audio' && !track.muted && !track.hidden).flatMap(track => track.clips.filter((clip): clip is MediaProjectMediaClip => clip.kind === 'audio').map(clip => ({ track, clip })))
  if (!clips.length) throw new MediaExportError('noAudio')
  emit(options, 'loading', 0)
  const resourceUrls: string[] = []
  try {
    const urls = await workspaceUrls(sessionId, designPath, clips.map(item => item.clip.source), options.signal, resourceUrls)
    const sampleRate = 44_100
    const context = new OfflineAudioContext(2, Math.ceil(durationMs / 1000 * sampleRate), sampleRate)
    for (let index = 0; index < clips.length; index++) {
      checkAbort(options.signal)
      const { clip } = clips[index]!
      if (needsMediaProjectAudioRetime(clip)) {
        const prepared = await waitForMediaProjectTask(resolveMediaProjectPlaybackSource(clip, urls.get(clip.source)!), options.signal)
        checkAbort(options.signal)
        const response = await fetch(prepared.url, { signal: options.signal })
        if (!response.ok) throw new MediaExportError('readClip', { name: clip.title || clip.source, status: response.status })
        const gain = context.createGain()
        scheduleMediaProjectVolume(gain.gain, clip, clip.startMs / 1000)
        gain.connect(context.destination)
        await scheduleMediaProjectRetimedAudio(context, gain, await response.blob(), clip, prepared, options.signal)
        emit(options, 'loading', .4 * (index + 1) / clips.length)
        continue
      }
      const response = await fetch(urls.get(clip.source)!, { signal: options.signal })
      if (!response.ok) throw new MediaExportError('readClip', { name: clip.title || clip.source, status: response.status })
      const decoded = await waitForMediaProjectTask(context.decodeAudioData(await response.arrayBuffer()), options.signal)
      const source = context.createBufferSource(), gain = context.createGain()
      source.buffer = decoded
      scheduleMediaProjectVolume(gain.gain, clip, clip.startMs / 1000)
      source.connect(gain).connect(context.destination)
      const offset = (clip.sourceStartMs ?? 0) / 1000
      const duration = Math.min(clip.durationMs / 1000, Math.max(0, decoded.duration - offset))
      if (duration > 0) source.start(clip.startMs / 1000, offset, duration)
      // 各阶段占用整体进度的固定区间，避免切换阶段时百分比归零。
      emit(options, 'loading', .4 * (index + 1) / clips.length)
    }
    checkAbort(options.signal)
    emit(options, 'mixing', .4)
    const rendered = await waitForMediaProjectTask(context.startRendering(), options.signal)
    checkAbort(options.signal)
    emit(options, 'encoding', .9)
    const result = encodeWav(rendered)
    emit(options, 'encoding', 1)
    return result
  } finally { resourceUrls.forEach(url => clientFiles.releaseResource(url)) }
}

function waitForMedia(element: HTMLMediaElement | HTMLImageElement, signal?: AbortSignal) {
  checkAbort(signal)
  return new Promise<void>((resolve, reject) => {
    const ready = element instanceof HTMLImageElement ? element.complete && element.naturalWidth > 0 : element.readyState >= 1
    if (ready) { resolve(); return }
    const success = element instanceof HTMLImageElement ? 'load' : 'loadedmetadata'
    const cleanup = () => { clearTimeout(timer); element.removeEventListener(success, done); element.removeEventListener('error', failed); signal?.removeEventListener('abort', cancelled) }
    const done = () => { cleanup(); resolve() }, failed = () => { cleanup(); reject(new MediaExportError('load')) }, cancelled = () => { cleanup(); reject(abortError()) }
    const timer = window.setTimeout(() => { cleanup(); reject(new MediaExportError('timeout')) }, 30_000)
    element.addEventListener(success, done, { once: true }); element.addEventListener('error', failed, { once: true }); signal?.addEventListener('abort', cancelled, { once: true })
  })
}

const textGraphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const lineOpening = new Set('([{（［｛〈《「『【〔〖〘〚‘“')
const lineClosing = new Set('!%),.:;?]}）、。，．？！：；）》」』】〕〉］｝〗〙〛’”％‰')
const graphemes = (text: string) => Array.from(textGraphemes.segment(text), item => item.segment)

function subtitleTokens(paragraph: string) {
  const tokens: string[] = []
  for (const character of graphemes(paragraph)) {
    const previous = tokens.at(-1)
    // 浏览器的行首/行尾禁则：闭标点跟前一字走，开标点跟后一字走。
    if (previous && (lineClosing.has(character) || lineOpening.has(previous.at(-1)!) || /^[A-Za-z0-9_]+$/u.test(previous + character))) tokens[tokens.length - 1] += character
    else tokens.push(character)
  }
  return tokens
}

export function drawSubtitle(ctx: CanvasRenderingContext2D, text: string, style: MediaProjectTextStyle, width: number, height: number) {
  const fontSize = style.fontSize
  ctx.save()
  ctx.font = mediaProjectFontDescriptor(style)
  ctx.letterSpacing = `${style.letterSpacing}px`
  ctx.textAlign = style.textAlign
  ctx.textBaseline = 'middle'
  ctx.fillStyle = style.color
  ctx.globalAlpha = style.opacity ?? 1
  // 与预览的 max-width:84%、padding:3px 8px、pre-wrap 保持同一套工程坐标。
  const maxWidth = Math.max(1, width * .84 - 16)
  const lines = text.split(/\r?\n/).flatMap(paragraph => {
    const wrapped: string[] = []
    let line = ''
    for (const token of subtitleTokens(paragraph)) {
      if (/^\s+$/u.test(token)) { line += token; continue }
      if (line && ctx.measureText(line + token).width > maxWidth) { wrapped.push(line.replace(/[ \t]+$/u, '')); line = '' }
      // 超长词按完整字素拆分，紧邻标点仍一起移动，避免应急换行再次产生孤立标点。
      for (const character of graphemes(token)) {
        if (line && ctx.measureText(line + character).width > maxWidth) {
          const prefix = graphemes(line)
          let carry = character
          while (prefix.length > 1 && (lineClosing.has(graphemes(carry)[0]!) || lineOpening.has(prefix.at(-1)!))) carry = prefix.pop()! + carry
          wrapped.push(prefix.join(''))
          line = carry
        } else line += character
      }
    }
    wrapped.push(line)
    return wrapped
  })
  const lineHeight = fontSize * style.lineHeight
  const positioned = style.x !== undefined || style.y !== undefined || style.rotation !== undefined
  const totalHeight = lines.length * lineHeight
  const widest = Math.min(maxWidth, Math.max(...lines.map(line => ctx.measureText(line).width), 0))
  const anchorX = positioned ? width * (style.x ?? .5) : width / 2
  const anchorY = positioned ? height * (style.y ?? .87) : height * .91 - (totalHeight + 6) / 2
  ctx.translate(anchorX, anchorY)
  if (style.rotation) ctx.rotate(style.rotation * Math.PI / 180)
  ctx.scale(style.scaleX ?? 1, style.scaleY ?? 1)
  if (style.backgroundColor) {
    ctx.fillStyle = style.backgroundColor
    ctx.fillRect(-widest / 2 - 8, -totalHeight / 2 - 3, widest + 16, totalHeight + 6)
    ctx.fillStyle = style.color
  }
  const textX = style.textAlign === 'left' ? -widest / 2 : style.textAlign === 'right' ? widest / 2 : 0
  // Canvas 阴影不随 CTM 缩放/旋转，需要把工程像素偏移映射到输出像素；背景不继承文字阴影。
  if (style.shadowColor !== undefined || style.shadowBlur || style.shadowOffsetX || style.shadowOffsetY) {
    const matrix = ctx.getTransform?.() ?? { a: 1, b: 0, c: 0, d: 1 }
    ctx.shadowColor = style.shadowColor ?? '#000000'
    ctx.shadowBlur = (style.shadowBlur ?? 0) * Math.sqrt(Math.abs(matrix.a * matrix.d - matrix.b * matrix.c))
    ctx.shadowOffsetX = matrix.a * (style.shadowOffsetX ?? 0) + matrix.c * (style.shadowOffsetY ?? 0)
    ctx.shadowOffsetY = matrix.b * (style.shadowOffsetX ?? 0) + matrix.d * (style.shadowOffsetY ?? 0)
  }
  if (style.strokeWidth) { ctx.strokeStyle = style.strokeColor ?? '#000000'; ctx.lineWidth = style.strokeWidth }
  let baselineOffset = 0
  if (style.textDecoration === 'underline') {
    const middle = ctx.measureText('Mg')
    ctx.textBaseline = 'alphabetic'
    const alphabetic = ctx.measureText('Mg')
    ctx.textBaseline = 'middle'
    const shift = middle.actualBoundingBoxDescent - alphabetic.actualBoundingBoxDescent
    baselineOffset = Number.isFinite(shift) ? shift : fontSize * .35
  }
  lines.forEach((line, index) => {
    const y = -totalHeight / 2 + lineHeight * (index + .5)
    if (style.strokeWidth) ctx.strokeText(line, textX, y)
    ctx.fillText(line, textX, y)
    if (style.textDecoration === 'underline') {
      const lineWidth = ctx.measureText(line).width
      const x = style.textAlign === 'left' ? textX : style.textAlign === 'right' ? textX - lineWidth : textX - lineWidth / 2
      ctx.fillRect(x, y + baselineOffset + fontSize * .1, lineWidth, Math.max(1, fontSize * .05))
    }
  })
  ctx.restore()
}

export function drawMediaProjectVisual(ctx: CanvasRenderingContext2D, source: CanvasImageSource, sourceWidth: number, sourceHeight: number, width: number, height: number, transform = DEFAULT_MEDIA_PROJECT_TRANSFORM, radiusScale = 1) {
  const layout = mediaProjectVisualLayout(sourceWidth, sourceHeight, width, height, transform)
  ctx.save()
  ctx.translate(layout.x, layout.y)
  ctx.rotate(transform.rotation * Math.PI / 180)
  ctx.scale(transform.scaleX, transform.scaleY)
  if (transform.borderRadius) {
    ctx.beginPath()
    ctx.roundRect(-layout.width / 2, -layout.height / 2, layout.width, layout.height, Math.min(transform.borderRadius * radiusScale, layout.width / 2, layout.height / 2))
    ctx.clip()
  }
  ctx.drawImage(source, layout.sourceX, layout.sourceY, layout.sourceWidth, layout.sourceHeight, -layout.width / 2, -layout.height / 2, layout.width, layout.height)
  ctx.restore()
}

interface ExportAsset { input?: Input; image?: HTMLImageElement; audio?: InputAudioTrack | null; origin: number; blob?: Blob }
interface ExportClip { track: MediaProjectTrack; clip: MediaProjectMediaClip; asset: ExportAsset; prepared: { trimmed: boolean; reversed: boolean; retimedSpeed?: number }; frames?: ReturnType<CanvasSink['canvasesAtTimestamps']> }

async function mixVideoAudio(clips: ExportClip[], durationMs: number, bunny: typeof import('mediabunny'), signal?: AbortSignal) {
  const audible = clips.filter(item => item.asset.audio && !item.track.muted && mediaProjectClipAudible(item.clip))
  if (!audible.length) return undefined
  const context = new OfflineAudioContext(2, Math.ceil(durationMs / 1000 * 48_000), 48_000)
  for (const { clip, asset, prepared } of audible) {
    checkAbort(signal)
    if (needsMediaProjectAudioRetime(clip)) {
      const gain = context.createGain()
      scheduleMediaProjectVolume(gain.gain, clip, clip.startMs / 1000)
      gain.connect(context.destination)
      await scheduleMediaProjectRetimedAudio(context, gain, asset.blob!, clip, prepared, signal)
      continue
    }
    const start = asset.origin + (clip.sourceStartMs ?? 0) / 1000
    const end = Math.min(start + clip.durationMs / 1000, asset.origin + (clip.sourceEndMs ?? Infinity) / 1000)
    const sink = new bunny.AudioBufferSink(asset.audio!)
    const gain = context.createGain()
    scheduleMediaProjectVolume(gain.gain, clip, clip.startMs / 1000)
    gain.connect(context.destination)
    for await (const sample of sink.buffers(start, end)) {
      checkAbort(signal)
      const from = Math.max(start, sample.timestamp), to = Math.min(end, sample.timestamp + sample.duration)
      if (to <= from) continue
      const source = context.createBufferSource()
      source.buffer = sample.buffer
      source.connect(gain)
      source.start(clip.startMs / 1000 + from - start, from - sample.timestamp, to - from)
    }
  }
  checkAbort(signal)
  const buffer = await waitForMediaProjectTask(context.startRendering(), signal)
  checkAbort(signal)
  return buffer
}

async function exportVideoProjectWav(sessionId: string, designPath: string, node: MediaProjectCanvasNode, durationMs: number, options: ExportOptions) {
  const bunny = await waitForMediaProjectTask(import('mediabunny'), options.signal)
  const media = node.tracks.filter(track => !track.hidden && !track.muted).flatMap(track => track.clips.filter((clip): clip is MediaProjectMediaClip => clip.kind === 'video' || clip.kind === 'audio').map(clip => ({ track, clip })))
  const assets = new Map<string, ExportAsset>(), loaded: ExportClip[] = []
  const cancel = () => { for (const asset of assets.values()) asset.input?.dispose() }
  const resourceUrls: string[] = []
  options.signal?.addEventListener('abort', cancel, { once: true })
  try {
    checkAbort(options.signal)
    emit(options, 'loading', 0)
    const urls = await workspaceUrls(sessionId, designPath, media.map(item => item.clip.source), options.signal, resourceUrls)
    for (const [index, item] of media.entries()) {
      checkAbort(options.signal)
      const prepared = await waitForMediaProjectTask(resolveMediaProjectPlaybackSource(item.clip, urls.get(item.clip.source)!), options.signal)
      checkAbort(options.signal)
      let asset = assets.get(prepared.url)
      if (!asset) {
        const response = await fetch(prepared.url, { signal: options.signal })
        if (!response.ok) throw new MediaExportError('readClip', { name: item.clip.title || item.clip.source, status: response.status })
        const blob = await response.blob()
        checkAbort(options.signal)
        asset = { input: new bunny.Input({ source: new bunny.BlobSource(blob), formats: bunny.ALL_FORMATS }), origin: 0, blob }
        assets.set(prepared.url, asset)
        asset.audio = await asset.input!.getPrimaryAudioTrack()
        const video = await asset.input!.getPrimaryVideoTrack()
        const starts = await Promise.all([video?.getFirstTimestamp(), asset.audio?.getFirstTimestamp()])
        asset.origin = Math.min(...starts.filter((value): value is number => value !== undefined), Infinity)
      }
      loaded.push({ ...item, asset, prepared })
      emit(options, 'loading', .4 * (index + 1) / media.length)
    }
    emit(options, 'mixing', .4)
    const audio = await mixVideoAudio(loaded, durationMs, bunny, options.signal)
    if (!audio) throw new MediaExportError('noAudio')
    emit(options, 'encoding', .9)
    const result = encodeWav(audio)
    emit(options, 'encoding', 1)
    return result
  } catch (error) {
    if (options.signal?.aborted) throw abortError()
    throw error
  } finally { options.signal?.removeEventListener('abort', cancel); cancel(); resourceUrls.forEach(url => clientFiles.releaseResource(url)) }
}

export async function exportMediaProjectVideo(sessionId: string, designPath: string, node: MediaProjectCanvasNode, format: MediaProjectVideoFormat, options: ExportOptions = {}): Promise<Blob> {
  checkAbort(options.signal)
  if (node.projectKind !== 'video') throw new MediaExportError('videoOnly')
  const durationMs = durationOf(node.tracks)
  if (!durationMs) throw new MediaExportError('emptyProject')
  if (durationMs > maxMinutes * 60_000) throw new MediaExportError('duration', { format: format === 'webm' ? 'WebM' : 'MP4', minutes: maxMinutes })
  const settings = options.settings ?? { width: node.width, height: node.height, frameRate: 30, bitrate: 8_000_000, codec: format === 'mp4' ? 'avc' : 'vp9', audioBitrate: 192_000 }
  if (![settings.width, settings.height, settings.frameRate, settings.bitrate, settings.audioBitrate].every(value => Number.isFinite(value) && value > 0) || Math.max(settings.width, settings.height) > maxSide || settings.frameRate > maxFrameRate) throw new MediaExportError('settings', { pixels: maxSide, fps: maxFrameRate })
  const width = Math.max(2, Math.round(settings.width / 2) * 2), height = Math.max(2, Math.round(settings.height / 2) * 2)
  const bunny = await waitForMediaProjectTask(import('mediabunny'), options.signal)
  checkAbort(options.signal)
  const outputFormat = format === 'mp4' ? new bunny.Mp4OutputFormat({ fastStart: 'in-memory' }) : new bunny.WebMOutputFormat()
  const codec = await bunny.getFirstEncodableVideoCodec([settings.codec], { width, height, bitrate: settings.bitrate })
  if (!codec || !outputFormat.getSupportedVideoCodecs().includes(codec)) throw new MediaExportError('codec', { format: format === 'webm' ? 'WebM' : 'MP4', codec: settings.codec.toUpperCase() })
  const media = node.tracks.filter(track => !track.hidden).flatMap(track => track.clips.filter((clip): clip is MediaProjectMediaClip => clip.kind !== 'text').sort((left, right) => left.startMs - right.startMs).map(clip => ({ track, clip })))
  const videoClips = media.filter(item => item.track.kind === 'video').map(item => item.clip)
  const frameCount = Math.ceil(durationMs / 1000 * settings.frameRate)
  const assets = new Map<string, ExportAsset>(), loaded: ExportClip[] = []
  const target = new bunny.BufferTarget()
  const output = new bunny.Output({ format: outputFormat, target })
  let effectRenderer: ColorGradingRenderer | undefined
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height
  const outputContext = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
  if (!outputContext) throw new MediaExportError('renderSurface')
  // 先在透明场景中混合，再铺黑底编码；单层 Multiply 不能错误地与黑色底板相乘。
  const scene = node.tracks.some(track => !track.hidden && track.clips.some(clip => clip.kind !== 'audio' && hasMediaProjectBlend(clip))) ? document.createElement('canvas') : undefined
  if (scene) { scene.width = width; scene.height = height }
  const ctx = scene ? scene.getContext('2d', { alpha: true }) : outputContext
  if (!ctx) throw new MediaExportError('renderSurface')
  let textLayer: HTMLCanvasElement | undefined
  let subtitleLayer: HTMLCanvasElement | undefined
  const cancel = () => {
    for (const asset of assets.values()) asset.input?.dispose()
    void output.cancel().catch(() => {})
  }
  const resourceUrls: string[] = []
  options.signal?.addEventListener('abort', cancel, { once: true })
  emit(options, 'loading', 0)
  try {
    checkAbort(options.signal)
    const urls = await workspaceUrls(sessionId, designPath, media.map(item => item.clip.source).filter(source => !options.sourceBlobs?.has(source)), options.signal, resourceUrls)
    for (const source of options.sourceBlobs?.keys() ?? []) urls.set(source, `memory:${source}`)
    for (let index = 0; index < media.length; index++) {
      checkAbort(options.signal)
      const item = media[index]!
      const supplied = options.sourceBlobs?.get(item.clip.source)
      const prepared = supplied ? { url: urls.get(item.clip.source)!, trimmed: false, reversed: false } : await waitForMediaProjectTask(resolveMediaProjectPlaybackSource(item.clip, urls.get(item.clip.source)!), options.signal)
      checkAbort(options.signal)
      const url = prepared.url
      const assetKey = JSON.stringify([item.clip.source, url])
      let asset = assets.get(assetKey)
      if (!asset) {
        asset = { origin: 0 }; assets.set(assetKey, asset)
        if (item.clip.kind === 'image') {
          const image = new Image(); asset.image = image; image.crossOrigin = 'anonymous'; image.src = url
          await waitForMedia(image, options.signal)
        } else {
          let blob = supplied
          if (!blob) {
            const response = await fetch(url, { signal: options.signal })
            if (!response.ok) throw new MediaExportError('readClip', { name: item.clip.title || item.clip.source, status: response.status })
            blob = await response.blob()
          }
          asset.blob = blob
          checkAbort(options.signal)
          asset.input = new bunny.Input({ source: new bunny.BlobSource(blob), formats: bunny.ALL_FORMATS })
          const video = await asset.input.getPrimaryVideoTrack()
          asset.audio = await asset.input.getPrimaryAudioTrack()
          const starts = await Promise.all([video?.getFirstTimestamp(), asset.audio?.getFirstTimestamp()])
          asset.origin = Math.min(...starts.filter((value): value is number => value !== undefined), Infinity)
          if (!Number.isFinite(asset.origin)) throw new MediaExportError('noTrack', { name: item.clip.title || item.clip.source })
        }
      }
      if (item.clip.kind === 'audio' && !asset.audio) throw new MediaExportError('audioTrack', { name: item.clip.title || item.clip.source })
      const entry: ExportClip = { ...item, asset, prepared }
      loaded.push(entry)
      if (item.clip.kind === 'video') {
        const track = await asset.input!.getPrimaryVideoTrack()
        if (!track || !await track.canDecode()) throw new MediaExportError('decodeVideo', { name: item.clip.title || item.clip.source })
        const first = await track.getFirstTimestamp()
        const sink = new bunny.CanvasSink(track, { poolSize: 1, alpha: await track.canBeTransparent() })
        // 单调时间戳迭代器复用解码器；等待解码完成才绘制，绝不录入尚未 seek 完的旧画面。
        function* timestamps() {
          for (let frame = 0; frame < frameCount; frame++) {
            const timeMs = frame / settings.frameRate * 1000
            if (mediaProjectTransitionRender(videoClips, timeMs, node.tracks).visible(item.clip)) yield Math.max(first, asset!.origin + mediaProjectPreparedSourceTime(item.clip, mediaProjectClipSourceTime(item.clip, timeMs) / 1000, prepared))
          }
        }
        entry.frames = sink.canvasesAtTimestamps(timestamps())
      }
      emit(options, 'loading', .1 * (index + 1) / Math.max(1, media.length))
    }
    await waitForMediaProjectTask(Promise.all(node.tracks.filter(track => !track.hidden).flatMap(track => track.clips.filter(clip => clip.kind === 'text').map(clip => prepareMediaProjectFont(clip.style, clip.text)))), options.signal)
    await waitForMediaProjectTask(Promise.all(videoClips.map(prepareMediaProjectVideoSubtitles)), options.signal)
    await waitForMediaProjectTask(prepareVideoWatermark(options.watermark?.value), options.signal)
    checkAbort(options.signal)
    const audio = await mixVideoAudio(loaded, durationMs, bunny, options.signal)
    const videoSource = new bunny.CanvasSource(canvas, { codec, bitrate: settings.bitrate, keyFrameInterval: 2 })
    // frameRate 元数据会强制量化时长；高速片段不足一帧时会被舍入为 0，末帧也可能被截掉。
    const exactFrameCount = durationMs / 1000 * settings.frameRate
    const aligned = Math.abs(exactFrameCount - Math.round(exactFrameCount)) < .000001
    output.addVideoTrack(videoSource, aligned ? { frameRate: settings.frameRate } : {})
    let audioSource: InstanceType<typeof bunny.AudioBufferSource> | undefined
    if (audio) {
      const audioCodec = await bunny.getFirstEncodableAudioCodec(outputFormat.getSupportedAudioCodecs(), { numberOfChannels: audio.numberOfChannels, sampleRate: audio.sampleRate, bitrate: settings.audioBitrate })
      if (!audioCodec) throw new MediaExportError('audioEncoder')
      audioSource = new bunny.AudioBufferSource({ codec: audioCodec, bitrate: settings.audioBitrate })
      output.addAudioTrack(audioSource)
    }
    checkAbort(options.signal)
    await output.start()
    if (audio && audioSource) { await audioSource.add(audio); audioSource.close() }
    if (loaded.some(item => hasMediaProjectEffects(item.clip.effects, item.clip.colorGrading, item.clip.chromaKey, item.clip.masks))) effectRenderer = new ColorGradingRenderer(document.createElement('canvas'), { preserveAlpha: true, verify: 'on-change' })
    for (let frame = 0; frame < frameCount; frame++) {
      checkAbort(options.signal)
      const timestamp = frame / settings.frameRate, currentMs = timestamp * 1000
      ctx.globalCompositeOperation = 'source-over'
      if (scene) ctx.clearRect(0, 0, width, height)
      else { ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, canvas.width, canvas.height) }
      const render = mediaProjectTransitionRender(videoClips, currentMs, node.tracks)
      for (const item of loaded) {
        if (item.track.kind !== 'video' || !render.visible(item.clip)) continue
        const decoded = item.frames ? await item.frames.next() : undefined
        checkAbort(options.signal)
        const source = decoded ? decoded.value?.canvas : item.asset.image
        if (!source) throw new MediaExportError('frame', { name: item.clip.title || item.clip.source })
        const enter = render.enter(item.clip), exitOpacity = render.exit(item.clip)
        const opacity = enter ? enter.opacity : exitOpacity !== undefined ? 1 - exitOpacity : 1
        if (opacity <= 0) continue
        const sourceWidth = source instanceof HTMLImageElement ? source.naturalWidth : source.width
        const sourceHeight = source instanceof HTMLImageElement ? source.naturalHeight : source.height
        const effect = hasMediaProjectEffects(item.clip.effects, item.clip.colorGrading, item.clip.chromaKey, item.clip.masks) ? mediaProjectEffectGrading(item.clip.effects, item.clip.colorGrading, item.clip.chromaKey) : undefined
        const graded = effect && effectRenderer ? effectRenderer.render(source, sourceWidth, sourceHeight, effect.grading, timestamp, Math.max(width, height), effect.extras, item.clip.masks) : source
        let visual = graded
        if (item.clip.subtitles?.length) {
          subtitleLayer ??= document.createElement('canvas')
          const scale = Math.min(1, Math.max(width, height) / Math.max(sourceWidth, sourceHeight))
          subtitleLayer.width = Math.max(1, Math.round(sourceWidth * scale))
          subtitleLayer.height = Math.max(1, Math.round(sourceHeight * scale))
          const subtitles = subtitleLayer.getContext('2d')
          if (!subtitles) throw new MediaExportError('renderSurface')
          subtitles.drawImage(graded, 0, 0, subtitleLayer.width, subtitleLayer.height)
          drawMediaProjectVideoSubtitles(subtitles, item.clip, currentMs, subtitleLayer.width, subtitleLayer.height)
          visual = subtitleLayer
        }
        ctx.save()
        const blend = mediaProjectBlend(item.clip)
        ctx.globalCompositeOperation = blend.operation
        ctx.globalAlpha = opacity * (item.clip.transform?.opacity ?? 1) * blend.opacity
        // 与预览一致：外层转场变换/裁切，内层片段变换，不混用两者的坐标系。
        const transition = enter ?? render.exitTransform(item.clip)
        if (transition) {
          ctx.translate(width / 2 + transition.translateX / 100 * width, height / 2)
          ctx.scale(transition.scale, transition.scale)
          ctx.translate(-width / 2, -height / 2)
        }
        if (enter && enter.wipe < 100) { ctx.beginPath(); ctx.rect(0, 0, width * enter.wipe / 100, height); ctx.clip() }
        drawMediaProjectVisual(ctx, visual, visual === source ? sourceWidth : visual.width, visual === source ? sourceHeight : visual.height, width, height, item.clip.transform, Math.min(width / node.width, height / node.height))
        ctx.restore()
      }
      if (render.fade) { ctx.save(); ctx.globalAlpha = render.fade.opacity; ctx.fillStyle = render.fade.color; ctx.fillRect(0, 0, width, height); ctx.restore() }
      for (const track of node.tracks.filter(candidate => !candidate.hidden && (candidate.kind === 'text' || candidate.kind === 'subtitle'))) for (const clip of track.clips) if (clip.kind === 'text' && currentMs >= clip.startMs && currentMs < clip.startMs + clip.durationMs) {
        ctx.save()
        if (hasMediaProjectBlend(clip)) {
          if (!textLayer) { textLayer = document.createElement('canvas'); textLayer.width = width; textLayer.height = height }
          const textContext = textLayer.getContext('2d', { alpha: true })
          if (!textContext) throw new MediaExportError('renderSurface')
          textContext.clearRect(0, 0, width, height)
          textContext.save(); textContext.scale(width / node.width, height / node.height)
          drawSubtitle(textContext, clip.text, { ...clip.style, opacity: 1 }, node.width, node.height)
          textContext.restore()
          const blend = mediaProjectBlend(clip)
          ctx.globalCompositeOperation = blend.operation
          ctx.globalAlpha = (clip.style.opacity ?? 1) * blend.opacity
          ctx.drawImage(textLayer, 0, 0)
        } else {
          ctx.scale(width / node.width, height / node.height)
          drawSubtitle(ctx, clip.text, clip.style, node.width, node.height)
        }
        ctx.restore()
      }
      if (scene) { outputContext.fillStyle = '#000000'; outputContext.fillRect(0, 0, width, height); outputContext.drawImage(scene, 0, 0) }
      if (options.watermark) drawVideoWatermark(outputContext, options.watermark.value, width, height, options.watermark.width, options.watermark.height)
      await videoSource.add(timestamp, Math.min(1 / settings.frameRate, durationMs / 1000 - timestamp))
      emit(options, 'rendering', .1 + .85 * (frame + 1) / frameCount)
      if (frame % 5 === 4) await new Promise<void>(resolve => setTimeout(resolve, 0))
    }
    checkAbort(options.signal)
    videoSource.close()
    emit(options, 'encoding', .95)
    await output.finalize()
    checkAbort(options.signal)
    const result = new Blob(target.buffer ? [target.buffer] : [], { type: format === 'mp4' ? 'video/mp4' : 'video/webm' })
    if (!result.size) throw new MediaExportError('noFrames')
    emit(options, 'encoding', 1)
    return result
  } catch (error) {
    if (options.signal?.aborted) throw abortError()
    throw error
  } finally {
    resourceUrls.forEach(url => clientFiles.releaseResource(url))
    options.signal?.removeEventListener('abort', cancel)
    effectRenderer?.dispose()
    if (output.state !== 'finalized') await output.cancel().catch(() => {})
    for (const item of loaded) await item.frames?.return().catch(() => {})
    for (const asset of assets.values()) { asset.input?.dispose(); asset.image?.removeAttribute('src') }
    canvas.width = canvas.height = 1
    if (scene) scene.width = scene.height = 1
    if (textLayer) textLayer.width = textLayer.height = 1
  }
}

export async function downloadMediaProject(blob: Blob, title: string, extension: string) {
  const { host } = await import('@/services/host')
  const name = `${(title.trim() || '媒体工程').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')}.${extension}`
  if (host.kind === 'electron') return host.saveFile(new Uint8Array(await blob.arrayBuffer()), name)
  const url = URL.createObjectURL(blob), anchor = document.createElement('a')
  anchor.href = url; anchor.download = name
  document.body.append(anchor); anchor.click(); anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
