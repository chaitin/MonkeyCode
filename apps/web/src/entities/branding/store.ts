/**
 * [INPUT]: 依赖宿主的公开品牌查询与 Zustand。
 * [OUTPUT]: 提供按服务器地址缓存的品牌状态与加载动作。
 * [POS]: 只缓存成功读取的品牌；请求合并，迟到结果只写回原服务器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import type { Branding, ServerConfig } from '@monkeyai/host-bridge'
import { host } from '@/services/host'

const FRESH_MS = 60_000

interface BrandingState {
  byServer: Record<string, Branding>
  load(server: ServerConfig): Promise<void>
}

export const useBrandingStore = create<BrandingState>((set) => {
  const pending = new Map<string, Promise<void>>()
  const loadedAt = new Map<string, number>()
  return {
    byServer: {},
    load(server) {
      const url = server.url
      const running = pending.get(url)
      if (running) return running
      const loaded = loadedAt.get(url)
      if (loaded !== undefined && Date.now() - loaded < FRESH_MS) return Promise.resolve()
      const request = (async () => {
        try {
          const branding = await host.getBranding(server)
          if (branding) {
            loadedAt.set(url, Date.now())
            set(state => ({ byServer: { ...state.byServer, [url]: branding } }))
          }
        } catch {
          // 品牌不参与认证；宿主不可用时保留当前服务器的缓存。
        }
      })()
      pending.set(url, request)
      void request.finally(() => pending.delete(url))
      return request
    },
  }
})
