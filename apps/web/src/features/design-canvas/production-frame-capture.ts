import { captureVideoFrames } from './video-frame-source'

export async function captureProductionFrameAt(url: string, captureMs: number, signal?: AbortSignal): Promise<string> {
  for (const quality of [.92, .82, .7]) {
    let frame = ''
    await captureVideoFrames(url, [captureMs], { maxEdge: 4096, quality, endPaddingMs: 1, strictTime: true, signal, onFrame: (_index, dataUrl) => { frame = dataUrl } })
    if (signal?.aborted) throw new DOMException('已取消取帧', 'AbortError')
    if (!frame) throw new Error('无法解码实际剪辑尾帧，请检查视频后重试')
    if (frame.length <= 13_981_000) return frame
  }
  throw new Error('实际尾帧超过图片导入大小限制，请先处理素材；不会以其他图片替代')
}
