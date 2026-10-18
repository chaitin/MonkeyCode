/**
 * [INPUT]: 依赖已验证终端身份、动态宿主端点、显示回调与 WebSocket。
 * [OUTPUT]: 提供逐附着的回放、ACK、输入队列、接管和心跳。
 * [POS]: 终端数据通道；断线或失去控制权即清空未确认输入，禁止自动重发。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode, deviceKey, parseTerminalFrame, runtimeTerminalTarget, terminalBase64, terminalBytes, TERMINAL_FRAME_BYTES, TERMINAL_INPUT_BYTES, TERMINAL_INPUT_QUEUE_BYTES, type RuntimeEndpoint, type TerminalClientFrame, type TerminalIdentity, type TerminalServerFrame, type TerminalSize } from '@monkeyai/protocol'
import { openWebSocket } from '../acp/websocket-stream.ts'

export interface ConnectionOptions {
  endpoint: RuntimeEndpoint
  getEndpoint(rejectedToken?: string): Promise<RuntimeEndpoint | null>
  identity: TerminalIdentity
  viewId: string
  viewGeneration: number
  afterSeq: number
  reattach: boolean
  output(frame: Extract<TerminalServerFrame, { type: 'output' | 'size' | 'exit' }>): Promise<void>
  message(frame: TerminalServerFrame): void
  disconnected(error?: Error): void
  unknownInput(): void
  inputPending?(pending: boolean): void
}

export class TerminalConnection {
  private readonly options: ConnectionOptions
  private readonly abort = new AbortController()
  private socket: WebSocket | null = null
  private processing: Promise<void> = Promise.resolve()
  private queuedBytes = 0
  private queuedFrames = 0
  private ready = false
  private exited = false
  private attachmentId = ''
  private controller = ''
  private generation = 0
  private controlPending = false
  private inputSeq = 0
  private inputs: Uint8Array[] = []
  private inputBytes = 0
  private inflight: { sequence: number; bytes: number } | null = null
  private abandonedInput = 0
  private explicitClose = false
  private lastActivity = Date.now()
  private watchdog: ReturnType<typeof setInterval> | null = null
  private lastSeq: number

  constructor(options: ConnectionOptions) { this.options = options; this.lastSeq = options.afterSeq }

  async open(): Promise<void> {
    let endpoint = await this.endpoint()
    try { this.socket = await openWebSocket(runtimeTerminalTarget(endpoint, this.options.reattach), this.abort.signal) }
    catch (error) {
      if (this.abort.signal.aborted || endpoint.target?.transport !== 'relay') throw error
      endpoint = await this.endpoint(endpoint.token)
      this.socket = await openWebSocket(runtimeTerminalTarget(endpoint, this.options.reattach), this.abort.signal)
    }
    this.abort.signal.throwIfAborted()
    const socket = this.socket
    socket.addEventListener('message', event => this.receive(event.data))
    socket.addEventListener('close', () => this.lost())
    socket.addEventListener('error', () => this.lost(new Error(ErrorCode.terminalUnavailable)))
    this.send({ type: 'attach', ...this.options.identity, viewId: this.options.viewId, viewGeneration: this.options.viewGeneration, afterSeq: this.options.afterSeq, mode: 'control-if-free' })
    this.watchdog = setInterval(() => { if (Date.now() - this.lastActivity > 45_000) this.lost(new Error(ErrorCode.terminalUnavailable)) }, 1000)
  }

  private async endpoint(rejected?: string): Promise<RuntimeEndpoint> {
    const endpoint = await this.options.getEndpoint(rejected)
    this.abort.signal.throwIfAborted()
    if (!endpoint || Boolean(endpoint.target) !== Boolean(this.options.endpoint.target)
      || endpoint.target && this.options.endpoint.target && deviceKey(endpoint.target) !== deviceKey(this.options.endpoint.target)) throw new Error(ErrorCode.terminalStaleInstance)
    return endpoint
  }

  private receive(raw: unknown): void {
    if (this.abort.signal.aborted) return
    if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > TERMINAL_FRAME_BYTES) { this.lost(new Error(ErrorCode.invalidTerminalInput)); return }
    let frame: TerminalServerFrame | null
    try { frame = parseTerminalFrame(JSON.parse(raw)) } catch { frame = null }
    if (!frame) { this.lost(new Error(ErrorCode.invalidTerminalInput)); return }
    this.lastActivity = Date.now()
    if (frame.type === 'heartbeat') { this.send(frame); return }
    // 控制权变化先禁止键盘；输出仍按先前顺序完成，避免旧 write 回调污染续接序号。
    if (frame.type === 'control') {
      if (frame.controlGeneration < this.generation) return
      this.controller = frame.controller?.attachmentId ?? ''; this.generation = frame.controlGeneration; this.controlPending = frame.pending
      if (!this.canInput) this.clearInput()
      this.options.message(frame)
      return
    }
    const bytes = raw.length
    if (++this.queuedFrames > 256 || (this.queuedBytes += bytes) > 512 * 1024) { this.lost(new Error(ErrorCode.terminalLimitReached)); return }
    const message = frame
    this.processing = this.processing.then(async () => {
      await this.consume(message)
    }).catch((error: unknown) => this.lost(error instanceof Error ? error : new Error(ErrorCode.terminalProtocolFailed))).finally(() => { this.queuedFrames--; this.queuedBytes -= bytes })
  }

  private async consume(frame: TerminalServerFrame): Promise<void> {
    if (frame.type === 'attached') {
      if (frame.runtimeInstanceId !== this.options.identity.runtimeInstanceId || frame.terminalId !== this.options.identity.terminalId || frame.sessionId !== this.options.identity.sessionId
        || frame.viewId !== this.options.viewId || frame.viewGeneration !== this.options.viewGeneration) throw new Error(ErrorCode.terminalStaleInstance)
      this.attachmentId = frame.attachmentId
      this.exited = ['exited', 'closed', 'failed'].includes(frame.state)
      if (frame.controlGeneration >= this.generation) { this.controller = frame.controller?.attachmentId ?? ''; this.generation = frame.controlGeneration; this.controlPending = frame.controlPending ?? false }
    } else if (frame.type === 'output' || frame.type === 'size' || frame.type === 'exit') {
      if (!this.attachmentId || frame.seq !== this.lastSeq + 1) throw new Error(ErrorCode.invalidTerminalSequence)
      if (frame.type === 'output') terminalBytes(frame.data)
      await this.options.output(frame)
      this.lastSeq = frame.seq
      this.send({ type: 'ack', seq: this.lastSeq })
      if (frame.type === 'exit') {
        this.exited = true
        this.clearInput()
        if (this.ready) this.close()
      }
    } else if (frame.type === 'replay_end') {
      if (!this.attachmentId || frame.seq > this.lastSeq) throw new Error(ErrorCode.invalidTerminalSequence)
      this.ready = true; this.send({ type: 'ack', seq: this.lastSeq })
      if (this.exited) this.close()
    } else if (frame.type === 'input_ack') {
      if (frame.inputSeq <= this.abandonedInput) return
      if (!this.inflight || frame.inputSeq !== this.inflight.sequence || frame.writtenBytes !== this.inflight.bytes) throw new Error(ErrorCode.invalidTerminalSequence)
      this.inputBytes -= this.inflight.bytes; this.inflight = null
      if (this.inputs.length === 0) this.options.inputPending?.(false)
      this.pumpInput()
    } else if (frame.type === 'error') {
      if (frame.requestType === 'input') {
        if (frame.inputSeq !== undefined && frame.inputSeq <= this.abandonedInput) return
        this.clearInput(frame.outcomeUnknown === true)
      }
    }
    this.options.message(frame)
  }

  get canInput(): boolean { return this.ready && !this.exited && !this.controlPending && this.controller === this.attachmentId && this.attachmentId !== '' && !this.abort.signal.aborted }
  get observedGeneration(): number { return this.generation }
  get settled(): Promise<void> { return this.processing }

  write(data: Uint8Array): void {
    if (!this.canInput) throw new Error(ErrorCode.terminalControlChanged)
    if (this.inputBytes + data.length > TERMINAL_INPUT_QUEUE_BYTES) throw new Error(ErrorCode.terminalLimitReached)
    for (let offset = 0; offset < data.length; offset += TERMINAL_INPUT_BYTES) this.inputs.push(data.slice(offset, offset + TERMINAL_INPUT_BYTES))
    this.inputBytes += data.length; this.pumpInput()
  }
  private pumpInput(): void {
    if (!this.canInput || this.inflight || this.inputs.length === 0) return
    const data = this.inputs.shift()!
    this.inflight = { sequence: ++this.inputSeq, bytes: data.length }
    this.options.inputPending?.(true)
    this.send({ type: 'input', inputSeq: this.inputSeq, controlGeneration: this.generation, data: terminalBase64(data) })
  }
  resize(size: TerminalSize): void { if (this.canInput) this.send({ type: 'resize', ...size, controlGeneration: this.generation }) }
  claim(): void { if (this.ready) this.send({ type: 'claim', expectedControlGeneration: this.generation }) }
  private send(frame: TerminalClientFrame): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.abort.signal.aborted) return
    const data = JSON.stringify(frame)
    if (this.socket.bufferedAmount + data.length > 128 * 1024) { this.lost(new Error(ErrorCode.terminalLimitReached)); return }
    this.socket.send(data)
  }
  private clearInput(uncertain = true): void {
    if (this.inflight) {
      this.abandonedInput = this.inflight.sequence
      if (uncertain) this.options.unknownInput()
      else this.options.inputPending?.(false)
    }
    this.inputs = []; this.inputBytes = 0; this.inflight = null
  }
  private lost(error?: Error): void {
    if (this.abort.signal.aborted) return
    this.clearInput(); this.ready = false; this.abort.abort(); this.socket?.close()
    if (this.watchdog) clearInterval(this.watchdog)
    if (!this.explicitClose) this.options.disconnected(error)
  }
  close(): void { this.explicitClose = true; this.lost() }
}
