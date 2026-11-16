/**
 * [INPUT]: 依赖素材地址、视频截帧和转场边界时间。
 * [OUTPUT]: 提供转场目录共用的出场帧与入场帧。
 * [POS]: 工程转场预览 hook；同一素材对只解码一次，卸载释放代理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { clientFiles } from '@/services/acp/files'
import { useEffect, useState } from 'react'
import { workspaceMediaLink } from './MediaProjectVisuals'
import { captureVideoFrames } from './video-frame-source'
import { mediaProjectTransitionPreviewTime, type MediaProjectTransitionPreviewPair } from './media-project-transitions'

export function useMediaProjectTransitionPreviews({ sessionId, designPath, pair }: {
  sessionId: string
  designPath: string
  pair?: MediaProjectTransitionPreviewPair
}) {
  const outgoing = pair?.outgoing, incoming = pair?.incoming
  const outgoingTime = outgoing ? mediaProjectTransitionPreviewTime(outgoing, 'end') : 0
  const incomingTime = incoming ? mediaProjectTransitionPreviewTime(incoming, 'start') : 0
  const outgoingSource = outgoing?.source, outgoingKind = outgoing?.kind
  const incomingSource = incoming?.source, incomingKind = incoming?.kind
  const key = JSON.stringify([sessionId, designPath, outgoingSource, outgoingKind, outgoingTime, incomingSource, incomingKind, incomingTime])
  const [frames, setFrames] = useState<{ key: string; outgoing: string; incoming: string }>()
  const [failure, setFailure] = useState<string>()

  useEffect(() => {
    if (!outgoingSource || !incomingSource) return
    const controller = new AbortController()
    const resourceUrls: string[] = []
    const load = async (source: string, kind: string | undefined, timeMs: number) => {
      const url = await workspaceMediaLink(sessionId, `${designPath}/${source}`)
      if (url) { if (controller.signal.aborted) clientFiles.releaseResource(url); else resourceUrls.push(url) }
      if (controller.signal.aborted) return ''
      if (!url) throw new Error('无法读取素材')
      if (kind === 'image') return url
      let frame = ''
      await captureVideoFrames(url, [timeMs], { maxEdge: 320, signal: controller.signal, onFrame: (_, value) => { frame = value } })
      if (!frame && !controller.signal.aborted) throw new Error('无法读取片段画面')
      return frame
    }
    // 整个转场目录共用两张边界帧，不为每张卡片重复解码。
    void Promise.all([load(outgoingSource, outgoingKind, outgoingTime), load(incomingSource, incomingKind, incomingTime)])
      .then(([outgoing, incoming]) => { if (!controller.signal.aborted) { setFailure(undefined); setFrames({ key, outgoing, incoming }) } })
      .catch(() => { if (!controller.signal.aborted) setFailure(key) })
    return () => { controller.abort(); resourceUrls.forEach(url => clientFiles.releaseResource(url)) }
  }, [designPath, incomingKind, incomingSource, incomingTime, key, outgoingKind, outgoingSource, outgoingTime, sessionId])

  const current = frames?.key === key ? frames : undefined
  const status = !pair ? 'empty' : failure === key ? 'error' : current ? 'ready' : 'loading'
  return { key, status, outgoing: current?.outgoing, incoming: current?.incoming, onError: () => setFailure(key) }
}
