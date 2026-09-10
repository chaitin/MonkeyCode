import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, ipcMain } from 'electron'

// UI 偏好：唯一允许持久化的 UI 状态。结构由前端定义，这里只做存取。
// 写入走"临时文件 + 原子替换"，避免半截文件。

type Prefs = Record<string, unknown>

const file = () => join(app.getPath('userData'), 'prefs.json')

export function readPrefs(): Prefs {
  return read()
}

export function writePrefsPatch(patch: Prefs): Prefs {
  const next = { ...read(), ...patch }
  write(next)
  return next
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
  ipcMain.handle('prefs:get', () => read())
  ipcMain.handle('prefs:set', (_event, patch: Prefs) => {
    return writePrefsPatch(patch)
  })
}
