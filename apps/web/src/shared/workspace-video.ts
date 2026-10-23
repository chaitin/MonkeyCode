/**
 * [INPUT]: 来源会话、工作区视频路径及可取消的文件读取。
 * [OUTPUT]: 为本机视频签发播放地址，原样保存视频字节，回收浏览器下载地址。
 * [POS]: 对话卡片与文件查看区共用的数据入口，不把远程 grant 当作公开媒体地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { host } from '@/services/host'

export async function workspaceVideoUrl(sessionId: string, path: string, signal?: AbortSignal): Promise<string> {
  const agent = await connect()
  signal?.throwIfAborted()
  if (clientFiles.isRemote()) throw new Error('remote_video_preview_unavailable')
  const { url } = await agent.request<{ url: string }>(M.workspaceLink.name, { sessionId, path })
  signal?.throwIfAborted()
  if (!url) throw new Error('video_source_unavailable')
  return url
}

export async function downloadWorkspaceVideo(sessionId: string, path: string, signal: AbortSignal): Promise<void> {
  const url = await workspaceVideoUrl(sessionId, path, signal)
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const blob = await response.blob()
  signal.throwIfAborted()
  const name = path.split(/[\\/]/).at(-1) || 'video.mp4'
  if (host.kind === 'electron') {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    signal.throwIfAborted()
    await host.saveFile(bytes, name)
    return
  }
  const objectUrl = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = name
    document.body.append(anchor)
    try { anchor.click() } finally { anchor.remove() }
  } finally { window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000) }
}
