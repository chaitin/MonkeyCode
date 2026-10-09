/**
 * [INPUT]: 依赖 protocol/browser 的下载契约与 URL 校验；依赖 Chrome 下载、权限与会话存储 API。
 * [OUTPUT]: 导出 BrowserDownloads，按 grant 发起、查询、取消下载并回收遗留任务。
 * [POS]: worker 的下载执行器；只查询本扩展记录的下载，并通过回调报告状态变化。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BROWSER_ID, BrowserControlError, browserOrigin, type BrowserDownload } from '@monkeyai/protocol/browser'

type Receipt = { id: string; nativeId: number; grantId: string; createdAt: number }
type OwnedDownload = Receipt & { blocked?: boolean }
type DownloadApi = Pick<typeof chrome, 'downloads' | 'permissions' | 'storage'>
const JOURNAL = 'browserDownloads'
/** The web is the boundary: a redirect off it must never hand a local or
 * extension URL to the download manager. */
function onTheWeb(url: string): boolean {
  browserOrigin(url)
  return true
}

/** Only IDs returned by this extension's download requests are ever queried. */
export class BrowserDownloads {
  private owned = new Map<string, OwnedDownload>()
  private retired = new Set<string>()
  private orphans: Receipt[] = []
  private changed: (grantId: string, download: BrowserDownload) => void
  private api: DownloadApi
  private listening = false
  private ready: Promise<void>
  private writes: Promise<void> = Promise.resolve()

  constructor(changed: (grantId: string, download: BrowserDownload) => void, api: DownloadApi = chrome) {
    this.changed = changed; this.api = api
    this.listen()
    this.ready = this.recover()
    void this.ready.catch(() => {})
    this.api.permissions.onAdded?.addListener(permissions => {
      if (permissions.permissions?.includes('downloads')) void this.permission().catch(() => {})
    })
  }
  private listen(): void {
    if (this.listening || !this.api.downloads) return
    this.listening = true
    this.api.downloads.onChanged.addListener(change => {
      const record = [...this.owned.values()].find(record => record.nativeId === change.id)
      if (record) void this.read(record).then(download => { if (download && !this.retired.has(record.grantId)) this.changed(record.grantId, download) }).catch(() => {})
    })
  }
  private save(): Promise<void> {
    const receipts = [...this.orphans, ...[...this.owned.values()].map(({ id, nativeId, grantId, createdAt }) => ({ id, nativeId, grantId, createdAt }))]
    const task = this.writes.catch(() => {}).then(() => this.api.storage.session.set({ [JOURNAL]: receipts }))
    this.writes = task
    return task
  }
  private async recover(): Promise<void> {
    const stored = (await this.api.storage.session.get(JOURNAL))[JOURNAL]
    if (Array.isArray(stored)) this.orphans = stored.slice(-128).filter((value): value is Receipt => value && typeof value.id === 'string' && BROWSER_ID.test(value.id) && typeof value.grantId === 'string' && BROWSER_ID.test(value.grantId) && Number.isSafeInteger(value.nativeId) && value.nativeId >= 0 && Number.isFinite(value.createdAt))
    // A restarted worker has no live grants. Stop only our recorded unfinished
    // downloads; completed user files and unrelated browser downloads remain.
    await this.cleanOrphans()
  }
  private async cleanOrphans(): Promise<void> {
    if (!this.orphans.length || !await this.api.permissions.contains({ permissions: ['downloads'] })) return
    const remaining: Receipt[] = []
    for (const record of this.orphans) {
      try { await this.cancelNative(record.nativeId) } catch { remaining.push(record) }
    }
    this.orphans = remaining
    await this.save()
  }
  private async permission(): Promise<void> {
    await this.ready
    if (!await this.api.permissions.contains({ permissions: ['downloads'] })) throw new BrowserControlError('download_permission_required')
    this.listen()
    await this.cleanOrphans()
    const retired = new Set([...this.owned.values()].filter(record => this.retired.has(record.grantId)).map(record => record.grantId))
    for (const grantId of retired) await this.cleanGrant(grantId)
  }
  private async cancelNative(id: number): Promise<void> {
    const [item] = await this.api.downloads.search({ id })
    if (item?.state === 'in_progress') await this.api.downloads.cancel(id)
  }
  private async read(record: OwnedDownload): Promise<BrowserDownload | null> {
    const [item] = await this.api.downloads.search({ id: record.nativeId })
    if (!item) return null
    let allowed = false
    try { allowed = onTheWeb(item.finalUrl || item.url) } catch { /* Refuse non-web redirects as well. */ }
    if (!allowed && !record.blocked) {
      record.blocked = true
      if (item.state === 'in_progress') await this.api.downloads.cancel(item.id).catch(() => {})
    }
    if (record.blocked) return { id: record.id, name: '', state: 'interrupted', receivedBytes: Math.max(0, item.bytesReceived), totalBytes: Math.max(0, item.totalBytes), error: 'download_origin_not_granted' }
    const dangerous = item.danger !== 'safe' && item.danger !== 'accepted'
    return { id: record.id, name: item.filename.split(/[\\/]/).at(-1) ?? '', state: item.state, receivedBytes: Math.max(0, item.bytesReceived), totalBytes: Math.max(0, item.totalBytes), ...(item.state === 'complete' && item.exists && !dangerous ? { path: item.filename } : {}), ...(item.error ? { error: item.error } : {}), ...(dangerous ? { dangerous: true } : {}) }
  }
  async start(grantId: string, url: string, filename?: string, signal?: AbortSignal): Promise<BrowserDownload> {
    await this.permission()
    onTheWeb(url)
    if (signal?.aborted || this.retired.has(grantId)) throw new BrowserControlError('cancelled')
    if (this.owned.size + this.orphans.length >= 128) throw new BrowserControlError('download_limit')
    const nativeId = await this.api.downloads.download({ url, ...(filename ? { filename } : {}), conflictAction: 'uniquify', saveAs: false })
    const record = { id: crypto.randomUUID(), nativeId, grantId, createdAt: Date.now() }
    this.owned.set(record.id, record)
    try {
      await this.save()
      if (signal?.aborted || this.retired.has(grantId)) {
        await this.cancelNative(nativeId)
        if (this.retired.has(grantId)) { this.owned.delete(record.id); await this.save() }
        throw new BrowserControlError('cancelled', '', true)
      }
      return await this.read(record) ?? { id: record.id, name: filename ?? '', state: 'in_progress', receivedBytes: 0, totalBytes: 0 }
    } catch (error) {
      await this.cancelNative(nativeId).catch(() => {})
      throw error instanceof BrowserControlError ? error : new BrowserControlError('download_failed', '', true)
    }
  }
  async list(grantId: string): Promise<BrowserDownload[]> {
    await this.permission()
    if (this.retired.has(grantId)) throw new BrowserControlError('tab_not_granted')
    const results = await Promise.all([...this.owned.values()].filter(record => record.grantId === grantId).map(record => this.read(record)))
    return results.filter((value): value is BrowserDownload => value !== null)
  }
  async cancel(grantId: string, id: string): Promise<BrowserDownload | null> {
    await this.permission()
    const record = this.owned.get(id)
    if (!record || record.grantId !== grantId || this.retired.has(grantId)) throw new BrowserControlError('download_not_owned')
    await this.cancelNative(record.nativeId)
    return this.read(record)
  }
  async revoke(grantId: string): Promise<void> {
    this.retired.add(grantId)
    await this.ready
    if (!await this.api.permissions.contains({ permissions: ['downloads'] })) return
    await this.cleanGrant(grantId)
  }
  private async cleanGrant(grantId: string): Promise<void> {
    for (const [id, record] of this.owned) if (record.grantId === grantId) {
      await this.cancelNative(record.nativeId)
      this.owned.delete(id)
    }
    await this.save()
  }
}
