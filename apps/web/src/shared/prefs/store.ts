import { create } from 'zustand'
import { host } from '@/services/host'

// UI 偏好在这里定义，宿主负责存取和原生界面主题同步。

export type Theme = 'system' | 'light' | 'dark'
export type Locale = 'zh-CN' | 'en-US'
export type DesignChatSide = 'left' | 'right'

export interface Prefs {
  theme: Theme
  locale: Locale
  sidebarOpen: boolean
  /** 设计会话里对话栏停在画布的哪一侧 */
  designChatSide: DesignChatSide
  /** 改过的快捷键，动作 ID → 组合键；没改过的动作不出现在这里，用默认值 */
  shortcuts: Record<string, string>
}

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  locale: 'zh-CN',
  sidebarOpen: true,
  designChatSide: 'right',
  shortcuts: {},
}

const KEYS = Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]

function sanitize(raw: Record<string, unknown>): Partial<Prefs> {
  const out: Partial<Prefs> = {}
  for (const key of KEYS) {
    const value = raw[key]
    if (key === 'theme' && value !== 'system' && value !== 'light' && value !== 'dark') continue
    if (key === 'designChatSide' && value !== 'left' && value !== 'right') continue
    // 快捷键的合法性由 resolveHotkeys 兜底（认不出来的当没改过），这里只保证是个字符串字典
    if (key === 'shortcuts') {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        out.shortcuts = Object.fromEntries(Object.entries(value).filter(([, combo]) => typeof combo === 'string')) as Record<string, string>
      }
      continue
    }
    if (value !== undefined && typeof value === typeof DEFAULT_PREFS[key]) {
      ;(out as Record<string, unknown>)[key] = value
    }
  }
  return out
}

interface PrefsState extends Prefs {
  hydrated: boolean
  hydrate(): Promise<void>
  update(patch: Partial<Prefs>): void
}

export const usePrefs = create<PrefsState>((set) => ({
  ...DEFAULT_PREFS,
  hydrated: false,
  hydrate: async () => {
    const saved = await host.getPrefs()
    set({ ...DEFAULT_PREFS, ...sanitize(saved), hydrated: true })
  },
  update: (patch) => {
    set(patch)
    void host.setPrefs(patch)
  },
}))
