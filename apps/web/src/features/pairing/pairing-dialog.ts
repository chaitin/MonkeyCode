/**
 * [INPUT]: 依赖 Zustand 状态容器。
 * [OUTPUT]: 提供 usePairingDialog 的打开开关；入口只负责 show()，与会话生命周期分离。
 * [POS]: 手机配对弹窗的开关；弹窗宿主挂在 AppShell，侧栏按钮与账号设备菜单只投递请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'

export const usePairingDialog = create<{ open: boolean; show(): void; close(): void }>(set => ({
  open: false,
  show: () => set({ open: true }),
  close: () => set({ open: false }),
}))
