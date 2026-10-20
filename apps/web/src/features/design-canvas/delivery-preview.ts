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
