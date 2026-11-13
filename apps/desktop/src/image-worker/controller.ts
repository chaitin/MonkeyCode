/**
 * [INPUT]: 依赖注入的子进程启动器、纯 IPC 校验和图片故障契约。
 * [OUTPUT]: 提供一次加载结论、独立桌面状态、有界队列与取消回收；探测等待者也占用队列预算。
 * [POS]: worker 监督逻辑；不导入 Electron，故障不改写已结束的公共加载结论。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { ImageCapabilityError, imageCapabilityFailure, imageUnavailable, type ImageProcessingStatus, type ImageUnavailableReason, type SharpPreflight } from '@monkeyai/protocol'
import { IMAGE_LIMITS, imageJobBytes, imageJobError, isImageJob, isImageResult, type ImageJob, type ImageResults, type ImageWorkerRequest } from './protocol'

export interface ImageChild {
  pid?: number
  postMessage(message: ImageWorkerRequest): void
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  kill(): unknown
}
type Limits = { [K in keyof typeof IMAGE_LIMITS]: number }
interface Job {
  id: string
  job: ImageJob
  deadline: number
  resolve(value: ImageResults[keyof ImageResults]): void
  reject(error: unknown): void
  cleanup(): void
  timer?: ReturnType<typeof setTimeout>
}
interface Worker { child: ImageChild; generation: number; ready: Promise<SharpPreflight>; available: boolean; exited: boolean }

export class ImageWorkerController {
  private readonly spawn?: () => ImageChild
  private readonly limits: Limits
  private readonly log: (line: string) => void
  private worker?: Worker
  private baseline?: Promise<SharpPreflight>
  private generation = 0
  private active?: Job
  private queue: Job[] = []
  private queuedBytes = 0
  private preparing = 0
  private preparingBytes = 0
  private idle?: ReturnType<typeof setTimeout>
  private closed = false
  private status: ImageProcessingStatus = { executor: 'desktop_image', instanceId: randomUUID(), revision: 0, state: 'unknown' }

  constructor(options: { spawn?: () => ImageChild; limits?: Partial<Limits>; log?: (line: string) => void } = {}) {
    this.spawn = options.spawn
    this.limits = { ...IMAGE_LIMITS, ...options.limits }
    this.log = options.log ?? (() => {})
  }

  snapshot(): ImageProcessingStatus { return { ...this.status } }

  preflight(): Promise<SharpPreflight> {
    return this.baseline ??= this.ready().then(worker => worker.ready).catch(error => ({ state: 'failed' as const, reason: this.probeReason(error) }))
  }

  async ensure(options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<void> {
    if (options.signal?.aborted) throw options.signal.reason ?? imageJobError('image_cancelled')
    const deadline = options.timeoutMs === undefined ? Infinity : Date.now() + options.timeoutMs
    const baseline = await this.wait(this.preflight(), deadline, options.signal)
    if (baseline.state === 'failed') throw imageUnavailable('desktop_image', baseline.reason)
    const worker = await this.wait(this.ready(), deadline, options.signal)
    const current = await this.wait(worker.ready, deadline, options.signal)
    if (current.state === 'failed') throw imageUnavailable('desktop_image', current.reason)
    if (this.worker !== worker || this.closed) throw imageUnavailable('desktop_image', 'runtime_failed')
  }

  async request<T extends Exclude<ImageJob, { type: 'probe' }>>(job: T, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<ImageResults[T['type']]> {
    if (!isImageJob(job)) throw imageJobError('image_resource_limit')
    if (options.signal?.aborted) throw options.signal.reason ?? imageJobError('image_cancelled')
    if (this.closed) throw imageJobError('image_cancelled')
    const deadline = options.timeoutMs === undefined ? Infinity : Date.now() + options.timeoutMs
    if (!this.worker?.available) {
      // 探测等待者已持有输入字节，必须在等待前占用队列预算。
      if (!this.hasCapacity(job)) throw imageJobError('image_queue_full')
      const bytes = imageJobBytes(job)
      this.preparing++
      this.preparingBytes += bytes
      try { await this.ensure(options) }
      finally { this.preparing--; this.preparingBytes -= bytes }
    }
    if (options.signal?.aborted) throw options.signal.reason ?? imageJobError('image_cancelled')
    if (Date.now() >= deadline) throw imageJobError('image_operation_timeout')
    return this.enqueue(job, deadline, options.signal) as Promise<ImageResults[T['type']]>
  }

  close(): void {
    this.closed = true
    clearTimeout(this.idle)
    this.retire(imageJobError('image_cancelled'), false)
  }

  private publish(state: 'checking' | 'available' | 'unavailable', reason?: ImageUnavailableReason): void {
    const identity = { executor: 'desktop_image' as const, instanceId: this.status.instanceId, revision: this.status.revision + 1 }
    this.status = state === 'unavailable' ? { ...identity, state, reason: reason! } : { ...identity, state }
    if (state === 'unavailable') this.log(`image worker unavailable reason=${reason}`)
  }

  private probeReason(error: unknown): Exclude<ImageUnavailableReason, 'runtime_failed'> {
    const failure = imageCapabilityFailure(error)
    return failure && failure.reason !== 'runtime_failed' ? failure.reason : 'probe_failed'
  }

  private async ready(): Promise<Worker> {
    if (this.closed) throw imageJobError('image_cancelled')
    clearTimeout(this.idle)
    if (this.worker) return this.worker
    if (!this.spawn) { this.publish('unavailable', 'unsupported_platform'); throw imageUnavailable('desktop_image', 'unsupported_platform') }
    this.publish('checking')
    let child: ImageChild
    try { child = this.spawn() } catch (error) { this.publish('unavailable', 'probe_failed'); throw imageUnavailable('desktop_image', 'probe_failed', error) }
    const worker: Worker = { child, generation: ++this.generation, available: false, exited: false, ready: Promise.resolve({ state: 'failed', reason: 'probe_failed' }) }
    this.worker = worker
    child.on('message', message => this.received(worker, message))
    child.on('exit', () => {
      worker.exited = true
      if (this.worker !== worker) return
      const reason = worker.available ? 'runtime_failed' : 'probe_failed'
      this.publish('unavailable', reason)
      this.retire(imageUnavailable('desktop_image', reason), false)
    })
    worker.ready = this.enqueue({ type: 'probe' }, Date.now() + this.limits.probeMs).then(value => {
      const result = value as SharpPreflight
      if (this.worker !== worker) return { state: 'failed' as const, reason: 'probe_failed' as const }
      if (result.state === 'failed') {
        this.publish('unavailable', result.reason)
        this.retire(imageUnavailable('desktop_image', result.reason), false)
      } else {
        worker.available = true
        this.publish('available')
        this.pump()
      }
      return result
    }, error => ({ state: 'failed' as const, reason: this.probeReason(error) }))
    return worker
  }

  private hasCapacity(job: ImageJob): boolean {
    return job.type === 'probe' || (this.queue.length + this.preparing < this.limits.queue && this.queuedBytes + this.preparingBytes + imageJobBytes(job) <= this.limits.queueBytes)
  }

  private enqueue(job: ImageJob, deadline: number, signal?: AbortSignal): Promise<ImageResults[keyof ImageResults]> {
    if (this.closed) return Promise.reject(imageJobError('image_cancelled'))
    if (!this.hasCapacity(job)) return Promise.reject(imageJobError('image_queue_full'))
    return new Promise((resolve, reject) => {
      const abort = () => this.cancel(entry, signal?.reason ?? imageJobError('image_cancelled'))
      const entry: Job = { id: randomUUID(), job, deadline, resolve, reject, cleanup: () => { clearTimeout(entry.timer); signal?.removeEventListener('abort', abort) } }
      if (signal?.aborted) { reject(signal.reason ?? imageJobError('image_cancelled')); return }
      signal?.addEventListener('abort', abort, { once: true })
      if (job.type === 'probe') this.queue.unshift(entry)
      else { this.queue.push(entry); this.queuedBytes += imageJobBytes(job) }
      entry.timer = setTimeout(() => this.cancel(entry, imageJobError('image_queue_timeout')), Math.max(0, Math.min(this.limits.workMs, deadline - Date.now())))
      this.pump()
    })
  }

  private pump(): void {
    if (this.closed || this.active) return
    if (!this.queue.length) {
      clearTimeout(this.idle)
      this.idle = setTimeout(() => this.retire(imageJobError('image_cancelled'), true), this.limits.idleMs)
      this.idle.unref?.()
      return
    }
    if (!this.worker) {
      void this.ready().then(worker => worker.ready).then(result => {
        if (result.state === 'failed') this.failQueue(imageUnavailable('desktop_image', result.reason))
        else this.pump()
      }, error => this.failQueue(error))
      return
    }
    if (!this.worker.available && this.queue[0]!.job.type !== 'probe') return
    const entry = this.queue.shift()!
    if (entry.job.type !== 'probe') this.queuedBytes -= imageJobBytes(entry.job)
    clearTimeout(entry.timer)
    if (Date.now() >= entry.deadline) { entry.cleanup(); entry.reject(imageJobError('image_queue_timeout')); this.pump(); return }
    this.active = entry
    const budget = entry.job.type === 'probe' ? this.limits.probeMs : this.limits.workMs
    const remaining = entry.deadline - Date.now()
    const controlled = entry.job.type !== 'probe' && remaining < budget
    const timeoutMs = Math.max(1, Math.min(budget, remaining))
    entry.timer = setTimeout(() => {
      if (this.active !== entry) return
      if (controlled) this.cancel(entry, imageJobError('image_operation_timeout'))
      else {
        const reason = entry.job.type === 'probe' ? 'probe_failed' : 'runtime_failed'
        this.publish('unavailable', reason)
        this.retire(imageUnavailable('desktop_image', reason), false)
      }
    }, timeoutMs)
    try { this.worker.child.postMessage({ version: 1, generation: this.worker.generation, requestId: entry.id, timeoutMs, job: entry.job }) }
    catch (error) {
      const reason = entry.job.type === 'probe' ? 'probe_failed' : 'runtime_failed'
      this.publish('unavailable', reason)
      this.retire(imageUnavailable('desktop_image', reason, error), false)
    }
  }

  private received(worker: Worker, message: unknown): void {
    if (this.worker !== worker || !this.active || !message || typeof message !== 'object') return
    const data = message as Record<string, unknown>
    const entry = this.active
    if (data.generation !== worker.generation || data.requestId !== entry.id) return
    if (data.version !== 1 || (data.ok !== true && data.ok !== false) || data.ok && !isImageResult(entry.job.type, data.result)) {
      this.publish('unavailable', worker.available ? 'runtime_failed' : 'probe_failed')
      this.retire(imageUnavailable('desktop_image', worker.available ? 'runtime_failed' : 'probe_failed'), false)
      return
    }
    this.active = undefined
    entry.cleanup()
    if (data.ok) entry.resolve(data.result as ImageResults[keyof ImageResults])
    else {
      const failure = imageCapabilityFailure(data.error)
      if (failure) {
        entry.reject(new ImageCapabilityError(failure))
        this.publish('unavailable', failure.reason)
        this.retire(new ImageCapabilityError(failure), false)
        return
      }
      const code = (data.error as { code?: unknown })?.code
      entry.reject(imageJobError(code === 'image_resource_limit' || code === 'canvas_preview_blank' || code === 'html_preview_unavailable' ? code : 'image_input_invalid'))
    }
    this.pump()
  }

  private cancel(entry: Job, error: unknown): void {
    if (this.active === entry) {
      entry.cleanup(); entry.reject(error); this.active = undefined
      this.retire(error, true)
      this.pump()
      return
    }
    const index = this.queue.indexOf(entry)
    if (index < 0) return
    this.queue.splice(index, 1)
    if (entry.job.type !== 'probe') this.queuedBytes -= imageJobBytes(entry.job)
    entry.cleanup(); entry.reject(error)
  }

  private failQueue(error: unknown): void {
    const queue = this.queue.splice(0)
    this.queuedBytes = 0
    for (const entry of queue) { entry.cleanup(); entry.reject(error) }
  }

  private retire(error: unknown, preserveQueue: boolean): void {
    clearTimeout(this.idle)
    const worker = this.worker
    this.worker = undefined
    if (this.active) { this.active.cleanup(); this.active.reject(error); this.active = undefined }
    if (!preserveQueue) this.failQueue(error)
    if (!worker || worker.exited) return
    const force = setTimeout(() => { try { if (worker.child.pid) process.kill(worker.child.pid, 'SIGKILL') } catch { /* 已退出 */ } }, this.limits.stopMs)
    force.unref?.()
    worker.child.on('exit', () => clearTimeout(force))
    try { worker.child.kill() } catch { /* 强制回收仍受期限约束 */ }
  }

  private wait<T>(promise: Promise<T>, deadline: number, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
      const abort = () => { cleanup(); reject(signal?.reason ?? imageJobError('image_cancelled')) }
      if (signal?.aborted) { abort(); return }
      signal?.addEventListener('abort', abort, { once: true })
      if (Number.isFinite(deadline)) timer = setTimeout(() => { cleanup(); reject(imageJobError('image_operation_timeout')) }, Math.max(0, deadline - Date.now()))
      promise.then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
    })
  }
}
