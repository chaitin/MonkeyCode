/**
 * [INPUT]: 依赖可信 IPC、窗口目标、原生保存对话框、限定账号服务器的 CA fetch、平台网络、日志与远程字节读取器。
 * [OUTPUT]: 注册文件预览、鉴权媒体代理和流式保存；账号/导航/关窗回收在途流与临时文件。
 * [POS]: Desktop 文件消费组合根；renderer 不得指定保存路径或授权域名。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { dialog, type WebContents } from 'electron'
import { fetchWithServerCertificate } from './server-certificates'
import { desktopPlatform } from '../platform'
import { basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { deviceFileKey, deviceKey, ErrorCode, parseDeviceFileRef, type DeviceFileLink, type DeviceFileRef } from '@monkeyai/protocol'
import { handle, record, text, trustedWindow } from './ipc'
import { captureLocalRuntime, captureRemoteRuntime } from './runtime'
import { RemoteFiles } from './remote-files'
import type { OfficePreviewSource } from './office-preview-host'
import { FileLinkRequests } from './file-link-requests'
import { htmlResource } from './html-resources'
import { writeLog } from './logging'
import type { NativeFileLinkReply } from '@monkeyai/host-bridge'
import type { HtmlResourceLoader } from './html-preview'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { saveMediaStream } from './media-save'
import { MediaProxy } from './media-proxy'
import { addAccountChangeListener } from './accounts'

const readers = new Map<WebContents, { scope: ReturnType<typeof captureRemoteRuntime>; files: RemoteFiles; links: FileLinkRequests; media: MediaProxy }>()
function reader(sender: WebContents) {
  const previous = readers.get(sender)
  if (previous) { previous.scope.assertCurrent(); return previous }
  const scope = captureRemoteRuntime(sender)
  const links = new FileLinkRequests(request => sender.send('files:link-request', request), scope.assertCurrent)
  const files = new RemoteFiles({
    ...scope,
    fetch: (input, init) => fetchWithServerCertificate(input, init, scope.serverUrl),
    log: message => writeLog('warn', 'main', message),
    renew: (ref, purpose, signal) => links.request(ref, true, signal, purpose),
  })
  const entry = { scope, files, links, media: new MediaProxy() }
  readers.set(sender, entry)
  const close = () => {
    if (readers.get(sender) !== entry) return
    readers.delete(sender); stopAccount()
    sender.removeListener('destroyed', close); sender.removeListener('render-process-gone', close); sender.removeListener('did-start-navigation', navigation)
    links.close(); entry.media.close(); void files.close()
  }
  const navigation = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean) => { if (mainFrame && !inPlace) close() }
  const stopAccount = addAccountChangeListener(close)
  sender.once('destroyed', close); sender.once('render-process-gone', close); sender.on('did-start-navigation', navigation)
  return entry
}
const link = (value: unknown): DeviceFileLink => record(value, ErrorCode.invalidFileLink) as unknown as DeviceFileLink
const localDownloads = new Map<WebContents, Map<string, AbortController>>()

export async function remoteOfficeSource(sender: WebContents, value: DeviceFileLink): Promise<OfficePreviewSource> {
  const current = reader(sender)
  const descriptor = await current.files.describe(value)
  current.scope.assertCurrent()
  return {
    size: descriptor.size,
    fingerprint: descriptor.fingerprint ?? `uncached:${randomUUID()}`,
    assertCurrent: current.scope.assertCurrent,
    download: async destination => {
      current.scope.assertCurrent()
      await current.files.stage(value, destination, descriptor.fingerprint)
      current.scope.assertCurrent()
    },
  }
}

export function remoteHtmlResources(sender: WebContents, entryRef: DeviceFileRef): HtmlResourceLoader {
  const current = reader(sender), entry = parseDeviceFileRef(entryRef)
  if (deviceKey(entry) !== deviceKey(current.scope.target)) throw new Error(ErrorCode.deviceTargetChanged)
  return async (relative, request, signal) => {
    const resource = htmlResource(entry, relative)
    for (let attempt = 0; ; attempt++) {
      current.scope.assertCurrent()
      const link = await current.links.request(resource.fileRef, attempt > 0, signal)
      if (deviceFileKey(link.fileRef) !== deviceFileKey(resource.fileRef)) throw new Error(ErrorCode.invalidFileLink)
      try { return await current.files.asset(link, resource.contentType, request, signal) }
      catch (error) { if (attempt !== 0 || !(error instanceof Error) || error.message !== ErrorCode.fileGrantExpired) throw error }
    }
  }
}

export function setupFiles(): void {
  handle('files:save-video', args => [text(args[0], ErrorCode.invalidWorkspaceScope, 128), text(args[1], ErrorCode.invalidPath, 8192), text(args[2], ErrorCode.fileDownloadMissing, 36)] as [string, string, string], async (event, sessionId, path, id) => {
    if (!/\.(mp4|m4v|mov|webm|ogv)$/i.test(path) || !/^[\w-]{36}$/.test(id)) throw new Error(ErrorCode.invalidPath)
    const sender = event.sender
    let plans = localDownloads.get(sender)
    if (!plans) { plans = new Map(); localDownloads.set(sender, plans) }
    if (plans.size >= 2 || plans.has(id)) throw new Error(ErrorCode.fileTransferBusy)
    const abort = new AbortController()
    plans.set(id, abort)
    const stop = () => abort.abort()
    const navigation = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean) => { if (mainFrame && !inPlace) stop() }
    const stopAccount = addAccountChangeListener(stop)
    sender.once('destroyed', stop); sender.once('render-process-gone', stop); sender.on('did-start-navigation', navigation)
    try {
      const scope = await captureLocalRuntime(sender)
      abort.signal.throwIfAborted()
      const result = await dialog.showSaveDialog(trustedWindow(event), { defaultPath: basename(path).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') })
      scope.assertCurrent(); abort.signal.throwIfAborted()
      if (result.canceled || !result.filePath) return { saved: false }
      const { url } = await scope.request<{ url: string }>(M.workspaceLink.name, { sessionId, path, purpose: 'download' })
      const headerTimer = setTimeout(() => abort.abort(new Error(ErrorCode.fileReadTimeout)), 30_000)
      let response: Response
      try { response = await desktopPlatform().fetch(url, { signal: abort.signal, redirect: 'error', credentials: 'omit' }) }
      finally { clearTimeout(headerTimer) }
      await saveMediaStream(response, result.filePath, abort.signal, scope.assertCurrent)
      return { saved: true }
    } finally {
      plans.delete(id); if (!plans.size) localDownloads.delete(sender)
      stopAccount()
      sender.removeListener('destroyed', stop); sender.removeListener('render-process-gone', stop); sender.removeListener('did-start-navigation', navigation)
    }
  })
  handle('files:cancel-video', args => [text(args[0], ErrorCode.fileDownloadMissing, 36)] as [string], (event, id) => { localDownloads.get(event.sender)?.get(id)?.abort() })
  handle('files:media', args => [link(args[0])] as [DeviceFileLink], async (event, value) => {
    const current = reader(event.sender)
    // describe/asset 在发送票据前核对精确设备、路径和可信 origin。
    const ref = parseDeviceFileRef(value.fileRef)
    if (deviceKey(ref) !== deviceKey(current.scope.target) || !/\.(mp4|m4v|mov|webm|ogv)$/i.test(ref.path)) throw new Error(ErrorCode.invalidFileLink)
    const types: Record<string, string> = { webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg' }
    const contentType = types[ref.path.split('.').at(-1)!.toLowerCase()] ?? 'video/mp4'
    return current.media.create(async (request, signal) => {
      for (let attempt = 0; ; attempt++) {
        current.scope.assertCurrent()
        const granted = await current.links.request(ref, attempt > 0, signal)
        if (deviceFileKey(granted.fileRef) !== deviceFileKey(ref)) throw new Error(ErrorCode.invalidFileLink)
        try { return await current.files.asset(granted, contentType, request, signal) }
        catch (error) { if (attempt !== 0 || !(error instanceof Error) || error.message !== ErrorCode.fileGrantExpired) throw error }
      }
    })
  })
  handle('files:release-media', args => [text(args[0], ErrorCode.invalidFileLink, 2048)] as [string], (event, url) => { readers.get(event.sender)?.media.release(url) })
  handle('files:link-reply', args => [record(args[0], ErrorCode.invalidFileLink) as unknown as NativeFileLinkReply] as [NativeFileLinkReply], (event, value) => {
    if (typeof value.id !== 'string' || value.id.length > 36) throw new Error(ErrorCode.invalidFileLink)
    reader(event.sender).links.reply(value)
  })
  handle('files:preview', args => [link(args[0])] as [DeviceFileLink], (event, value) => reader(event.sender).files.preview(value))
  handle('files:choose-save', args => [parseDeviceFileRef(args[0])] as [DeviceFileRef], async (event, ref) => {
    const current = reader(event.sender)
    if (deviceKey(ref) !== deviceKey(current.scope.target)) throw new Error(ErrorCode.deviceTargetChanged)
    const result = await dialog.showSaveDialog(trustedWindow(event), { defaultPath: basename(ref.path).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') })
    current.scope.assertCurrent()
    if (result.canceled || !result.filePath) return null
    return current.files.choose(ref, result.filePath)
  })
  handle('files:save', args => [text(args[0], ErrorCode.fileDownloadMissing, 36), link(args[1])] as [string, DeviceFileLink], (event, id, value) => reader(event.sender).files.save(id, value))
  handle('files:cancel', args => [text(args[0], ErrorCode.fileDownloadMissing, 36)] as [string], (event, id) => reader(event.sender).files.cancel(id))
}
