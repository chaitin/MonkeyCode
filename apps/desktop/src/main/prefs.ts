import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, ipcMain, nativeTheme } from 'electron'

// UI 偏好由前端定义；宿主负责存取，并同步原生窗口和菜单的主题。
// 写入走"临时文件 + 原子替换"，避免半截文件。

type Prefs = Record<string, unknown>

const file = () => join(app.getPath('userData'), 'prefs.json')

export function readPrefs(): Prefs {
  return read()
}

export function writePrefsPatch(patch: Prefs): Prefs {
  const next = { ...read(), ...patch }
  write(next)
  if (Object.hasOwn(patch, 'theme')) applyNativeTheme(next.theme)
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
  ipcMain.handle('prefs:get', () => read())
  ipcMain.handle('prefs:set', (_event, patch: Prefs) => {
    return writePrefsPatch(patch)
  })
}
