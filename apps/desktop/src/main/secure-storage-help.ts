/**
 * [INPUT]: 读取宿主提供的 Linux 发行版、密钥库线索、会话总线探测和启动路径。
 * [OUTPUT]: 按桌面语言生成安装和恢复指引。KWallet 区分首次建钱包与打开原钱包，重启步骤引用实际退出按钮。
 * [POS]: 原生安全存储对话框的纯数据层；不执行命令、不读取凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Locale } from './locale'
import { storageCopy } from './secure-storage-copy.ts'
import { keyringSwitch } from './secure-storage-backend.ts'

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
  const copy = storageCopy[locale]
  const fields = parseOsRelease(env.osRelease)
  const backend = keyringSwitch(env.requestedBackend) ?? keyringSwitch(env.backend)
  const wallet = backend ? backend.startsWith('kwallet') : env.kde || (!env.gnomeKeyring && env.kwallet)
  const command = wallet || (env.gnomeKeyring && env.seahorse) ? null : installCommand(fields, env.immutable)
  const distribution = fields.PRETTY_NAME || fields.ID || (copy.unknownDistribution)
  const environment = `${distribution}${env.wsl ? ' (WSL)' : ''}`
  const steps: string[] = [copy.environment(environment)]
  const pages: StorageHelp['pages'] = []
  const page = (title: string) => { pages.push({ title, detail: steps.splice(0).join('\n\n') }) }

  if (wallet) {
    steps.push(copy.unlockWallet)
    steps.push(copy.keepWallet)
    if (env.requestedBackend === 'basic') steps.push(copy.removeBasic('--password-store=basic'))
    page(copy.walletPage)
    if (env.wsl) steps.push(copy.walletWSL)
  } else {
    steps.push(env.gnomeKeyring
      ? copy.keyringFound
      : copy.keyringMissing)
    if (!env.gnomeKeyring || !env.seahorse) {
      steps.push(copy.components)
      steps.push(command
        ? `${copy.installCommand}\n${command}`
        : copy.packageManager)
    }
    page(copy.componentsPage)
    if (env.wsl && env.sessionBus.state === 'unknown') {
      steps.push(copy.unknownBus)
    } else {
      const commands = ['seahorse']
      if (env.wsl) {
        if (env.sessionBus.state === 'existing') {
          if (!env.sessionBus.hasSecretService) commands.unshift('gnome-keyring-daemon --start --components=secrets')
          commands.unshift(`export DBUS_SESSION_BUS_ADDRESS=${shellQuote(env.sessionBus.address)}`)
          steps.push(copy.existingBus)
        } else {
          commands.unshift('dbus-run-session -- bash', 'gnome-keyring-daemon --start --components=secrets')
          steps.push(copy.newBus)
        }
      }
      steps.push(copy.unlockSteps(commands.join('\n')))
    }
    page(copy.unlockPage)
    // 复制原 AppImage 路径，不使用运行时的临时挂载路径。所有参数按 shell 单独引用。
    const launch = [...env.launchArgs.map(shellQuote), '--password-store=gnome-libsecret'].join(' ')
    steps.push(copy.launchSteps(launch, copy.quit))
  }

  if (wallet) steps.push(copy.restartWallet(copy.quit))
  steps.push(copy.preserveData)
  page(copy.restartPage)
  return {
    title: copy.title,
    message: copy.message,
    detail: pages.map((item, index) => `${new Intl.NumberFormat(locale).format(index + 1)}. ${item.title}\n${item.detail}`).join('\n\n'),
    installCommand: command,
    pages,
  }
}
