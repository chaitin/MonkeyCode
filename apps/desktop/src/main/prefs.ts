/**
 * [INPUT]: 依赖本机语言匹配、Electron 设备目录、可信工作台列表与原子文件替换。
 * [OUTPUT]: 校验并广播共用工作区的四边停靠与宽高；提供浏览器标签栏开合、设备偏好、缩放、自定义主题色与本地背景校验、工作台偏好广播和稳定 machine_id。
 * [POS]: 保存旧账号沿用的安装级机器标识及宿主渲染偏好。读取失败时界面采用默认值，写入前须能读取已有文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, nativeTheme } from 'electron'
import { handle, liveWindows, none } from './ipc'
import { isCustomBackground, isDesktopLocale, isUiScale, normalizeCombo } from '@monkeyai/host-bridge'
import { resolveDeviceLocale } from './locale'
import { ErrorCode } from '@monkeyai/protocol'

// UI 偏好由前端定义；宿主负责存取，并同步原生窗口和菜单的主题。
// 写入走"临时文件 + 原子替换"，避免半截文件。

type Prefs = Record<string, unknown>
declare const __MONKEYAI_OEM__: { forceColorTheme?: 'light' | 'dark' }
const forcedTheme = typeof __MONKEYAI_OEM__ === 'undefined' ? undefined : __MONKEYAI_OEM__.forceColorTheme

const file = () => join(app.getPath('userData'), 'prefs.json')

// renderer 只能写这些键；`updates` 由更新控制器在主进程内写入，不经 IPC。
const RENDERER_KEYS: Record<string, (value: unknown) => boolean> = {
  uiScale: isUiScale,
  theme: value => value === 'light' || value === 'dark' || value === 'system' || value === 'century-blue' || value === 'textured-gray',
  customBackground: isCustomBackground,
  // 主题色清单由前端定义，宿主只校验是不是一个颜色标识；认不出的值由前端退回默认色
  accent: value => typeof value === 'string' && /^[a-z]{1,32}$/.test(value),
  customAccent: value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value),
  locale: isDesktopLocale,
  sidebarOpen: value => typeof value === 'boolean',
  wideChat: value => typeof value === 'boolean',
  browserTabsExpanded: value => typeof value === 'boolean',
  // 侧栏账号行是否把名字和邮箱打码
  hideIdentity: value => typeof value === 'boolean',
  // 用户气泡是否排版加粗和代码块；只影响本机展示
  renderUserMarkdown: value => typeof value === 'boolean',
  // 侧栏手柄拖出的宽度，范围与 apps/web 的 SIDEBAR_WIDTH_MIN / MAX 一致
  sidebarWidth: value => typeof value === 'number' && Number.isFinite(value) && value >= 200 && value <= 480,
  designChatSide: value => value === 'left' || value === 'right' || value === 'top' || value === 'bottom',
  workspaceChatSide: value => value === 'left' || value === 'right' || value === 'top' || value === 'bottom',
  workspaceChatWidth: value => typeof value === 'number' && Number.isFinite(value) && value >= 320 && value <= 960,
  workspaceChatHeight: value => typeof value === 'number' && Number.isFinite(value) && value >= 220 && value <= 720,
  designChatWidth: value => typeof value === 'number' && Number.isFinite(value) && value >= 320 && value <= 960,
  // 贴顶/贴底时的对话栏高度，范围与 apps/web 的 WorkspaceChatDock 一致
  designChatHeight: value => typeof value === 'number' && Number.isFinite(value) && value >= 220 && value <= 720,
  // 改过的全局快捷键：动作 ID → 组合键，写法由 host-bridge 统一判定
  shortcuts: value =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value as Record<string, unknown>).every(([id, combo]) => /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(id) && typeof combo === 'string' && normalizeCombo(combo) !== null),
}

/** 校验 renderer 发来的偏好补丁：未知键或类型不对一律拒绝，不做部分接受 */
export function validatePrefsPatch(value: unknown): Prefs {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(ErrorCode.invalidPrefs)
  const patch = value as Prefs
  for (const [key, entry] of Object.entries(patch)) {
    const accept = Object.hasOwn(RENDERER_KEYS, key) ? RENDERER_KEYS[key] : undefined
    if (!accept || !accept(entry)) throw new Error(`invalid_prefs: ${key}`)
  }
  return { ...patch }
}

/** 设备偏好只保存手动选择。读给界面时为旧安装补上系统匹配值。 */
function withEffectiveLocale(prefs: Prefs): Prefs {
  return { ...prefs, locale: resolveDeviceLocale(prefs.locale, app) }
}

export function readPrefs(): Prefs {
  const prefs = withEffectiveLocale(read())
  return forcedTheme ? { ...prefs, theme: forcedTheme } : prefs
}

type PrefsListener = (next: Prefs, patch: Prefs) => void
const listeners = new Set<PrefsListener>()

/** 偏好写入之后的通知：托盘菜单这类原生界面按新的 locale 重建 */
export function onPrefsChanged(listener: PrefsListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function writePrefsPatch(patch: Prefs): Prefs {
  if (forcedTheme && Object.hasOwn(patch, 'theme')) {
    patch = { ...patch }
    delete patch.theme
    if (!Object.keys(patch).length) return readPrefs()
  }
  const next = { ...readStored(), ...patch }
  write(next)
  if (Object.hasOwn(patch, 'theme')) applyNativeTheme(next.theme)
  const effective = forcedTheme ? { ...next, theme: forcedTheme } : next
  for (const listener of listeners) listener(effective, patch)
  return effective
}

function applyNativeTheme(value: unknown): void {
  // 世纪蓝和质感灰有自己的明暗，不能交给 system，否则改主题色时窗口会跟着系统切走。
  const theme = value === 'century-blue' || value === 'light' ? 'light' : value === 'textured-gray' || value === 'dark' ? 'dark' : 'system'
  if (nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme
}

function read(): Prefs {
  try { return readStored() } catch { return {} }
}

function readStored(): Prefs {
  try {
    const value: unknown = JSON.parse(readFileSync(file(), 'utf8'))
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Prefs : {}
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    if (error instanceof SyntaxError) throw new Error(ErrorCode.invalidPrefs)
    throw error
  }
}

function write(prefs: Prefs): void {
  const target = file()
  mkdirSync(dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(prefs, null, 2), { mode: 0o600 })
  renameSync(tmp, target)
}

export function setupPrefs(): void {
  // setupPrefs 在创建窗口前调用，启动时即可使用上次选择的主题。
  applyNativeTheme(readPrefs().theme)
  onPrefsChanged(next => { for (const owner of liveWindows()) owner.webContents.send('prefs:changed', withEffectiveLocale(next)) })
  handle('prefs:get', none, readPrefs)
  handle('prefs:set', (args): [Prefs] => [validatePrefsPatch(args[0])], (_event, patch) => writePrefsPatch(patch))
}

/** 旧账号目录使用的安装级机器标识。新目录由 accounts 在创建数据密钥时分配设备 ID。 */
export function machineId(): string {
  const prefs = readStored()
  if (typeof prefs.machine_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(prefs.machine_id)) return prefs.machine_id
  const id = randomUUID()
  write({ ...prefs, machine_id: id })
  return id
}
