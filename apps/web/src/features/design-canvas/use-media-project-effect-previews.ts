/**
 * [INPUT]: 依赖素材地址、视频截帧、颜色渲染器和效果参数。
 * [OUTPUT]: 提供效果目录共用帧与效果预览绘制。
 * [POS]: 工程效果预览 hook；切换素材或卸载时取消读取并释放代理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { clientFiles } from '@/services/acp/files'
import { useEffect, useRef, useState } from 'react'
import type { MediaProjectEffect, MediaProjectEffectKind, MediaProjectMediaClip } from '@monkeyai/protocol'
import { workspaceMediaLink } from './MediaProjectVisuals'
import { captureVideoFrames } from './video-frame-source'
import { ColorGradingRenderer } from './color-grading-renderer'
import { MEDIA_PROJECT_EFFECT_DEFAULT_INTENSITY, mediaProjectEffectGrading, mediaProjectEffectPreviewProgress, mediaProjectEffectPreviewTime } from './media-project-effects'

export function useMediaProjectEffectPreviews({ sessionId, designPath, clip, kinds, effects, activeKind }: {
  sessionId: string
  designPath: string
  clip?: MediaProjectMediaClip
  kinds: string
  effects: MediaProjectEffect[]
  activeKind?: MediaProjectEffectKind
}) {
  const canvases = useRef(new Map<MediaProjectEffectKind, HTMLCanvasElement>())
  const renderer = useRef<ColorGradingRenderer | undefined>(undefined)
  const { kind, source } = clip ?? {}
  const timeMs = clip ? mediaProjectEffectPreviewTime(clip) : 0
  const key = JSON.stringify([sessionId, designPath, kind, source, timeMs])
  const [frame, setFrame] = useState<{ key: string; image: HTMLImageElement }>()
  const [failure, setFailure] = useState<string>()

  useEffect(() => {
    setFrame(undefined)
    setFailure(undefined)
    if (!source || (kind !== 'video' && kind !== 'image')) return
    const controller = new AbortController()
    const resourceUrls: string[] = []
    const image = document.createElement('img')
    image.crossOrigin = 'anonymous'
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      const url = await workspaceMediaLink(sessionId, `${designPath}/${source}`)
      if (url) { if (controller.signal.aborted) clientFiles.releaseResource(url); else resourceUrls.push(url) }
      if (controller.signal.aborted) return
      if (!url) throw new Error('无法读取素材')
      let frameUrl = url
      if (kind === 'video') {
        frameUrl = ''
        await captureVideoFrames(url, [timeMs], { maxEdge: 320, signal: controller.signal, onFrame: (_, value) => { frameUrl = value } })
      }
      if (controller.signal.aborted) return
      if (!frameUrl) throw new Error('无法读取片段画面')
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('读取画面超时')), 30_000)
        image.onload = () => resolve()
        image.onerror = () => reject(new Error('无法读取片段画面'))
        controller.signal.addEventListener('abort', () => reject(new DOMException('已取消预览', 'AbortError')), { once: true })
        image.src = frameUrl
      })
      if (controller.signal.aborted) return
      if (!image.naturalWidth || !image.naturalHeight) throw new Error('片段画面为空')
      setFrame({ key, image })
    }
    void load().catch(() => { if (!controller.signal.aborted) setFailure(key) }).finally(() => {
      clearTimeout(timer)
      image.onload = image.onerror = null
    })
    return () => {
      controller.abort()
      resourceUrls.forEach(url => clientFiles.releaseResource(url))
      clearTimeout(timer)
      image.onload = image.onerror = null
      image.removeAttribute('src')
    }
  }, [designPath, key, kind, sessionId, source, timeMs])

  const image = frame?.key === key ? frame.image : undefined
  useEffect(() => {
    if (!image) return
    try {
      // 整个目录共用一个 GPU 上下文；每张卡片只接收一次 2D 拷贝，避免挤掉播放器的上下文。
      renderer.current = new ColorGradingRenderer(document.createElement('canvas'), { preserveAlpha: true, verify: 'on-change' })
    } catch { setFailure(key) }
    return () => { renderer.current?.dispose(); renderer.current = undefined }
  }, [image, key])

  useEffect(() => {
    const gpu = renderer.current
    if (!image || !gpu) return
    let animation = 0
    const paint = (kind: MediaProjectEffectKind, intensity: number, seconds = 0) => {
      const canvas = canvases.current.get(kind)
      if (!canvas) return
      const context = canvas.getContext('2d')
      if (!context) throw new Error('无法初始化效果卡片')
      const { grading, extras } = mediaProjectEffectGrading([{ ...effects.find(effect => effect.kind === kind), kind, intensity, enabled: true }])
      const output = gpu.render(image, image.naturalWidth, image.naturalHeight, grading, seconds, 320, extras)
      if (canvas.width !== output.width || canvas.height !== output.height) { canvas.width = output.width; canvas.height = output.height }
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.drawImage(output, 0, 0)
    }
    try {
      for (const kind of kinds.split(',').filter(Boolean) as MediaProjectEffectKind[]) {
        paint(kind, effects.find(effect => effect.kind === kind)?.intensity ?? MEDIA_PROJECT_EFFECT_DEFAULT_INTENSITY)
      }
    } catch { setFailure(key); return }
    if (activeKind && kinds.split(',').includes(activeKind)) {
      let start: number | undefined
      const animate = (now: number) => {
        start ??= now
        try { paint(activeKind, mediaProjectEffectPreviewProgress(now - start), now / 1000) }
        catch { setFailure(key); return }
        animation = requestAnimationFrame(animate)
      }
      animation = requestAnimationFrame(animate)
    }
    return () => cancelAnimationFrame(animation)
  }, [activeKind, effects, image, key, kinds])

  const status = !source ? 'empty' : failure === key ? 'error' : image ? 'ready' : 'loading'
  return { canvases, key, status }
}
