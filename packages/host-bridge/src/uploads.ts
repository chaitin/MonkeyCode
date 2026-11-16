/**
 * [INPUT]: 依赖宿主保存的附件引用和上传会话标识。
 * [OUTPUT]: 定义 Blob 有界暂存、文件准备、数据发送、分块进度通知、单来源取消与本机资源释放接口。
 * [POS]: renderer 只可按有界分块暂存生成媒体，不能指定路径或网络端点；进度只用于界面反馈。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export interface UploadPreparedSource { sourceId: string; name: string; size: number; sha256: string }
export interface UploadSendRequest { sourceId: string; sessionId: string; uploadId: string; offset: number; chunkBytes?: number }
/** 一块数据被执行设备确认后的已传字节数；offset 单调递增，最后一块等于 size */
export interface UploadProgress { sourceId: string; sessionId: string; uploadId: string; offset: number; size: number }
export interface UploadStageRequest { name: string; size: number; purpose: 'design-import' | 'design-export' }
export interface HostUploads {
  /** 浏览器生成的媒体按最多 1 MiB 暂存为已有上传源，宿主计算摘要。 */
  stageBegin?(request: UploadStageRequest): Promise<string>
  stageAppend?(uri: string, offset: number, bytes: Uint8Array): Promise<void>
  stageFinish?(uri: string): Promise<void>
  prepare(uri: string): Promise<UploadPreparedSource>
  send(request: UploadSendRequest): Promise<void>
  release(sourceId: string): Promise<void>
  cancel?(sourceId: string): Promise<void>
  forget(uri: string): Promise<void>
  /** 宿主在分块发送期间逐块通知进度；没有实现的宿主只在 send 结束时一次到位 */
  onProgress?(listener: (progress: UploadProgress) => void): () => void
}
