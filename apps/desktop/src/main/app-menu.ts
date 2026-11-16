/**
 * [INPUT]: 依赖 Electron 的 Menu、shell 与主进程的语言、产品名。
 * [OUTPUT]: 导出应用菜单模板和按语言装配函数；缩放快捷键写入设备偏好；全选先交焦点页面按正文范围处理，输入和独立网页保留原生行为。
 * [POS]: 三平台共用的应用菜单；保留原生编辑和窗口行为，品牌文案本地化，Help 提供官网入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Menu, shell, webContents, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { DEFAULT_UI_SCALE, stepUiScale } from '@monkeyai/host-bridge'
import { productName, type Locale } from './locale'
import { readPrefs, writePrefsPatch } from './prefs'

// Electron 默认菜单的 About / Hide / Quit 用 app.name 拼标签，不跟 Bundle 的本地化名走：中文系统上菜单栏标题是「百智办公」，
// 下面三项却是 MonkeyAI。编辑和窗口操作保留原生 role；缩放改用全局偏好，避免只缩放当前焦点页。
// Help 菜单把 Electron 官网链接换成产品官网，系统的搜索框由 role 自带。
const APP_MENU_LABELS: Record<Locale, { about: string; services: string; hide: string; hideOthers: string; unhide: string; quit: string; website: string }> = {
  'zh-CN': { about: '关于{name}', services: '服务', hide: '隐藏{name}', hideOthers: '隐藏其他', unhide: '显示全部', quit: '退出{name}', website: '{name}官网' },
  'en-US': { about: 'About {name}', services: 'Services', hide: 'Hide {name}', hideOthers: 'Hide Others', unhide: 'Show All', quit: 'Quit {name}', website: '{name} Website' },
}

/** 产品官网；设置页「关于」与侧栏账号菜单是同一个地址，各自带 UTM 的 content 区分入口（web 侧见 shared/links.ts） */
const WEBSITE_URL = 'https://work.baizhi.cloud/?utm_source=monkeyai-desktop&utm_medium=app&utm_content=help-menu'

/**
 * 全选要落到当前真正有焦点的页面。默认 role 只会选主窗口，点进 HTML/Office 预览后再按菜单全选，会把对话一起圈进去。
 * 先向焦点页面发送可取消事件，正文使用与快捷键相同的范围；未处理时才调用原生全选。
 */
export function selectAllTarget(focused: WebContents | null, owner: WebContents | null): WebContents | null {
  if (focused && !focused.isDestroyed()) return focused
  if (owner && !owner.isDestroyed()) return owner
  return null
}

function selectAllItem(locale: Locale): MenuItemConstructorOptions {
  return {
    label: locale === 'zh-CN' ? '全选' : 'Select All',
    accelerator: 'CommandOrControl+A',
    click: (_item, window) => {
      const owner = (window as { webContents?: WebContents } | undefined)?.webContents ?? null
      const target = selectAllTarget(webContents.getFocusedWebContents(), owner)
      if (!target) return
      void target.executeJavaScript('!document.dispatchEvent(new Event("monkeyai:select-all", { cancelable: true }))')
        .then(handled => { if (handled !== true && !target.isDestroyed()) target.selectAll() })
        .catch(() => { /* 页面导航或销毁后不向新页面重放全选。 */ })
    },
  }
}

function editMenu(locale: Locale, platform: NodeJS.Platform): MenuItemConstructorOptions {
  const selectAll = selectAllItem(locale)
  const submenu: MenuItemConstructorOptions[] = [
    { role: 'undo' },
    { role: 'redo' },
    { type: 'separator' },
    { role: 'cut' },
    { role: 'copy' },
    { role: 'paste' },
    ...(platform === 'darwin'
      ? [
          { role: 'pasteAndMatchStyle' as const },
          { role: 'delete' as const },
          selectAll,
          { type: 'separator' as const },
          { label: 'Speech', submenu: [{ role: 'startSpeaking' as const }, { role: 'stopSpeaking' as const }] },
        ]
      : [{ role: 'delete' as const }, { type: 'separator' as const }, selectAll]),
  ]
  return { role: 'editMenu', submenu }
}

/** 菜单模板；纯数据，便于测试。应用菜单和 Help 只有 macOS 有，Windows / Linux 的菜单栏本来就藏起来，只要 role 带的快捷键 */
export function applicationMenuTemplate(locale: Locale, platform: NodeJS.Platform = process.platform): MenuItemConstructorOptions[] {
  const name = productName(locale)
  const text = APP_MENU_LABELS[locale]
  const label = (template: string) => template.replace('{name}', name)
  const appMenu: MenuItemConstructorOptions = {
    role: 'appMenu',
    submenu: [
      { role: 'about', label: label(text.about) },
      { type: 'separator' },
      { role: 'services', label: text.services },
      { type: 'separator' },
      { role: 'hide', label: label(text.hide) },
      { role: 'hideOthers', label: text.hideOthers },
      { role: 'unhide', label: text.unhide },
      { type: 'separator' },
      { role: 'quit', label: label(text.quit) },
    ],
  }
  const viewMenu: MenuItemConstructorOptions = {
    role: 'viewMenu',
    submenu: [
      { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' },
      { label: locale === 'zh-CN' ? '实际大小' : 'Actual Size', accelerator: 'CommandOrControl+0', click: () => { writePrefsPatch({ uiScale: DEFAULT_UI_SCALE }) } },
      { label: locale === 'zh-CN' ? '放大界面' : 'Zoom In', accelerator: 'CommandOrControl+Plus', click: () => { writePrefsPatch({ uiScale: stepUiScale(readPrefs().uiScale, 1) }) } },
      { label: locale === 'zh-CN' ? '缩小界面' : 'Zoom Out', accelerator: 'CommandOrControl+-', click: () => { writePrefsPatch({ uiScale: stepUiScale(readPrefs().uiScale, -1) }) } },
      { type: 'separator' }, { role: 'togglefullscreen' },
    ],
  }
  const common: MenuItemConstructorOptions[] = [{ role: 'fileMenu' }, editMenu(locale, platform), viewMenu, { role: 'windowMenu' }]
  const helpMenu: MenuItemConstructorOptions = {
    role: 'help',
    submenu: [{ label: label(text.website), click: () => { void shell.openExternal(WEBSITE_URL) } }],
  }
  return platform === 'darwin' ? [appMenu, ...common, helpMenu] : common
}

/** 语言在设置页改了要重建；Menu.setApplicationMenu 在 ready 之后随时可调 */
export function applyApplicationMenu(locale: Locale): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate(locale)))
}
