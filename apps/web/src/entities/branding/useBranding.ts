/**
 * [INPUT]: 依赖账号投影、按服务器隔离的品牌缓存与 React 生命周期。
 * [OUTPUT]: 提供品牌订阅、网络恢复重试及窗口标题同步 hook。
 * [POS]: 登录草稿可显式指定服务器；工作台默认使用当前账号的服务器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect } from 'react'
import { DEFAULT_BRANDING, type Branding, type ServerConfig } from '@monkeyai/host-bridge'
import { useAuth } from '@/entities/account/store'
import { useBrandingStore } from './store'

export function useBranding(server?: ServerConfig | null, debounceMs = 0): Readonly<Branding> {
  const current = useAuth(state => state.account?.server ?? null)
  const selected = server === undefined ? current : server
  const url = selected?.url
  const kind = selected?.kind
  const branding = useBrandingStore(state => url ? state.byServer[url] ?? DEFAULT_BRANDING : DEFAULT_BRANDING)
  useEffect(() => {
    if (!url || !kind) return
    const load = () => { void useBrandingStore.getState().load({ url, kind }) }
    const timer = debounceMs ? setTimeout(load, debounceMs) : undefined
    if (!debounceMs) load()
    // 返回应用或网络恢复时重试；只有成功结果占用一分钟新鲜期。
    window.addEventListener('focus', load)
    window.addEventListener('online', load)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', load)
      window.removeEventListener('online', load)
    }
  }, [url, kind, debounceMs])
  return branding
}

export function useBrandingTitle({ productName, workspaceName }: Readonly<Branding>): void {
  useEffect(() => {
    document.title = workspaceName ? `${productName} · ${workspaceName}` : productName
  }, [productName, workspaceName])
}
