/**
 * [INPUT]: 依赖画布服务注入的会话、存储与操作上下文，以及新建序列的本地名称。
 * [OUTPUT]: GIF、音视频与工程素材导入；保留图片能力错误，非图片与安全 SVG 分支不依赖 sharp。
 * [POS]: 画布服务的具体协作者；上层保留调用接口，状态与持久化仍由原服务和 CanvasStore 持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import { imageProcessing } from '../media/image-processing.ts'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { readFileSync, realpathSync, rmSync } from 'node:fs'
import type { Metadata } from 'sharp'
import { RequestError } from '@agentclientprotocol/sdk'
import { imageCapabilityFailure, videoSequenceCanvas, videoSequenceCrop } from '@monkeyai/protocol'
import type { CanvasExtractedMediaImport, CanvasExportUploadRequest, CanvasMediaImportSource, AudioCanvasNode, CanvasDocument, ImageCanvasNode, MediaProjectCanvasNode, MediaProjectMediaClip, VideoCanvasNode, VideoTimelineClip } from '@monkeyai/protocol'
import { CanvasError, parseCanvasOperation } from './store.ts'

import { avoidContainerOverlap } from './source-placement.ts'

import { MediaArtifactStore, isSafeSvg } from '../media/artifacts.ts'

import { groupMembership, preferredContainerSize } from './media-layout.ts'
import type { DesktopLocale } from '@monkeyai/protocol/desktop-locale'
import { sequenceNames, sequenceClipTitle } from './sequence-names.ts'
import { normalizeImportedImage } from './image-format.ts'
import type { CanvasServiceContext } from './service-context.ts'

export class CanvasMediaAssets {
  private readonly context: CanvasServiceContext
  constructor(context: CanvasServiceContext) { this.context = context }

  private async gifTarget(sessionId: string, nodeId: string) {
    const location = await this.context.location(sessionId)
    const document = this.context.wrap(() => this.context.canvases.get(location))
    const node = document.nodes.find((item): item is ImageCanvasNode => item.id === nodeId && item.type === 'image')
    if (!node || !/\.gif$/i.test(node.source)) throw new CanvasError('invalid_canvas_gif_target')
    const path = join(location.workspace, '.monkeyai/design', location.canvasId, node.source)
    const metadata = await (await imageProcessing.require())(path, { animated: true, limitInputPixels: 100_000_000 }).metadata()
    const frameCount = metadata.pages ?? 1
    const frameHeight = metadata.pageHeight ?? metadata.height
    if (metadata.format !== 'gif' || frameCount < 2 || !metadata.width || !frameHeight || frameCount > 500 || metadata.width * frameHeight * frameCount > 100_000_000) throw new CanvasError('invalid_canvas_gif_target')
    const sourceDelays = Array.isArray(metadata.delay) ? metadata.delay : []
    const delays = Array.from({ length: frameCount }, (_, index) => Math.max(20, Math.round(sourceDelays[index] ?? sourceDelays.at(-1) ?? 100)))
    return { location, document, node, path, width: metadata.width, height: frameHeight, frameCount, delays, durationMs: delays.reduce((sum, delay) => sum + delay, 0), loopCount: metadata.loop ?? 0 }
  }

  async inspectGif(sessionId: string, nodeId: string) {
    const target = await this.gifTarget(sessionId, nodeId)
    return { frameCount: target.frameCount, durationMs: target.durationMs, width: target.width, height: target.height, loopCount: target.loopCount, maxDurationMs: 10_000, maxFrames: 120 }
  }

  private async gifTimelineFrames(sessionId: string, target: Pick<Awaited<ReturnType<CanvasMediaAssets['gifTarget']>>, 'location' | 'width' | 'height' | 'frameCount' | 'delays' | 'durationMs'> & { path: string | Buffer }, startMs = 0, language?: DesktopLocale) {
    const names = sequenceNames(language)
    const ordinal = new Intl.NumberFormat(names.locale, { useGrouping: false })
    const selectionStart = Math.min(Math.round(startMs), Math.max(0, target.durationMs - 20))
    const selectionEnd = Math.min(target.durationMs, selectionStart + 10_000)
    const selectedDuration = selectionEnd - selectionStart
    if (selectedDuration < 20) throw new CanvasError('invalid_canvas_gif_range')

    const sourceFrames: Array<{ page: number; startMs: number; endMs: number }> = []
    let cursor = 0
    for (let page = 0; page < target.frameCount; page++) {
      const endMs = cursor + target.delays[page]!
      sourceFrames.push({ page, startMs: cursor, endMs })
      cursor = endMs
    }
    let segments = sourceFrames
      .filter(frame => frame.endMs > selectionStart && frame.startMs < selectionEnd)
      .map(frame => ({ page: frame.page, durationMs: Math.min(frame.endMs, selectionEnd) - Math.max(frame.startMs, selectionStart) }))
    const originalSelectedFrameCount = segments.length
    if (segments.length > 120) {
      const sampled: Array<{ page: number; durationMs: number }> = []
      for (let index = 0; index < 120; index++) {
        const startMs = selectionStart + selectedDuration * index / 120
        const endMs = selectionStart + selectedDuration * (index + 1) / 120
        const sampleMs = (startMs + endMs) / 2
        const page = sourceFrames.find(frame => frame.startMs <= sampleMs && frame.endMs > sampleMs)?.page ?? sourceFrames.at(-1)!.page
        const durationMs = Math.max(20, Math.round(endMs) - Math.round(startMs))
        const previous = sampled.at(-1)
        if (previous?.page === page) previous.durationMs += durationMs
        else sampled.push({ page, durationMs })
      }
      segments = sampled
    } else {
      const compact: Array<{ page: number; durationMs: number }> = []
      let carry = 0
      for (const segment of segments) {
        const durationMs = segment.durationMs + carry
        carry = 0
        if (durationMs < 20) carry = durationMs
        else compact.push({ page: segment.page, durationMs })
      }
      if (carry && compact.length) compact[compact.length - 1]!.durationMs += carry
      segments = compact
    }

    const scale = Math.min(1, 800 / target.width, 800 / target.height)
    const outputWidth = Math.max(1, Math.round(target.width * scale))
    const outputHeight = Math.max(1, Math.round(target.height * scale))
    if (outputWidth * outputHeight * target.frameCount > 60_000_000) throw new CanvasError('canvas_gif_timeline_too_large')
    const raw = await (await imageProcessing.require())(target.path, { animated: true, limitInputPixels: 100_000_000 }).resize(outputWidth, outputHeight, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const frameBytes = outputWidth * outputHeight * 4
    if (raw.info.channels !== 4 || raw.data.length < frameBytes * target.frameCount) throw new CanvasError('invalid_canvas_gif_frames')
    const sourceByPage = new Map<number, string>()
    const artifacts = new MediaArtifactStore(this.context.sessions)
    for (const page of new Set(segments.map(segment => segment.page))) {
      const frame = raw.data.subarray(page * frameBytes, (page + 1) * frameBytes)
      const png = await (await imageProcessing.require())(frame, { raw: { width: outputWidth, height: outputHeight, channels: 4 } }).png().toBuffer()
      const artifact = await artifacts.save(sessionId, { data: png, mimeType: 'image/png', model: 'local-gif-frames', prompt: names.extract })
      sourceByPage.set(page, this.context.canvases.importImage(target.location, artifact.sourcePath).source)
    }

    const clips: Array<VideoTimelineClip & { title: string }> = []
    cursor = 0
    let rawCursor = 0
    for (const [index, segment] of segments.entries()) {
      rawCursor += segment.durationMs
      const durationMs = Math.max(20, Math.round(rawCursor / 10) * 10 - cursor)
      clips.push({ id: randomUUID(), source: sourceByPage.get(segment.page)!, title: `${names.frame} ${ordinal.format(index + 1)}`, startMs: cursor, durationMs })
      cursor += durationMs
    }
    return { clips, durationMs: cursor, sampled: originalSelectedFrameCount > 120 }
  }

  async expandGifTimeline(sessionId: string, input: { nodeId: string; startMs?: number; language?: DesktopLocale }) {
    const target = await this.gifTarget(sessionId, input.nodeId)
    if (target.node.locked) throw new CanvasError('canvas_node_locked')
    if (input.startMs !== undefined && (!Number.isFinite(input.startMs) || input.startMs < 0)) throw new CanvasError('invalid_canvas_gif_range')
    const { clips, durationMs, sampled } = await this.gifTimelineFrames(sessionId, target, input.startMs, input.language)
    const node: VideoCanvasNode = {
      id: randomUUID(), type: 'video', ...groupMembership(target.node.groupId), title: `${target.node.title?.trim() || 'GIF'} · ${sequenceNames(input.language).timeline}`,
      x: target.node.x + target.node.width + 40, y: target.node.y, width: target.node.width, height: target.node.height,
      zIndex: Math.max(-1, ...target.document.nodes.map(item => item.zIndex)) + 1,
      durationMs, clips, loopCount: target.loopCount,
      parameters: { aspectRatio: `${target.width}:${target.height}`, durationSeconds: durationMs / 1000 }, versions: [],
    }
    const operation = parseCanvasOperation({ type: 'node.create', node })
    const document = this.context.canvases.apply(target.location, operation)
    return { operation, document, node, originalFrameCount: target.frameCount, frameCount: clips.length, durationMs, sampled }
  }

  async appendVideoImage(sessionId: string, input: { nodeId: string; name: string; dataUrl: string; durationMs?: number; language?: DesktopLocale }) {
    const result = await this.appendVideoImages(sessionId, { nodeId: input.nodeId, images: [{ name: input.name, dataUrl: input.dataUrl }], durationMs: input.durationMs, language: input.language })
    return { ...result, clip: result.node.clips!.at(-1)! }
  }

  async appendVideoImages(sessionId: string, input: { nodeId: string; images: Array<{ imageNodeId?: string; name?: string; dataUrl?: string; expandGif?: boolean }>; durationMs?: number; language?: DesktopLocale }) {
    const names = sequenceNames(input.language)
    const location = await this.context.location(sessionId)
    if (!input.nodeId || !Array.isArray(input.images) || !input.images.length || input.images.length > 20 || input.durationMs !== undefined && (!Number.isFinite(input.durationMs) || input.durationMs < 20 || input.durationMs > 60_000)) throw new CanvasError('invalid_canvas_video_clip')
    if (input.images.some(image => !image || typeof image !== 'object' || (typeof image.imageNodeId === 'string') === (typeof image.dataUrl === 'string') || image.name !== undefined && (typeof image.name !== 'string' || image.name.length > 255) || image.expandGif !== undefined && typeof image.expandGif !== 'boolean')) throw new CanvasError('invalid_canvas_video_clip')
    if (input.images.reduce((size, image) => size + (image.dataUrl?.length ?? 0), 0) > 19 * 1024 * 1024) throw new CanvasError('canvas_image_too_large')
    const document = this.context.canvases.get(location)
    const getTarget = (doc: CanvasDocument) => {
      const node = doc.nodes.find((item): item is VideoCanvasNode => item.id === input.nodeId && item.type === 'video')
      if (!node || node.locked || node.source || node.groupId && doc.nodes.some(group => group.id === node.groupId && group.locked)) throw new CanvasError('invalid_canvas_video_target')
      if (node.groupId) this.context.activity.assertIdle(sessionId, [node.groupId])
      return node
    }
    const target = getTarget(document)
    const originalClips = JSON.stringify(target.clips ?? [])
    const added: VideoTimelineClip[] = []
    let loopCount = target.loopCount ?? 0
    const frameDuration = Math.max(20, Math.round((input.durationMs ?? 100) / 10) * 10)
    for (const image of input.images) {
      let source: string | undefined
      let bytes: Buffer | undefined
      let metadata: Metadata | undefined
      let title = image.name?.trim() || names.image
      if (image.imageNodeId) {
        const node = document.nodes.find((item): item is ImageCanvasNode => item.id === image.imageNodeId && item.type === 'image')
        if (!node || node.empty || node.locked || !node.source || node.groupId !== target.groupId) throw new CanvasError('invalid_canvas_video_clip')
        this.context.activity.assertIdle(sessionId, [node.id, ...(node.groupId ? [node.groupId] : [])])
        source = node.source
        title = node.title?.trim() || title
        if (/\.gif$/i.test(source)) {
          bytes = readFileSync(join(location.workspace, '.monkeyai/design', location.canvasId, source))
          metadata = await (await imageProcessing.require())(bytes, { animated: true, limitInputPixels: 100_000_000 }).metadata()
        }
      } else {
        const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.dataUrl!)
        if (!match) throw new CanvasError('invalid_canvas_video_clip')
        bytes = Buffer.from(match[2]!, 'base64')
        if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new CanvasError('canvas_image_too_large')
        metadata = await (await imageProcessing.require())(bytes, { animated: true, limitInputPixels: 100_000_000 }).metadata()
        if (!['png', 'jpeg', 'webp', 'gif'].includes(metadata.format ?? '') || !metadata.width || !metadata.height) throw new CanvasError('invalid_canvas_video_clip')
      }
      if (metadata?.format === 'gif' && (metadata.pages ?? 1) > 1) {
        if (!image.expandGif) throw new CanvasError('canvas_gif_expansion_required')
        const frameCount = metadata.pages!, width = metadata.width!, height = metadata.pageHeight ?? metadata.height!
        if (frameCount > 500 || width * height * frameCount > 100_000_000) throw new CanvasError('canvas_gif_timeline_too_large')
        const delays = Array.from({ length: frameCount }, (_, index) => Math.max(20, Math.round(metadata!.delay?.[index] ?? 100)))
        const frames = await this.gifTimelineFrames(sessionId, { location, path: bytes!, width, height, frameCount, delays, durationMs: delays.reduce((sum, delay) => sum + delay, 0) }, 0, input.language)
        if (!target.clips?.length && !added.length) loopCount = metadata.loop ?? 0
        added.push(...frames.clips.map(clip => ({ ...clip, title: sequenceClipTitle(title, clip.title) })))
      } else {
        if (metadata && ((metadata.pages ?? 1) > 1 || metadata.width! * metadata.height! > 20_000_000)) throw new CanvasError('invalid_canvas_video_clip')
        if (!source) {
          const output = await normalizeImportedImage(bytes!, metadata!)
          const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data: output.data, mimeType: output.mimeType, model: 'local-video-timeline', prompt: names.sequence })
          source = this.context.canvases.importImage(location, artifact.sourcePath).source
        }
        added.push({ id: randomUUID(), source, title, startMs: 0, durationMs: frameDuration })
      }
      if ((target.clips?.length ?? 0) + added.length > 120) throw new CanvasError('invalid_canvas_video_clips')
    }
    return this.context.wrap(() => {
      const latest = getTarget(this.context.canvases.get(location))
      if (JSON.stringify(latest.clips ?? []) !== originalClips || latest.loopCount !== target.loopCount) throw new CanvasError('canvas_video_timeline_changed')
      const clips = [...(latest.clips ?? [])]
      let durationMs = clips.reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
      for (const clip of added) { clips.push({ ...clip, startMs: durationMs }); durationMs += clip.durationMs }
      const operation = parseCanvasOperation({ type: 'node.update', nodeId: target.id, patch: { type: 'video', clips, durationMs, loopCount, empty: null } })
      const next = this.context.canvases.apply(location, operation)
      return { operation, document: next, node: next.nodes.find(node => node.id === target.id) as VideoCanvasNode }
    })
  }

  async exportVideoGif(sessionId: string, nodeId: string, language?: DesktopLocale) {
    const location = await this.context.location(sessionId)
    const document = this.context.wrap(() => this.context.canvases.get(location))
    const node = document.nodes.find((item): item is VideoCanvasNode => item.id === nodeId && item.type === 'video')
    if (!node?.clips?.length) throw new CanvasError('video_timeline_empty')
    const canvas = videoSequenceCanvas(node)
    const { width, height } = canvas
    if (width * height > 2_000_000) throw new CanvasError('video_gif_too_large')
    const boundaries = [...new Set([0, ...node.clips.flatMap(clip => [clip.startMs, clip.startMs + clip.durationMs])])].sort((a, b) => a - b)
    if (boundaries.length - 1 > 200 || width * height * (boundaries.length - 1) > 60_000_000) throw new CanvasError('video_gif_too_many_frames')
    const frames: Buffer[] = [], delays: number[] = []
    for (let index = 0; index < boundaries.length - 1; index++) {
      const start = boundaries[index]!, end = boundaries[index + 1]!
      if (end <= start) continue
      const active = [...node.clips].reverse().find(clip => clip.startMs <= start && clip.startMs + clip.durationMs > start)
      let frame: Buffer
      if (active) {
        const image = (await imageProcessing.require())(join(location.workspace, '.monkeyai/design', location.canvasId, active.source), { limitInputPixels: 20_000_000 })
        if (canvas.fit === 'cover') {
          const metadata = await image.metadata()
          const rotated = (metadata.orientation ?? 1) >= 5
          const crop = videoSequenceCrop(rotated ? metadata.height! : metadata.width!, rotated ? metadata.width! : metadata.height!, canvas)
          frame = await image.rotate().extract(crop).resize(width, height, { fit: 'cover' }).ensureAlpha().raw().toBuffer()
        } else frame = await image.rotate().resize(width, height, { fit: 'contain', background: '#00000000' }).ensureAlpha().raw().toBuffer()
      } else frame = Buffer.alloc(width * height * 4)
      frames.push(frame)
      delays.push(Math.max(10, Math.min(60_000, Math.round(end - start))))
    }
    if (!frames.length || frames.length > 200) throw new CanvasError('video_gif_too_many_frames')
    const data = await (await imageProcessing.require())(Buffer.concat(frames), { raw: { width, height: height * frames.length, channels: 4, pageHeight: height } }).gif({ delay: delays, loop: node.loopCount ?? 0 }).toBuffer()
    const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data, mimeType: 'image/gif', model: 'local-video-timeline', prompt: sequenceNames(language).exportGif })
    const imported = this.context.canvases.importImage(location, artifact.sourcePath)
    return { source: imported.source, bytes: data.length, width, height }
  }

  async exportUpload(sessionId: string, input: CanvasExportUploadRequest) {
    const location = await this.context.location(sessionId)
    if (input.action === 'begin') {
      this.context.canvases.get(location)
      return { uploadId: this.context.exportUploads.begin(sessionId, location, input.format, input.bytes, input.purpose) }
    }
    if (input.action === 'append') return { receivedBytes: this.context.exportUploads.append(sessionId, location, input.uploadId, input.offset, input.data) }
    if (input.action !== 'cancel') throw RequestError.invalidParams({ reason: 'invalid_canvas_export_upload' })
    this.context.exportUploads.cancel(sessionId, location, input.uploadId)
    return { cancelled: true }
  }

  async appendUploadBytes(sessionId: string, uploadId: string, offset: number, bytes: Buffer) {
    const location = await this.context.location(sessionId)
    return { receivedBytes: this.context.exportUploads.appendBytes(sessionId, location, uploadId, offset, bytes) }
  }

  async importVideo(sessionId: string, input: { groupId?: string; name: string; x: number; y: number; width: number; height: number; durationMs: number } & CanvasMediaImportSource) {
    const location = await this.context.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || !Number.isFinite(input.width) || !Number.isFinite(input.height) || !Number.isFinite(input.durationMs) || input.width <= 0 || input.height <= 0 || input.width > 16_384 || input.height > 16_384 || input.durationMs <= 0 || input.durationMs > 24 * 60 * 60 * 1000 || input.name.length > 255) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_import' })
    const place = (sourcePath: string) => {
      const scale = Math.min(1, 800 / input.width, 600 / input.height)
      return this.context.createVideo(sessionId, { sourcePath, title: input.name, ...groupMembership(input.groupId), x: input.x, y: input.y, width: Math.max(1, Math.round(input.width * scale)), height: Math.max(1, Math.round(input.height * scale)), durationMs: input.durationMs })
    }
    if (input.uploadId !== undefined) {
      if (input.dataUrl !== undefined) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_import' })
      return this.context.exportUploads.consume(sessionId, location, input.uploadId, 'video', place)
    }
    if (typeof input.dataUrl !== 'string' || input.dataUrl.length > 42 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_import' })
    const match = /^data:video\/(mp4|webm);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
    if (!match) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_import' })
    const bytes = Buffer.from(match[2]!, 'base64')
    if (!bytes.length || bytes.length > 30 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_video_too_large' })
    const mimeType = `video/${match[1]}` as 'video/mp4' | 'video/webm'
    const validSignature = mimeType === 'video/mp4'
      ? bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp'
      : bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
    if (!validSignature) throw RequestError.invalidParams({ reason: 'invalid_canvas_video_import' })
    const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data: bytes, mimeType, model: 'local-import', prompt: '拖入视频' })
    return place(artifact.sourcePath)
  }

  async importAudio(sessionId: string, input: { groupId?: string; name: string; x: number; y: number; durationMs: number } & CanvasMediaImportSource) {
    const location = await this.context.location(sessionId)
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || !Number.isFinite(input.durationMs) || input.durationMs <= 0 || input.durationMs > 24 * 60 * 60 * 1000 || input.name.length > 255) throw RequestError.invalidParams({ reason: 'invalid_canvas_audio_import' })
    const place = async (sourcePath: string) => this.context.wrap(() => {
      const document = this.context.canvases.get(location)
      const imported = this.context.canvases.importAudio(location, sourcePath)
      const display = preferredContainerSize(document, 'audio', 480, 112)
      const node: AudioCanvasNode = { id: randomUUID(), type: 'audio', ...groupMembership(input.groupId), source: imported.source, title: input.name.trim() || '音频', x: input.x, y: input.y, ...display, zIndex: document.nodes.length, durationMs: input.durationMs }
      avoidContainerOverlap(this.context.canvases.get(location), node)
      const operation = parseCanvasOperation({ type: 'node.create', node })
      return { operation, node, document: this.context.canvases.apply(location, operation) }
    })
    if (input.uploadId !== undefined) {
      if (input.dataUrl !== undefined) throw RequestError.invalidParams({ reason: 'invalid_canvas_audio_import' })
      return this.context.exportUploads.consume(sessionId, location, input.uploadId, 'audio', place)
    }
    if (typeof input.dataUrl !== 'string' || input.dataUrl.length > 42 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_audio_import' })
    const match = /^data:audio\/(mpeg|wav|mp4);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
    if (!match) throw RequestError.invalidParams({ reason: 'invalid_canvas_audio_import' })
    const bytes = Buffer.from(match[2]!, 'base64')
    if (!bytes.length || bytes.length > 30 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_audio_too_large' })
    const mimeType = `audio/${match[1]}` as 'audio/mpeg' | 'audio/wav' | 'audio/mp4'
    const validSignature = mimeType === 'audio/mpeg'
      ? bytes.subarray(0, 3).toString('ascii') === 'ID3' || bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0
      : mimeType === 'audio/wav'
        ? bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE'
        : bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp'
    if (!validSignature) throw RequestError.invalidParams({ reason: 'invalid_canvas_audio_import' })
    const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data: bytes, mimeType, model: 'local-import', prompt: '拖入音频' })
    return place(artifact.sourcePath)
  }

  async importExtractedMedia(sessionId: string, input: CanvasExtractedMediaImport) {
    const location = await this.context.location(sessionId)
    if ([input.x, input.y, input.width, input.height, input.durationMs].some(value => !Number.isFinite(value)) || input.width <= 0 || input.height <= 0 || input.width > 16_384 || input.height > 16_384 || input.durationMs <= 0 || input.durationMs > 24 * 60 * 60 * 1000 || typeof input.video?.name !== 'string' || typeof input.audio?.name !== 'string' || input.video.name.length > 255 || input.audio.name.length > 255) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
    return this.context.exportUploads.consume(sessionId, location, input.video.uploadId, 'video', videoPath =>
      this.context.exportUploads.consume(sessionId, location, input.audio.uploadId, 'audio', async audioPath => this.context.wrap(() => {
        const document = this.context.canvases.get(location)
        const files: string[] = []
        try {
          const importedVideo = this.context.canvases.importVideo(location, videoPath)
          files.push(importedVideo.absolutePath)
          const importedAudio = this.context.canvases.importAudio(location, audioPath)
          files.push(importedAudio.absolutePath)
          const scale = Math.min(1, 800 / input.width, 600 / input.height)
          const video: VideoCanvasNode = { id: randomUUID(), type: 'video', ...groupMembership(input.groupId), source: importedVideo.source, title: input.video.name.trim() || '视频', titleSource: 'user', x: input.x, y: input.y, ...preferredContainerSize(document, 'video', input.width * scale, input.height * scale), zIndex: document.nodes.length, durationMs: input.durationMs, trimStartMs: 0, trimEndMs: input.durationMs, parameters: { durationSeconds: input.durationMs / 1000 }, versions: [] }
          avoidContainerOverlap(document, video)
          const audio: AudioCanvasNode = { id: randomUUID(), type: 'audio', ...groupMembership(input.groupId), source: importedAudio.source, title: input.audio.name.trim() || '音频', x: video.x, y: video.y + video.height + 96, ...preferredContainerSize(document, 'audio', 480, 112), zIndex: document.nodes.length + 1, durationMs: input.durationMs }
          avoidContainerOverlap({ ...document, nodes: [...document.nodes, video] }, audio)
          const operation = parseCanvasOperation({ type: 'node.batch', operations: [{ type: 'node.create', node: video }, { type: 'node.create', node: audio }] })
          let next: CanvasDocument
          try { next = this.context.canvases.apply(location, operation) }
          catch (error) {
            // 落盘后的清理也可能报错；先恢复写入日志，不能删除已被文档引用的媒体。
            next = this.context.canvases.get(location)
            if (![video.id, audio.id].every(id => next.nodes.some(node => node.id === id))) throw error
          }
          return { operation, document: next, nodeIds: [video.id, audio.id] }
        } catch (error) {
          let document: CanvasDocument | undefined
          try { document = this.context.canvases.get(location) } catch { /* 无法确定写入状态时保留资源供日志恢复。 */ }
          if (document) for (const path of files) {
            const referenced = document.nodes.some(node => (node.type === 'video' || node.type === 'audio') && node.source && join(location.workspace, '.monkeyai/design', location.canvasId, node.source) === path)
            if (!referenced && realpathSync(join(path, '..')) === join(path, '..')) rmSync(path, { force: true })
          }
          throw error
        }
      }), 30 * 1024 * 1024), 30 * 1024 * 1024)
  }

  async importProjectSource(sessionId: string, input: { nodeId: string; kind: 'video' | 'audio' | 'image' } & ({ sourcePath: string; dataUrl?: never; uploadId?: never; name?: never } | (CanvasMediaImportSource & { name: string; sourcePath?: never }))): Promise<{ source: string }> {
    const location = await this.context.location(sessionId)
    const checkTarget = () => {
      const target = this.context.canvases.get(location).nodes.find(node => node.id === input.nodeId)
      const accepted = target?.type === 'media-project' ? target.projectKind === 'video' || input.kind === 'audio' : target?.type === 'video' && !target.empty && Boolean(target.source) && !target.clips?.length && input.kind === 'audio'
      if (!target || target.locked || !accepted) throw new CanvasError('invalid_canvas_media_project_target')
      this.context.activity.assertIdle(sessionId, [target.id])
    }
    this.context.wrap(checkTarget)
    const place = async (sourcePath: string) => this.context.wrap(() => {
      checkTarget()
      // 只准备工程资产，不创建容器或提前保存时间轴草稿。
      const imported = input.kind === 'video' ? this.context.canvases.importVideo(location, sourcePath)
        : input.kind === 'audio' ? this.context.canvases.importAudio(location, sourcePath)
          : this.context.canvases.importImage(location, sourcePath)
      return { source: imported.source }
    })
    if (input.uploadId !== undefined) {
      if (input.kind === 'image' || input.dataUrl !== undefined || input.sourcePath !== undefined || input.name.length > 255) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      return this.context.exportUploads.consume(sessionId, location, input.uploadId, input.kind, place, 30 * 1024 * 1024)
    }
    let sourcePath = input.sourcePath
    if (input.dataUrl !== undefined) {
      if (input.name.length > 255 || input.dataUrl.length > (input.kind === 'image' ? 14 : 42) * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      const match = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml)|video\/(?:mp4|webm)|audio\/(?:mpeg|wav|mp4));base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
      if (!match || !match[1]!.startsWith(`${input.kind}/`)) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      let data: Buffer = Buffer.from(match[2]!, 'base64')
      let mimeType = match[1]!
      if (!data.length || data.length > (input.kind === 'image' ? 10 : 30) * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_media_too_large' })
      if (input.kind === 'image' && mimeType === 'image/svg+xml') {
        // 图形素材只放行纯图形 SVG，脚本与外部引用会随 image/svg+xml 下发执行。
        if (!isSafeSvg(data)) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      } else if (input.kind === 'image') {
        try {
          const metadata = await (await imageProcessing.require())(data, { limitInputPixels: 20_000_000 }).metadata()
          if (!['png', 'jpeg', 'webp', 'gif'].includes(metadata.format ?? '') || !metadata.width || !metadata.height) throw new Error('unsupported_image')
          const normalized = await normalizeImportedImage(data, metadata)
          data = normalized.data; mimeType = normalized.mimeType
        } catch (error) {
          if (imageCapabilityFailure(error)) throw error
          throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
        }
      } else {
        const valid = mimeType.endsWith('/mp4') ? data.length >= 12 && data.subarray(4, 8).toString('ascii') === 'ftyp'
          : mimeType === 'video/webm' ? data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
            : mimeType === 'audio/wav' ? data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WAVE'
              : data.subarray(0, 3).toString('ascii') === 'ID3' || data.length >= 2 && data[0] === 0xff && (data[1]! & 0xe0) === 0xe0
        if (!valid) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      }
      this.context.wrap(checkTarget)
      sourcePath = (await new MediaArtifactStore(this.context.sessions).save(sessionId, { data, mimeType, model: 'local-import', prompt: '本地上传工程素材' })).sourcePath
    }
    return place(sourcePath!)
  }

  async appendMediaProject(sessionId: string, input: { nodeId: string; kind: 'video' | 'audio'; name: string; durationMs: number } & CanvasMediaImportSource) {
    const location = await this.context.location(sessionId)
    if (!input.nodeId || !Number.isFinite(input.durationMs) || input.durationMs <= 0 || input.durationMs > 24 * 60 * 60 * 1000 || input.name.length > 255) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
    const place = async (sourcePath: string) => this.context.wrap(() => {
      const document = this.context.canvases.get(location)
      const target = document.nodes.find((node): node is MediaProjectCanvasNode => node.id === input.nodeId && node.type === 'media-project')
      if (!target || target.locked || target.projectKind === 'audio' && input.kind !== 'audio') throw new CanvasError('invalid_canvas_media_project_target')
      const imported = input.kind === 'video' ? this.context.canvases.importVideo(location, sourcePath) : this.context.canvases.importAudio(location, sourcePath)
      const tracks = target.tracks.map(track => ({ ...track, clips: [...track.clips] }))
      let track = tracks.find(candidate => candidate.kind === input.kind && !candidate.locked)
      if (!track) {
        if (tracks.length >= 16) throw new CanvasError('canvas_media_tracks_full')
        track = { id: randomUUID(), kind: input.kind, name: `${input.kind === 'video' ? '视频' : '音频'}轨道 ${tracks.filter(candidate => candidate.kind === input.kind).length + 1}`, clips: [] }
        tracks.push(track)
      }
      const startMs = track.clips.reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
      const clip: MediaProjectMediaClip = { id: randomUUID(), kind: input.kind, source: imported.source, title: input.name.trim() || (input.kind === 'video' ? '视频' : '音频'), startMs, durationMs: input.durationMs, sourceStartMs: 0, sourceEndMs: input.durationMs, ...(input.kind === 'audio' ? { volume: 1 } : {}) }
      track.clips.push(clip)
      const durationMs = tracks.flatMap(candidate => candidate.clips).reduce((end, candidate) => Math.max(end, candidate.startMs + candidate.durationMs), 0)
      const operation = parseCanvasOperation({ type: 'node.update', nodeId: target.id, patch: { type: 'media-project', tracks, durationMs } })
      const next = this.context.canvases.apply(location, operation)
      return { operation, document: next, node: next.nodes.find(node => node.id === target.id) as MediaProjectCanvasNode, clip }
    })
    if (input.uploadId !== undefined) {
      if (input.dataUrl !== undefined) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
      return this.context.exportUploads.consume(sessionId, location, input.uploadId, input.kind, place, 30 * 1024 * 1024)
    }
    if (typeof input.dataUrl !== 'string' || input.dataUrl.length > 42 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
    const match = input.kind === 'video'
      ? /^data:video\/(mp4|webm);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
      : /^data:audio\/(mpeg|wav|mp4);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl)
    if (!match) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
    const bytes = Buffer.from(match[2]!, 'base64')
    if (!bytes.length || bytes.length > 30 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_media_too_large' })
    const subtype = match[1]!
    const validSignature = input.kind === 'video'
      ? subtype === 'mp4' ? bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp' : bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
      : subtype === 'mpeg' ? bytes.subarray(0, 3).toString('ascii') === 'ID3' || bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0
        : subtype === 'wav' ? bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE'
          : bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp'
    if (!validSignature) throw RequestError.invalidParams({ reason: 'invalid_canvas_media_clip' })
    const mimeType = `${input.kind}/${subtype}` as 'video/mp4' | 'video/webm' | 'audio/mpeg' | 'audio/wav' | 'audio/mp4'
    const artifact = await new MediaArtifactStore(this.context.sessions).save(sessionId, { data: bytes, mimeType, model: 'local-import', prompt: `拖入${input.kind === 'video' ? '视频' : '音频'}工程` })
    return place(artifact.sourcePath)
  }
}
