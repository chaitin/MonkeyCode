/**
 * [INPUT]: 读取宿主提供的 Linux 发行版、密钥库线索、会话总线探测和启动路径。
 * [OUTPUT]: 生成中英文安装指引、排查步骤和可复制命令。
 * [POS]: 原生安全存储对话框的纯数据层；不执行命令、不读取凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Locale } from './locale'

export type StorageSessionBus =
  | { state: 'existing'; address: string; hasSecretService: boolean }
  | { state: 'missing' }
  | { state: 'unknown' }

export interface StorageHelpEnvironment {
  osRelease: string
  wsl: boolean
  backend: string
  requestedBackend: string
  kde: boolean
  gnomeKeyring: boolean
  kwallet: boolean
  seahorse: boolean
  immutable: boolean
  launchArgs: string[]
  sessionBus: StorageSessionBus
}

export interface StorageHelp {
  title: string
  message: string
  detail: string
  installCommand: string | null
  pages: Array<{ title: string; detail: string }>
}

// ---------- 发行版与命令 ----------

/** os-release 只按数据读取；不执行 shell 展开，也不把字段拼进安装命令。 */
export function parseOsRelease(source: string): Record<string, string> {
  const fields: Record<string, string> = {}
  for (const line of source.split('\n')) {
    const match = /^(ID|ID_LIKE|PRETTY_NAME)=(.*)$/.exec(line.trim())
    if (!match) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    fields[match[1]] = value.replace(/\\(["\\$`])/g, '$1')
  }
  return fields
}

function installCommand(fields: Record<string, string>, immutable: boolean): string | null {
  if (immutable) return null
  const families = [fields.ID ?? '', ...(fields.ID_LIKE ?? '').split(/\s+/)]
  for (const family of families) {
    if (['debian', 'ubuntu'].includes(family)) return 'sudo apt update && sudo apt install gnome-keyring libsecret-1-0 seahorse dbus-x11'
    if (family === 'fedora') return 'sudo dnf install gnome-keyring libsecret seahorse dbus-daemon'
    if (family === 'arch') return 'sudo pacman -S --needed gnome-keyring libsecret seahorse dbus'
  }
  return null
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** 缺失组件与已安装但不可用分开说明；已有 KWallet 时不引导切换到另一套密钥库。 */
export function secureStorageHelp(locale: Locale, env: StorageHelpEnvironment): StorageHelp {
  const zh = locale === 'zh-CN'
  const fields = parseOsRelease(env.osRelease)
  const wallet = env.requestedBackend.startsWith('kwallet') || env.backend.startsWith('kwallet') ||
    (env.requestedBackend !== 'gnome-libsecret' && env.backend !== 'gnome_libsecret' && (env.kde || (!env.gnomeKeyring && env.kwallet)))
  const command = wallet || (env.gnomeKeyring && env.seahorse) ? null : installCommand(fields, env.immutable)
  const distribution = fields.PRETTY_NAME || fields.ID || (zh ? '未识别的 Linux 发行版' : 'Unrecognized Linux distribution')
  const environment = `${distribution}${env.wsl ? ' (WSL)' : ''}`
  const steps: string[] = [zh ? `当前环境：${environment}` : `Environment: ${environment}`]
  const pages: StorageHelp['pages'] = []
  const page = (title: string) => { pages.push({ title, detail: steps.splice(0).join('\n\n') }) }

  if (wallet) {
    steps.push(zh
      ? '当前使用 KWallet。打开 KDE「系统设置 → KDE 钱包」，启用钱包并解锁原来的钱包。若组件缺失，请通过发行版的软件管理器安装与当前 KDE 版本匹配的 KWallet 和 KWallet Manager。'
      : 'This environment uses KWallet. Open KDE System Settings → KDE Wallet, enable it and unlock the original wallet. If components are missing, use your distribution’s package manager to install KWallet and KWallet Manager matching your KDE version.')
    steps.push(zh
      ? '确认 MonkeyAI 与钱包使用同一个 Linux 用户和桌面会话。保留原来的 --password-store=kwallet、kwallet5 或 kwallet6 启动参数；不要切换到 GNOME Keyring。'
      : 'Run MonkeyAI and the wallet as the same Linux user in the same desktop session. Keep the original --password-store=kwallet, kwallet5 or kwallet6 option; do not switch to GNOME Keyring.')
    page(zh ? '启用并解锁 KWallet' : 'Enable and unlock KWallet')
    if (env.wsl) steps.push(zh
      ? 'WSL 中需先在同一个 D-Bus 会话内启动并解锁 KWallet，再从该会话启动 MonkeyAI。Windows 的凭据存储不会供 AppImage 使用。'
      : 'In WSL, start and unlock KWallet in the same D-Bus session before launching MonkeyAI from that session. AppImage does not use Windows credential storage.')
  } else {
    steps.push(env.gnomeKeyring
      ? zh ? '已找到 GNOME Keyring 的启动程序，但应用仍无法使用。先检查原密钥库是否已解锁、服务是否运行，无需重新安装密钥库。' : 'The GNOME Keyring executable was found, but the app cannot use it. First unlock the original keyring and check that its service is running; reinstalling the keyring is not required.'
      : zh ? '未找到 GNOME Keyring 的启动程序。若已使用其他密码库，请先启用其 Secret Service 支持并解锁；否则可安装 GNOME Keyring。' : 'The GNOME Keyring executable was not found. If you already use another password manager, enable its Secret Service support and unlock it; otherwise, you can install GNOME Keyring.')
    if (!env.gnomeKeyring || !env.seahorse) {
      steps.push(zh
        ? '安装组件：GNOME Keyring 保存密码；libsecret 供应用连接；Seahorse（密码和密钥）用于创建和解锁密钥库；D-Bus 提供会话连接。已有密钥库时，只需补齐缺少的组件。'
        : 'Components: GNOME Keyring stores passwords, libsecret connects apps, Seahorse (Passwords and Keys) creates and unlocks keyrings, and D-Bus provides the session connection. Keep an existing keyring and add only missing components.')
      steps.push(command
        ? `${zh ? '在系统终端执行安装命令：' : 'Run this installation command in a system terminal:'}\n${command}`
        : zh ? '此发行版或系统安装方式没有预设安装命令。请使用系统的软件管理器查找上述组件；包名可能不同。' : 'No installation command is preset for this distribution or installation type. Find these components in your system’s package manager; package names may differ.')
    }
    page(zh ? '检查所需组件' : 'Check required components')
    if (env.wsl && env.sessionBus.state === 'unknown') {
      steps.push(zh
        ? '无法确认已有密钥库所属的 D-Bus 会话。请回到启动原密钥库的桌面或终端，解锁原密钥库，再从该会话启动 MonkeyAI。不要额外创建 D-Bus 会话；gnome-keyring-daemon --start 不会把已运行的密钥库搬到新会话。若刚补齐 D-Bus 工具，可重新打开本指引检测。'
        : 'The D-Bus session of the existing keyring could not be confirmed. Return to the desktop or terminal that started it, unlock it, and launch MonkeyAI from that session. Do not create an extra D-Bus session: gnome-keyring-daemon --start does not move a running keyring to a new session. If you just installed the D-Bus tools, reopen this guide to check again.')
    } else {
      const commands = ['seahorse']
      if (env.wsl) {
        if (env.sessionBus.state === 'existing') {
          if (!env.sessionBus.hasSecretService) commands.unshift('gnome-keyring-daemon --start --components=secrets')
          commands.unshift(`export DBUS_SESSION_BUS_ADDRESS=${shellQuote(env.sessionBus.address)}`)
          steps.push(zh ? '已找到可用的用户 D-Bus 会话，下面的命令会复用它。' : 'An existing user D-Bus session was found. The commands below reuse it.')
        } else {
          commands.unshift('dbus-run-session -- bash', 'gnome-keyring-daemon --start --components=secrets')
          steps.push(zh ? '未发现会话总线地址、用户总线 socket 或密钥库控制 socket。下面为这个新环境创建会话。' : 'No session bus address, user bus socket or keyring control socket was found. The commands below create a session for this new environment.')
        }
      }
      steps.push(zh
        ? `组件齐全后，在系统终端逐条执行：\n${commands.join('\n')}\n在「密码和密钥」中解锁原来的登录密钥库。首次使用时创建密码密钥库、设置非空密码并设为默认。完成后关闭「密码和密钥」窗口，回到同一终端。`
        : `After installation, run each line separately in a system terminal:\n${commands.join('\n')}\nIn Passwords and Keys, unlock the original login keyring. On first use, create a password keyring with a non-empty password and set it as default. Then close Passwords and Keys and return to the same terminal.`)
    }
    page(zh ? '启动并解锁密钥库' : 'Start and unlock the keyring')
    // 复制原 AppImage 路径，不使用运行时的临时挂载路径。所有参数按 shell 单独引用。
    const launch = [...env.launchArgs.map(shellQuote), '--password-store=gnome-libsecret'].join(' ')
    steps.push(zh
      ? `完成后先点击本窗口的「退出 MonkeyAI」，再在同一个终端执行：\n${launch}\n这会明确选择 GNOME Keyring。若原来使用其他密钥库，应继续使用原来的后端。`
      : `Then click Quit MonkeyAI in this dialog and run this in the same terminal:\n${launch}\nThis explicitly selects GNOME Keyring. If you previously used another keyring, keep that backend.`)
  }

  if (wallet) steps.push(zh
    ? '解锁后点击「退出 MonkeyAI」，再从原来的桌面或终端会话重新启动。仅关闭主窗口不会退出应用。'
    : 'After unlocking, click Quit MonkeyAI and launch it again from the original desktop or terminal session. Closing the main window alone does not quit the app.')
  steps.push(zh
    ? '请保留原密钥库及本机账号数据，不要删除它们来重试。可以从托盘「安全存储设置」再次打开本指引。'
    : 'Keep the original keyring and local account data; do not delete them to retry. Reopen this guide from Secure Storage Settings in the tray menu.')
  page(zh ? '完全退出并重新启动' : 'Quit and launch again')
  return {
    title: zh ? 'MonkeyAI 安全存储设置' : 'MonkeyAI Secure Storage Settings',
    message: zh ? '系统安全存储暂不可用，无法保存或解锁登录凭据。' : 'Secure storage is unavailable. Sign-in credentials cannot be saved or unlocked.',
    detail: pages.map((item, index) => `${index + 1}. ${item.title}\n${item.detail}`).join('\n\n'),
    installCommand: command,
    pages,
  }
}
