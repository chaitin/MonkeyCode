/**
 * [INPUT]: 依赖宿主保存的附件引用和上传会话标识。
 * [OUTPUT]: 定义文件准备、数据发送、分块进度通知与本机资源释放接口。
 * [POS]: renderer 不经 IPC 传输文件正文，也不能指定网络端点；进度只用于界面反馈。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export interface UploadPreparedSource { sourceId: string; name: string; size: number; sha256: string }
export interface UploadSendRequest { sourceId: string; sessionId: string; uploadId: string; offset: number; chunkBytes?: number }
/** 一块数据被执行设备确认后的已传字节数；offset 单调递增，最后一块等于 size */
export interface UploadProgress { sourceId: string; sessionId: string; uploadId: string; offset: number; size: number }
export interface HostUploads {
  prepare(uri: string): Promise<UploadPreparedSource>
  send(request: UploadSendRequest): Promise<void>
  release(sourceId: string): Promise<void>
  forget(uri: string): Promise<void>
  /** 宿主在分块发送期间逐块通知进度；没有实现的宿主只在 send 结束时一次到位 */
  onProgress?(listener: (progress: UploadProgress) => void): () => void
}
