/**
 * [INPUT]: 依赖 Zustand 状态容器。
 * [OUTPUT]: 提供 useLogoutDialog，连接退出入口与壳层弹窗。
 * [POS]: 退出确认的开关；侧栏和设置只负责打开，等待状态由稳定挂载的 LogoutDialog 持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'

export const useLogoutDialog = create<{ open: boolean; setOpen(open: boolean): void }>(set => ({
  open: false,
  setOpen: open => set({ open }),
}))
