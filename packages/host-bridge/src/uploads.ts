/**
 * [INPUT]: 依赖宿主保存的附件引用和上传会话标识。
 * [OUTPUT]: 定义文件准备、数据发送与本机资源释放接口。
 * [POS]: renderer 不经 IPC 传输文件正文，也不能指定网络端点。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export interface UploadPreparedSource { sourceId: string; name: string; size: number; sha256: string }
export interface UploadSendRequest { sourceId: string; sessionId: string; uploadId: string; offset: number; chunkBytes?: number }
export interface HostUploads {
  prepare(uri: string): Promise<UploadPreparedSource>
  send(request: UploadSendRequest): Promise<void>
  release(sourceId: string): Promise<void>
  forget(uri: string): Promise<void>
}
