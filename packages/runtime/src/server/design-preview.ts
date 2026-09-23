import { randomUUID } from 'node:crypto'
import { RequestError } from '@agentclientprotocol/sdk'
import type { CanvasPreviewRequestNotification } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'

interface Pending {
  resolve(value: string): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

export class DesignPreviewCoordinator {
  private readonly pending = new Map<string, Pending>()
  private readonly broadcast: (method: string, params: unknown) => void

  constructor(broadcast: (method: string, params: unknown) => void) {
    this.broadcast = broadcast
  }

  request(input: Omit<CanvasPreviewRequestNotification, 'requestId'>): Promise<string> {
    const requestId = randomUUID()
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error('canvas_preview_timeout'))
      }, 20_000)
      this.pending.set(requestId, { resolve, reject, timer })
      this.broadcast(M.designCanvasPreviewRequested.name, { requestId, ...input })
    })
  }

  resolve(input: { requestId: string; dataUrl?: string; error?: string }): { accepted: true } {
    const pending = this.pending.get(input.requestId)
    if (!pending) throw RequestError.invalidParams({ reason: 'canvas_preview_request_not_found' })
    if ((typeof input.dataUrl !== 'string' || !input.dataUrl) === (typeof input.error !== 'string' || !input.error)) throw RequestError.invalidParams({ reason: 'invalid_canvas_preview_result' })
    this.pending.delete(input.requestId)
    clearTimeout(pending.timer)
    if (input.dataUrl) pending.resolve(input.dataUrl)
    else pending.reject(new Error(input.error))
    return { accepted: true }
  }

  close(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('runtime_closed'))
    }
    this.pending.clear()
  }
}
