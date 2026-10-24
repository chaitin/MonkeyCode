/**
 * [INPUT]: 依赖设备文件引用、短期链接和预览结果。
 * [OUTPUT]: 定义远程文件读取与原生保存接口。
 * [POS]: renderer 只提交受限链接；保存位置由原生对话框确认。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DeviceFileLink, DeviceFileRef, FilePurpose, SessionFilePreview } from '@monkeyai/protocol'

export interface NativeFileLinkRequest { id: string; fileRef: DeviceFileRef; refresh: boolean; purpose?: FilePurpose }
export interface NativeFileLinkReply { id: string; link?: DeviceFileLink; error?: string }

export interface HostFiles {
  onLinkRequest?(listener: (request: NativeFileLinkRequest) => Promise<DeviceFileLink>): () => void
  preview(link: DeviceFileLink): Promise<SessionFilePreview>
  chooseSave(fileRef: DeviceFileRef): Promise<string | null>
  save(downloadId: string, link: DeviceFileLink): Promise<void>
  cancel(downloadId: string): Promise<void>
  media(link: DeviceFileLink): Promise<string>
  releaseMedia(url: string): Promise<void>
}
