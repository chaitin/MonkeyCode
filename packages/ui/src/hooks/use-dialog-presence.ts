/**
 * [INPUT]: 依赖 React 布局生命周期和外部状态订阅。
 * [OUTPUT]: 提供 useDialogPresence 登记挂载弹层，useAnyDialogOpen 读取是否存在弹层。
 * [POS]: 共享 Dialog 与 Toaster 的窗口内接缝；只在首层挂载和末层卸载时通知，不观察 DOM 变动。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useSyncExternalStore } from "react"

let dialogs = 0
const listeners = new Set<() => void>()
const snapshot = () => dialogs > 0
const serverSnapshot = () => false
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// 必须放在 Portal 内部；关闭的 Dialog 仍可能保留组件声明，但不挂载弹层内容。
export function useDialogPresence() {
  useLayoutEffect(() => {
    dialogs++
    if (dialogs === 1) listeners.forEach(listener => listener())
    return () => {
      dialogs--
      if (dialogs === 0) listeners.forEach(listener => listener())
    }
  }, [])
}

export function useAnyDialogOpen() {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot)
}
