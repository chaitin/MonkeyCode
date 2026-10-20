import { productionTailCaptureMs, type ProductionVideoInput } from '@monkeyai/protocol'
import { captureVideoFrames } from './video-frame-source'

/** 复用已有截帧解码器；取实际剪辑出点前的画面，不生成或猜测尾帧。 */
export async function captureProductionVideoTail(url: string, input: ProductionVideoInput, signal?: AbortSignal): Promise<string> {
  return captureProductionFrameAt(url, productionTailCaptureMs(input), signal)
}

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
