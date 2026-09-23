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
