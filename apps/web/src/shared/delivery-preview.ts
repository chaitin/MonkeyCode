/**
 * [INPUT]: 无运行时依赖。
 * [OUTPUT]: 提供 DeliveryPreviewAction，描述预览操作、禁用状态与进度文字。
 * [POS]: 画布与工作区导航之间的共享契约，不触发预览或持有界面状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export interface DeliveryPreviewAction {
  onClick(): void
  disabled: boolean
  label: string
}
