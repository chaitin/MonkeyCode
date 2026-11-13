/**
 * [INPUT]: 只接收已探测到的后端名、启动参数、桌面标识和正在运行的密钥库。
 * [OUTPUT]: Linux 密钥库后端的统一白名单，启动时是否替 Chromium 指定后端，以及菜单入口是否需要同样的参数。
 * [POS]: credentials 与安全存储指引共用的纯数据层；不读文件、不碰 Electron。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/** Electron 在 Linux 上唯一接受的密钥库后端；--password-store 用连字符拼写，比较时统一成这个形状 */
export const KEYRING_BACKENDS = ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']

/** --password-store 的可用取值；basic / basic_text 和未知值都不是密钥库后端 */
export function keyringSwitch(value: string): string | null {
  const normalized = value.trim().toLowerCase().replaceAll('_', '-')
  return ['gnome-libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(normalized) ? normalized : null
}

export interface KeyringComponents {
  gnomeKeyring: boolean
  /** 已安装版本对应的 --password-store 取值（kwallet / kwallet5 / kwallet6），没有则为 null */
  kwallet: string | null
}

// ---------- 启动时的后端选择 ----------

/**
 * Chromium 自己能认出的桌面环境。它只按 XDG_CURRENT_DESKTOP 一类环境变量判断，
 * 认不出时（Hyprland、sway、i3 等）退回用固定口令的 basic_text，而 MonkeyAI 拒绝这种后端。
 * 这些环境不需要我们插手：Chromium 会自己选对，用户已有密钥库的选择也不会被改掉。
 */
const RECOGNIZED_DESKTOPS = ['kde', 'plasma', 'gnome', 'unity', 'lxde', 'x-cinnamon', 'cinnamon', 'pantheon', 'deepin', 'mate', 'budgie', 'elementary', 'pop']

/** 桌面标识可能写成 “ubuntu:GNOME”“pop:GNOME”：按片段认，任一片段认得就交给 Chromium */
export function recognizedDesktop(markers: readonly string[]): boolean {
  return markers.some(marker => marker.toLowerCase().split(':').some(token => RECOGNIZED_DESKTOPS.includes(token.trim())))
}

export interface KeyringStartup {
  /** WSL：没有完整的桌面会话，Chromium 历来可能落到 basic_text */
  wsl: boolean
  /** XDG_CURRENT_DESKTOP 等桌面标识 */
  desktops: readonly string[]
  /** 有运行证据的密钥库：正在跑的 KWallet 版本或 gnome-libsecret；没有则为 null */
  running: string | null
}

/**
 * 启动时要显式指定的 --password-store；null 表示交给 Chromium 自己选。
 * 只在 Chromium 认不出桌面、并且确实看到有密钥库在运行时才注入：选错后端会让已有数据密钥解不开，
 * 所以没有运行证据时宁可让应用提示用户解锁，也不改别人原来用的密钥库。
 */
export function startupPasswordStore(env: KeyringStartup): string | null {
  if (recognizedDesktop(env.desktops)) return null
  if (env.wsl) return 'gnome-libsecret'
  return keyringSwitch(env.running ?? '')
}

/**
 * 从应用菜单启动时要显式带上的 --password-store；确认不需要就返回 null。
 * 1. 本次启动已经带上了可用后端：应用正靠它工作，照抄进入口。
 * 2. Chromium 自己选到了密钥库后端：不加，避免把菜单启动固定在这次的会话选择上。
 * 3. 落到 basic_text 或未知，且机器上确实装着密钥库：自动选择已证明拿不到它，只有显式指定才能用。
 * 组件都没装时不加：指引会先让用户安装，装好再创建入口即可。
 */
export function desktopEntryPasswordStore(backend: string, requested: string, components: KeyringComponents): string | null {
  const explicit = keyringSwitch(requested)
  if (explicit) return explicit
  if (keyringSwitch(backend)) return null
  if (components.gnomeKeyring) return 'gnome-libsecret'
  return keyringSwitch(components.kwallet ?? '')
}
