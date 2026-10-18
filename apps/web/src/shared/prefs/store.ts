/**
 * [INPUT]: 依赖宿主偏好读写、广播与 Zustand。
 * [OUTPUT]: 提供界面偏好校验、恢复、保存与跨工作台同步。
 * [POS]: Web 的设备级界面偏好，持久化由宿主承担。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import { host } from '@/services/host'

// UI 偏好在这里定义，宿主负责存取和原生界面主题同步。

export type Theme = 'system' | 'light' | 'dark'
/** 设置里可选的主题色，顺序就是色块顺序。色值在 @monkeyai/ui 的 theme.css，按 data-accent 取，两边的标识要一致。 */
export const ACCENTS = ['ink', 'clay', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink'] as const
export type Accent = (typeof ACCENTS)[number]
export type Locale = 'zh-CN' | 'en-US'
export type DesignChatSide = 'left' | 'right'

export interface Prefs {
  theme: Theme
  /** 强调色，与明暗模式独立组合 */
  accent: Accent
  locale: Locale
  sidebarOpen: boolean
  /** 设计会话里对话栏停在画布的哪一侧 */
  designChatSide: DesignChatSide
  /** 普通任务打开工作区时，对话卡片停在哪一侧 */
  workspaceChatSide: DesignChatSide
  /** 用户拖动过的设计会话对话栏宽度；未设置时继续使用响应式默认宽度 */
  designChatWidth?: number
  /** 改过的快捷键，动作 ID → 组合键；没改过的动作不出现在这里，用默认值 */
  shortcuts: Record<string, string>
}

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  accent: 'ink',
  locale: 'zh-CN',
  sidebarOpen: true,
  designChatSide: 'right',
  workspaceChatSide: 'left',
  shortcuts: {},
}

const KEYS = Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]

function sanitize(raw: Record<string, unknown>): Partial<Prefs> {
  const out: Partial<Prefs> = {}
  if (typeof raw.designChatWidth === 'number' && Number.isFinite(raw.designChatWidth) && raw.designChatWidth >= 320 && raw.designChatWidth <= 960) {
    out.designChatWidth = Math.round(raw.designChatWidth)
  }
  for (const key of KEYS) {
    const value = raw[key]
    if (key === 'theme' && value !== 'system' && value !== 'light' && value !== 'dark') continue
    // 去掉的颜色或手改的值退回默认墨色，不让根元素挂上没有色值的标识
    if (key === 'accent' && !ACCENTS.includes(value as Accent)) continue
    if ((key === 'designChatSide' || key === 'workspaceChatSide') && value !== 'left' && value !== 'right') continue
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

let observingHost = false
export const usePrefs = create<PrefsState>((set) => ({
  ...DEFAULT_PREFS,
  hydrated: false,
  hydrate: async () => {
    if (!observingHost && host.onPrefsChanged) {
      observingHost = true
      host.onPrefsChanged(value => set(sanitize(value)))
    }
    const saved = await host.getPrefs()
    set({ ...DEFAULT_PREFS, ...sanitize(saved), hydrated: true })
  },
  update: (patch) => {
    set(patch)
    void host.setPrefs(patch)
  },
}))
