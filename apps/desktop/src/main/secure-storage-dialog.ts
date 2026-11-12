/**
 * [INPUT]: 依赖 credentials 检测、Linux 系统文件、只读 D-Bus 查询和原生对话框。
 * [OUTPUT]: 提供启动检查与托盘共用的安全存储指引入口。
 * [POS]: 主进程的恢复界面；跨 Electron 版本等待安装步骤复制完成，用户自行执行，密钥不进入对话框。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { app, clipboard, dialog, safeStorage } from 'electron'
import { isSecureStorageAvailable, isWsl } from './credentials'
import { desktopEntryPasswordStore } from './secure-storage-backend'
import { resolveLocale } from './locale'
import { writeLog } from './logging'
import { readPrefs } from './prefs'
import { secureStorageHelp, type StorageHelpEnvironment, type StorageSessionBus } from './secure-storage-help'

// ---------- 只读环境探测 ----------

function readOsRelease(): string {
  for (const file of ['/etc/os-release', '/usr/lib/os-release']) {
    try { return readFileSync(file, 'utf8') } catch { /* 发行版文件缺失时显示通用指引 */ }
  }
  return ''
}

function hasCommand(name: string): boolean {
  const directories = [...(process.env.PATH ?? '').split(delimiter), '/usr/bin', '/bin', '/usr/libexec']
  return directories.some(directory => isAbsolute(directory) && existsSync(join(directory, name)))
}

const BUS_PROBE_TIMEOUT_MS = 1_500

// 只有装了的 KWallet 版本才给出对应的 --password-store；新的优先
const KWALLET_COMMANDS = [['kwalletd6', 'kwallet6'], ['kwalletd5', 'kwallet5'], ['kwalletd', 'kwallet']] as const

/** 指定已有总线地址，查询服务名是否存在；不使用 --session，避免自动启动新总线。 */
function probeSessionBus(address: string): Promise<boolean | null> {
  // autolaunch 等地址可能创建会话；只检查本机已有的 Unix 总线。
  if (!address.split(';').every(part => part.startsWith('unix:'))) return Promise.resolve(null)
  return new Promise(resolve => {
    execFile('dbus-send', [
      `--bus=${address}`, '--dest=org.freedesktop.DBus', '--print-reply', `--reply-timeout=${BUS_PROBE_TIMEOUT_MS}`,
      '/org/freedesktop/DBus', 'org.freedesktop.DBus.NameHasOwner', 'string:org.freedesktop.secrets',
    ], { timeout: BUS_PROBE_TIMEOUT_MS, maxBuffer: 4096 }, (error, stdout) => {
      if (error) { resolve(null); return }
      const match = /\bboolean\s+(true|false)\b/.exec(stdout)
      resolve(match ? match[1] === 'true' : null)
    })
  })
}

async function wslSessionBus(): Promise<StorageSessionBus> {
  const configured = process.env.DBUS_SESSION_BUS_ADDRESS
  const uid = process.getuid?.()
  const directories = [...new Set([process.env.XDG_RUNTIME_DIR, ...(uid === undefined ? [] : [`/run/user/${uid}`])]
    .filter((directory): directory is string => typeof directory === 'string' && isAbsolute(directory)))]
  const sockets = directories.map(directory => join(directory, 'bus')).filter(existsSync)
  const candidates = [...new Set([
    ...(configured ? [configured] : []),
    ...sockets.map(socket => `unix:path=${encodeURIComponent(socket).replaceAll('%2F', '/')}`),
  ])]
  const control = process.env.GNOME_KEYRING_CONTROL
  const hasControl = Boolean(control) || directories.some(directory => existsSync(join(directory, 'keyring', 'control')))
  const results = await Promise.all(candidates.map(async address => ({ address, ownsSecrets: await probeSessionBus(address) })))
  // 优先复用真正承载密钥库的总线，而不只选第一条能连接的总线。
  const owner = results.find(result => result.ownsSecrets === true)
  if (owner) return { state: 'existing', address: owner.address, hasSecretService: true }
  // 已有控制 socket 的 daemon 可能属于另一会话；不能让 --start 误复用它。
  if (hasControl) return { state: 'unknown' }
  const reachable = results.find(result => result.ownsSecrets === false)
  if (reachable) return { state: 'existing', address: reachable.address, hasSecretService: false }
  // 已有地址但不可达（或没有探测工具）不代表没有总线，保留原配置供用户排查。
  return { state: candidates.length ? 'unknown' : 'missing' }
}

/**
 * 从应用菜单启动是否必须显式指定密钥库后端；与应用内指引共用同一套组件探测。
 * 只读判断，不改当前进程的后端选择。
 */
export function launchPasswordStore(): string | null {
  let backend = ''
  try { backend = safeStorage.getSelectedStorageBackend() } catch { /* 取不到后端时按未知处理 */ }
  return desktopEntryPasswordStore(backend, app.commandLine.getSwitchValue('password-store'), {
    gnomeKeyring: hasCommand('gnome-keyring-daemon'),
    kwallet: KWALLET_COMMANDS.find(([command]) => hasCommand(command))?.[1] ?? null,
  })
}

async function environment(): Promise<StorageHelpEnvironment> {
  let backend = 'unknown'
  try { backend = safeStorage.getSelectedStorageBackend() } catch { /* 未取得后端仍可展示配置指引 */ }
  const appImage = process.env.APPIMAGE
  const executable = app.isPackaged && appImage && isAbsolute(appImage) ? appImage : process.execPath
  const wsl = isWsl()
  return {
    osRelease: readOsRelease(),
    wsl,
    backend,
    requestedBackend: app.commandLine.getSwitchValue('password-store'),
    kde: /kde|plasma/i.test(`${process.env.XDG_CURRENT_DESKTOP ?? ''} ${process.env.DESKTOP_SESSION ?? ''}`) || process.env.KDE_FULL_SESSION === 'true',
    gnomeKeyring: hasCommand('gnome-keyring-daemon'),
    kwallet: ['kwalletd', 'kwalletd5', 'kwalletd6'].some(hasCommand),
    seahorse: hasCommand('seahorse'),
    immutable: existsSync('/run/ostree-booted'),
    launchArgs: app.isPackaged ? [executable] : [executable, app.getAppPath()],
    sessionBus: wsl ? await wslSessionBus() : { state: 'unknown' },
  }
}

// ---------- 原生指引与复制动作 ----------

let pending: Promise<void> | null = null

/** 启动时只在 Linux 安全存储不可用时弹出；托盘可重开，重复点击共用同一个窗口。 */
export function showSecureStorageHelp(automatic = false): Promise<void> {
  if (process.platform !== 'linux') return Promise.resolve()
  if (pending) return pending
  pending = show(automatic).catch(error => {
    writeLog('error', 'main', `secure storage guide failed: ${String(error)}`)
  }).finally(() => { pending = null })
  return pending
}

async function show(automatic: boolean): Promise<void> {
  const locale = resolveLocale(readPrefs().locale, app.getLocale())
  const zh = locale === 'zh-CN'
  if (isSecureStorageAvailable()) {
    if (!automatic) await dialog.showMessageBox({
      type: 'info',
      title: zh ? '百智办公安全存储设置' : 'MonkeyAI Secure Storage Settings',
      message: zh ? '系统安全存储已就绪，无需安装或配置。' : 'Secure storage is ready. No installation or configuration is needed.',
      buttons: [zh ? '关闭' : 'Close'],
      noLink: true,
    })
    return
  }
  let guide = secureStorageHelp(locale, await environment())
  const labels = zh ? {
    copyInstall: '复制安装命令', copySteps: '复制完整步骤', next: '下一步', first: '回到第一步',
    quit: '退出百智办公', later: '稍后', copied: '已复制到剪贴板。请按指引完成配置。',
    copyFailed: '无法复制到剪贴板，请按窗口中的步骤手动操作。',
  } : {
    copyInstall: 'Copy Install Command', copySteps: 'Copy All Steps', next: 'Next', first: 'Back to Start',
    quit: 'Quit MonkeyAI', later: 'Later', copied: 'Copied to clipboard. Follow the steps to finish setup.',
    copyFailed: 'Could not copy to clipboard. Follow the steps shown in this dialog manually.',
  }
  let page = 0
  let notice: string | null = null
  while (true) {
    const install = page === 0 && guide.installCommand
    const copyText = install || `${guide.title}\n\n${guide.detail}`
    const copyLabel = install ? labels.copyInstall : labels.copySteps
    const nextLabel = page < guide.pages.length - 1 ? labels.next : labels.first
    const buttons = [copyLabel, nextLabel, labels.quit, labels.later]
    const current = guide.pages[page]
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: `${guide.title} (${page + 1}/${guide.pages.length})`,
      message: notice ?? current.title,
      detail: `${page === 0 ? `${guide.message}\n\n` : ''}${current.detail}`,
      buttons,
      defaultId: buttons.length - 1,
      cancelId: buttons.length - 1,
      noLink: true,
    })
    if (response === 0) {
      try {
        // Electron 44 返回 Promise，Win7 的 Electron 22 则同步写入。
        await Promise.resolve(clipboard.writeText(copyText))
        notice = labels.copied
      } catch (error) {
        writeLog('warn', 'main', `secure storage guide clipboard failed: ${String(error)}`)
        notice = labels.copyFailed
      }
      continue
    }
    if (response === 1) {
      // 用户可能刚在终端安装了组件；离开第一步时重新读取总线和控制 socket。
      if (page === 0) guide = secureStorageHelp(locale, await environment())
      page = (page + 1) % guide.pages.length
      notice = null
      continue
    }
    if (response === 2) app.quit()
    return
  }
}
