/**
 * [INPUT]: 依赖固定窗口目标、可信设备代理、当前连接票据、文件链接、宿主网络与诊断回调。
 * [OUTPUT]: 有界预览、媒体分段续签/指纹核验、原子保存与脱敏失败诊断；预览复用资源等待队列。
 * [POS]: 控制端文件字节入口；只向设备代理发送 ticket，拒绝重定向与 Cookie；诊断不记录凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'
import { extname, isAbsolute } from 'node:path'
import { checkedDeviceFileLink, deviceFileKey, deviceKey, ErrorCode, parseDeviceFileRef, type DeviceFileLink, type DeviceFileRef, type DeviceIdentity, type FilePurpose, type RuntimeEndpoint, type SessionFilePreview } from '@monkeyai/protocol'

const IMAGE_BYTES = 12 * 1024 * 1024
const TEXT_BYTES = 2 * 1024 * 1024
const DOWNLOAD_BYTES = 200 * 1024 * 1024
const isMedia = (path: string) => /\.(?:mp4|m4v|mov|webm|ogv|mp3|wav|m4a)$/i.test(path)
const MAX_TRANSFERS = 8
const PLAN_TTL_MS = 20 * 60 * 1000
const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.avif': 'image/avif' }

interface Options {
  target: DeviceIdentity
  assertCurrent: () => void
  endpoint: () => Promise<RuntimeEndpoint>
  fetch: (url: string, options: RequestInit) => Promise<Response>
  log?: (message: string) => void
  renew?: (ref: DeviceFileRef, purpose: FilePurpose, signal: AbortSignal) => Promise<DeviceFileLink>
}
interface Download {
  ref: DeviceFileRef
  destination: string
  temporary: string
  abort: AbortController
  timer: ReturnType<typeof setTimeout>
  running?: Promise<void>
  fingerprint?: string
}
interface WaitingAsset { signal: AbortSignal; resolve(release: () => void): void; reject(error: Error): void; cleanup(): void }

/** 只提取标准错误类型、网络错误码和已知重定向拒绝；原始异常可能包含文件 grant。 */
function networkFailure(error: unknown) {
  const describe = (value: unknown): { name: string; code?: string; reason?: 'redirect' } => {
    if (!(value instanceof Error)) return { name: 'UnknownError' }
    const name = ['Error', 'TypeError', 'AbortError', 'TimeoutError'].includes(value.name) ? value.name : 'Error'
    const code = (value as NodeJS.ErrnoException).code
    const networkCode = typeof code === 'string' && /^(?:E[A-Z0-9_]{1,63}|UND_ERR_[A-Z0-9_]{1,56})$/.test(code)
      ? code : value.message.match(/\bnet::(ERR_[A-Z0-9_]{1,60})\b/)?.[1]
    const redirect = value.message === "Attempted to redirect, but redirect policy was 'error'"
    return { name, ...(networkCode ? { code: networkCode } : {}), ...(redirect ? { reason: 'redirect' as const } : {}) }
  }
  return { ...describe(error), ...(error instanceof Error && error.cause ? { cause: describe(error.cause) } : {}) }
}

export class RemoteFiles {
  private readonly options: Options
  private readonly abort = new AbortController()
  private readonly downloads = new Map<string, Download>()
  private active = 0
  private waitingAssets: WaitingAsset[] = []
  constructor(options: Options) { this.options = options }

  private current(): void {
    if (this.abort.signal.aborted) throw new Error(ErrorCode.deviceTargetChanged)
    this.options.assertCurrent()
  }
  private checkedRef(value: unknown): DeviceFileRef {
    const ref = parseDeviceFileRef(value)
    if (deviceKey(ref) !== deviceKey(this.options.target)) throw new Error(ErrorCode.deviceTargetChanged)
    return ref
  }
  private async response(link: DeviceFileLink, purpose: FilePurpose, signal?: AbortSignal, method: 'GET' | 'HEAD' = 'GET', range?: string): Promise<Response> {
    this.current()
    this.checkedRef(link.fileRef)
    const endpoint = await this.options.endpoint()
    this.current()
    if (!endpoint.target || endpoint.target.transport !== 'relay' || deviceKey(endpoint.target) !== deviceKey(this.options.target)) throw new Error(ErrorCode.remoteFilesUnavailable)
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(endpoint.token)) throw new Error(ErrorCode.invalidDeviceTicket)
    const checked = checkedDeviceFileLink(link, this.options.target, endpoint, purpose)
    const signals = [this.abort.signal, AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]
    const requestSignal = AbortSignal.any(signals), started = performance.now()
    const report = (stage: 'request' | 'response', error: unknown, status?: number) => {
      this.options.log?.(`[remote-files] ${JSON.stringify({
        stage, method, purpose, origin: new URL(checked.url).origin,
        machineId: this.options.target.machineId,
        elapsedMs: Math.round(performance.now() - started), status,
        aborted: requestSignal.aborted, error: networkFailure(error),
      })}`)
    }
    let response: Response
    try { response = await this.options.fetch(checked.url, { method, redirect: 'error', credentials: 'omit', cache: 'no-store', signal: requestSignal, headers: { Authorization: `Bearer ${endpoint.token}`, 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) } }) }
    catch (error) { this.current(); report('request', error); throw new Error(ErrorCode.fileReadFailed) }
    try {
      this.current()
      if (response.status === 410) throw new Error(ErrorCode.fileGrantExpired)
      if (response.status === 401 || response.status === 403) throw new Error(ErrorCode.fileAccessDenied)
      if (response.status === 404) throw new Error(ErrorCode.fileUnavailable)
      if (response.status === 503) throw new Error(ErrorCode.deviceOffline)
      if (response.status !== 200 && !(range && response.status === 206) || method === 'GET' && !response.body) throw new Error(ErrorCode.fileReadFailed)
      return response
    } catch (error) {
      if (error instanceof Error && error.message !== ErrorCode.deviceTargetChanged) report('response', error, response.status)
      await response.body?.cancel().catch(() => {}); throw error
    }
  }
  private reserve(): () => void {
    this.current()
    if (this.active >= MAX_TRANSFERS) throw new Error(ErrorCode.fileTransferBusy)
    this.active++
    let released = false
    return () => { if (!released) { released = true; this.active--; this.drainAssets() } }
  }
  private drainAssets(): void {
    while (this.active < MAX_TRANSFERS && this.waitingAssets.length) {
      const waiting = this.waitingAssets.shift()!
      waiting.cleanup()
      if (waiting.signal.aborted) { waiting.reject(new Error(ErrorCode.fileReadFailed)); continue }
      try { waiting.resolve(this.reserve()) } catch { waiting.reject(new Error(ErrorCode.deviceTargetChanged)) }
    }
  }
  private reserveAsset(signal: AbortSignal): Promise<() => void> {
    this.current()
    const lifetime = AbortSignal.any([signal, this.abort.signal])
    if (lifetime.aborted) return Promise.reject(new Error(ErrorCode.fileReadFailed))
    if (this.active < MAX_TRANSFERS && !this.waitingAssets.length) return Promise.resolve(this.reserve())
    if (this.waitingAssets.length >= 64) return Promise.reject(new Error(ErrorCode.fileTransferBusy))
    return new Promise((resolve, reject) => {
      const stop = () => { this.waitingAssets = this.waitingAssets.filter(value => value !== waiting); waiting.cleanup(); reject(new Error(ErrorCode.fileReadFailed)) }
      const timer = setTimeout(stop, 30_000)
      timer.unref?.()
      const waiting: WaitingAsset = { signal: lifetime, resolve, reject, cleanup: () => { clearTimeout(timer); lifetime.removeEventListener('abort', stop) } }
      lifetime.addEventListener('abort', stop, { once: true })
      this.waitingAssets.push(waiting)
    })
  }
  private length(response: Response): number | undefined {
    if (response.headers.get('Content-Encoding') && response.headers.get('Content-Encoding') !== 'identity') return undefined
    const value = response.headers.get('Content-Length')
    if (value === null) return undefined
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(ErrorCode.fileReadFailed)
    return Number(value)
  }

  /** 原生 HTML 协议逐流转发资源；授权 URL 与凭据不进入产物页面。 */
  async asset(link: DeviceFileLink, contentType: string, request: Request, signal: AbortSignal): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') throw new Error(ErrorCode.fileAccessDenied)
    let range = request.headers.get('Range') ?? undefined
    if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw new Error(ErrorCode.fileReadFailed)
    const limit = isMedia(link.fileRef.path) ? Number.MAX_SAFE_INTEGER : DOWNLOAD_BYTES
    const bounded = range?.match(/^bytes=(\d+)-(\d*)$/)
    if (bounded && isMedia(link.fileRef.path) && request.method === 'GET') {
      const start = Number(bounded[1]), end = bounded[2] ? Number(bounded[2]) : Number.MAX_SAFE_INTEGER
      range = `bytes=${start}-${Math.min(end, start + 4 * 1024 * 1024 - 1)}`
    }
    const release = await this.reserveAsset(signal)
    let response: Response | undefined
    try {
      response = await this.response(link, 'resource', signal, request.method, range)
      const length = this.length(response)
      if (length !== undefined && length > limit) throw new Error(ErrorCode.previewTooLarge)
      const headers = new Headers({ 'Content-Type': contentType, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' })
      for (const name of ['Content-Length', 'Content-Range', 'Accept-Ranges', 'ETag', 'Last-Modified']) {
        const value = response.headers.get(name)
        if (value !== null) headers.set(name, value)
      }
      if (response.headers.get('Content-Encoding') && response.headers.get('Content-Encoding') !== 'identity') headers.delete('Content-Length')
      if (request.method === 'HEAD') { release(); return new Response(null, { status: response.status, headers }) }
      const reader = response.body!.getReader()
      const current = () => { this.current(); signal.throwIfAborted() }
      let bytes = 0, finished = false
      let output: ReadableStreamDefaultController<Uint8Array> | undefined
      const aborted = () => { void finish(); try { output?.error(new Error(ErrorCode.fileReadFailed)) } catch { /* 流已关闭。 */ } }
      const finish = async () => {
        if (finished) return
        finished = true; release()
        signal.removeEventListener('abort', aborted)
        await reader.cancel().catch(() => {}); reader.releaseLock()
      }
      signal.addEventListener('abort', aborted, { once: true })
      const body = new ReadableStream<Uint8Array>({
        start(controller) { output = controller; if (signal.aborted) aborted() },
        async pull(controller) {
          try {
            current()
            const next = await reader.read()
            current()
            if (next.done) {
              if (length !== undefined && bytes !== length) throw new Error(ErrorCode.fileReadFailed)
              await finish(); controller.close(); return
            }
            bytes += next.value.byteLength
            if (bytes > limit) throw new Error(ErrorCode.previewTooLarge)
            controller.enqueue(next.value)
          } catch (error) { await finish(); controller.error(error) }
        },
        cancel: finish,
      })
      return new Response(body, { status: response.status, headers })
    } catch (error) { await response?.body?.cancel().catch(() => {}); release(); throw error }
  }

  async describe(link: DeviceFileLink): Promise<{ size: number; fingerprint?: string }> {
    const release = this.reserve()
    let response: Response | undefined
    try {
      response = await this.response(link, 'download', undefined, 'HEAD')
      const size = this.length(response), fingerprint = response.headers.get('ETag') ?? undefined
      if (size === undefined) throw new Error(ErrorCode.fileReadFailed)
      if (size > DOWNLOAD_BYTES && !isMedia(link.fileRef.path)) throw new Error(ErrorCode.previewTooLarge)
      return { size, ...(fingerprint && fingerprint.length <= 256 ? { fingerprint } : {}) }
    } finally { await response?.body?.cancel().catch(() => {}); release() }
  }

  /** 预览转换只保存到 main 提供的临时位置，不向 renderer 暴露路径。 */
  async stage(link: DeviceFileLink, destination: string, fingerprint?: string): Promise<void> {
    const id = this.choose(link.fileRef, destination)
    const plan = this.downloads.get(id)!
    plan.fingerprint = fingerprint
    try { await this.save(id, link) } finally { await this.cancel(id) }
  }

  async preview(link: DeviceFileLink): Promise<SessionFilePreview> {
    const path = this.checkedRef(link.fileRef).path, extension = extname(path).toLowerCase(), image = IMAGE_TYPES[extension]
    const release = await this.reserveAsset(this.abort.signal)
    let response: Response | undefined
    const limit = image ? IMAGE_BYTES : TEXT_BYTES
    try {
      response = await this.response(link, 'resource')
      const length = this.length(response)
      if (length !== undefined && length > limit) return { path, kind: 'unavailable', reason: 'too_large' }
      const reader = response.body!.getReader(), chunks: Buffer[] = []
      let bytes = 0
      try {
        for (;;) {
          const next = await reader.read()
          this.current()
          if (next.done) break
          bytes += next.value.byteLength
          if (bytes > limit) return { path, kind: 'unavailable', reason: 'too_large' }
          chunks.push(Buffer.from(next.value))
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
      if (length !== undefined && bytes !== length) throw new Error(ErrorCode.fileReadFailed)
      const data = Buffer.concat(chunks, bytes)
      if (image) return { path, kind: 'image', imageUrl: `data:${image};base64,${data.toString('base64')}` }
      let content: string
      // 保留文件开头的 BOM，让远程选区列号与内容摘要和执行设备使用同一份字节。
      try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) } catch { return { path, kind: 'unavailable', reason: 'binary' } }
      if (content.includes('\0')) return { path, kind: 'unavailable', reason: 'binary' }
      const kind = ['.html', '.htm'].includes(extension) ? 'html' : ['.md', '.markdown'].includes(extension) ? 'markdown' : 'text'
      return { path, kind, content }
    } finally { await response?.body?.cancel().catch(() => {}); release() }
  }

  /** destination 只能由主进程原生对话框给出，IPC 不接受路径。 */
  choose(fileRef: DeviceFileRef, destination: string): string {
    this.current()
    const ref = this.checkedRef(fileRef)
    if (!isAbsolute(destination) || destination.includes('\0')) throw new Error(ErrorCode.invalidPath)
    if (this.downloads.size >= MAX_TRANSFERS) throw new Error(ErrorCode.fileTransferBusy)
    const id = randomUUID(), abort = new AbortController()
    const timer = setTimeout(() => { void this.cancel(id) }, PLAN_TTL_MS)
    timer.unref?.()
    this.downloads.set(id, { ref, destination, temporary: destination + '.monkeyai-' + id + '.part', abort, timer })
    return id
  }

  async save(id: string, link: DeviceFileLink): Promise<void> {
    this.current()
    const plan = this.downloads.get(id)
    if (!plan || plan.abort.signal.aborted) throw new Error(ErrorCode.fileDownloadMissing)
    if (deviceFileKey(plan.ref) !== deviceFileKey(this.checkedRef(link.fileRef))) throw new Error(ErrorCode.invalidFileLink)
    if (plan.running) throw new Error(ErrorCode.fileTransferBusy)
    const release = this.reserve()
    clearTimeout(plan.timer)
    const task = this.write(plan, link).finally(() => { plan.running = undefined; release() })
    plan.running = task
    try {
      await task
      clearTimeout(plan.timer); this.downloads.delete(id)
    } catch (error) {
      // 410 尚未读取正文，保留对话框确认的位置供一次续签重试。
      if (error instanceof Error && error.message === ErrorCode.fileGrantExpired && this.downloads.has(id)) {
        plan.timer = setTimeout(() => { void this.cancel(id) }, PLAN_TTL_MS); plan.timer.unref?.()
      } else await this.cancel(id)
      throw error
    }
  }

  /** 每段重新取得短期授权，避免大文件受单请求时限或五分钟 grant 限制。 */
  private async mediaDownload(initial: DeviceFileLink, signal: AbortSignal): Promise<Response> {
    const request = async (method: 'HEAD' | 'GET', range?: string) => {
      const link = this.options.renew ? await this.options.renew(initial.fileRef, 'download', signal) : initial
      if (deviceFileKey(link.fileRef) !== deviceFileKey(initial.fileRef)) throw new Error(ErrorCode.invalidFileLink)
      return this.response(link, 'download', signal, method, range)
    }
    const head = await request('HEAD')
    const size = this.length(head), fingerprint = head.headers.get('ETag')
    await head.body?.cancel().catch(() => {})
    if (size === undefined) throw new Error(ErrorCode.fileReadFailed)
    let offset = 0, end = -1, reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    const finish = async () => { await reader?.cancel().catch(() => {}); reader?.releaseLock(); reader = undefined }
    const body = new ReadableStream<Uint8Array>({
      pull: async controller => {
        try {
          this.current(); signal.throwIfAborted()
          if (reader && offset > end) {
            const tail = await reader.read()
            if (!tail.done) throw new Error(ErrorCode.fileReadFailed)
            await finish()
          }
          if (offset === size) { await finish(); controller.close(); return }
          if (!reader) {
            end = Math.min(size - 1, offset + 4 * 1024 * 1024 - 1)
            const response = await request('GET', `bytes=${offset}-${end}`)
            if (response.status !== 206 || response.headers.get('Content-Range') !== `bytes ${offset}-${end}/${size}` || fingerprint && response.headers.get('ETag') !== fingerprint) {
              await response.body?.cancel().catch(() => {}); throw new Error(ErrorCode.fileChanged)
            }
            reader = response.body!.getReader()
          }
          const next = await reader.read()
          this.current(); signal.throwIfAborted()
          if (next.done || offset + next.value.byteLength > end + 1) throw new Error(ErrorCode.fileReadFailed)
          offset += next.value.byteLength
          controller.enqueue(next.value)
        } catch (error) { await finish(); controller.error(error) }
      },
      cancel: finish,
    })
    return new Response(body, { headers: { 'Content-Length': String(size), ...(fingerprint ? { ETag: fingerprint } : {}) } })
  }

  private async write(plan: Download, link: DeviceFileLink): Promise<void> {
    const response = isMedia(link.fileRef.path) ? await this.mediaDownload(link, plan.abort.signal) : await this.response(link, 'download', plan.abort.signal)
    const limit = isMedia(link.fileRef.path) ? Number.MAX_SAFE_INTEGER : DOWNLOAD_BYTES
    let file: Awaited<ReturnType<typeof open>> | undefined
    try {
      const length = this.length(response)
      if (plan.fingerprint && response.headers.get('ETag') !== plan.fingerprint) throw new Error(ErrorCode.fileChanged)
      if (length !== undefined && length > limit) throw new Error(ErrorCode.previewTooLarge)
      file = await open(plan.temporary, 'wx', 0o600)
      const reader = response.body!.getReader()
      let bytes = 0
      try {
        for (;;) {
          const next = await reader.read()
          this.current(); plan.abort.signal.throwIfAborted()
          if (next.done) break
          bytes += next.value.byteLength
          if (bytes > limit) throw new Error(ErrorCode.previewTooLarge)
          let offset = 0
          while (offset < next.value.byteLength) {
            const result = await file.write(next.value, offset, next.value.byteLength - offset)
            if (!result.bytesWritten) throw new Error(ErrorCode.fileDownloadFailed)
            offset += result.bytesWritten
          }
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
      if (length !== undefined && bytes !== length) throw new Error(ErrorCode.fileDownloadFailed)
      await file.sync(); await file.close(); file = undefined
      this.current(); plan.abort.signal.throwIfAborted()
      if (plan.fingerprint && !isMedia(link.fileRef.path)) {
        const confirmed = await this.response(link, 'download', plan.abort.signal, 'HEAD')
        try { if (confirmed.headers.get('ETag') !== plan.fingerprint) throw new Error(ErrorCode.fileChanged) }
        finally { await confirmed.body?.cancel().catch(() => {}) }
      }
      this.current(); plan.abort.signal.throwIfAborted()
      await rename(plan.temporary, plan.destination)
    } finally { await response.body?.cancel().catch(() => {}); await file?.close(); await rm(plan.temporary, { force: true }).catch(() => {}) }
  }

  async cancel(id: string): Promise<void> {
    const plan = this.downloads.get(id)
    if (!plan) return
    this.downloads.delete(id); clearTimeout(plan.timer); plan.abort.abort()
    await plan.running?.catch(() => {})
    await rm(plan.temporary, { force: true }).catch(() => {})
  }
  async close(): Promise<void> {
    this.abort.abort()
    await Promise.allSettled([...this.downloads.keys()].map(id => this.cancel(id)))
  }
}
