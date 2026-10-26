/**
 * [INPUT]: 用户选择的本地 PNG、JPEG、WebP、GIF、MP4 或 WebM 文件。
 * [OUTPUT]: 静态图仍解码、缩放并重新编码为有界 WebP；GIF、动态 WebP 和视频保留原始字节，不重新编码。
 * [POS]: 自定义主题背景的文件入口；与聊天附件上传无关。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BACKGROUND_IMAGE_MAX_LENGTH } from '@monkeyai/host-bridge'
import { isAnimatedWebp, isGif, isMp4, isWebm } from './background-motion'

export const BACKGROUND_FILE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm'
const IMAGE_MAX_BYTES = 20 * 1024 * 1024
const VIDEO_MAX_BYTES = 30 * 1024 * 1024
const VIDEO_MAX_SECONDS = 30
const MAX_PIXELS = 40_000_000

export type PreparedBackground =
  | { kind: 'static'; image: string }
  | { kind: 'image' | 'video'; blob: Blob }

export async function prepareBackground(file: File): Promise<PreparedBackground> {
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer())
  if (isGif(head)) return prepareMotionImage(file, 'image/gif')
  if (isWebm(head)) return prepareVideo(file, 'video/webm')
  if (isMp4(head)) return prepareVideo(file, 'video/mp4')
  if (file.type === 'image/webp' || (asciiAt(head, 0, 'RIFF') && asciiAt(head, 8, 'WEBP'))) {
    if (file.size > IMAGE_MAX_BYTES) throw new Error('tooLarge')
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (isAnimatedWebp(bytes)) return prepareMotionImage(file.type === 'image/webp' ? file : new File([bytes], file.name, { type: 'image/webp' }), 'image/webp')
  }
  if (file.type.startsWith('video/')) throw new Error(file.type === 'video/quicktime' ? 'unsupported' : 'invalidImage')
  return { kind: 'static', image: await prepareStaticImage(file) }
}

async function prepareMotionImage(file: File, type: string): Promise<PreparedBackground> {
  if (file.size > IMAGE_MAX_BYTES) throw new Error('tooLarge')
  await measureImage(file)
  return { kind: 'image', blob: file.type === type ? file : new Blob([file], { type }) }
}

async function prepareVideo(file: File, type: string): Promise<PreparedBackground> {
  if (file.size > VIDEO_MAX_BYTES) throw new Error('tooLarge')
  await probeVideo(file)
  return { kind: 'video', blob: file.type === type ? file : new Blob([file], { type }) }
}

async function prepareStaticImage(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('unsupported')
  if (file.size > IMAGE_MAX_BYTES) throw new Error('tooLarge')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('invalidImage'))
      image.src = url
    })
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('invalidImage')
    if (image.naturalWidth * image.naturalHeight > MAX_PIXELS) throw new Error('tooLarge')
    const scale = Math.min(1, 2560 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('invalidImage')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.86, 0.72, 0.55, 0.35]) {
      const result = canvas.toDataURL('image/webp', quality)
      if (result.length <= BACKGROUND_IMAGE_MAX_LENGTH) return result
    }
    throw new Error('tooLarge')
  } finally {
    URL.revokeObjectURL(url)
  }
}

function measureImage(file: File): Promise<void> {
  const url = URL.createObjectURL(file)
  const image = new Image()
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => done(new Error('invalidImage')), 8000)
    const done = (error?: Error) => {
      window.clearTimeout(timer)
      image.onload = null
      image.onerror = null
      URL.revokeObjectURL(url)
      if (error) reject(error)
      else resolve()
    }
    image.onload = () => {
      if (!image.naturalWidth || !image.naturalHeight) done(new Error('invalidImage'))
      else if (image.naturalWidth * image.naturalHeight > MAX_PIXELS) done(new Error('tooLarge'))
      else done()
    }
    image.onerror = () => done(new Error('invalidImage'))
    image.src = url
  })
}

function probeVideo(file: File): Promise<void> {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.preload = 'metadata'
  video.muted = true
  video.playsInline = true
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => done(new Error('invalidImage')), 8000)
    const done = (error?: Error) => {
      window.clearTimeout(timer)
      video.onloadedmetadata = null
      video.onerror = null
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
      if (error) reject(error)
      else resolve()
    }
    video.onloadedmetadata = () => {
      const pixels = video.videoWidth * video.videoHeight
      if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration) || video.duration <= 0) done(new Error('invalidImage'))
      else if (pixels > MAX_PIXELS) done(new Error('tooLarge'))
      else if (video.duration > VIDEO_MAX_SECONDS) done(new Error('tooLong'))
      else done()
    }
    video.onerror = () => done(new Error('invalidImage'))
    video.src = url
  })
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false
  for (let index = 0; index < text.length; index++) if (bytes[offset + index] !== text.charCodeAt(index)) return false
  return true
}
