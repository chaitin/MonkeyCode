/**
 * [INPUT]: 依赖 Electron 的打包资源目录与原生图标缩放、XDG 目录约定和进程环境。
 * [OUTPUT]: 导出入口检测、.desktop 内容生成、安装函数与原生提示文案。
 * [POS]: Linux Wayland 的窗口图标来源；AppImage 不自带系统菜单入口，合成器按 app_id 找不到图标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { dialog, nativeImage, type BrowserWindow } from 'electron'
import { ErrorCode } from '@monkeyai/protocol'
import type { LinuxDesktopEntryStatus } from '@monkeyai/host-bridge'
import type { Locale } from './locale'
import { readPrefs, writePrefsPatch } from './prefs'
import { resourcesDir } from './paths'
import { writeLog } from './logging'

// Wayland 协议里没有“设置窗口图标”这回事：合成器拿窗口的 app_id（这里是 monkeyai）去找同名 .desktop，
// 再按它的 Icon= 到 hicolor 主题取图。deb 安装包会装上这份文件，AppImage 里的那份不会进系统，
// 所以只有 AppImage + Wayland 才需要在用户目录补一份，X11 和 Windows 直接用窗口属性里的图标。

export const DESKTOP_ENTRY_FILE = 'monkeyai.desktop'
const ICON_NAME = 'monkeyai'
const WM_CLASS = 'monkeyai'
const DISMISS_KEY = 'linuxDesktopEntryDismissed'
// hicolor 的尺寸档位；源图是 1024 的 icon.png，按档位缩放，避免 16px 时拿大图硬缩
const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024] as const

/** Wayland 会话：X11 下合成器直接读窗口属性里的图标，不需要 .desktop */
export function isWaylandSession(env: NodeJS.ProcessEnv): boolean {
  return env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY)
}

/** 只有 AppImage 需要用户级入口：deb 自带，开发进程 / 浏览器版没有这个问题 */
export function needsDesktopEntry(platform: NodeJS.Platform | string, env: NodeJS.ProcessEnv): boolean {
  return platform === 'linux' && Boolean(env.APPIMAGE) && isWaylandSession(env)
}

/** XDG 数据目录：XDG_DATA_HOME 只接受绝对路径，否则按规范回落到 ~/.local/share */
export function xdgDataHome(env: NodeJS.ProcessEnv, home: string): string {
  const configured = env.XDG_DATA_HOME
  return configured && isAbsolute(configured) ? configured : join(home, '.local', 'share')
}

export function desktopEntryPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return join(xdgDataHome(env, home), 'applications', DESKTOP_ENTRY_FILE)
}

/** 生成的入口与 electron-builder 给 deb 装的那份保持同样的名字、图标和 WM_CLASS */
export function desktopEntryContents(executable: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=MonkeyAI',
    'Comment=MonkeyAI desktop agent',
    // 路径可能带空格，按 spec 加引号，%U 交给应用处理
    `Exec="${executable}" %U`,
    `Icon=${ICON_NAME}`,
    `StartupWMClass=${WM_CLASS}`,
    'Terminal=false',
    'MimeType=x-scheme-handler/monkeyai;',
    'Categories=Utility;',
    '',
  ].join('\n')
}

export function linuxDesktopEntryStatus(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform | string = process.platform, home: string = homedir()): LinuxDesktopEntryStatus {
  const path = desktopEntryPath(env, home)
  return { applicable: needsDesktopEntry(platform, env), installed: existsSync(path), path }
}

export interface DesktopEntryDialog {
  title: string
  message: string
  detail: string
  buttons: string[]
  /** “创建”在 buttons 里的下标 */
  createIndex: number
  cancelId: number
  dismiss: string
}

const DIALOG_TEXT: Record<Locale, { title: string; message: string; detail: string; create: string; later: string; dismiss: string }> = {
  'zh-CN': {
    title: 'MonkeyAI 图标',
    message: '为 MonkeyAI 创建应用菜单入口？',
    detail: 'Wayland 环境下需要 .desktop 才能在状态栏显示正确的 MonkeyAI 图标。创建后重启应用生效。',
    create: '创建',
    later: '稍后',
    dismiss: '不再提示',
  },
  'en-US': {
    title: 'MonkeyAI icon',
    message: 'Create an application menu entry for MonkeyAI?',
    detail: 'On Wayland the dock shows the correct MonkeyAI icon only after a .desktop entry exists. Restart the app after creating it.',
    create: 'Create',
    later: 'Later',
    dismiss: 'Don’t ask again',
  },
}

export function desktopEntryDialog(locale: Locale): DesktopEntryDialog {
  const text = DIALOG_TEXT[locale]
  return {
    title: text.title,
    message: text.message,
    detail: text.detail,
    buttons: [text.create, text.later],
    createIndex: 0,
    cancelId: 1,
    dismiss: text.dismiss,
  }
}

type RunCommand = (command: string, args: string[]) => void

// 缓存刷新只在文件刚写完之后跑一次，失败不影响入口是否可用：合成器自己也会扫。
const runQuietly: RunCommand = (command, args) => {
  execFile(command, args, { timeout: 5_000 }, () => {})
}

function installIcons(): void {
  const source = join(resourcesDir, 'icon.png')
  const image = nativeImage.createFromPath(source)
  if (image.isEmpty()) {
    writeLog('warn', 'main', `desktop entry icon is missing: ${source}`)
    return
  }
  const root = join(xdgDataHome(process.env, homedir()), 'icons', 'hicolor')
  for (const size of ICON_SIZES) {
    const directory = join(root, `${size}x${size}`, 'apps')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, `${ICON_NAME}.png`), image.resize({ width: size, height: size, quality: 'best' }).toPNG())
  }
}

/** 写入用户级菜单入口并安装图标；只在适用平台上调用，其它情况抛 desktopEntryUnavailable */
export async function installLinuxDesktopEntry(run: RunCommand = runQuietly): Promise<LinuxDesktopEntryStatus> {
  const executable = process.env.APPIMAGE
  if (!needsDesktopEntry(process.platform, process.env) || !executable) throw new Error(ErrorCode.desktopEntryUnavailable)
  const path = desktopEntryPath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, desktopEntryContents(executable), { mode: 0o644 })
  installIcons()
  const dataHome = xdgDataHome(process.env, homedir())
  run('update-desktop-database', [join(dataHome, 'applications')])
  run('gtk-update-icon-cache', ['-f', '-t', join(dataHome, 'icons', 'hicolor')])
  writeLog('info', 'main', `installed the desktop entry at ${path}`)
  return linuxDesktopEntryStatus()
}

/** 启动时提示一次：只在缺入口时出现，选“不再提示”后由 prefs.json 记住。调用方在窗口可见后再调。 */
export async function promptLinuxDesktopEntry(window: BrowserWindow | null, locale: Locale, options: { env?: NodeJS.ProcessEnv; run?: RunCommand } = {}): Promise<void> {
  const env = options.env ?? process.env
  if (!needsDesktopEntry(process.platform, env)) return
  if (existsSync(desktopEntryPath(env))) return
  if (readPrefs()[DISMISS_KEY] === true) return
  const text = desktopEntryDialog(locale)
  const dialogOptions: Electron.MessageBoxOptions = {
    type: 'info',
    title: text.title,
    message: text.message,
    detail: text.detail,
    buttons: text.buttons,
    defaultId: text.createIndex,
    cancelId: text.cancelId,
    checkboxLabel: text.dismiss,
    noLink: true,
  }
  const result = window && !window.isDestroyed() ? await dialog.showMessageBox(window, dialogOptions) : await dialog.showMessageBox(dialogOptions)
  if (result.response !== text.createIndex) {
    if (result.checkboxChecked) writePrefsPatch({ [DISMISS_KEY]: true })
    return
  }
  try {
    await installLinuxDesktopEntry(options.run)
  } catch (error) {
    writeLog('error', 'main', `could not install the desktop entry: ${String(error)}`)
    const failed = locale === 'zh-CN'
      ? { message: '应用菜单入口创建失败，可以在「设置 → 外观」里重试。' }
      : { message: 'Could not create the application menu entry. Retry from Settings → Appearance.' }
    const failureOptions: Electron.MessageBoxOptions = { type: 'error', title: text.title, message: failed.message, buttons: ['OK'], noLink: true }
    await dialog.showMessageBox(failureOptions)
  }
}
