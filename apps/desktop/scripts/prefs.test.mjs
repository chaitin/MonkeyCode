import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/prefs.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture(t, saved) {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-prefs-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'prefs.json')
  if (saved !== undefined) writeFileSync(path, JSON.stringify(saved))
  const handlers = new Map()
  const nativeChanges = []
  let themeSource = 'system'
  let systemDark = false
  const nativeTheme = {
    get themeSource() { return themeSource },
    set themeSource(value) { themeSource = value; nativeChanges.push(value) },
    get shouldUseDarkColors() { return themeSource === 'dark' || (themeSource === 'system' && systemDark) },
  }
  const electron = { app: { getPath: () => dir }, ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, nativeTheme }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(name => name === 'electron' ? electron : require(name), module.exports, module)
  module.exports.setupPrefs()
  return {
    nativeTheme, nativeChanges,
    get: () => handlers.get('prefs:get')(),
    set: patch => handlers.get('prefs:set')({}, patch),
    read: () => JSON.parse(readFileSync(path, 'utf8')),
    system: dark => { systemDark = dark },
  }
}

test('saved appearance is applied before the window is created and restored on restart', t => {
  for (const theme of ['light', 'dark', 'system']) {
    const f = fixture(t, { theme, locale: 'zh-CN' })
    assert.equal(f.nativeTheme.themeSource, theme)
    assert.deepEqual(f.get(), { theme, locale: 'zh-CN' })
    f.set({ theme: 'dark' })
    const restarted = fixture(t, f.read())
    assert.equal(restarted.nativeTheme.themeSource, 'dark')
  }
})

test('theme changes immediately update the native appearance and preserve other preferences', t => {
  const f = fixture(t, { locale: 'en-US', sidebarOpen: false, updates: { autoDownload: false } })
  for (const theme of ['dark', 'light', 'system']) {
    const next = f.set({ theme })
    assert.equal(f.nativeTheme.themeSource, theme)
    assert.deepEqual(f.read(), next)
    assert.deepEqual(next, { theme, locale: 'en-US', sidebarOpen: false, updates: { autoDownload: false } })
  }
  const changes = [...f.nativeChanges]
  f.set({ theme: 'system' })
  f.set({ sidebarOpen: true })
  assert.deepEqual(f.nativeChanges, changes, 'unrelated or unchanged settings do not reset native appearance')
})

test('follow-system mode remains responsive to OS changes after an explicit theme', t => {
  const f = fixture(t, { theme: 'dark' })
  assert.equal(f.nativeTheme.shouldUseDarkColors, true)
  f.set({ theme: 'system' })
  assert.equal(f.nativeTheme.shouldUseDarkColors, false)
  f.system(true)
  assert.equal(f.nativeTheme.shouldUseDarkColors, true)
  assert.equal(f.read().theme, 'system')
})

test('missing or invalid theme values fall back to system appearance', t => {
  for (const saved of [undefined, null, {}, { theme: 'invalid' }, { theme: 1 }]) {
    const f = fixture(t, saved)
    assert.equal(f.nativeTheme.themeSource, 'system')
  }
  const f = fixture(t, { theme: 'dark' })
  f.set({ theme: 'invalid' })
  assert.equal(f.nativeTheme.themeSource, 'system')
})
