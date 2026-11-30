/**
 * [INPUT]: 加载候选包的 Web 与 preload，复用当前 Electron 平台的资源协议、偏好广播和原生菜单。
 * [OUTPUT]: 检查十语切换、已安装菜单的标签、角色与自定义快捷键，以及重启。统计工作台各流程中的显式偏好写入，包括反馈重试、更新安装和另一工作台中的账号服务重连。
 * [POS]: 候选包的隔离 Electron 宿主。登录页和工作台共用包内 preload 和 Web 资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, ipcMain, Menu, protocol, session, type MenuItemConstructorOptions } from 'electron'
import type { AppInfo } from '@monkeyai/host-bridge'
import { DESKTOP_LOCALES, desktopLanguageDirection, isDesktopLocale, type DesktopLocale } from '@monkeyai/protocol/desktop-locale'
import { applyApplicationMenu, applicationMenuTemplate } from '../../src/main/app-menu'
import { onPrefsChanged, readPrefs, setupPrefs } from '../../src/main/prefs'
import { createWebProtocolHandler } from '../../src/main/web-protocol'
import { WEB_SCHEME, WEB_URL } from '../../src/main/web-security'
import type { ProtocolHandler } from '../../src/platform'
import { verifyWorkspaces } from './locale-workspaces'

function verifyInstalledMenu(template: MenuItemConstructorOptions[], installed: Menu): void {
  for (const [index, expected] of template.entries()) {
    const item = installed.items[index]
    assert.ok(item)
    if (expected.label) assert.equal(item.label, expected.label)
    if (expected.role) assert.equal(item.role?.toLowerCase(), expected.role.toLowerCase())
    if (expected.accelerator) assert.equal(item.accelerator, expected.accelerator)
    if (Array.isArray(expected.submenu)) {
      assert.ok(item.submenu)
      verifyInstalledMenu(expected.submenu, item.submenu)
    }
  }
}

const [resources, phase] = process.argv.slice(-2)
const profile = join(__dirname, 'profile')
const prefsFile = join(profile, 'prefs.json')
const loginActions = {
  'zh-CN': ['登录', '文件'], 'en-US': ['Sign in', 'File'], 'zh-TW': ['登入', '檔案'],
  'ja-JP': ['ログイン', 'ファイル'], 'ko-KR': ['로그인', '파일'], 'es-419': ['Iniciar sesión', 'Archivo'],
  'fr-FR': ['Se connecter', 'Fichier'], 'de-DE': ['Anmelden', 'Datei'], 'ru-RU': ['Войти', 'Файл'],
  ar: ['تسجيل الدخول', 'ملف'],
} satisfies Record<DesktopLocale, [string, string]>
app.setName('MonkeyAI Locale Package Test')
app.setPath('userData', profile)
// Linux 关闭最后一个测试窗口时仍须等待执行端退出，再写入该阶段的结果。
app.on('window-all-closed', () => {})
protocol.registerSchemesAsPrivileged([{ scheme: WEB_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }])

async function waitFor(win: BrowserWindow, expression: string) {
  const until = Date.now() + 6_000
  do {
    if (await win.webContents.executeJavaScript(`Boolean(${expression})`)) return
    await delay(40)
  } while (Date.now() < until)
  const text = await win.webContents.executeJavaScript('document.body.innerText.slice(0, 300)')
  throw new Error(`等待失败 ${expression}，窗口文本 ${text}`)
}

async function verifyWindow(win: BrowserWindow, locale: DesktopLocale) {
  const [action] = loginActions[locale]
  await waitFor(win, `document.documentElement.lang === ${JSON.stringify(locale)} &&
    document.documentElement.dir === ${JSON.stringify(desktopLanguageDirection(locale))} &&
    document.querySelector('button[type="submit"]')?.textContent.trim() === ${JSON.stringify(action)}`)
}

async function select(win: BrowserWindow, locale: DesktopLocale) {
  await win.webContents.executeJavaScript('document.querySelector("button[aria-haspopup=menu]").click()')
  const items = '[role=menuitemradio] span[lang]'
  await waitFor(win, `document.querySelectorAll('${items}').length === ${DESKTOP_LOCALES.length}`)
  const options = await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('${items}'), el => [el.lang, el.textContent, el.dir])`)
  assert.deepEqual(options, DESKTOP_LOCALES.map(item => [item.value, item.label, 'auto']))
  const clipped = await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('${items}')).filter(el => {
    const frame = el.closest('[role=menu]').getBoundingClientRect()
    const label = document.createRange(); label.selectNodeContents(el)
    const rect = label.getBoundingClientRect()
    return rect.left < frame.left - 1 || rect.right > frame.right + 1
  }).map(el => el.textContent)`)
  assert.deepEqual(clipped, [], '语言自称应完整显示')
  await win.webContents.executeJavaScript(`document.querySelector('[role=menuitemradio] span[lang="${locale}"]').closest('[role=menuitemradio]').click()`)
  await verifyWindow(win, locale)
  if (await win.webContents.executeJavaScript("Boolean(document.querySelector('[role=menuitemradio]'))")) {
    await win.webContents.executeJavaScript('document.querySelector("button[aria-haspopup=menu]").click()')
    await waitFor(win, "!document.querySelector('[role=menuitemradio]')")
  }
}

export async function verifyLocalePackage(serve: (scheme: string, handler: ProtocolHandler) => void, fetchFile: (url: string) => Promise<Response>) {
  await app.whenReady()
  app.dock?.hide()
  const allowedHosts = new Set<string>()
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, callback) => callback({ cancel: !allowedHosts.has(new URL(details.url).host) }))
  serve(WEB_SCHEME, createWebProtocolHandler({
    webDir: join(resources, 'web'), fetchFile,
    log: (_level, message) => console.error(message),
    onUnavailable: () => { throw new Error('候选包缺少界面资源') },
  }))
  ipcMain.handle('auth:branding', () => null)
  ipcMain.handle('app:info', (): AppInfo => ({
    name: app.getName(), version: app.getVersion(), electron: process.versions.electron,
    chrome: process.versions.chrome, node: process.versions.node, runtime: 'stopped',
    packaged: false, userDataDir: profile,
  }))
  ipcMain.handle('update:status', () => ({ state: 'idle' }))
  setupPrefs()
  const initial = readPrefs().locale
  assert.ok(isDesktopLocale(initial))
  applyApplicationMenu(initial)
  const writes: DesktopLocale[] = []
  onPrefsChanged((_next, patch) => {
    if (!isDesktopLocale(patch.locale)) return
    writes.push(patch.locale)
    applyApplicationMenu(patch.locale)
  })
  if (phase === 'workspaces') {
    await verifyWorkspaces(resources, profile, allowedHosts, waitFor)
    const languages = DESKTOP_LOCALES.map(item => item.value)
    const flows = ['四窗同步', '模型选择', '凭据选择', '云电脑启动确认', '移除本机账号', '反馈草稿与重试', '更新安装确认', '远端账号服务重连']
    assert.deepEqual(writes, flows.flatMap(() => languages), flows.join('、') + '各切换一轮十语')
    assert.equal(JSON.parse(readFileSync(prefsFile, 'utf8')).locale, 'ar')
    writeFileSync(join(__dirname, phase + '.ok'), 'ar')
    console.log(JSON.stringify({ phase, windows: 4, writes, electron: process.versions.electron }))
    app.exit(0)
    return
  }
  ipcMain.handle('auth:status', () => ({ loggedIn: false, account: null, lastServer: null }))
  ipcMain.handle('accounts:list', () => ({ accounts: [] }))
  ipcMain.handle('devices:target', () => null)
  const windows = await Promise.all(Array.from({ length: 3 }, async () => {
    const win = new BrowserWindow({ show: false, webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: join(resources, 'app.asar', 'out', 'preload', 'index.js'),
    } })
    await win.loadURL(WEB_URL)
    await verifyWindow(win, initial)
    return win
  }))
  if (phase === 'switch') {
    assert.equal(existsSync(prefsFile), false)
    const drafts = windows.map((_win, i) => 'draft-' + i)
    for (const [i, win] of windows.entries()) {
      await win.webContents.executeJavaScript("const input = document.querySelector('input[inputmode=url]'); input.focus(); input.select()")
      await win.webContents.insertText(drafts[i]!)
    }
    // 最后选阿语，下一次冷启动从同一份偏好恢复方向。
    const locales = DESKTOP_LOCALES.map(item => item.value).filter(locale => locale !== initial && locale !== 'ar')
    if (initial !== 'ar') locales.push(initial)
    const selections: DesktopLocale[] = [...locales, 'ar']
    for (const [index, locale] of selections.entries()) {
      const active = index % windows.length
      for (const win of windows) await win.webContents.executeJavaScript("document.querySelector('input').focus()")
      await select(windows[active]!, locale)
      for (const [i, win] of windows.entries()) {
        await verifyWindow(win, locale)
        assert.equal(await win.webContents.executeJavaScript("document.querySelector('input').value"), drafts[i])
        if (i !== active) assert.equal(await win.webContents.executeJavaScript("document.activeElement === document.querySelector('input')"), true)
      }
      assert.equal(JSON.parse(readFileSync(prefsFile, 'utf8')).locale, locale)
      const installed = Menu.getApplicationMenu()
      assert.ok(installed)
      verifyInstalledMenu(applicationMenuTemplate(locale), installed)
      assert.equal(Menu.getApplicationMenu()?.items.find(item => item.role?.toLowerCase() === 'filemenu')?.label, loginActions[locale][1])
    }
    assert.deepEqual(writes, selections)
  } else {
    assert.equal(phase, 'restart')
    assert.equal(initial, 'ar')
    assert.equal(Menu.getApplicationMenu()?.items.find(item => item.role?.toLowerCase() === 'filemenu')?.label, 'ملف')
    assert.deepEqual(writes, [])
  }
  for (const win of windows) win.destroy()
  writeFileSync(join(__dirname, phase + '.ok'), 'ar')
  console.log(JSON.stringify({ phase, windows: windows.length, writes, electron: process.versions.electron }))
  app.exit(0)
}
