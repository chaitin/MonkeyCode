/**
 * [INPUT]: 依赖交互读取协商、可信端点和共享正文读取器。
 * [OUTPUT]: 读取当前投递的完整正文，核对设备、连接与交互身份。
 * [POS]: 交互数据通道协调器；取消只结束读取，不产生用户回答。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { checkedInteractionBody, ErrorCode, type InteractionBody, type InteractionReference, type RuntimeEndpoint } from '@monkeyai/protocol'
import { readRuntimeResult, RUNTIME_READ_MAX_BYTES } from '@/services/host/runtime-read'

interface Connection { endpoint: RuntimeEndpoint; limit: number; abort: AbortController }
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
export class ClientInteractionReads {
  private connection: Connection | null = null
  attach(endpoint: RuntimeEndpoint | undefined, support: unknown): void {
    this.detach()
    if (endpoint?.target?.transport !== 'relay' || !object(support) || support.version !== 1 || !Number.isSafeInteger(support.maxBytes) || Number(support.maxBytes) <= 0 || Number(support.maxBytes) > RUNTIME_READ_MAX_BYTES) return
    this.connection = { endpoint, limit: Number(support.maxBytes), abort: new AbortController() }
  }
  detach(): void { this.connection?.abort.abort(); this.connection = null }
  async read(reference: InteractionReference, signal: AbortSignal): Promise<InteractionBody> {
    const connection = this.connection
    if (!connection) throw new Error(ErrorCode.interactionReadsUnavailable)
    const abort = new AbortController(), stop = () => abort.abort()
    connection.abort.signal.addEventListener('abort', stop, { once: true })
    signal.addEventListener('abort', stop, { once: true })
    if (connection.abort.signal.aborted || signal.aborted) stop()
    const check = () => { if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged); abort.signal.throwIfAborted() }
    try {
      const result = await readRuntimeResult(connection.endpoint, 'read/interaction', { method: '_monkeyai/session/interaction/get', params: reference }, { signal: abort.signal, maxBytes: connection.limit, check, failed: ErrorCode.interactionReadFailed, tooLarge: ErrorCode.interactionReadTooLarge })
      check()
      return checkedInteractionBody(reference, result)
    } finally { connection.abort.signal.removeEventListener('abort', stop); signal.removeEventListener('abort', stop); stop() }
  }
}
export const clientInteractionReads = new ClientInteractionReads()
