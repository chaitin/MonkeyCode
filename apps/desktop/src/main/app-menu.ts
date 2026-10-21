/**
 * [INPUT]: 依赖 Electron 的 Menu、shell 与主进程的语言、产品名。
 * [OUTPUT]: 导出应用菜单模板（纯数据）和按语言装配应用菜单的函数。
 * [POS]: 三平台共用的应用菜单；结构照抄 Electron 默认菜单，只把 macOS 应用菜单里带产品名的几项换成按语言的文案，Help 里放官网入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Menu, shell, type MenuItemConstructorOptions } from 'electron'
import { productName, type Locale } from './locale'

// Electron 默认菜单的 About / Hide / Quit 用 app.name 拼标签，不跟 Bundle 的本地化名走：中文系统上菜单栏标题是「百智办公」，
// 下面三项却是 MonkeyAI。这里保留默认菜单的全部 role（Cmd+C/V/X/Z/A、Cmd+Q 都靠它们），只替换文案；
// 其余菜单仍是 Electron 的英文默认项。Help 菜单把 Electron 官网链接换成产品官网，系统的搜索框由 role 自带。
const APP_MENU_LABELS: Record<Locale, { about: string; services: string; hide: string; hideOthers: string; unhide: string; quit: string; website: string }> = {
  'zh-CN': { about: '关于{name}', services: '服务', hide: '隐藏{name}', hideOthers: '隐藏其他', unhide: '显示全部', quit: '退出{name}', website: '{name}官网' },
  'en-US': { about: 'About {name}', services: 'Services', hide: 'Hide {name}', hideOthers: 'Hide Others', unhide: 'Show All', quit: 'Quit {name}', website: '{name} Website' },
}

/** 产品官网；设置页「关于」与侧栏账号菜单是同一个地址，各自带 UTM 的 content 区分入口（web 侧见 shared/links.ts） */
const WEBSITE_URL = 'https://work.baizhi.cloud/?utm_source=monkeyai-desktop&utm_medium=app&utm_content=help-menu'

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
  const common: MenuItemConstructorOptions[] = [{ role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]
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
