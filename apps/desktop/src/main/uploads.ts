/**
 * [INPUT]: 依赖受信任窗口、固定设备绑定、原生附件快照与限定账号服务器的 CA fetch。
 * [OUTPUT]: 注册 Blob 有界暂存和上传 IPC，提供原生选择结果转换、安全预览与分块进度广播。
 * [POS]: 上传宿主组合根；窗口销毁、重载或账号变更使在途传输失效。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WebContents } from 'electron'
import { fetchWithServerCertificate } from './server-certificates'
import { pathToFileURL } from 'node:url'
import { ErrorCode, DESIGN_EXPORT_BYTES_MAX, UPLOAD_CHUNK_BYTES_MAX } from '@monkeyai/protocol'
import type { FileAttachment, UploadSendRequest, UploadStageRequest } from '@monkeyai/host-bridge'
import { handle, integer, record, text } from './ipc'
import { captureRemoteRuntime, runtimeTarget } from './runtime'
import { UploadSelections } from './upload-selections'
import { UploadTransfer } from './upload-transfer'
import { previewAttachment } from './attachments'

const selections = new Map<string, UploadSelections>()
const transfers = new Map<WebContents, { scope: ReturnType<typeof captureRemoteRuntime>; service: UploadTransfer }>()

function selectionStore(profile: string): UploadSelections {
  let store = selections.get(profile)
  if (!store) { store = new UploadSelections(profile); selections.set(profile, store) }
  return store
}

/** 在原生文件对话框或剪贴板异步读取之前捕获目的设备。 */
export function attachmentDestination(sender: WebContents): (files: FileAttachment[]) => Promise<FileAttachment[]> {
  if (runtimeTarget(sender)?.transport !== 'relay') return async files => files
  const scope = captureRemoteRuntime(sender), store = selectionStore(scope.profile)
  return files => store.remember(scope.target, files, scope.assertCurrent)
}

export async function remoteAttachmentPreview(sender: WebContents, uri: string) {
  if (runtimeTarget(sender)?.transport !== 'relay') return previewAttachment(uri)
  const scope = captureRemoteRuntime(sender), store = selectionStore(scope.profile)
  const source = await store.resolve(scope.target, uri)
  scope.assertCurrent()
  const preview = await previewAttachment(pathToFileURL(store.path(source)).href)
  scope.assertCurrent()
  return preview
}

function transfer(sender: WebContents) {
  const existing = transfers.get(sender)
  if (existing) { existing.scope.assertCurrent(); return existing }
  const scope = captureRemoteRuntime(sender)
  const service = new UploadTransfer({
    ...scope,
    selections: selectionStore(scope.profile),
    fetch: (input, init) => fetchWithServerCertificate(input, init, scope.serverUrl),
    progress: event => { if (!sender.isDestroyed()) sender.send('uploads:progress', event) },
  })
  const entry = { scope, service }
  transfers.set(sender, entry)
  const close = () => {
    if (transfers.get(sender) !== entry) return
    transfers.delete(sender)
    sender.removeListener('destroyed', close)
    sender.removeListener('render-process-gone', close)
    sender.removeListener('did-start-navigation', navigation)
    void service.close()
  }
  const navigation = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean) => { if (mainFrame && !inPlace) close() }
  sender.once('destroyed', close)
  sender.once('render-process-gone', close)
  sender.on('did-start-navigation', navigation)
  return entry
}

export function setupUploads(): void {
  handle('uploads:stageBegin', args => {
    const value = record(args[0], ErrorCode.invalidUploadRequest)
    if (value.purpose !== 'design-import' && value.purpose !== 'design-export') throw new Error(ErrorCode.invalidUploadRequest)
    return [{ name: text(value.name, ErrorCode.invalidUploadRequest, 255), size: integer(value.size, ErrorCode.invalidUploadRequest, 1, DESIGN_EXPORT_BYTES_MAX), purpose: value.purpose }] as [UploadStageRequest]
  }, (event, request) => transfer(event.sender).service.stageBegin(request))
  handle('uploads:stageAppend', args => {
    const bytes = args[2]
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > UPLOAD_CHUNK_BYTES_MAX) throw new Error(ErrorCode.invalidUploadRequest)
    return [text(args[0], ErrorCode.invalidUploadRequest, 128), integer(args[1], ErrorCode.invalidUploadRequest), bytes] as [string, number, Uint8Array]
  }, (event, uri, offset, bytes) => transfer(event.sender).service.stageAppend(uri, offset, bytes))
  handle('uploads:stageFinish', args => [text(args[0], ErrorCode.invalidUploadRequest, 128)] as [string], (event, uri) => transfer(event.sender).service.stageFinish(uri))
  handle('uploads:prepare', args => [text(args[0], ErrorCode.uploadSourceUnavailable, 128)] as [string], (event, uri) => transfer(event.sender).service.prepare(uri))
  handle('uploads:cancel', args => [text(args[0], ErrorCode.invalidUploadRequest, 36)] as [string], (event, id) => transfer(event.sender).service.cancel(id))
  handle('uploads:release', args => [text(args[0], ErrorCode.invalidUploadRequest, 36)] as [string], (event, id) => transfer(event.sender).service.release(id))
  handle('uploads:forget', args => [text(args[0], ErrorCode.uploadSourceUnavailable, 128)] as [string], async (event, uri) => {
    const scope = captureRemoteRuntime(event.sender)
    await selectionStore(scope.profile).forget(scope.target, uri)
    scope.assertCurrent()
  })
  handle('uploads:send', args => {
    const value = record(args[0], ErrorCode.invalidUploadRequest)
    return [{ sourceId: text(value.sourceId, ErrorCode.invalidUploadRequest, 36), sessionId: text(value.sessionId, ErrorCode.invalidUploadRequest, 128), uploadId: text(value.uploadId, ErrorCode.invalidUploadRequest, 36), offset: integer(value.offset, ErrorCode.invalidUploadRequest), ...(value.chunkBytes === undefined ? {} : { chunkBytes: integer(value.chunkBytes, ErrorCode.invalidUploadRequest, 1, 1024 * 1024) }) }] as [UploadSendRequest]
  }, (event, request) => transfer(event.sender).service.send(request))
}
