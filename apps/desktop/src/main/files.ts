/**
 * [INPUT]: 依赖可信 IPC、窗口目标、原生保存对话框、平台网络、日志与远程字节读取器。
 * [OUTPUT]: 注册文件预览和下载接口，记录请求失败，回收窗口的在途读取与临时文件。
 * [POS]: Desktop 文件消费组合根；renderer 不得指定保存路径或授权域名。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { dialog, type WebContents } from 'electron'
import { desktopPlatform } from '../platform'
import { basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { deviceFileKey, deviceKey, ErrorCode, parseDeviceFileRef, type DeviceFileLink, type DeviceFileRef } from '@monkeyai/protocol'
import { handle, record, text, trustedWindow } from './ipc'
import { captureRemoteRuntime } from './runtime'
import { RemoteFiles } from './remote-files'
import type { OfficePreviewSource } from './office-preview-host'
import { FileLinkRequests } from './file-link-requests'
import { htmlResource } from './html-resources'
import { writeLog } from './logging'
import type { NativeFileLinkReply } from '@monkeyai/host-bridge'
import type { HtmlResourceLoader } from './html-preview'

const readers = new Map<WebContents, { scope: ReturnType<typeof captureRemoteRuntime>; files: RemoteFiles; links: FileLinkRequests }>()
function reader(sender: WebContents) {
  const previous = readers.get(sender)
  if (previous) { previous.scope.assertCurrent(); return previous }
  const scope = captureRemoteRuntime(sender)
  const files = new RemoteFiles({
    ...scope,
    fetch: (url, options) => desktopPlatform().fetch(url, options),
    log: message => writeLog('warn', 'main', message),
  })
  const links = new FileLinkRequests(request => sender.send('files:link-request', request), scope.assertCurrent)
  const entry = { scope, files, links }
  readers.set(sender, entry)
  const close = () => {
    if (readers.get(sender) !== entry) return
    readers.delete(sender)
    sender.removeListener('destroyed', close); sender.removeListener('render-process-gone', close); sender.removeListener('did-start-navigation', navigation)
    links.close(); void files.close()
  }
  const navigation = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean) => { if (mainFrame && !inPlace) close() }
  sender.once('destroyed', close); sender.once('render-process-gone', close); sender.on('did-start-navigation', navigation)
  return entry
}
const link = (value: unknown): DeviceFileLink => record(value, ErrorCode.invalidFileLink) as unknown as DeviceFileLink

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
