// [INPUT]: 依赖画布协议、命令观察版本和共享 atomicWrite。
// [OUTPUT]: 提供 CanvasStore，保存画布、产物及可恢复批次；合成导出用可写句柄同步后原子替换。
// [POS]: 画布文件存储边界；保存前校验节点和版本；原子提交单调推进 revision，冲突保留既有内容。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { checkCanvasRevision, committedCanvasRevision } from './command-context.ts'
import { atomicWrite } from '../atomic-file.ts'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { MAX_HTML_ARTIFACT_BYTES } from '@monkeyai/protocol/html-artifact'
import { VIDEO_AUDIO_MAX_TRACKS, type VideoAudioTrack, parseProduction } from '@monkeyai/protocol'
import { synchronizeStoryboardEdits } from './storyboard-edits.ts'
import { VIDEO_SEQUENCE_MAX_EDGE, MAX_IMAGE_MARKUPS, MAX_IMAGE_MARKUP_POINTS, MAX_IMAGE_MARKUP_TEXT, MAX_MEDIA_PROJECT_MASKS, MEDIA_PROJECT_VOLUME_KEYFRAME_LIMIT, MEDIA_PROJECT_BLEND_MODES, type MediaProjectBlendMode, MEDIA_PROJECT_EFFECT_PARAMETERS, DESIGN_CANVAS_SCHEMA_VERSION, MAX_CANVAS_BATCH_OPERATIONS, MAX_CANVAS_GROUP_MEMBERS, type CanvasDocument, type CanvasNode, type CanvasNodePatch, type CanvasOperation, type CanvasTextStyle, type ImageMarkup, type MediaProjectClip, type MediaProjectTrack, type VideoCanvasVersion, type VideoColorGrading, type VideoGenerationParameters, type VideoTimelineClip, type VideoSequenceCanvas, type VideoSubtitle, type VideoWatermark, type MediaProjectTextStyle } from '@monkeyai/protocol'

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/
// 错误包含完整文件路径和原因链，不能再受文件名级别的 255 字符上限限制。
const MAX_COMPOSITE_ERROR_LENGTH = 20_000
const COMMON_PATCH_KEYS = new Set(['type', 'x', 'y', 'width', 'height', 'zIndex', 'title', 'locked', 'hidden', 'groupId'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm'])
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a'])
// 与协议里的 MediaProjectEffectKind / MediaProjectTransitionKind 保持一致，改动需同步。
const MEDIA_PROJECT_EFFECT_KINDS = new Set(['brightness', 'contrast', 'saturation', 'warm', 'cool', 'vintage', 'mono', 'invert', 'blur', 'sharpen', 'grain', 'vignette', 'glow', 'motion-blur', 'radial-blur', 'chromatic', 'shadow'])
const MEDIA_PROJECT_TRANSITION_KINDS = new Set(['cross-dissolve', 'fade-black', 'fade-white', 'wipe', 'slide', 'push', 'zoom'])

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export class CanvasError extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(reason)
    this.name = 'CanvasError'
    this.reason = reason
  }
}

function fail(reason: string): never {
  throw new CanvasError(reason)
}

function validId(value: unknown, reason = 'invalid_canvas_id'): asserts value is string {
  if (typeof value !== 'string' || !ID_RE.test(value)) fail(reason)
}

function finite(value: unknown, reason: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(reason)
}

function positive(value: unknown, reason: string): asserts value is number {
  finite(value, reason)
  if (value <= 0) fail(reason)
}

function unit(value: unknown, reason: string): asserts value is number {
  finite(value, reason)
  if (value < 0 || value > 1) fail(reason)
}

function parseCrop(value: unknown): { x: number; y: number; width: number; height: number } {
  if (!record(value)) fail('invalid_canvas_image_crop')
  unit(value.x, 'invalid_canvas_image_crop')
  unit(value.y, 'invalid_canvas_image_crop')
  positive(value.width, 'invalid_canvas_image_crop')
  positive(value.height, 'invalid_canvas_image_crop')
  if (value.width > 1 || value.height > 1 || value.x + value.width > 1.000001 || value.y + value.height > 1.000001) fail('invalid_canvas_image_crop')
  return { x: value.x, y: value.y, width: value.width, height: value.height }
}

const MARKUP_COLOR = /^#[0-9a-fA-F]{6}$/
const MARKUP_KINDS = new Set(['brush', 'rectangle', 'ellipse', 'line', 'arrow', 'text'])

function markupNumber(value: unknown, min: number, max: number): number {
  finite(value, 'invalid_canvas_image_markup')
  if (value < min || value > max) fail('invalid_canvas_image_markup')
  return value
}

function markupPoint(value: unknown): { x: number; y: number } {
  if (!record(value) || Object.keys(value).some(key => key !== 'x' && key !== 'y')) fail('invalid_canvas_image_markup')
  return { x: markupNumber(value.x, -1, 2), y: markupNumber(value.y, -1, 2) }
}

function parseImageMarkups(value: unknown): ImageMarkup[] {
  if (!Array.isArray(value) || value.length > MAX_IMAGE_MARKUPS) fail('invalid_canvas_image_markup')
  const ids = new Set<string>()
  return value.map(item => {
    if (!record(item) || !MARKUP_KINDS.has(String(item.kind))) fail('invalid_canvas_image_markup')
    validId(item.id, 'invalid_canvas_image_markup')
    if (ids.has(item.id)) fail('invalid_canvas_image_markup')
    ids.add(item.id)
    if (typeof item.color !== 'string' || !MARKUP_COLOR.test(item.color)) fail('invalid_canvas_image_markup')
    if (item.kind === 'brush') {
      if (Object.keys(item).some(key => !['id', 'kind', 'color', 'size', 'opacity', 'points'].includes(key)) || !Array.isArray(item.points) || item.points.length < 1 || item.points.length > MAX_IMAGE_MARKUP_POINTS) fail('invalid_canvas_image_markup')
      return { id: item.id, kind: 'brush', color: item.color, size: markupNumber(item.size, 0.002, 0.25), opacity: markupNumber(item.opacity, 0, 1), points: item.points.map(markupPoint) }
    }
    if (item.kind === 'text') {
      if (Object.keys(item).some(key => !['id', 'kind', 'color', 'x', 'y', 'width', 'height', 'text', 'fontSize', 'fontWeight'].includes(key))) fail('invalid_canvas_image_markup')
      if (typeof item.text !== 'string' || !item.text.trim() || item.text.length > MAX_IMAGE_MARKUP_TEXT || /[\u0000-\u001f]/.test(item.text)) fail('invalid_canvas_image_markup')
      if (![400, 600, 700].includes(item.fontWeight as number)) fail('invalid_canvas_image_markup')
      return { id: item.id, kind: 'text', color: item.color, x: markupNumber(item.x, -0.5, 1.5), y: markupNumber(item.y, -0.5, 1.5), width: markupNumber(item.width, 0.04, 1), height: markupNumber(item.height, 0.03, 1), text: item.text, fontSize: markupNumber(item.fontSize, 0.02, 0.3), fontWeight: item.fontWeight as 400 | 600 | 700 }
    }
    if (Object.keys(item).some(key => !['id', 'kind', 'color', 'strokeWidth', 'x', 'y', 'width', 'height'].includes(key))) fail('invalid_canvas_image_markup')
    const width = markupNumber(item.width, -2, 2)
    const height = markupNumber(item.height, -2, 2)
    if ((item.kind === 'rectangle' || item.kind === 'ellipse') && (width < 0.005 || height < 0.005)) fail('invalid_canvas_image_markup')
    if ((item.kind === 'line' || item.kind === 'arrow') && Math.hypot(width, height) < 0.005) fail('invalid_canvas_image_markup')
    return { id: item.id, kind: item.kind as 'rectangle' | 'ellipse' | 'line' | 'arrow', color: item.color, strokeWidth: markupNumber(item.strokeWidth, 0.002, 0.25), x: markupNumber(item.x, -1, 2), y: markupNumber(item.y, -1, 2), width, height }
  })
}

function parseMask(value: unknown): Array<{ x: number; y: number }> {
  if (!Array.isArray(value) || value.length < 3 || value.length > 256) fail('invalid_canvas_image_mask')
  return value.map(point => {
    if (!record(point)) fail('invalid_canvas_image_mask')
    unit(point.x, 'invalid_canvas_image_mask')
    unit(point.y, 'invalid_canvas_image_mask')
    return { x: point.x, y: point.y }
  })
}

function safeInteger(value: unknown, reason: string): asserts value is number {
  if (!Number.isSafeInteger(value)) fail(reason)
}

function parseVideoParameters(value: unknown): VideoGenerationParameters {
  if (!record(value) || Object.keys(value).some(key => !['model', 'aspectRatio', 'resolution', 'durationSeconds', 'generateAudio', 'seed', 'fps'].includes(key))) fail('invalid_canvas_video_parameters')
  for (const key of ['model', 'aspectRatio', 'resolution'] as const) if (value[key] !== undefined && (typeof value[key] !== 'string' || value[key].length > 200)) fail('invalid_canvas_video_parameters')
  if (value.durationSeconds !== undefined) positive(value.durationSeconds, 'invalid_canvas_video_parameters')
  if (value.fps !== undefined) positive(value.fps, 'invalid_canvas_video_parameters')
  if (value.generateAudio !== undefined && typeof value.generateAudio !== 'boolean') fail('invalid_canvas_video_parameters')
  if (value.seed !== undefined && !Number.isSafeInteger(value.seed)) fail('invalid_canvas_video_parameters')
  return value as VideoGenerationParameters
}

function parseVideoColorGrading(value: unknown): VideoColorGrading {
  const reason = 'invalid_canvas_video_color_grading'
  const signed = ['vibrance', 'saturation', 'temperature', 'tint', 'hue', 'brightness', 'exposure', 'contrast', 'blacks', 'whites', 'highlights', 'shadows', 'clarity', 'vignette']
  const unsigned = ['lutIntensity', 'sharpen', 'smooth', 'blur', 'grain', 'atmosphere', 'bloom', 'dehaze']
  if (!record(value) || Object.keys(value).some(key => ![...signed, ...unsigned, 'lut'].includes(key))) fail(reason)
  for (const key of [...signed, ...unsigned]) {
    const number = value[key]
    finite(number, reason)
    if (number < (signed.includes(key) ? -100 : 0) || number > 100) fail(reason)
  }
  if (value.lut !== undefined) {
    const lut = value.lut
    if (!record(lut) || Object.keys(lut).some(key => !['name', 'size', 'domainMin', 'domainMax', 'data'].includes(key))) fail(reason)
    if (typeof lut.name !== 'string' || !lut.name || lut.name.length > 200) fail(reason)
    if (typeof lut.size !== 'number' || !Number.isInteger(lut.size) || lut.size < 2 || lut.size > 64) fail(reason)
    for (const domain of [lut.domainMin, lut.domainMax]) {
      if (!Array.isArray(domain) || domain.length !== 3 || domain.some(item => typeof item !== 'number' || !Number.isFinite(item) || Math.abs(item) > 16)) fail(reason)
    }
    const min = lut.domainMin as number[], max = lut.domainMax as number[]
    if (min.some((item, index) => item >= max[index]!)) fail(reason)
    if (!Array.isArray(lut.data) || lut.data.length !== lut.size ** 3 * 3 || lut.data.some(item => typeof item !== 'number' || !Number.isFinite(item) || Math.abs(item) > 16)) fail(reason)
  }
  return value as unknown as VideoColorGrading
}

function parseVideoWatermark(value: unknown): VideoWatermark {
  const keys = ['text', 'fontFamily', 'fontWeight', 'fontSize', 'color', 'opacity', 'rotation', 'layout', 'position', 'spacing', 'shadow']
  if (!record(value) || Object.keys(value).some(key => !keys.includes(key))) fail('invalid_canvas_video_watermark')
  if (typeof value.text !== 'string' || !value.text.trim() || value.text.length > 200) fail('invalid_canvas_video_watermark')
  if (typeof value.fontFamily !== 'string' || !value.fontFamily || value.fontFamily.length > 100) fail('invalid_canvas_video_watermark')
  if (!['regular', 'medium', 'semibold', 'bold'].includes(String(value.fontWeight))) fail('invalid_canvas_video_watermark')
  positive(value.fontSize, 'invalid_canvas_video_watermark')
  if (value.fontSize > 200 || typeof value.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.color)) fail('invalid_canvas_video_watermark')
  unit(value.opacity, 'invalid_canvas_video_watermark')
  finite(value.rotation, 'invalid_canvas_video_watermark')
  if (value.rotation < -180 || value.rotation > 180 || (value.layout !== 'single' && value.layout !== 'tiled')) fail('invalid_canvas_video_watermark')
  if (value.position !== undefined && !['top-left', 'top-center', 'top-right', 'middle-left', 'center', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'].includes(value.position as string)) fail('invalid_canvas_video_watermark')
  finite(value.spacing, 'invalid_canvas_video_watermark')
  if (value.spacing < 0 || value.spacing > 400 || typeof value.shadow !== 'boolean') fail('invalid_canvas_video_watermark')
  return value as unknown as VideoWatermark
}

function parseVideoAudioTracks(value: unknown): VideoAudioTrack[] {
  const reason = 'invalid_canvas_video_audio_tracks'
  if (!Array.isArray(value) || value.length > VIDEO_AUDIO_MAX_TRACKS) fail(reason)
  const ids = new Set<string>()
  return value.map(item => {
    if (!record(item) || Object.keys(item).some(key => !['id', 'source', 'title', 'startMs', 'sourceStartMs', 'sourceEndMs', 'sourceDurationMs', 'volume', 'muted'].includes(key))) fail(reason)
    validId(item.id, reason)
    if (ids.has(item.id)) fail(reason)
    ids.add(item.id)
    relativePath(item.source, 'assets/audio/', reason)
    if (item.title !== undefined && (typeof item.title !== 'string' || item.title.length > 255)) fail(reason)
    for (const key of ['startMs', 'sourceStartMs', 'sourceEndMs', 'sourceDurationMs'] as const) { finite(item[key], reason); if (item[key] < 0 || item[key] > 86_400_000) fail(reason) }
    if (Number(item.sourceEndMs) <= Number(item.sourceStartMs) || Number(item.sourceEndMs) > Number(item.sourceDurationMs) || Number(item.startMs) + Number(item.sourceEndMs) - Number(item.sourceStartMs) > 86_400_000) fail(reason)
    finite(item.volume, reason)
    if (item.volume < 0 || item.volume > 2 || item.muted !== undefined && typeof item.muted !== 'boolean') fail(reason)
    return { ...item } as unknown as VideoAudioTrack
  })
}

function parseVideoSubtitles(value: unknown): VideoSubtitle[] {
  const reason = 'invalid_canvas_video_subtitles'
  if (!Array.isArray(value) || value.length > 50) fail(reason)
  const ids = new Set<string>()
  return value.map(item => {
    if (!record(item) || Object.keys(item).some(key => !['id', 'text', 'x', 'y', 'fontFamily', 'fontSize', 'fontWeight', 'color', 'backgroundColor', 'startMs', 'endMs'].includes(key))) fail(reason)
    validId(item.id, reason)
    if (ids.has(item.id)) fail(reason)
    ids.add(item.id)
    if (typeof item.text !== 'string' || !item.text.trim() || item.text.length > 500) fail(reason)
    unit(item.x, reason); unit(item.y, reason)
    if (typeof item.fontFamily !== 'string' || !item.fontFamily.trim() || item.fontFamily.length > 100) fail(reason)
    finite(item.fontSize, reason)
    if (item.fontSize < 12 || item.fontSize > 160) fail(reason)
    safeInteger(item.fontWeight, reason)
    if (item.fontWeight < 100 || item.fontWeight > 900) fail(reason)
    for (const color of [item.color, ...(item.backgroundColor === undefined ? [] : [item.backgroundColor])]) if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) fail(reason)
    finite(item.startMs, reason)
    if (item.startMs < 0 || item.startMs >= 86_400_000) fail(reason)
    if (item.endMs !== undefined) { finite(item.endMs, reason); if (item.endMs <= item.startMs || item.endMs > 86_400_000) fail(reason) }
    return { ...item } as unknown as VideoSubtitle
  })
}

function parseVideoSequenceCanvas(value: unknown): VideoSequenceCanvas {
  const reason = 'invalid_canvas_video_sequence_canvas'
  if (!record(value) || Object.keys(value).some(key => !['width', 'height', 'fit', 'positionX', 'positionY'].includes(key))) fail(reason)
  for (const key of ['width', 'height'] as const) {
    if (typeof value[key] !== 'number' || !Number.isSafeInteger(value[key]) || value[key] < 1 || value[key] > VIDEO_SEQUENCE_MAX_EDGE) fail(reason)
  }
  if (value.fit !== 'contain' && value.fit !== 'cover') fail(reason)
  unit(value.positionX, reason); unit(value.positionY, reason)
  return { width: value.width as number, height: value.height as number, fit: value.fit, positionX: value.positionX, positionY: value.positionY }
}

function parseVideoClips(value: unknown): VideoTimelineClip[] {
  if (!Array.isArray(value) || value.length > 120) fail('invalid_canvas_video_clips')
  const ids = new Set<string>()
  return value.map(item => {
    if (!record(item) || Object.keys(item).some(key => !['id', 'source', 'title', 'startMs', 'durationMs'].includes(key))) fail('invalid_canvas_video_clips')
    validId(item.id, 'invalid_canvas_video_clips')
    if (ids.has(item.id)) fail('invalid_canvas_video_clips')
    ids.add(item.id)
    relativePath(item.source, 'assets/images/', 'invalid_canvas_video_clips')
    if (item.title !== undefined && (typeof item.title !== 'string' || item.title.length > 255)) fail('invalid_canvas_video_clips')
    finite(item.startMs, 'invalid_canvas_video_clips')
    positive(item.durationMs, 'invalid_canvas_video_clips')
    if (item.startMs < 0 || item.startMs + item.durationMs > 24 * 60 * 60 * 1000) fail('invalid_canvas_video_clips')
    return { id: item.id, source: item.source, ...(item.title === undefined ? {} : { title: item.title }), startMs: item.startMs, durationMs: item.durationMs } as VideoTimelineClip
  })
}

function parseVideoVersions(value: unknown): VideoCanvasVersion[] {
  if (!Array.isArray(value) || value.length > 50) fail('invalid_canvas_video_versions')
  return value.map(item => {
    if (!record(item) || Object.keys(item).some(key => !['id', 'source', 'createdAt', 'action', 'durationMs', 'trimStartMs', 'trimEndMs', 'parameters', 'colorGrading', 'subtitles', 'audioTracks'].includes(key))) fail('invalid_canvas_video_versions')
    validId(item.id, 'invalid_canvas_video_versions')
    relativePath(item.source, 'assets/videos/', 'invalid_canvas_video_versions')
    finite(item.createdAt, 'invalid_canvas_video_versions')
    if (item.action !== 'generated' && item.action !== 'trimmed' && item.action !== 'restored') fail('invalid_canvas_video_versions')
    if (item.durationMs !== undefined) positive(item.durationMs, 'invalid_canvas_video_versions')
    if (item.trimStartMs !== undefined) { finite(item.trimStartMs, 'invalid_canvas_video_versions'); if (item.trimStartMs < 0) fail('invalid_canvas_video_versions') }
    if (item.trimEndMs !== undefined) positive(item.trimEndMs, 'invalid_canvas_video_versions')
    if (item.trimStartMs !== undefined && item.trimEndMs !== undefined && item.trimStartMs >= item.trimEndMs) fail('invalid_canvas_video_versions')
    return { id: item.id, source: item.source, createdAt: item.createdAt, action: item.action, ...(item.durationMs === undefined ? {} : { durationMs: item.durationMs }), ...(item.trimStartMs === undefined ? {} : { trimStartMs: item.trimStartMs }), ...(item.trimEndMs === undefined ? {} : { trimEndMs: item.trimEndMs }), ...(item.parameters === undefined ? {} : { parameters: parseVideoParameters(item.parameters) }), ...(item.colorGrading === undefined ? {} : { colorGrading: parseVideoColorGrading(item.colorGrading) }), ...(item.subtitles === undefined ? {} : { subtitles: parseVideoSubtitles(item.subtitles) }), ...(item.audioTracks === undefined ? {} : { audioTracks: parseVideoAudioTracks(item.audioTracks) }) } as VideoCanvasVersion
  })
}

function parseTextStyle(value: Record<string, unknown>, partial = false): Partial<CanvasTextStyle> {
  const result: Partial<CanvasTextStyle> = {}
  const required = <T>(key: keyof CanvasTextStyle, check: (candidate: unknown) => candidate is T) => {
    const candidate = value[key]
    if (candidate === undefined && partial) return
    if (!check(candidate)) fail('invalid_canvas_text_style')
    ;(result as Record<string, unknown>)[key] = candidate
  }
  required('fontFamily', (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0 && candidate.length <= 100)
  required('fontSize', (candidate): candidate is number => typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0 && candidate <= 500)
  required('fontWeight', (candidate): candidate is number => typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 100 && candidate <= 900)
  required('color', (candidate): candidate is string => typeof candidate === 'string' && /^#[0-9a-fA-F]{6}$/.test(candidate))
  required('textAlign', (candidate): candidate is CanvasTextStyle['textAlign'] => candidate === 'left' || candidate === 'center' || candidate === 'right')
  required('lineHeight', (candidate): candidate is number => typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0.5 && candidate <= 5)
  required('letterSpacing', (candidate): candidate is number => typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= -20 && candidate <= 100)
  if (value.backgroundColor !== undefined && value.backgroundColor !== null) {
    if (typeof value.backgroundColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.backgroundColor)) fail('invalid_canvas_text_style')
    result.backgroundColor = value.backgroundColor
  }
  if (value.opacity !== undefined) { unit(value.opacity, 'invalid_canvas_text_style'); result.opacity = value.opacity }
  return result
}

function parseMediaProjectTextStyle(value: Record<string, unknown>): MediaProjectTextStyle {
  const result = parseTextStyle({ ...value, backgroundColor: undefined }) as MediaProjectTextStyle
  if (value.backgroundColor !== undefined && value.backgroundColor !== null) {
    if (typeof value.backgroundColor !== 'string' || !/^(?:#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?|transparent)$/.test(value.backgroundColor)) fail('invalid_canvas_text_style')
    result.backgroundColor = value.backgroundColor
  }
  for (const key of ['fontStyle', 'textDecoration'] as const) if (value[key] !== undefined) {
    if (typeof value[key] !== 'string' || !(key === 'fontStyle' ? ['normal', 'italic'] : ['none', 'underline']).includes(value[key])) fail('invalid_canvas_text_style')
    ;(result as unknown as Record<string, unknown>)[key] = value[key]
  }
  for (const key of ['strokeColor', 'shadowColor'] as const) if (value[key] !== undefined) {
    if (typeof value[key] !== 'string' || !(key === 'strokeColor' ? /^#[0-9a-fA-F]{6}$/ : /^(?:#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?|transparent)$/).test(value[key])) fail('invalid_canvas_text_style')
    result[key] = value[key]
  }
  for (const [key, min, max] of [['strokeWidth', 0, 20], ['shadowOffsetX', -50, 50], ['shadowOffsetY', -50, 50], ['shadowBlur', 0, 50], ['scaleX', 0, 3], ['scaleY', 0, 3]] as const) if (value[key] !== undefined) {
    if (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || value[key] < min || value[key] > max) fail('invalid_canvas_text_style')
    result[key] = value[key]
  }
  // 面板以像素偏移编辑；最小 1px 工程也须容纳原版 ±1920/±1080px 范围。
  for (const key of ['x', 'y'] as const) if (value[key] !== undefined) {
    if (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || value[key] < (key === 'x' ? -1920 : -1080) || value[key] > (key === 'x' ? 1921 : 1081)) fail('invalid_canvas_text_style')
    result[key] = value[key]
  }
  if (value.rotation !== undefined) {
    if (typeof value.rotation !== 'number' || !Number.isFinite(value.rotation)) fail('invalid_canvas_text_style')
    result.rotation = value.rotation
  }
  return result
}

function parseMediaProjectBlending(clip: Record<string, unknown>): { blendMode?: MediaProjectBlendMode; blendOpacity?: number } {
  const result: { blendMode?: MediaProjectBlendMode; blendOpacity?: number } = {}
  if (clip.kind === 'audio' && (clip.blendMode !== undefined || clip.blendOpacity !== undefined)) fail('invalid_canvas_media_clips')
  if (clip.blendMode !== undefined) {
    if (typeof clip.blendMode !== 'string' || !MEDIA_PROJECT_BLEND_MODES.includes(clip.blendMode as MediaProjectBlendMode)) fail('invalid_canvas_media_clips')
    result.blendMode = clip.blendMode as MediaProjectBlendMode
  }
  if (clip.blendOpacity !== undefined) {
    if (typeof clip.blendOpacity !== 'number' || !Number.isFinite(clip.blendOpacity) || clip.blendOpacity < 0 || clip.blendOpacity > 100) fail('invalid_canvas_media_clips')
    result.blendOpacity = clip.blendOpacity
  }
  return result
}

function parseProjectTracks(value: unknown, projectKind: unknown): MediaProjectTrack[] {
  if (!Array.isArray(value) || value.length > 16) fail('invalid_canvas_media_tracks')
  const trackIds = new Set<string>(), clipIds = new Set<string>()
  return value.map(candidate => {
    if (!record(candidate) || Object.keys(candidate).some(key => !['id', 'kind', 'name', 'muted', 'hidden', 'locked', 'clips'].includes(key))) fail('invalid_canvas_media_tracks')
    validId(candidate.id, 'invalid_canvas_media_tracks')
    if (trackIds.has(candidate.id)) fail('invalid_canvas_media_tracks')
    trackIds.add(candidate.id)
    if (candidate.kind !== 'video' && candidate.kind !== 'audio' && candidate.kind !== 'text' && candidate.kind !== 'subtitle') fail('invalid_canvas_media_tracks')
    if (projectKind === 'audio' && candidate.kind !== 'audio') fail('invalid_canvas_media_tracks')
    if (typeof candidate.name !== 'string' || !candidate.name.trim() || candidate.name.length > 80) fail('invalid_canvas_media_tracks')
    for (const key of ['muted', 'hidden', 'locked'] as const) if (candidate[key] !== undefined && typeof candidate[key] !== 'boolean') fail('invalid_canvas_media_tracks')
    if (!Array.isArray(candidate.clips) || candidate.clips.length > 200) fail('invalid_canvas_media_clips')
    const clips = candidate.clips.map((clip): MediaProjectClip => {
      if (!record(clip)) fail('invalid_canvas_media_clips')
      validId(clip.id, 'invalid_canvas_media_clips')
      if (clipIds.has(clip.id)) fail('invalid_canvas_media_clips')
      clipIds.add(clip.id)
      finite(clip.startMs, 'invalid_canvas_media_clips')
      positive(clip.durationMs, 'invalid_canvas_media_clips')
      if (clip.startMs < 0 || clip.startMs + clip.durationMs > 24 * 60 * 60 * 1000) fail('invalid_canvas_media_clips')
      const blending = parseMediaProjectBlending(clip)
      if (clip.kind === 'text') {
        if (candidate.kind !== 'text' && candidate.kind !== 'subtitle' || Object.keys(clip).some(key => !['id', 'kind', 'text', 'startMs', 'durationMs', 'style', 'blendMode', 'blendOpacity'].includes(key)) || typeof clip.text !== 'string' || !clip.text.trim() || clip.text.length > 2_000 || !record(clip.style)) fail('invalid_canvas_media_clips')
        return { id: clip.id, kind: 'text', text: clip.text, startMs: clip.startMs, durationMs: clip.durationMs, style: parseMediaProjectTextStyle(clip.style), ...blending }
      }
      if (clip.kind !== 'video' && clip.kind !== 'audio' && clip.kind !== 'image') fail('invalid_canvas_media_clips')
      if ((candidate.kind === 'video' && clip.kind !== 'video' && clip.kind !== 'image') || (candidate.kind === 'audio' && clip.kind !== 'audio') || (candidate.kind === 'text' || candidate.kind === 'subtitle')) fail('invalid_canvas_media_clips')
      if (Object.keys(clip).some(key => !['id', 'kind', 'source', 'title', 'startMs', 'durationMs', 'sourceStartMs', 'sourceEndMs', 'volume', 'volumeKeyframes', 'speed', 'reversed', 'speedRamp', 'effects', 'transform', 'colorGrading', 'subtitles', 'audioTracks', 'transition', 'blendMode', 'blendOpacity', 'chromaKey', 'masks'].includes(key))) fail('invalid_canvas_media_clips')
      relativePath(clip.source, clip.kind === 'video' || clip.kind === 'audio' && typeof clip.source === 'string' && clip.source.startsWith('assets/videos/') ? 'assets/videos/' : clip.kind === 'audio' ? 'assets/audio/' : 'assets/images/', 'invalid_canvas_media_clips')
      if (clip.title !== undefined && (typeof clip.title !== 'string' || clip.title.length > 255)) fail('invalid_canvas_media_clips')
      if (clip.sourceStartMs !== undefined) { finite(clip.sourceStartMs, 'invalid_canvas_media_clips'); if (clip.sourceStartMs < 0) fail('invalid_canvas_media_clips') }
      if (clip.sourceEndMs !== undefined) positive(clip.sourceEndMs, 'invalid_canvas_media_clips')
      if (clip.sourceStartMs !== undefined && clip.sourceEndMs !== undefined && clip.sourceStartMs >= clip.sourceEndMs) fail('invalid_canvas_media_clips')
      if (clip.volume !== undefined && (typeof clip.volume !== 'number' || !Number.isFinite(clip.volume) || clip.volume < 0 || clip.volume > 2)) fail('invalid_canvas_media_clips')
      if (clip.volumeKeyframes !== undefined) {
        if (clip.kind === 'image' || !Array.isArray(clip.volumeKeyframes) || clip.volumeKeyframes.length > MEDIA_PROJECT_VOLUME_KEYFRAME_LIMIT) fail('invalid_canvas_media_clips')
        const pointIds = new Set<string>(), times = new Set<number>()
        for (const point of clip.volumeKeyframes) {
          if (!record(point) || Object.keys(point).some(key => !['id', 'timeMs', 'volume'].includes(key))) fail('invalid_canvas_media_clips')
          validId(point.id, 'invalid_canvas_media_clips')
          if (pointIds.has(point.id)) fail('invalid_canvas_media_clips')
          pointIds.add(point.id)
          finite(point.timeMs, 'invalid_canvas_media_clips')
          finite(point.volume, 'invalid_canvas_media_clips')
          if (point.timeMs < 0 || point.timeMs > clip.durationMs || point.volume < 0 || point.volume > 2) fail('invalid_canvas_media_clips')
          if (times.has(point.timeMs)) fail('invalid_canvas_media_clips')
          times.add(point.timeMs)
        }
      }
      if (clip.speed !== undefined && (typeof clip.speed !== 'number' || !Number.isFinite(clip.speed) || clip.speed < .1 || clip.speed > 100)) fail('invalid_canvas_media_clips')
      if (clip.reversed !== undefined && typeof clip.reversed !== 'boolean') fail('invalid_canvas_media_clips')
      if (clip.speedRamp !== undefined) {
        const ramp = clip.speedRamp
        if (!record(ramp) || Object.keys(ramp).some(key => !['originalDuration', 'keyframes', 'freezeFrames', 'pitchCorrection'].includes(key))) fail('invalid_canvas_media_clips')
        if (typeof ramp.originalDuration !== 'number' || !Number.isFinite(ramp.originalDuration) || ramp.originalDuration <= 0 || ramp.originalDuration > 86400 || typeof ramp.pitchCorrection !== 'boolean') fail('invalid_canvas_media_clips')
        if (!Array.isArray(ramp.keyframes) || ramp.keyframes.length > 200 || !Array.isArray(ramp.freezeFrames) || ramp.freezeFrames.length > 200) fail('invalid_canvas_media_clips')
        const ids = new Set<string>()
        for (const point of ramp.keyframes) {
          if (!record(point) || Object.keys(point).some(key => !['id', 'time', 'speed', 'easing'].includes(key))) fail('invalid_canvas_media_clips')
          validId(point.id, 'invalid_canvas_media_clips')
          if (ids.has(point.id)) fail('invalid_canvas_media_clips')
          ids.add(point.id)
          if (typeof point.time !== 'number' || !Number.isFinite(point.time) || point.time < 0 || point.time > ramp.originalDuration || typeof point.speed !== 'number' || !Number.isFinite(point.speed) || point.speed < .1 || point.speed > 20) fail('invalid_canvas_media_clips')
          if (!['linear', 'ease-in-out', 'easeInQuad', 'easeOutQuad', 'easeInOutCubic', 'easeInQuart', 'easeInCubic', 'easeOutCubic', 'easeInExpo', 'easeOutExpo'].includes(point.easing as string)) fail('invalid_canvas_media_clips')
        }
        for (const frame of ramp.freezeFrames) {
          if (!record(frame) || Object.keys(frame).some(key => !['id', 'sourceTime', 'startTime', 'duration'].includes(key))) fail('invalid_canvas_media_clips')
          validId(frame.id, 'invalid_canvas_media_clips')
          if (ids.has(frame.id)) fail('invalid_canvas_media_clips')
          ids.add(frame.id)
          for (const key of ['sourceTime', 'startTime', 'duration'] as const) if (typeof frame[key] !== 'number' || !Number.isFinite(frame[key]) || frame[key] < 0 || frame[key] > 86400) fail('invalid_canvas_media_clips')
          if ((frame.duration as number) <= 0 || (frame.sourceTime as number) > ramp.originalDuration) fail('invalid_canvas_media_clips')
        }
      }
      if (clip.transform !== undefined) {
        const transform = clip.transform
        if (record(transform) && transform.crop !== undefined) {
          const crop = transform.crop
          if (!record(crop) || Object.keys(crop).some(key => !['x', 'y', 'width', 'height'].includes(key))) fail('invalid_canvas_media_clips')
          for (const key of ['x', 'y', 'width', 'height'] as const) if (typeof crop[key] !== 'number' || !Number.isFinite(crop[key]) || crop[key] < (key === 'width' || key === 'height' ? .05 - 1e-9 : 0) || crop[key] > 1) fail('invalid_canvas_media_clips')
          if (Number(crop.x) + Number(crop.width) > 1.000001 || Number(crop.y) + Number(crop.height) > 1.000001) fail('invalid_canvas_media_clips')
        }
        if (record(transform) && transform.borderRadius !== undefined && (typeof transform.borderRadius !== 'number' || !Number.isFinite(transform.borderRadius) || transform.borderRadius < 0 || transform.borderRadius > 200)) fail('invalid_canvas_media_clips')
        if (clip.kind === 'audio' || !record(transform) || Object.keys(transform).some(key => !['x', 'y', 'scaleX', 'scaleY', 'rotation', 'opacity', 'fitMode', 'borderRadius', 'crop'].includes(key))) fail('invalid_canvas_media_clips')
        for (const [key, min, max] of [['x', -1920, 1921], ['y', -1080, 1081], ['scaleX', 0, 3], ['scaleY', 0, 3], ['rotation', -180, 180], ['opacity', 0, 1]] as const) {
          const value = transform[key]
          if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail('invalid_canvas_media_clips')
        }
        if (!['contain', 'cover', 'stretch'].includes(transform.fitMode as string)) fail('invalid_canvas_media_clips')
      }
      if (clip.masks !== undefined) {
        if (clip.kind === 'audio' || !Array.isArray(clip.masks) || clip.masks.length > MAX_MEDIA_PROJECT_MASKS) fail('invalid_canvas_media_clips')
        const maskIds = new Set<string>()
        for (const mask of clip.masks) {
          if (!record(mask) || Object.keys(mask).some(key => !['id', 'shape', 'points', 'feathering', 'expansion', 'opacity', 'inverted'].includes(key))) fail('invalid_canvas_media_clips')
          validId(mask.id, 'invalid_canvas_media_clips')
          if (maskIds.has(mask.id)) fail('invalid_canvas_media_clips')
          maskIds.add(mask.id)
          if (!['rectangle', 'ellipse', 'polygon'].includes(mask.shape as string) || typeof mask.inverted !== 'boolean' || !Array.isArray(mask.points) || (mask.shape === 'polygon' ? mask.points.length < 3 || mask.points.length > 16 : mask.points.length !== 2)) fail('invalid_canvas_media_clips')
          for (const point of mask.points) {
            if (!record(point) || Object.keys(point).some(key => key !== 'x' && key !== 'y')) fail('invalid_canvas_media_clips')
            for (const value of [point.x, point.y]) if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) fail('invalid_canvas_media_clips')
          }
          for (const [key, min, max] of [['feathering', 0, 100], ['expansion', -100, 100], ['opacity', 0, 1]] as const) {
            const value = mask[key]
            if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail('invalid_canvas_media_clips')
          }
        }
      }
      if (clip.chromaKey !== undefined) {
        const key = clip.chromaKey
        if (clip.kind === 'audio' || !record(key) || Object.keys(key).some(name => !['enabled', 'keyColor', 'tolerance', 'edgeSoftness', 'spillSuppression'].includes(name)) || typeof key.enabled !== 'boolean' || !record(key.keyColor) || Object.keys(key.keyColor).some(name => !['r', 'g', 'b'].includes(name))) fail('invalid_canvas_media_clips')
        for (const value of [key.keyColor.r, key.keyColor.g, key.keyColor.b, key.tolerance, key.edgeSoftness, key.spillSuppression]) if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) fail('invalid_canvas_media_clips')
      }
      if (clip.audioTracks !== undefined) {
        if (clip.kind !== 'video') fail('invalid_canvas_media_clips')
        parseVideoAudioTracks(clip.audioTracks)
      }
      if (clip.subtitles !== undefined) {
        if (clip.kind !== 'video') fail('invalid_canvas_media_clips')
        parseVideoSubtitles(clip.subtitles)
      }
      if (clip.colorGrading !== undefined) {
        if (clip.kind === 'audio') fail('invalid_canvas_media_clips')
        parseVideoColorGrading(clip.colorGrading)
      }
      if (clip.effects !== undefined) {
        if (!Array.isArray(clip.effects) || clip.effects.length > 17) fail('invalid_canvas_media_clips')
        const seen = new Set<string>()
        for (const effect of clip.effects) {
          if (!record(effect) || Object.keys(effect).some(key => !['kind', 'intensity', 'enabled', 'params'].includes(key))) fail('invalid_canvas_media_clips')
          if (!MEDIA_PROJECT_EFFECT_KINDS.has(effect.kind as string) || seen.has(effect.kind as string)) fail('invalid_canvas_media_clips')
          seen.add(effect.kind as string)
          if (effect.enabled !== undefined && typeof effect.enabled !== 'boolean') fail('invalid_canvas_media_clips')
          if (effect.params !== undefined) {
            if (!record(effect.params)) fail('invalid_canvas_media_clips')
            const definitions = MEDIA_PROJECT_EFFECT_PARAMETERS[effect.kind as keyof typeof MEDIA_PROJECT_EFFECT_PARAMETERS]
            for (const [key, value] of Object.entries(effect.params)) {
              const range = definitions[key as keyof typeof definitions]
              if (!Object.hasOwn(definitions, key) || !range || typeof value !== 'number' || !Number.isFinite(value) || value < range.min || value > range.max) fail('invalid_canvas_media_clips')
            }
          }
          if (typeof effect.intensity !== 'number' || !Number.isFinite(effect.intensity) || effect.intensity < 0 || effect.intensity > 1) fail('invalid_canvas_media_clips')
        }
      }
      if (clip.transition !== undefined) {
        if (!record(clip.transition) || Object.keys(clip.transition).some(key => !['kind', 'durationMs'].includes(key))) fail('invalid_canvas_media_clips')
        if (!MEDIA_PROJECT_TRANSITION_KINDS.has(clip.transition.kind as string)) fail('invalid_canvas_media_clips')
        if (typeof clip.transition.durationMs !== 'number' || !Number.isFinite(clip.transition.durationMs) || clip.transition.durationMs <= 0 || clip.transition.durationMs > 10_000) fail('invalid_canvas_media_clips')
      }
      return clip as unknown as MediaProjectClip
    })
    return { id: candidate.id, kind: candidate.kind, name: candidate.name, ...(candidate.muted === undefined ? {} : { muted: candidate.muted as boolean }), ...(candidate.hidden === undefined ? {} : { hidden: candidate.hidden as boolean }), ...(candidate.locked === undefined ? {} : { locked: candidate.locked as boolean }), clips }
  })
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

function relativePath(value: unknown, prefix: string, reason: string): asserts value is string {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\\') || value.startsWith('/') || value.endsWith('/') || posix.normalize(value) !== value || value.split('/').includes('..') || !value.startsWith(prefix)) fail(reason)
}

function parseNode(value: unknown): CanvasNode {
  if (!record(value)) fail('invalid_canvas_node')
  validId(value.id, 'invalid_canvas_node_id')
  if (value.type !== 'image' && value.type !== 'html' && value.type !== 'video' && value.type !== 'audio' && value.type !== 'text' && value.type !== 'media-project' && value.type !== 'group') fail('invalid_canvas_node_type')
  finite(value.x, 'invalid_canvas_node_x')
  finite(value.y, 'invalid_canvas_node_y')
  positive(value.width, 'invalid_canvas_node_width')
  positive(value.height, 'invalid_canvas_node_height')
  safeInteger(value.zIndex, 'invalid_canvas_node_z_index')
  if (value.title !== undefined && typeof value.title !== 'string') fail('invalid_canvas_node_title')
  if (value.locked !== undefined && typeof value.locked !== 'boolean') fail('invalid_canvas_node_locked')
  if (value.hidden !== undefined && typeof value.hidden !== 'boolean') fail('invalid_canvas_node_hidden')
  if (value.groupId !== undefined) validId(value.groupId, 'invalid_canvas_group')
  if (value.type === 'group' && value.groupId !== undefined) fail('canvas_nested_group_unsupported')
  const base = {
    id: value.id,
    type: value.type,
    x: value.x,
    y: value.y,
    width: value.width,
    height: value.height,
    zIndex: value.zIndex,
    ...(value.title === undefined ? {} : { title: value.title }),
    ...(value.locked === undefined ? {} : { locked: value.locked }),
    ...(value.hidden === undefined ? {} : { hidden: value.hidden }),
    ...(value.groupId === undefined ? {} : { groupId: value.groupId as string }),
  }
  if (value.type === 'group') return { ...base, type: 'group' }
  if (value.type === 'image') {
    relativePath(value.source, 'assets/images/', 'invalid_canvas_image_source')
    if (value.empty !== undefined && typeof value.empty !== 'boolean') fail('invalid_canvas_image_empty')
    if (value.preview !== undefined) relativePath(value.preview, 'previews/', 'invalid_canvas_preview')
    if (value.rotation !== undefined) finite(value.rotation, 'invalid_canvas_image_rotation')
    if (value.flipX !== undefined && typeof value.flipX !== 'boolean') fail('invalid_canvas_image_flip')
    if (value.flipY !== undefined && typeof value.flipY !== 'boolean') fail('invalid_canvas_image_flip')
    if (value.opacity !== undefined) unit(value.opacity, 'invalid_canvas_image_opacity')
    const markups = value.markups === undefined ? undefined : parseImageMarkups(value.markups)
    if (value.layerGroupId !== undefined) validId(value.layerGroupId, 'invalid_canvas_layer_group')
    if (value.layerKind !== undefined && !['background', 'object', 'text', 'effect'].includes(String(value.layerKind))) fail('invalid_canvas_layer_kind')
    if (value.compositeKey !== undefined && (typeof value.compositeKey !== 'string' || !value.compositeKey || value.compositeKey.length > 512)) fail('invalid_canvas_composite_key')
    if (value.compositeError !== undefined && (typeof value.compositeError !== 'string' || !value.compositeError || value.compositeError.length > MAX_COMPOSITE_ERROR_LENGTH)) fail('invalid_canvas_composite_error')
    return {
      ...base, type: 'image', source: value.source,
      ...(value.empty === undefined ? {} : { empty: value.empty }),
      ...(value.preview === undefined ? {} : { preview: value.preview }),
      ...(value.rotation === undefined ? {} : { rotation: value.rotation }),
      ...(value.flipX === undefined ? {} : { flipX: value.flipX }),
      ...(value.flipY === undefined ? {} : { flipY: value.flipY }),
      ...(value.opacity === undefined ? {} : { opacity: value.opacity }),
      ...(value.crop === undefined ? {} : { crop: parseCrop(value.crop) }),
      ...(value.mask === undefined ? {} : { mask: parseMask(value.mask) }),
      ...(markups?.length ? { markups } : {}),
      ...(value.layerGroupId === undefined ? {} : { layerGroupId: value.layerGroupId }),
      ...(value.layerKind === undefined ? {} : { layerKind: value.layerKind as 'background' | 'object' | 'text' | 'effect' }),
      ...(value.compositeKey === undefined ? {} : { compositeKey: value.compositeKey }),
      ...(value.compositeError === undefined ? {} : { compositeError: value.compositeError }),
    }
  }
  if (value.type === 'audio') {
    relativePath(value.source, 'assets/audio/', 'invalid_canvas_audio_source')
    positive(value.durationMs, 'invalid_canvas_audio_duration')
    if (value.trimStartMs !== undefined) { finite(value.trimStartMs, 'invalid_canvas_audio_trim'); if (value.trimStartMs < 0) fail('invalid_canvas_audio_trim') }
    if (value.trimEndMs !== undefined) positive(value.trimEndMs, 'invalid_canvas_audio_trim')
    if (value.trimStartMs !== undefined && value.trimEndMs !== undefined && value.trimStartMs >= value.trimEndMs) fail('invalid_canvas_audio_trim')
    if (value.trimEndMs !== undefined && value.trimEndMs > value.durationMs + 1) fail('invalid_canvas_audio_trim')
    return { ...base, type: 'audio', source: value.source, durationMs: value.durationMs, ...(value.trimStartMs === undefined ? {} : { trimStartMs: value.trimStartMs }), ...(value.trimEndMs === undefined ? {} : { trimEndMs: value.trimEndMs }) }
  }
  if (value.type === 'video') {
    if (value.titleSource !== undefined && value.titleSource !== 'prompt' && value.titleSource !== 'user') fail('invalid_canvas_video_title_source')
    if (value.source !== undefined) relativePath(value.source, 'assets/videos/', 'invalid_canvas_video_source')
    if (value.empty !== undefined && typeof value.empty !== 'boolean') fail('invalid_canvas_video_empty')
    const clips = value.clips === undefined ? undefined : parseVideoClips(value.clips)
    const audioTracks = value.audioTracks === undefined ? undefined : parseVideoAudioTracks(value.audioTracks)
    if (audioTracks?.length && (!value.source || value.empty || clips?.length)) fail('invalid_canvas_video_audio_tracks')
    if (!value.empty && value.source === undefined && !clips?.length) fail('invalid_canvas_video_source')
    if (value.durationMs !== undefined) positive(value.durationMs, 'invalid_canvas_video_duration')
    if (value.loopCount !== undefined && (typeof value.loopCount !== 'number' || !Number.isSafeInteger(value.loopCount) || value.loopCount < 0 || value.loopCount > 65_535)) fail('invalid_canvas_video_loop')
    if (value.trimStartMs !== undefined) { finite(value.trimStartMs, 'invalid_canvas_video_trim'); if (value.trimStartMs < 0) fail('invalid_canvas_video_trim') }
    if (value.trimEndMs !== undefined) positive(value.trimEndMs, 'invalid_canvas_video_trim')
    if (value.trimStartMs !== undefined && value.trimEndMs !== undefined && value.trimStartMs >= value.trimEndMs) fail('invalid_canvas_video_trim')
    if (value.durationMs !== undefined && value.trimEndMs !== undefined && value.trimEndMs > value.durationMs + 1) fail('invalid_canvas_video_trim')
    return {
      ...base, type: 'video',
      ...(value.titleSource === undefined ? {} : { titleSource: value.titleSource }),
      ...(value.source === undefined ? {} : { source: value.source }),
      ...(value.empty === undefined ? {} : { empty: value.empty }),
      ...(value.durationMs === undefined ? {} : { durationMs: value.durationMs }),
      ...(value.trimStartMs === undefined ? {} : { trimStartMs: value.trimStartMs }),
      ...(value.trimEndMs === undefined ? {} : { trimEndMs: value.trimEndMs }),
      ...(value.parameters === undefined ? {} : { parameters: parseVideoParameters(value.parameters) }),
      ...(value.versions === undefined ? {} : { versions: parseVideoVersions(value.versions) }),
      ...(value.watermark === undefined ? {} : { watermark: parseVideoWatermark(value.watermark) }),
      ...(value.colorGrading === undefined ? {} : { colorGrading: parseVideoColorGrading(value.colorGrading) }),
      ...(value.subtitles === undefined ? {} : { subtitles: parseVideoSubtitles(value.subtitles) }),
      ...(audioTracks === undefined ? {} : { audioTracks }),
      ...(clips === undefined ? {} : { clips }),
      ...(value.sequenceCanvas === undefined ? {} : { sequenceCanvas: parseVideoSequenceCanvas(value.sequenceCanvas) }),
      ...(value.loopCount === undefined ? {} : { loopCount: value.loopCount }),
    }
  }
  if (value.type === 'text') {
    if (typeof value.content !== 'string' || value.content.length > 20_000) fail('invalid_canvas_text_content')
    if (value.contentFormat !== undefined && value.contentFormat !== 'plain' && value.contentFormat !== 'markdown') fail('invalid_canvas_text_format')
    if (value.textRole !== undefined && !['note', 'outline', 'script', 'storyboard', 'assets'].includes(value.textRole as string)) fail('invalid_canvas_text_role')
    if (value.sourceNodeId !== undefined) validId(value.sourceNodeId, 'invalid_canvas_text_source')
    if (value.sourceContent !== undefined && (typeof value.sourceContent !== 'string' || value.sourceContent.length > 20_000)) fail('invalid_canvas_text_source')
    if (value.versions !== undefined) {
      if (!Array.isArray(value.versions) || value.versions.length > 10) fail('invalid_canvas_text_versions')
      for (const version of value.versions) {
        if (!record(version) || typeof version.content !== 'string' || version.content.length > 20_000) fail('invalid_canvas_text_versions')
        finite(version.createdAt, 'invalid_canvas_text_versions')
        if (version.contentFormat !== undefined && version.contentFormat !== 'plain' && version.contentFormat !== 'markdown') fail('invalid_canvas_text_versions')
        if (version.textRole !== undefined && !['note', 'outline', 'script', 'storyboard', 'assets'].includes(version.textRole as string)) fail('invalid_canvas_text_versions')
      }
    }
    return { ...base, type: 'text', content: value.content, ...parseTextStyle(value),
      ...(value.contentFormat === undefined ? {} : { contentFormat: value.contentFormat }),
      ...(value.textRole === undefined ? {} : { textRole: value.textRole }),
      ...(value.sourceNodeId === undefined ? {} : { sourceNodeId: value.sourceNodeId }),
      ...(value.sourceContent === undefined ? {} : { sourceContent: value.sourceContent }),
      ...(value.versions === undefined ? {} : { versions: value.versions }),
      ...(value.production === undefined || record(value.production) && value.production.version === 1 ? {} : { production: parseProduction(value.production) }),
      ...(record(value.production) && value.production.version === 1 ? { archivedProduction: structuredClone(value.production) } : record(value.archivedProduction) ? { archivedProduction: structuredClone(value.archivedProduction) } : {}),
    } as CanvasNode
  }
  if (value.type === 'media-project') {
    if (value.projectKind !== 'video' && value.projectKind !== 'audio') fail('invalid_canvas_media_project')
    finite(value.durationMs, 'invalid_canvas_media_project')
    if (value.durationMs < 0 || value.durationMs > 24 * 60 * 60 * 1000) fail('invalid_canvas_media_project')
    const tracks = parseProjectTracks(value.tracks, value.projectKind)
    const calculatedDuration = tracks.flatMap(track => track.clips).reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
    if (Math.abs(calculatedDuration - value.durationMs) > 1) fail('invalid_canvas_media_project')
    if (value.creationInput !== undefined) {
      const input = value.creationInput
      if (!record(input) || Object.keys(input).some(key => !['nodeIds', 'title'].includes(key)) || !Array.isArray(input.nodeIds) || !input.nodeIds.length || input.nodeIds.length > 200 || new Set(input.nodeIds).size !== input.nodeIds.length || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200) fail('invalid_canvas_media_project')
      for (const id of input.nodeIds) validId(id, 'invalid_canvas_media_project')
    }
    return { ...base, type: 'media-project', projectKind: value.projectKind, durationMs: value.durationMs, tracks, ...(value.creationInput ? { creationInput: structuredClone(value.creationInput) as { nodeIds: string[]; title: string } } : {}) }
  }
  relativePath(value.entry, `artifacts/${value.id}/`, 'invalid_canvas_html_entry')
  if (value.empty !== undefined && typeof value.empty !== 'boolean') fail('invalid_canvas_html_empty')
  if (value.preview !== undefined) relativePath(value.preview, 'previews/', 'invalid_canvas_preview')
  if (value.passThrough !== undefined && typeof value.passThrough !== 'boolean') fail('invalid_canvas_html_pass_through')
  if (value.contentWidth !== undefined) positive(value.contentWidth, 'invalid_canvas_html_content_width')
  if (value.contentHeight !== undefined) positive(value.contentHeight, 'invalid_canvas_html_content_height')
  if (value.slideIndex !== undefined && (typeof value.slideIndex !== 'number' || !Number.isSafeInteger(value.slideIndex) || value.slideIndex < 1)) fail('invalid_canvas_slide_index')
  if (value.draft !== undefined && typeof value.draft !== 'boolean') fail('invalid_canvas_html_draft')
  return {
    ...base,
    type: 'html',
    entry: value.entry,
    ...(value.empty === undefined ? {} : { empty: value.empty }),
    ...(value.slideIndex === undefined ? {} : { slideIndex: value.slideIndex }),
    ...(value.draft === undefined ? {} : { draft: value.draft }),
    ...(value.preview === undefined ? {} : { preview: value.preview }),
    ...(value.passThrough === undefined ? {} : { passThrough: value.passThrough }),
    ...(value.contentWidth === undefined ? {} : { contentWidth: value.contentWidth }),
    ...(value.contentHeight === undefined ? {} : { contentHeight: value.contentHeight }),
  }
}

function parsePatch(value: unknown): CanvasNodePatch {
  if (!record(value) || (value.type !== 'image' && value.type !== 'html' && value.type !== 'video' && value.type !== 'audio' && value.type !== 'text' && value.type !== 'media-project' && value.type !== 'group')) fail('invalid_canvas_node_patch')
  const allowed = new Set(COMMON_PATCH_KEYS)
  if (value.type === 'image') for (const key of ['source', 'preview', 'rotation', 'flipX', 'flipY', 'opacity', 'crop', 'mask', 'markups', 'layerGroupId', 'layerKind', 'compositeKey', 'compositeError']) allowed.add(key)
  else if (value.type === 'html') {
    allowed.add('entry')
    allowed.add('empty')
    allowed.add('draft')
    allowed.add('preview')
    allowed.add('passThrough')
  } else if (value.type === 'video') for (const key of ['source', 'empty', 'durationMs', 'trimStartMs', 'trimEndMs', 'parameters', 'versions', 'watermark', 'colorGrading', 'subtitles', 'audioTracks', 'clips', 'sequenceCanvas', 'loopCount']) allowed.add(key)
  else if (value.type === 'audio') for (const key of ['source', 'durationMs', 'trimStartMs', 'trimEndMs']) allowed.add(key)
  else if (value.type === 'text') for (const key of ['production', 'content', 'contentFormat', 'textRole', 'sourceNodeId', 'sourceContent', 'fontFamily', 'fontSize', 'fontWeight', 'color', 'textAlign', 'lineHeight', 'letterSpacing', 'backgroundColor', 'opacity']) allowed.add(key)
  else if (value.type === 'media-project') for (const key of ['projectKind', 'durationMs', 'tracks']) allowed.add(key)
  if (Object.keys(value).some(key => !allowed.has(key)) || Object.keys(value).length === 1) fail('invalid_canvas_node_patch')
  if (value.x !== undefined) finite(value.x, 'invalid_canvas_node_x')
  if (value.y !== undefined) finite(value.y, 'invalid_canvas_node_y')
  if (value.width !== undefined) positive(value.width, 'invalid_canvas_node_width')
  if (value.height !== undefined) positive(value.height, 'invalid_canvas_node_height')
  if (value.zIndex !== undefined) safeInteger(value.zIndex, 'invalid_canvas_node_z_index')
  if (value.title !== undefined && value.title !== null && typeof value.title !== 'string') fail('invalid_canvas_node_title')
  if (value.locked !== undefined && typeof value.locked !== 'boolean') fail('invalid_canvas_node_locked')
  if (value.hidden !== undefined && typeof value.hidden !== 'boolean') fail('invalid_canvas_node_hidden')
  if (value.groupId !== undefined && value.groupId !== null) validId(value.groupId, 'invalid_canvas_group')
  if (value.type === 'group' && value.groupId != null) fail('canvas_nested_group_unsupported')
  if (value.type === 'image') {
    if (value.source !== undefined) relativePath(value.source, 'assets/images/', 'invalid_canvas_image_source')
    if (value.preview !== undefined && value.preview !== null) relativePath(value.preview, 'previews/', 'invalid_canvas_preview')
    if (value.rotation !== undefined) finite(value.rotation, 'invalid_canvas_image_rotation')
    if (value.flipX !== undefined && typeof value.flipX !== 'boolean') fail('invalid_canvas_image_flip')
    if (value.flipY !== undefined && typeof value.flipY !== 'boolean') fail('invalid_canvas_image_flip')
    if (value.opacity !== undefined) unit(value.opacity, 'invalid_canvas_image_opacity')
    if (value.crop !== undefined && value.crop !== null) parseCrop(value.crop)
    if (value.mask !== undefined && value.mask !== null) parseMask(value.mask)
    if (value.markups !== undefined && value.markups !== null) parseImageMarkups(value.markups)
    if (value.layerGroupId !== undefined && value.layerGroupId !== null) validId(value.layerGroupId, 'invalid_canvas_layer_group')
    if (value.layerKind !== undefined && value.layerKind !== null && !['background', 'object', 'text', 'effect'].includes(String(value.layerKind))) fail('invalid_canvas_layer_kind')
    if (value.compositeError !== undefined && value.compositeError !== null && (typeof value.compositeError !== 'string' || !value.compositeError || value.compositeError.length > MAX_COMPOSITE_ERROR_LENGTH)) fail('invalid_canvas_composite_error')
    if (value.compositeKey !== undefined && (typeof value.compositeKey !== 'string' || !value.compositeKey || value.compositeKey.length > 512)) fail('invalid_canvas_composite_key')
  } else if (value.type === 'html') {
    if (value.entry !== undefined && typeof value.entry !== 'string') fail('invalid_canvas_html_entry')
    if (value.empty !== undefined && value.empty !== null && typeof value.empty !== 'boolean') fail('invalid_canvas_html_empty')
    if (value.draft !== undefined && typeof value.draft !== 'boolean') fail('invalid_canvas_html_draft')
    if (value.preview !== undefined && value.preview !== null) relativePath(value.preview, 'previews/', 'invalid_canvas_preview')
    if (value.passThrough !== undefined && typeof value.passThrough !== 'boolean') fail('invalid_canvas_html_pass_through')
  } else if (value.type === 'video') {
    if (value.source !== undefined) relativePath(value.source, 'assets/videos/', 'invalid_canvas_video_source')
    if (value.empty !== undefined && value.empty !== null && typeof value.empty !== 'boolean') fail('invalid_canvas_video_empty')
    if (value.durationMs !== undefined && value.durationMs !== null) positive(value.durationMs, 'invalid_canvas_video_duration')
    if (value.trimStartMs !== undefined && value.trimStartMs !== null) { finite(value.trimStartMs, 'invalid_canvas_video_trim'); if (value.trimStartMs < 0) fail('invalid_canvas_video_trim') }
    if (value.trimEndMs !== undefined && value.trimEndMs !== null) positive(value.trimEndMs, 'invalid_canvas_video_trim')
    if (value.parameters !== undefined && value.parameters !== null) parseVideoParameters(value.parameters)
    if (value.versions !== undefined) parseVideoVersions(value.versions)
    if (value.watermark !== undefined && value.watermark !== null) parseVideoWatermark(value.watermark)
    if (value.colorGrading !== undefined && value.colorGrading !== null) parseVideoColorGrading(value.colorGrading)
    if (value.subtitles !== undefined && value.subtitles !== null) parseVideoSubtitles(value.subtitles)
    if (value.audioTracks !== undefined && value.audioTracks !== null) parseVideoAudioTracks(value.audioTracks)
    if (value.clips !== undefined) parseVideoClips(value.clips)
    if (value.sequenceCanvas !== undefined && value.sequenceCanvas !== null) parseVideoSequenceCanvas(value.sequenceCanvas)
    if (value.loopCount !== undefined && value.loopCount !== null && (typeof value.loopCount !== 'number' || !Number.isSafeInteger(value.loopCount) || value.loopCount < 0 || value.loopCount > 65_535)) fail('invalid_canvas_video_loop')
  } else if (value.type === 'audio') {
    if (value.source !== undefined) relativePath(value.source, 'assets/audio/', 'invalid_canvas_audio_source')
    if (value.durationMs !== undefined) positive(value.durationMs, 'invalid_canvas_audio_duration')
    if (value.trimStartMs !== undefined && value.trimStartMs !== null) { finite(value.trimStartMs, 'invalid_canvas_audio_trim'); if (value.trimStartMs < 0) fail('invalid_canvas_audio_trim') }
    if (value.trimEndMs !== undefined && value.trimEndMs !== null) positive(value.trimEndMs, 'invalid_canvas_audio_trim')
  } else if (value.type === 'text') {
    if (value.production !== undefined && value.production !== null) parseProduction(value.production)
    if (value.content !== undefined && (typeof value.content !== 'string' || value.content.length > 20_000)) fail('invalid_canvas_text_content')
    if (value.contentFormat !== undefined && value.contentFormat !== null && value.contentFormat !== 'plain' && value.contentFormat !== 'markdown') fail('invalid_canvas_text_format')
    if (value.textRole !== undefined && value.textRole !== null && !['note', 'outline', 'script', 'storyboard', 'assets'].includes(value.textRole as string)) fail('invalid_canvas_text_role')
    if (value.sourceNodeId !== undefined && value.sourceNodeId !== null) validId(value.sourceNodeId, 'invalid_canvas_text_source')
    if (value.sourceContent !== undefined && value.sourceContent !== null && (typeof value.sourceContent !== 'string' || value.sourceContent.length > 20_000)) fail('invalid_canvas_text_source')
    parseTextStyle(value, true)
  } else if (value.type === 'media-project') {
    if (value.projectKind !== undefined && value.projectKind !== 'video' && value.projectKind !== 'audio') fail('invalid_canvas_media_project')
    if (value.durationMs !== undefined) { finite(value.durationMs, 'invalid_canvas_media_project'); if (value.durationMs < 0) fail('invalid_canvas_media_project') }
    if (value.tracks !== undefined) parseProjectTracks(value.tracks, value.projectKind)
  }
  return value as unknown as CanvasNodePatch
}

export function parseCanvasOperation(value: unknown): CanvasOperation {
  if (!record(value) || typeof value.type !== 'string') fail('invalid_canvas_operation')
  switch (value.type) {
    case 'node.batch': {
      if (!Array.isArray(value.operations) || value.operations.length < 1 || value.operations.length > MAX_CANVAS_BATCH_OPERATIONS) return fail('invalid_canvas_operation')
      const operations = value.operations.map(operation => parseCanvasOperation(operation))
      if (operations.some(operation => operation.type === 'node.batch')) return fail('invalid_canvas_operation')
      return { type: value.type, operations: operations as Exclude<CanvasOperation, { type: 'node.batch' }>[] }
    }
    case 'node.create': return { type: value.type, node: parseNode(value.node) }
    case 'node.move':
      validId(value.nodeId, 'invalid_canvas_node_id')
      finite(value.x, 'invalid_canvas_node_x')
      finite(value.y, 'invalid_canvas_node_y')
      return { type: value.type, nodeId: value.nodeId, x: value.x, y: value.y }
    case 'node.resize':
      validId(value.nodeId, 'invalid_canvas_node_id')
      positive(value.width, 'invalid_canvas_node_width')
      positive(value.height, 'invalid_canvas_node_height')
      if (value.userInitiated !== undefined && typeof value.userInitiated !== 'boolean') fail('invalid_canvas_resize_origin')
      return { type: value.type, nodeId: value.nodeId, width: value.width, height: value.height, ...(value.userInitiated === undefined ? {} : { userInitiated: value.userInitiated }) }
    case 'node.update':
      validId(value.nodeId, 'invalid_canvas_node_id')
      return { type: value.type, nodeId: value.nodeId, patch: parsePatch(value.patch) }
    case 'node.delete':
      validId(value.nodeId, 'invalid_canvas_node_id')
      return { type: value.type, nodeId: value.nodeId }
    case 'node.reorder':
      validId(value.nodeId, 'invalid_canvas_node_id')
      safeInteger(value.zIndex, 'invalid_canvas_node_z_index')
      return { type: value.type, nodeId: value.nodeId, zIndex: value.zIndex }
    default: return fail('invalid_canvas_operation')
  }
}

export function parseCanvasDocument(value: unknown, expectedId?: string): CanvasDocument {
  if (!record(value) || value.schemaVersion !== DESIGN_CANVAS_SCHEMA_VERSION) fail('canvas_document_unsupported')
  validId(value.id)
  if (expectedId !== undefined && value.id !== expectedId) fail('canvas_document_id_mismatch')
  if (typeof value.title !== 'string' || !Array.isArray(value.nodes)) fail('canvas_document_corrupt')
  finite(value.createdAt, 'canvas_document_corrupt')
  finite(value.updatedAt, 'canvas_document_corrupt')
  const revision = value.revision ?? 0
  if (!Number.isSafeInteger(revision) || Number(revision) < 0) fail('canvas_document_corrupt')
  const nodes = value.nodes.map(parseNode)
  if (new Set(nodes.map(node => node.id)).size !== nodes.length) fail('canvas_node_exists')
  const groups = new Set(nodes.filter(node => node.type === 'group').map(node => node.id))
  if (nodes.some(node => node.groupId !== undefined && !groups.has(node.groupId))) fail('canvas_group_not_found')
  let containerLongEdges: CanvasDocument['containerLongEdges']
  if (value.containerLongEdges !== undefined) {
    if (!record(value.containerLongEdges)) fail('canvas_document_corrupt')
    containerLongEdges = {}
    for (const [type, size] of Object.entries(value.containerLongEdges)) {
      if (!['image', 'video', 'html', 'text', 'audio', 'media-project'].includes(type)) fail('canvas_document_corrupt')
      positive(size, 'canvas_document_corrupt')
      containerLongEdges[type as keyof typeof containerLongEdges] = size
    }
  }
  return { schemaVersion: DESIGN_CANVAS_SCHEMA_VERSION, id: value.id, revision: Number(revision), title: value.title, nodes, ...(containerLongEdges ? { containerLongEdges } : {}), createdAt: value.createdAt, updatedAt: value.updatedAt }
}

/**
 * 入组前校验目标组容量：撤销「删除分组」要在一个批次里重建分组和全部成员，
 * 超过上限的分组能删却不能撤销，所以成员数必须提前挡住。
 */
function assertGroupCapacity(nodes: CanvasNode[], groupId: string | null | undefined): void {
  if (typeof groupId !== 'string') return
  if (nodes.filter(node => node.groupId === groupId).length >= MAX_CANVAS_GROUP_MEMBERS) fail('canvas_group_full')
}

function updateNode(node: CanvasNode, patch: CanvasNodePatch, now: number): CanvasNode {
  if (patch.type !== node.type) fail('canvas_node_type_mismatch')
  const next = { ...node } as CanvasNode & Record<string, unknown>
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'type') continue
    if (value === null) delete next[key]
    else next[key] = value
  }
  if (node.type === 'text' && next.type === 'text' && (next.content !== node.content || next.contentFormat !== node.contentFormat)) {
    // Skip initial placeholders, but retain cleared states after a real draft existed.
    if (node.content.trim() || node.versions?.some(version => version.content.trim())) {
      next.versions = [...(node.versions ?? []), { content: node.content, contentFormat: node.contentFormat, textRole: node.textRole, createdAt: now }].slice(-10)
    }
  }
  if (next.type === 'video' && patch.title !== undefined) {
    if (patch.title === null) delete next.titleSource
    else next.titleSource = 'user'
  }
  if (next.type === 'html') relativePath(next.entry, `artifacts/${next.id}/`, 'invalid_canvas_html_entry')
  return parseNode(next)
}

export function applyCanvasOperation(document: CanvasDocument, input: CanvasOperation | unknown, now = Date.now()): CanvasDocument {
  const result = applyAtomicCanvasOperation(document, input, now)
  return parseCanvasDocument({ ...result, nodes: synchronizeStoryboardEdits(document, result.nodes) }, document.id)
}

function applyAtomicCanvasOperation(document: CanvasDocument, input: CanvasOperation | unknown, now: number): CanvasDocument {
  const operation = parseCanvasOperation(input)
  if (operation.type === 'node.batch') return operation.operations.reduce((current, item) => applyAtomicCanvasOperation(current, item, now), document)
  const nodes = document.nodes.map(node => ({ ...node }))
  let containerLongEdges = document.containerLongEdges
  const index = 'nodeId' in operation ? nodes.findIndex(node => node.id === operation.nodeId) : -1
  if (operation.type === 'node.create') {
    if (nodes.some(node => node.id === operation.node.id)) fail('canvas_node_exists')
    assertGroupCapacity(nodes, operation.node.groupId)
    nodes.push(operation.node)
  } else {
    if (index < 0) fail('canvas_node_not_found')
    const current = nodes[index]!
    if (operation.type === 'node.update' && operation.patch.groupId !== undefined && operation.patch.groupId !== current.groupId) {
      assertGroupCapacity(nodes, operation.patch.groupId)
      const groupIds = new Set([current.groupId, operation.patch.groupId].filter((id): id is string => typeof id === 'string'))
      if (nodes.some(node => (groupIds.has(node.id) || node.groupId && groupIds.has(node.groupId)) && node.locked)) fail('canvas_node_locked')
    }
    const members = current.type === 'group' ? nodes.filter(node => node.groupId === current.id) : []
    const movesGroup = operation.type === 'node.move' || operation.type === 'node.update' && (operation.patch.x !== undefined || operation.patch.y !== undefined)
    if ((movesGroup || operation.type === 'node.delete') && members.some(node => node.locked)) fail('canvas_node_locked')
    if (current.locked && !(operation.type === 'node.update' && Object.keys(operation.patch).every(key => key === 'type' || key === 'locked' || key === 'hidden'))) fail('canvas_node_locked')
    switch (operation.type) {
      case 'node.move':
        for (const member of members) { member.x += operation.x - current.x; member.y += operation.y - current.y }
        nodes[index] = { ...current, x: operation.x, y: operation.y }; break
      case 'node.resize':
        nodes[index] = { ...current, width: operation.width, height: operation.height }
        if (operation.userInitiated && current.type !== 'group' && (current.width !== operation.width || current.height !== operation.height)) {
          containerLongEdges = { ...containerLongEdges, [current.type]: Math.max(operation.width, operation.height) }
        }
        break
      case 'node.update': {
        const next = updateNode(current, operation.patch, now)
        for (const member of members) { member.x += next.x - current.x; member.y += next.y - current.y }
        nodes[index] = next
        break
      }
      case 'node.delete':
        nodes.splice(index, 1)
        for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i]!.groupId === current.id) nodes.splice(i, 1)
        break
      case 'node.reorder': nodes[index] = { ...current, zIndex: operation.zIndex }; break
    }
  }
  return parseCanvasDocument({ ...document, nodes, ...(containerLongEdges ? { containerLongEdges } : {}), updatedAt: now }, document.id)
}

interface PendingWrite {
  schemaVersion: 1
  beforeDigest: string
  afterDigest: string
  operation: CanvasOperation
  document: CanvasDocument
}

function serialize(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function syncDirectory(path: string): void {
  try {
    const fd = openSync(path, 'r')
    try { fsyncSync(fd) } finally { closeSync(fd) }
  } catch {
    // Windows and some filesystems do not support fsync on directories.
  }
}

function atomicCopy(source: string, path: string): void {
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    // 写时复制可共享磁盘数据；不支持时 Node 自动普通复制，不能用会互相影响的硬链接。
    copyFileSync(source, tmp, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    // Windows 的 FlushFileBuffers 不接受只读句柄，落盘同步必须用可写描述符，否则合成导出报 EPERM。
    const fd = openSync(tmp, 'r+')
    try { fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(tmp, path)
    syncDirectory(dirname(path))
  } finally {
    rmSync(tmp, { force: true })
  }
}

function ensureDirectory(path: string): void {
  if (existsSync(path)) {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail('canvas_storage_unsafe')
    return
  }
  mkdirSync(path, { mode: 0o700 })
}

function copyDirectory(source: string, destination: string): void {
  const sourceStat = lstatSync(source)
  if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) fail('canvas_storage_unsafe')
  mkdirSync(destination, { mode: 0o700 })
  for (const name of readdirSync(source)) {
    const from = join(source, name)
    const to = join(destination, name)
    const stat = lstatSync(from)
    if (stat.isSymbolicLink()) fail('canvas_storage_unsafe')
    if (stat.isDirectory()) copyDirectory(from, to)
    else if (stat.isFile()) copyFileSync(from, to, constants.COPYFILE_EXCL)
    else fail('canvas_storage_unsafe')
  }
}

function requireDirectory(path: string): void {
  if (!existsSync(path)) fail('canvas_document_missing')
  const stat = lstatSync(path)
  if (stat.isSymbolicLink() || !stat.isDirectory()) fail('canvas_storage_unsafe')
}

export class CanvasStore {
  private root(workspace: string, canvasId: string, create = false): string {
    validId(canvasId)
    const root = realpathSync(workspace)
    const monkeyai = join(root, '.monkeyai')
    const design = join(monkeyai, 'design')
    const canvas = join(design, canvasId)
    if (create) {
      ensureDirectory(monkeyai)
      ensureDirectory(design)
      ensureDirectory(canvas)
      for (const path of ['artifacts', 'assets', 'assets/images', 'assets/videos', 'assets/audio', 'previews', 'reviews', 'history']) ensureDirectory(join(canvas, path))
    } else {
      for (const path of [monkeyai, design, canvas]) requireDirectory(path)
    }
    return canvas
  }

  create(workspace: string, input: { id: string; title: string; now?: number }): CanvasDocument {
    const root = this.root(workspace, input.id, true)
    const path = join(root, 'canvas.json')
    if (existsSync(path)) fail('canvas_already_exists')
    const now = input.now ?? Date.now()
    const document = parseCanvasDocument({ schemaVersion: DESIGN_CANVAS_SCHEMA_VERSION, id: input.id, title: input.title, nodes: [], createdAt: now, updatedAt: now }, input.id)
    atomicWrite(path, serialize(document))
    return document
  }

  get(input: { workspace: string; canvasId: string }, readOnly = false): CanvasDocument {
    const root = this.root(input.workspace, input.canvasId)
    if (!readOnly) this.recover(root, input.canvasId)
    const path = join(root, 'canvas.json')
    if (!existsSync(path)) fail('canvas_document_missing')
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isFile()) fail('canvas_storage_unsafe')
    try {
      return parseCanvasDocument(JSON.parse(readFileSync(path, 'utf8')), input.canvasId)
    } catch (error) {
      if (error instanceof CanvasError) throw error
      return fail('canvas_document_corrupt')
    }
  }

  importImage(input: { workspace: string; canvasId: string }, sourcePath: string): { source: string; absolutePath: string } {
    if (typeof sourcePath !== 'string' || !sourcePath || sourcePath.includes('\0')) fail('invalid_canvas_image_source')
    const workspace = realpathSync(input.workspace)
    const requested = resolve(workspace, sourcePath)
    if (!inside(workspace, requested)) fail('invalid_canvas_image_source')
    const requestedStat = lstatSync(requested)
    if (requestedStat.isSymbolicLink() || !requestedStat.isFile()) fail('invalid_canvas_image_source')
    const source = realpathSync(requested)
    if (!inside(workspace, source)) fail('invalid_canvas_image_source')
    const extension = extname(source).toLowerCase()
    if (!IMAGE_EXTENSIONS.has(extension)) fail('invalid_canvas_image_source')
    const root = this.root(input.workspace, input.canvasId)
    const name = `${randomUUID()}${extension}`
    const destination = join(root, 'assets', 'images', name)
    copyFileSync(source, destination, constants.COPYFILE_EXCL)
    return { source: `assets/images/${name}`, absolutePath: destination }
  }

  importVideo(input: { workspace: string; canvasId: string }, sourcePath: string): { source: string; absolutePath: string } {
    if (typeof sourcePath !== 'string' || !sourcePath || sourcePath.includes('\0')) fail('invalid_canvas_video_source')
    const workspace = realpathSync(input.workspace)
    const requested = resolve(workspace, sourcePath)
    if (!inside(workspace, requested) || !existsSync(requested)) fail('invalid_canvas_video_source')
    const requestedStat = lstatSync(requested)
    if (requestedStat.isSymbolicLink() || !requestedStat.isFile()) fail('invalid_canvas_video_source')
    const source = realpathSync(requested)
    if (!inside(workspace, source)) fail('invalid_canvas_video_source')
    const extension = extname(source).toLowerCase()
    if (!VIDEO_EXTENSIONS.has(extension)) fail('invalid_canvas_video_source')
    const root = this.root(input.workspace, input.canvasId)
    const name = `${randomUUID()}${extension}`
    const destination = join(root, 'assets', 'videos', name)
    copyFileSync(source, destination, constants.COPYFILE_EXCL)
    return { source: `assets/videos/${name}`, absolutePath: destination }
  }

  importAudio(input: { workspace: string; canvasId: string }, sourcePath: string): { source: string; absolutePath: string } {
    if (typeof sourcePath !== 'string' || !sourcePath || sourcePath.includes('\0')) fail('invalid_canvas_audio_source')
    const workspace = realpathSync(input.workspace)
    const requested = resolve(workspace, sourcePath)
    if (!inside(workspace, requested) || !existsSync(requested)) fail('invalid_canvas_audio_source')
    const requestedStat = lstatSync(requested)
    if (requestedStat.isSymbolicLink() || !requestedStat.isFile()) fail('invalid_canvas_audio_source')
    const source = realpathSync(requested)
    if (!inside(workspace, source)) fail('invalid_canvas_audio_source')
    const extension = extname(source).toLowerCase()
    if (!AUDIO_EXTENSIONS.has(extension)) fail('invalid_canvas_audio_source')
    const root = this.root(input.workspace, input.canvasId)
    ensureDirectory(join(root, 'assets', 'audio'))
    const name = `${randomUUID()}${extension}`
    const destination = join(root, 'assets', 'audio', name)
    copyFileSync(source, destination, constants.COPYFILE_EXCL)
    return { source: `assets/audio/${name}`, absolutePath: destination }
  }

  importHtmlArtifactAsset(input: { workspace: string; canvasId: string }, nodeId: string, sourcePath: string): { relativePath: string; absolutePath: string } {
    validId(nodeId, 'invalid_canvas_node_id')
    if (typeof sourcePath !== 'string' || !sourcePath || sourcePath.includes('\0')) fail('invalid_canvas_artifact_asset')
    const workspace = realpathSync(input.workspace)
    const requested = resolve(workspace, sourcePath)
    if (!inside(workspace, requested) || !existsSync(requested)) fail('invalid_canvas_artifact_asset')
    const requestedStat = lstatSync(requested)
    if (requestedStat.isSymbolicLink() || !requestedStat.isFile()) fail('invalid_canvas_artifact_asset')
    const source = realpathSync(requested)
    if (!inside(workspace, source)) fail('invalid_canvas_artifact_asset')
    const extension = extname(source).toLowerCase()
    if (!IMAGE_EXTENSIONS.has(extension)) fail('invalid_canvas_artifact_asset')
    const artifact = this.createHtmlArtifact(input, nodeId)
    const assets = join(artifact, 'assets')
    ensureDirectory(assets)
    const name = `${randomUUID()}${extension}`
    const destination = join(assets, name)
    copyFileSync(source, destination, constants.COPYFILE_EXCL)
    return { relativePath: `assets/${name}`, absolutePath: destination }
  }

  savePreview(input: { workspace: string; canvasId: string }, nodeId: string, extension: 'jpg' | 'png', data: Buffer): { relativePath: string; absolutePath: string } {
    checkCanvasRevision(this.get(input).revision ?? 0)
    validId(nodeId, 'invalid_canvas_node_id')
    const root = this.root(input.workspace, input.canvasId)
    const relativePath = `previews/${nodeId}.${extension}`
    const absolutePath = join(root, relativePath)
    atomicWrite(absolutePath, data)
    return { relativePath, absolutePath }
  }

  saveCompositeImage(input: { workspace: string; canvasId: string }, nodeId: string, extension: 'jpg' | 'png', data: Buffer): { source: string; absolutePath: string; outputRelativePath: string; outputAbsolutePath: string } {
    checkCanvasRevision(this.get(input).revision ?? 0)
    validId(nodeId, 'invalid_canvas_node_id')
    const workspace = realpathSync(input.workspace)
    const root = this.root(workspace, input.canvasId)
    const source = `assets/images/${nodeId}.${extension}`
    const absolutePath = join(root, source)
    atomicWrite(absolutePath, data)
    const outputs = join(workspace, 'outputs')
    ensureDirectory(outputs)
    const outputRelativePath = `outputs/poster-${nodeId.slice(0, 8)}.${extension}`
    const outputAbsolutePath = join(workspace, outputRelativePath)
    atomicCopy(absolutePath, outputAbsolutePath)
    return { source, absolutePath, outputRelativePath, outputAbsolutePath }
  }

  reviewExists(input: { workspace: string; canvasId: string }, nodeId: string, round: number): boolean {
    validId(nodeId, 'invalid_canvas_node_id')
    if (!Number.isInteger(round) || round < 1 || round > 3) fail('invalid_design_jury_round')
    const reviews = join(this.root(input.workspace, input.canvasId), 'reviews')
    const cycle = this.latestReviewCycle(reviews, nodeId)
    if (!cycle) return false
    return existsSync(this.reviewPath(reviews, nodeId, cycle.number, round, cycle.legacy))
  }

  saveReview(input: { workspace: string; canvasId: string }, nodeId: string, round: number, value: unknown): string {
    validId(nodeId, 'invalid_canvas_node_id')
    if (!Number.isInteger(round) || round < 1 || round > 3) fail('invalid_design_jury_round')
    const reviews = join(this.root(input.workspace, input.canvasId), 'reviews')
    const latest = this.latestReviewCycle(reviews, nodeId)
    const cycle = round === 1 ? (latest?.number ?? 0) + 1 : latest?.number
    if (!cycle) fail('design_jury_previous_round_required')
    const path = this.reviewPath(reviews, nodeId, cycle, round, round !== 1 && Boolean(latest?.legacy))
    if (existsSync(path)) fail('design_jury_round_exists')
    atomicWrite(path, serialize(value))
    return path
  }

  private latestReviewCycle(reviews: string, nodeId: string): { number: number; legacy: boolean } | undefined {
    let latest = 0
    const prefix = `${nodeId}-cycle-`
    for (const name of readdirSync(reviews)) {
      if (!name.startsWith(prefix)) continue
      const cycle = Number(name.slice(prefix.length).match(/^(\d+)-round-[1-3]\.json$/)?.[1])
      if (Number.isSafeInteger(cycle) && cycle > latest) latest = cycle
    }
    if (latest) return { number: latest, legacy: false }
    const legacy = [1, 2, 3].some(round => existsSync(join(reviews, `${nodeId}-round-${round}.json`)))
    return legacy ? { number: 1, legacy: true } : undefined
  }

  private reviewPath(reviews: string, nodeId: string, cycle: number, round: number, legacy: boolean): string {
    return join(reviews, legacy ? `${nodeId}-round-${round}.json` : `${nodeId}-cycle-${cycle}-round-${round}.json`)
  }

  createHtmlArtifact(input: { workspace: string; canvasId: string }, nodeId: string): string {
    validId(nodeId, 'invalid_canvas_node_id')
    const root = this.root(input.workspace, input.canvasId)
    const artifact = join(root, 'artifacts', nodeId)
    ensureDirectory(artifact)
    return artifact
  }

  duplicateHtmlArtifact(input: { workspace: string; canvasId: string }, sourceNodeId: string, targetNodeId: string): void {
    validId(sourceNodeId, 'invalid_canvas_node_id')
    validId(targetNodeId, 'invalid_canvas_node_id')
    const artifacts = join(this.root(input.workspace, input.canvasId), 'artifacts')
    const source = join(artifacts, sourceNodeId)
    const destination = join(artifacts, targetNodeId)
    const temporary = join(artifacts, `.${targetNodeId}.${randomUUID()}.tmp`)
    if (!existsSync(source) || existsSync(destination)) fail('canvas_storage_unsafe')
    try {
      copyDirectory(source, temporary)
      renameSync(temporary, destination)
      syncDirectory(artifacts)
    } finally {
      rmSync(temporary, { recursive: true, force: true })
    }
  }

  removeHtmlArtifact(input: { workspace: string; canvasId: string }, nodeId: string): void {
    validId(nodeId, 'invalid_canvas_node_id')
    const artifacts = join(this.root(input.workspace, input.canvasId), 'artifacts')
    const artifact = join(artifacts, nodeId)
    if (existsSync(artifact) && lstatSync(artifact).isSymbolicLink()) fail('canvas_storage_unsafe')
    rmSync(artifact, { recursive: true, force: true })
    syncDirectory(artifacts)
  }

  htmlArtifactAsset(input: { workspace: string; canvasId: string }, nodeId: string, assetPath: string): string {
    validId(nodeId, 'invalid_canvas_node_id')
    if (typeof assetPath !== 'string' || !assetPath || assetPath.includes('\0') || isAbsolute(assetPath)) fail('invalid_canvas_artifact_asset')
    const artifact = this.createHtmlArtifact(input, nodeId)
    const requested = resolve(artifact, assetPath)
    if (!inside(artifact, requested) || !existsSync(requested)) fail('invalid_canvas_artifact_asset')
    const stat = lstatSync(requested)
    if (stat.isSymbolicLink() || !stat.isFile() || !IMAGE_EXTENSIONS.has(extname(requested).toLowerCase())) fail('invalid_canvas_artifact_asset')
    const resolved = realpathSync(requested)
    if (!inside(realpathSync(artifact), resolved)) fail('invalid_canvas_artifact_asset')
    return resolved
  }

  replaceHtmlArtifactAsset(input: { workspace: string; canvasId: string }, nodeId: string, assetPath: string, sourcePath: string): string {
    checkCanvasRevision(this.get(input).revision ?? 0)
    const destination = this.htmlArtifactAsset(input, nodeId, assetPath)
    const workspace = realpathSync(input.workspace)
    const requestedSource = resolve(workspace, sourcePath)
    if (!inside(workspace, requestedSource) || !existsSync(requestedSource)) fail('invalid_canvas_artifact_asset')
    const sourceStat = lstatSync(requestedSource)
    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) fail('invalid_canvas_artifact_asset')
    const source = realpathSync(requestedSource)
    if (!inside(workspace, source) || !IMAGE_EXTENSIONS.has(extname(source).toLowerCase())) fail('invalid_canvas_artifact_asset')
    const tmp = `${destination}.${randomUUID()}.tmp`
    try { copyFileSync(source, tmp, constants.COPYFILE_EXCL); renameSync(tmp, destination); syncDirectory(dirname(destination)) } finally { rmSync(tmp, { force: true }) }
    return destination
  }

  updateHtmlArtifact(input: { workspace: string; canvasId: string }, nodeId: string, content: string, expectedContent?: string): string {
    checkCanvasRevision(this.get(input).revision ?? 0)
    if (Buffer.byteLength(content, 'utf8') > MAX_HTML_ARTIFACT_BYTES) fail('canvas_html_too_large')
    const artifact = this.createHtmlArtifact(input, nodeId)
    const entry = join(artifact, 'index.html')
    if (existsSync(entry)) {
      const stat = lstatSync(entry)
      if (stat.isSymbolicLink() || !stat.isFile()) fail('canvas_storage_unsafe')
    }
    // Agent 直接写文件不会更新 canvas.json，必须比较真实文件，不能只比较画布时间戳。
    if (expectedContent !== undefined && (!existsSync(entry) || readFileSync(entry, 'utf8') !== expectedContent)) fail('canvas_html_content_conflict')
    atomicWrite(entry, content)
    return entry
  }

  commitHtmlArtifact(input: { workspace: string; canvasId: string }, nodeId: string): string {
    const artifact = this.createHtmlArtifact(input, nodeId)
    const entry = join(artifact, 'index.html')
    if (!existsSync(entry)) fail('canvas_html_entry_missing')
    const stat = lstatSync(entry)
    if (stat.isSymbolicLink() || !stat.isFile()) fail('canvas_storage_unsafe')
    if (stat.size > MAX_HTML_ARTIFACT_BYTES) fail('canvas_html_too_large')
    return entry
  }

  apply(input: { workspace: string; canvasId: string }, value: CanvasOperation | unknown, now = Date.now()): CanvasDocument {
    const current = this.get(input)
    const operation = parseCanvasOperation(value)
    checkCanvasRevision(current.revision ?? 0)
    if ((current.revision ?? 0) >= Number.MAX_SAFE_INTEGER) fail('canvas_revision_exhausted')
    const next = { ...applyCanvasOperation(current, operation, now), revision: (current.revision ?? 0) + 1 }
    const root = this.root(input.workspace, input.canvasId)
    const canvasPath = join(root, 'canvas.json')
    const pendingPath = join(root, 'history', 'pending.json')
    const before = readFileSync(canvasPath, 'utf8')
    const after = serialize(next)
    const pending: PendingWrite = { schemaVersion: 1, beforeDigest: digest(before), afterDigest: digest(after), operation, document: next }
    atomicWrite(pendingPath, serialize(pending))
    atomicWrite(canvasPath, after)
    rmSync(pendingPath, { force: true })
    syncDirectory(dirname(pendingPath))
    committedCanvasRevision(next.revision)
    return next
  }

  private recover(root: string, canvasId: string): void {
    const pendingPath = join(root, 'history', 'pending.json')
    if (!existsSync(pendingPath)) return
    const canvasPath = join(root, 'canvas.json')
    try {
      const pending = JSON.parse(readFileSync(pendingPath, 'utf8')) as PendingWrite
      if (!record(pending) || pending.schemaVersion !== 1 || typeof pending.beforeDigest !== 'string' || typeof pending.afterDigest !== 'string') fail('canvas_recovery_conflict')
      const document = parseCanvasDocument(pending.document, canvasId)
      const current = readFileSync(canvasPath, 'utf8')
      const currentDigest = digest(current)
      if (currentDigest === pending.beforeDigest) atomicWrite(canvasPath, serialize(document))
      else if (currentDigest !== pending.afterDigest) fail('canvas_recovery_conflict')
      rmSync(pendingPath, { force: true })
      syncDirectory(dirname(pendingPath))
    } catch (error) {
      if (error instanceof CanvasError) throw error
      fail('canvas_recovery_conflict')
    }
  }
}
