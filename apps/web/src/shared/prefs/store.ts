/**
 * [INPUT]: 依赖宿主偏好读写、广播与 Zustand。
 * [OUTPUT]: 保存统一工作区的四边停靠和宽高，兼容旧设计字段；提供浏览器标签栏开合、界面偏好、自定义主题色与本地背景的校验、恢复、保存与跨工作台同步；背景草稿不落盘。
 * [POS]: Web 的设备级界面偏好，持久化由宿主承担。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import { DEFAULT_UI_SCALE, isCustomBackground, isDesktopLocale, isUiScale, type CustomBackground, type DesktopLocale, type UiScale } from '@monkeyai/host-bridge'
import { host } from '@/services/host'

// UI 偏好在这里定义，宿主负责存取和原生界面主题同步。

export type Theme = 'system' | 'light' | 'dark' | 'century-blue' | 'textured-gray'
/** 设置里可选的主题色，顺序就是色块顺序。色值在 @monkeyai/ui 的 theme.css，按 data-accent 取，两边的标识要一致。 */
export const ACCENTS = ['ink', 'clay', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink'] as const
export type Accent = (typeof ACCENTS)[number] | 'custom' | 'brand'
declare const __MONKEYAI_OEM__: { accent: string | null; forceColorTheme?: 'light' | 'dark' }
export const forcedTheme = typeof __MONKEYAI_OEM__ === 'undefined' ? undefined : __MONKEYAI_OEM__.forceColorTheme
const hasBrandAccent = typeof __MONKEYAI_OEM__ !== 'undefined' && !!__MONKEYAI_OEM__.accent
export type Locale = DesktopLocale
export type WorkspaceChatSide = 'left' | 'right' | 'top' | 'bottom'
export type DesignChatSide = WorkspaceChatSide

/** 侧栏手柄能拖出的宽度范围（像素）；桌面宿主的白名单用同一对数字，改一处要改两处 */
export const SIDEBAR_WIDTH_MIN = 200
export const SIDEBAR_WIDTH_MAX = 480
const WORKSPACE_CHAT_WIDTH_MIN = 320
const WORKSPACE_CHAT_WIDTH_MAX = 960
/** 与 WorkspaceChatDock 的高度范围、桌面宿主白名单保持一致 */
const WORKSPACE_CHAT_HEIGHT_MIN = 220
const WORKSPACE_CHAT_HEIGHT_MAX = 720

export interface Prefs {
  theme: Theme
  customBackground: CustomBackground | null
  /** 整个应用的显示百分比；默认 100，独立于画布或文档的内容缩放。 */
  uiScale: UiScale
  /** 强调色，与明暗模式独立组合 */
  accent: Accent
  customAccent: string
  locale: Locale
  sidebarOpen: boolean
  browserTabsExpanded: boolean
  /** 用户拖动过的侧栏宽度（像素）；未设置时用组件默认的 16rem，所以默认值不落盘 */
  sidebarWidth?: number
  /** 侧栏账号行把名字和邮箱打码（李***、y***@…），共用屏幕时不把身份亮出来；反馈截图时不看这个开关也临时打码 */
  hideIdentity: boolean
  /** 使用 1100px 宽版对话列，而非默认 900px。 */
  wideChat: boolean
  /** 用户气泡是否排版加粗、行内代码和代码块。默认开。只影响本机展示，不改变发出去的原文 */
  renderUserMarkdown: boolean
  /** 旧设计会话的停靠偏好，保留读取兼容 */
  designChatSide: DesignChatSide
  /** 所有会话共用的四边停靠与尺寸；designChat 字段只兼容旧数据。 */
  workspaceChatSide: WorkspaceChatSide
  workspaceChatWidth?: number
  workspaceChatHeight?: number
  /** 旧设计会话的宽度，统一布局恢复时作为回退 */
  designChatWidth?: number
  /** 旧设计会话的高度，统一布局恢复时作为回退 */
  designChatHeight?: number
  /** 改过的快捷键，动作 ID → 组合键；没改过的动作不出现在这里，用默认值 */
  shortcuts: Record<string, string>
}

export const DEFAULT_PREFS: Prefs = {
  theme: forcedTheme ?? 'system',
  customBackground: null,
  uiScale: DEFAULT_UI_SCALE,
  accent: hasBrandAccent ? 'brand' : 'ink',
  customAccent: '#7C3AED',
  locale: 'zh-CN',
  sidebarOpen: true,
  browserTabsExpanded: false,
  hideIdentity: false,
  wideChat: false,
  renderUserMarkdown: true,
  designChatSide: 'right',
  workspaceChatSide: 'left',
  shortcuts: {},
}

const KEYS = Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]

/** 拖出来的宽度只在范围内恢复：越界或不是数字就当没拖过，回到默认宽度 */
function boundedWidth(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? Math.round(value) : undefined
}

function sanitize(raw: Record<string, unknown>): Partial<Prefs> {
  const out: Partial<Prefs> = {}
  // 可选键不在 DEFAULT_PREFS 里，单独校验
  const sidebarWidth = boundedWidth(raw.sidebarWidth, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX)
  if (sidebarWidth !== undefined) out.sidebarWidth = sidebarWidth
  const designChatWidth = boundedWidth(raw.designChatWidth, WORKSPACE_CHAT_WIDTH_MIN, WORKSPACE_CHAT_WIDTH_MAX)
  if (designChatWidth !== undefined) out.designChatWidth = designChatWidth
  const designChatHeight = boundedWidth(raw.designChatHeight, WORKSPACE_CHAT_HEIGHT_MIN, WORKSPACE_CHAT_HEIGHT_MAX)
  if (designChatHeight !== undefined) out.designChatHeight = designChatHeight
  const workspaceChatWidth = boundedWidth(raw.workspaceChatWidth, WORKSPACE_CHAT_WIDTH_MIN, WORKSPACE_CHAT_WIDTH_MAX)
  if (workspaceChatWidth !== undefined) out.workspaceChatWidth = workspaceChatWidth
  const workspaceChatHeight = boundedWidth(raw.workspaceChatHeight, WORKSPACE_CHAT_HEIGHT_MIN, WORKSPACE_CHAT_HEIGHT_MAX)
  if (workspaceChatHeight !== undefined) out.workspaceChatHeight = workspaceChatHeight
  for (const key of KEYS) {
    const value = raw[key]
    if (key === 'locale' && !isDesktopLocale(value)) continue
    if (key === 'theme' && forcedTheme) continue
    if (key === 'customBackground') {
      if (isCustomBackground(value)) out.customBackground = value
      continue
    }
    if (key === 'uiScale' && !isUiScale(value)) continue
    if (key === 'theme' && value !== 'system' && value !== 'light' && value !== 'dark' && value !== 'century-blue' && value !== 'textured-gray') continue
    // 去掉的颜色或手改的值退回默认墨色，不让根元素挂上没有色值的标识
    if (key === 'accent' && value !== 'custom' && !(value === 'brand' && hasBrandAccent) && !ACCENTS.includes(value as (typeof ACCENTS)[number])) continue
    if (key === 'customAccent' && (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value))) continue
    if (key === 'designChatSide' && value !== 'left' && value !== 'right' && value !== 'top' && value !== 'bottom') continue
    if (key === 'workspaceChatSide' && value !== 'left' && value !== 'right' && value !== 'top' && value !== 'bottom') continue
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
  backgroundPreview: CustomBackground | null | undefined
  previewBackground(value: CustomBackground | null | undefined): void
  saveBackground(value: CustomBackground | null): Promise<void>
  saveLocale(locale: Locale): Promise<void>
  hydrated: boolean
  hydrate(): Promise<void>
  update(patch: Partial<Prefs>): void
}

let observingHost = false
let hostRevision = 0
let localeWrite = 0
export const usePrefs = create<PrefsState>((set) => ({
  ...DEFAULT_PREFS,
  backgroundPreview: undefined,
  previewBackground: value => set({ backgroundPreview: value }),
  saveBackground: async value => {
    if (!isCustomBackground(value)) throw new Error('invalid_background')
    // 保存成功才替换持久状态；失败时仍保留原图，由设置页撤掉预览并提示。
    await host.setPrefs({ customBackground: value })
    set({ customBackground: value, backgroundPreview: undefined })
  },
  saveLocale: async locale => {
    const revision = hostRevision
    const request = ++localeWrite
    await host.setPrefs({ locale })
    if (request === localeWrite && revision === hostRevision) set({ locale })
  },
  hydrated: false,
  hydrate: async () => {
    if (!observingHost && host.onPrefsChanged) {
      observingHost = true
      host.onPrefsChanged(value => {
        hostRevision++
        set(sanitize(value))
      })
    }
    const revision = hostRevision
    const saved = await host.getPrefs()
    if (revision === hostRevision) set({ ...DEFAULT_PREFS, ...sanitize(saved), hydrated: true })
    else set({ hydrated: true })
  },
  update: (patch) => {
    if (forcedTheme && 'theme' in patch) {
      patch = { ...patch }
      delete patch.theme
      if (!Object.keys(patch).length) return
    }
    set(patch)
    void host.setPrefs(patch)
  },
}))
