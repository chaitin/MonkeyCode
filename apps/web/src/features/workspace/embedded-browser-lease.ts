/**
 * [INPUT]: 依赖React useSyncExternalStore 与调用方提供的占用标识。
 * [OUTPUT]: 提供浏览器占用的读取、申请、释放、订阅及 useEmbeddedBrowserHolder。
 * [POS]: workspace 与设计画布共用的原生浏览器占用状态，避免双方交错展示和隐藏。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useSyncExternalStore } from 'react'

// 同一个会话只有一个原生浏览器视图。画布上的「浏览器」和工作区右栏不能同时 show，
// 否则后一次 hide 会把正在看的页面藏掉。
let holder: string | null = null
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function embeddedBrowserHolder() {
  return holder
}

export function claimEmbeddedBrowser(id: string) {
  if (holder === id) return
  holder = id
  emit()
}

export function releaseEmbeddedBrowser(id: string) {
  if (holder !== id) return
  holder = null
  emit()
}

export function subscribeEmbeddedBrowser(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useEmbeddedBrowserHolder() {
  return useSyncExternalStore(subscribeEmbeddedBrowser, embeddedBrowserHolder)
}
