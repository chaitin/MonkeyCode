import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, nativeTheme } from 'electron'
import { handle, none } from './ipc'
import { normalizeCombo } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'

// UI 偏好由前端定义；宿主负责存取，并同步原生窗口和菜单的主题。
// 写入走"临时文件 + 原子替换"，避免半截文件。

type Prefs = Record<string, unknown>

const file = () => join(app.getPath('userData'), 'prefs.json')

// renderer 只能写这些键；`updates` 由更新控制器在主进程内写入，不经 IPC。
const RENDERER_KEYS: Record<string, (value: unknown) => boolean> = {
  theme: value => value === 'light' || value === 'dark' || value === 'system',
  locale: value => typeof value === 'string' && /^[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})*$/.test(value),
  sidebarOpen: value => typeof value === 'boolean',
  designChatSide: value => value === 'left' || value === 'right',
  designChatWidth: value => typeof value === 'number' && Number.isFinite(value) && value >= 320 && value <= 960,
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

export function readPrefs(): Prefs {
  return read()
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
  const next = { ...read(), ...patch }
  write(next)
  if (Object.hasOwn(patch, 'theme')) applyNativeTheme(next.theme)
  for (const listener of listeners) listener(next, patch)
  return next
}

function applyNativeTheme(value: unknown): void {
  const theme = value === 'light' || value === 'dark' ? value : 'system'
  if (nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme
}

function read(): Prefs {
  try {
    return JSON.parse(readFileSync(file(), 'utf8')) as Prefs
  } catch {
    return {}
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
  applyNativeTheme(read()?.theme)
  handle('prefs:get', none, () => read())
  handle('prefs:set', (args): [Prefs] => [validatePrefsPatch(args[0])], (_event, patch) => writePrefsPatch(patch))
}
