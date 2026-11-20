/**
 * [INPUT]: 依赖 Zustand 状态容器。
 * [OUTPUT]: 提供 usePairingDialog 的打开开关；入口只负责 show()，与会话生命周期分离。
 * [POS]: 手机配对弹窗的开关；弹窗宿主挂在 AppShell，侧栏按钮与账号设备菜单只投递请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'

// 复用桌面设置的窗口激活/返回通道；不是设置页签。
export const PHONE_PAIRING_DESTINATION = 'phone-pairing'

export const usePairingDialog = create<{ open: boolean; fromRemote: boolean; show(): void; receive(): void; close(): void }>((set, get) => ({
  open: false,
  fromRemote: false,
  show: () => {
    if (windowTarget()?.transport === 'relay') {
      void host.applicationSettings.open(PHONE_PAIRING_DESTINATION).catch(notifyError)
      return
    }
    set({ open: true })
  },
  receive: () => set({ open: true, fromRemote: true }),
  close: () => {
    const { fromRemote } = get()
    set({ open: false, fromRemote: false })
    if (fromRemote) void host.applicationSettings.closed().catch(notifyError)
  },
}))
