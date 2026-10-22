/**
 * [INPUT]: 依赖 Zustand；由更新入口与宿主提醒调用。
 * [OUTPUT]: 导出 useUpdateDialog 与 UpdateDialogMode，保存弹窗开关和展示模式。
 * [POS]: 更新弹窗的界面状态；版本、下载进度和偏好仍由宿主提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'

/** update：检查、下载与安装；notes：已是最新时查看最近几版日志；history：全部历史日志 */
export type UpdateDialogMode = 'update' | 'notes' | 'history'

interface UpdateDialogState {
  open: boolean
  mode: UpdateDialogMode
  show(mode?: UpdateDialogMode): void
  close(): void
}

export const useUpdateDialog = create<UpdateDialogState>(set => ({
  open: false,
  mode: 'update',
  show: (mode = 'update') => set({ open: true, mode }),
  close: () => set({ open: false }),
}))
