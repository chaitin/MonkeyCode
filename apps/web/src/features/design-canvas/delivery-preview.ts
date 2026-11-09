/**
 * [INPUT]: 依赖当前画布注册的交付预览回调。
 * [OUTPUT]: 提供 registerDeliveryPreview 与 requestDeliveryPreview，转交显式预览请求。
 * [POS]: 设计画布的预览命令桥；注销时仅移除仍属于当前注册者的回调。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
let openDeliveryPreview: (() => void) | undefined

export function registerDeliveryPreview(open: () => void): () => void {
  openDeliveryPreview = open
  return () => { if (openDeliveryPreview === open) openDeliveryPreview = undefined }
}

export function requestDeliveryPreview(): boolean {
  if (!openDeliveryPreview) return false
  openDeliveryPreview()
  return true
}
