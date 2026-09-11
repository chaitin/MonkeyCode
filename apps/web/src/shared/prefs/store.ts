import { create } from 'zustand'
import { host } from '@/services/host'

// UI 偏好在这里定义，宿主负责存取和原生界面主题同步。

export type Theme = 'system' | 'light' | 'dark'
export type Locale = 'zh-CN' | 'en-US'

export interface Prefs {
  theme: Theme
  locale: Locale
  sidebarOpen: boolean
}

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  locale: 'zh-CN',
  sidebarOpen: true,
}

const KEYS = Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]

function sanitize(raw: Record<string, unknown>): Partial<Prefs> {
  const out: Partial<Prefs> = {}
  for (const key of KEYS) {
    const value = raw[key]
    if (key === 'theme' && value !== 'system' && value !== 'light' && value !== 'dark') continue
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
