/**
 * [INPUT]: 依赖 Electron 下载事件、页面下载入口与共享浏览器协议。
 * [OUTPUT]: 跟踪内置页面为当前授权发起的下载，提供进度、取消和撤权清理。
 * [POS]: 只认发起页面及原始 HTTP(S) URL；迟到事件沿用旧任务，不接管用户的其他下载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import type { DownloadItem, WebContents } from 'electron'
import { BrowserControlError, browserOrigin, type BrowserDownload } from '@monkeyai/protocol/browser'

type Download = {
  id: string
  grantId: string
  contents: WebContents
  url: string
  filename?: string
  item?: DownloadItem
  error?: string
  retired?: boolean
  resolve(): void
  reject(error: Error): void
  changed?: (download: BrowserDownload) => void
}

function downloadUrl(input: string): string {
  browserOrigin(input)
  const url = new URL(input)
  url.hash = ''
  return url.href
}

export class EmbeddedDownloads {
  private records = new Map<string, Download>()
  private observed = new WeakSet<WebContents>()
  constructor(private readonly exists = existsSync) {}

  private read(record: Download): BrowserDownload {
    const item = record.item
    const nativeState = item?.getState()
    const state = record.error || nativeState === 'cancelled' || nativeState === 'interrupted' ? 'interrupted' : nativeState === 'completed' ? 'complete' : 'in_progress'
    const path = item?.getSavePath()
    return {
      id: record.id, name: path ? basename(path) : record.filename ?? item?.getFilename() ?? '',
      state, receivedBytes: Math.max(0, item?.getReceivedBytes() ?? 0), totalBytes: Math.max(0, item?.getTotalBytes() ?? 0),
      ...(state === 'complete' && path && this.exists(path) ? { path } : {}),
      ...(record.error || state === 'interrupted' ? { error: record.error ?? (nativeState === 'cancelled' ? 'cancelled' : 'download_interrupted') } : {}),
    }
  }

  private stop(record: Download): void {
    record.error = 'cancelled'
    if (record.item?.getState() === 'progressing') record.item.cancel()
    record.reject(new BrowserControlError('cancelled', '', true))
  }

  async start(grantId: string, contents: WebContents, input: string, filename: string | undefined, signal: AbortSignal, changed: (download: BrowserDownload) => void): Promise<BrowserDownload> {
    const url = downloadUrl(input)
    if (signal.aborted) throw new BrowserControlError('cancelled')
    if (contents.isDestroyed()) throw new BrowserControlError('tab_not_granted')
    if (this.records.size >= 128) throw new BrowserControlError('download_limit')
    if ([...this.records.values()].some(record => record.contents === contents && record.url === url && !record.item)) throw new BrowserControlError('tab_busy')
    let resolve!: () => void, reject!: (error: Error) => void
    const started = new Promise<void>((yes, no) => { resolve = yes; reject = no })
    const record: Download = { id: randomUUID(), grantId, contents, url, filename, resolve, reject, changed }
    this.records.set(record.id, record)
    if (!this.observed.has(contents)) {
      this.observed.add(contents)
      contents.once('destroyed', () => {
        for (const [id, owned] of this.records) if (owned.contents === contents) {
          this.stop(owned); this.records.delete(id)
        }
      })
    }
    const abort = () => this.stop(record)
    signal.addEventListener('abort', abort, { once: true })
    try {
      contents.downloadURL(url)
      await started
      if (signal.aborted || record.retired) throw new BrowserControlError('cancelled', '', true)
      return this.read(record)
    } catch (error) {
      if (!record.error) {
        record.error = 'download_failed'
        this.records.delete(record.id)
      }
      throw error instanceof BrowserControlError ? error : new BrowserControlError('download_failed')
    } finally {
      signal.removeEventListener('abort', abort)
      record.resolve = () => {}
      record.reject = () => {}
    }
  }

  /** 在宿主统一的 will-download 入口认领，文件选址与用户下载共用同一套规则。 */
  accept(item: DownloadItem, contents: WebContents, save: (filename: string) => void): boolean {
    if (!this.records.size) return false
    const chain = item.getURLChain()
    let original: string
    try { original = downloadUrl(chain[0] ?? '') } catch { return false }
    const record = [...this.records.values()].find(record => !record.item && record.contents === contents && record.url === original)
    if (!record) return false
    record.item = item
    try { for (const url of chain) downloadUrl(url) }
    catch { record.error = 'download_origin_not_granted' }
    if (record.retired || record.error) {
      item.cancel()
      record.reject(new BrowserControlError(record.error ?? 'cancelled'))
      this.records.delete(record.id)
      return true
    }
    try { save(record.filename ?? item.getFilename()) }
    catch {
      record.error = 'download_failed'
      item.cancel()
      record.reject(new BrowserControlError('download_failed'))
      return true
    }
    const changed = () => record.changed?.(this.read(record))
    item.on('updated', changed)
    item.once('done', () => { item.removeListener('updated', changed); changed() })
    record.resolve()
    changed()
    return true
  }

  list(grantId: string): BrowserDownload[] {
    return [...this.records.values()].filter(record => record.grantId === grantId && !record.retired).map(record => this.read(record))
  }

  cancel(grantId: string, id: string): BrowserDownload {
    const record = this.records.get(id)
    if (!record || record.grantId !== grantId || record.retired) throw new BrowserControlError('download_not_owned')
    if (!record.item || record.item.getState() === 'progressing') this.stop(record)
    const result = this.read(record)
    record.changed?.(result)
    return result
  }

  revoke(grantId: string): void {
    for (const [id, record] of this.records) if (record.grantId === grantId) {
      record.retired = true
      record.changed = undefined
      if (!record.item || record.item.getState() === 'progressing') this.stop(record)
      // 未收到事件的请求保留取消标记；迟到的原生下载必须取消，不能被新授权认领。
      if (record.item) this.records.delete(id)
    }
  }
}
