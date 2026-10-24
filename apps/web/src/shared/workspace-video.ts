/**
 * [INPUT]: 来源会话、视频路径、取消信号与宿主文件通道。
 * [OUTPUT]: 本机或带鉴权的远程播放地址；流式原文件保存，不在界面创建整文件副本。
 * [POS]: 对话与文件预览共用入口；远程 ticket 留在主进程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode, type DeviceFileRef } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { host } from '@/services/host'

const remoteMedia = new Set<string>()
let downloads = 0
export async function workspaceVideoUrl(sessionId: string, path: string, signal?: AbortSignal, fileRef?: DeviceFileRef): Promise<string> {
  const agent = await connect()
  signal?.throwIfAborted()
  if (clientFiles.isRemote()) {
    const link = await clientFiles.link(agent, { sessionId, path, ...(fileRef ? { fileRef } : {}) })
    signal?.throwIfAborted()
    const url = await host.files.media(link)
    if (signal?.aborted) { await host.files.releaseMedia(url); signal.throwIfAborted() }
    remoteMedia.add(url)
    return url
  }
  if (fileRef) throw new Error(ErrorCode.deviceTargetChanged)
  const { url } = await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path })
  signal?.throwIfAborted()
  if (!url) throw new Error('video_source_unavailable')
  return url
}

export function releaseWorkspaceVideoUrl(url: string) {
  if (remoteMedia.delete(url)) void host.files.releaseMedia(url).catch(() => {})
}

export function videoErrorKey(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/file_unavailable|file_not_found|HTTP 404/.test(message)) return 'video.missing'
  if (/preview_too_large|file_too_large|HTTP 413/.test(message)) return 'video.tooLarge'
  if (/file_changed/.test(message)) return 'video.changed'
  if (/unsupported|decode/.test(message)) return 'video.unsupported'
  if (/Timeout|timeout/.test(message)) return 'video.timeout'
  if (/file_transfer_busy/.test(message)) return 'video.downloadBusy'
  if (/ENOSPC/.test(message)) return 'video.diskFull'
  if (/EACCES|EPERM/.test(message)) return 'video.saveDenied'
  if (/denied|HTTP 401|HTTP 403/.test(message)) return 'video.denied'
  return 'video.unavailable'
}

export async function downloadWorkspaceVideo(sessionId: string, path: string, signal: AbortSignal, fileRef?: DeviceFileRef): Promise<void> {
  if (downloads >= 2) throw new Error('file_transfer_busy')
  downloads++
  try {
    signal.throwIfAborted()
    if (fileRef && !clientFiles.isRemote()) throw new Error(ErrorCode.deviceTargetChanged)
    if (clientFiles.isRemote()) {
      const agent = await connect()
      signal.throwIfAborted()
      await clientFiles.save(agent, { sessionId, path, ...(fileRef ? { fileRef } : {}) }, signal)
    } else if (host.kind === 'electron') {
      const id = crypto.randomUUID()
      const cancel = () => { void host.cancelWorkspaceVideo(id).catch(() => {}) }
      signal.addEventListener('abort', cancel, { once: true })
      try { await host.saveWorkspaceVideo(sessionId, path, id); signal.throwIfAborted() }
      finally { signal.removeEventListener('abort', cancel) }
    } else {
      const agent = await connect()
      const { url } = await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path, purpose: 'download' })
      signal.throwIfAborted()
      if (!url) throw new Error('video_source_unavailable')
      // 浏览器下载管理器负责流式落盘、进度和取消；不先 fetch 成 Blob。
      const anchor = document.createElement('a')
      anchor.href = url; anchor.download = path.split(/[\\/]/).at(-1) || 'video.mp4'; anchor.rel = 'noreferrer'
      document.body.append(anchor)
      try { anchor.click() } finally { anchor.remove() }
    }
  } finally { downloads-- }
}
