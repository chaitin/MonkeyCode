/**
 * [INPUT]: 依赖账号投影、按服务器隔离的品牌缓存、界面语言与 React 生命周期。
 * [OUTPUT]: 提供名称与 Logo 订阅、网络恢复重试及窗口标题同步 hook；名称兜底保留 Logo。
 * [POS]: 登录草稿可显式指定服务器；工作台默认使用当前账号的服务器；没有服务器品牌时按界面语言兜底。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { defaultBranding, type Branding, type ServerConfig } from '@monkeyai/host-bridge'
import { customBrandName } from '@monkeyai/protocol/branding'
import { useAuth } from '@/entities/account/store'
import { useBrandingStore } from './store'
import { oemBrand } from '@/entities/branding/oem'

export function useBranding(server?: ServerConfig | null, debounceMs = 0): Readonly<Branding> {
  const current = useAuth(state => state.account?.server ?? null)
  const selected = server === undefined ? current : server
  const url = oemBrand().acceptBrandOverride ? selected?.url : undefined
  const kind = selected?.kind
  const stored = useBrandingStore(state => url ? state.byServer[url] : undefined)
  // 没有服务器品牌、或服务器没定制产品名时，按界面语言兜底：中文叫百智办公，英文叫 MonkeyAI。
  // 兜底在渲染时做，切换语言立即生效，缓存里存的仍是服务器原话。
  const { i18n } = useTranslation()
  const fallback = defaultBranding(i18n.language ?? '')
  const branding = useMemo(() => !stored ? fallback : {
    ...stored,
    productName: customBrandName('productName', stored.productName) || fallback.productName,
    workspaceName: customBrandName('workspaceName', stored.workspaceName) || fallback.workspaceName,
  }, [stored, fallback])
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
