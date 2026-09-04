// 宿主能力接口。前端只依赖这个接口；Electron 的 preload 实现它并挂到 window.monkeyai，
// 浏览器版没有宿主，用 createBrowserHost() 的降级实现。
// 这里只放"宿主的事"：应用信息、偏好、服务器配置与登录态、外链、窗口、内嵌浏览器矩形、更新。
// 会话相关一律走 ACP，不在这里。

export type HostKind = 'electron' | 'browser'
export type HostPlatform = 'darwin' | 'win32' | 'linux' | 'web'

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  runtime: 'starting' | 'ready' | 'exited'
}

/** 偏好是一个 JSON 对象，结构由前端定义；宿主只负责存取，不解释内容 */
export type Prefs = Record<string, unknown>

/** 连接的团队服务器：官方云或私有化部署 */
export type ServerKind = 'official' | 'private'
export interface ServerConfig {
  kind: ServerKind
  /** 服务根地址，不带尾部斜杠 */
  url: string
}

export interface AuthUser {
  /** 服务器侧的用户 id；profile 隔离的键之一 */
  id: string
  name: string
  email?: string
  avatarUrl?: string
}

/**
 * 账号 = 服务器 + 用户。登录过的账号都保留在本机，每个账号一个独立的数据目录（profile）：
 * 登录凭证、团队配置缓存、会话、技能包、内嵌浏览器 cookie 全部按账号隔离。
 * 设备级的东西（界面偏好、device_id）不隔离。
 */
export interface Account {
  id: string
  server: ServerConfig
  user: AuthUser
  lastUsedAt: string
}

export interface AuthStatus {
  loggedIn: boolean
  /** 当前账号；未登录时为 null */
  account: Account | null
  /** 未登录时用于登录页回填的上一次服务器 */
  lastServer: ServerConfig | null
}

export interface AccountList {
  accounts: Account[]
  currentId: string | null
}

export interface HostApi {
  readonly kind: HostKind
  readonly platform: HostPlatform
  getAppInfo(): Promise<AppInfo>
  getPrefs(): Promise<Prefs>
  /** 浅合并写入，返回合并后的全量 */
  setPrefs(patch: Prefs): Promise<Prefs>
  getAuthStatus(): Promise<AuthStatus>
  /**
   * 登录到指定服务器。宿主负责整个流程：在 127.0.0.1 上临时监听回调、用系统浏览器打开授权页、
   * PKCE 换 token、拉用户信息、凭证加密落盘。前端只拿到结果；登录成功即创建或激活对应账号的 profile。
   * 用户在浏览器里没完成时会一直等，直到 cancelLogin 或超时（5 分钟）。
   */
  login(server: ServerConfig): Promise<AuthStatus>
  /** 取消正在等待浏览器回调的登录；没有进行中的登录时无事发生 */
  cancelLogin(): Promise<void>
  /** 退出当前账号：解绑当前指针，凭证作废，本地数据保留 */
  logout(): Promise<AuthStatus>
  listAccounts(): Promise<AccountList>
  /** 切换到本机已登录过的账号，不需要重新走登录 */
  switchAccount(id: string): Promise<AuthStatus>
  /** 删除账号及其全部本地数据 */
  removeAccount(id: string): Promise<AccountList>
  /** 用系统浏览器打开外部链接 */
  openExternal(url: string): Promise<void>
  /** 系统文件夹选择框；取消返回 null */
  pickFolder(): Promise<string | null>
  /**
   * 请求一条到运行时的 ACP 通道。Electron 下宿主建一对 MessagePort，一头给运行时、一头经
   * window.postMessage({ type: ACP_PORT_MESSAGE }, '*', [port]) 交给页面；浏览器版没有本地运行时，reject。
   */
  connectAcp(): Promise<void>
}

/** 页面收到 ACP 端口时的 window message 类型 */
export const ACP_PORT_MESSAGE = 'monkeyai:acp-port'

declare global {
  interface Window {
    monkeyai?: HostApi
  }
}

const PREFS_KEY = 'monkeyai.prefs'
const ACCOUNTS_KEY = 'monkeyai.accounts'

const readJson = <T>(key: string, fallback: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? fallback
  } catch {
    return fallback
  }
}

interface AccountsFile extends AccountList {
  lastServer: ServerConfig | null
}

/** 账号 id：服务器 + 用户 id 的稳定摘要，浏览器里用简单哈希，Electron 里用 sha256 */
export function accountIdFor(server: ServerConfig, userId: string): string {
  const input = `${server.url}\n${userId}`
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `acct-${h.toString(16).padStart(8, '0')}`
}

/** 浏览器里没有宿主时的降级实现：偏好与账号存 localStorage */
export function createBrowserHost(): HostApi {
  const readAccounts = (): AccountsFile => readJson<AccountsFile>(ACCOUNTS_KEY, { accounts: [], currentId: null, lastServer: null })
  const writeAccounts = (f: AccountsFile) => localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(f))
  const statusOf = (f: AccountsFile): AuthStatus => {
    const account = f.accounts.find((a) => a.id === f.currentId) ?? null
    return { loggedIn: account !== null, account, lastServer: account?.server ?? f.lastServer }
  }
  return {
    kind: 'browser',
    platform: 'web',
    getAppInfo: async () => ({
      name: 'MonkeyAI',
      version: 'web',
      electron: '-',
      chrome: navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? '-',
      node: '-',
      runtime: 'exited',
    }),
    getPrefs: async () => readJson<Prefs>(PREFS_KEY, {}),
    setPrefs: async (patch) => {
      const next = { ...readJson<Prefs>(PREFS_KEY, {}), ...patch }
      localStorage.setItem(PREFS_KEY, JSON.stringify(next))
      return next
    },
    getAuthStatus: async () => statusOf(readAccounts()),
    login: async (server) => {
      const user: AuthUser = { id: 'demo', name: 'Demo User' }
      const f = readAccounts()
      const id = accountIdFor(server, user.id)
      const account: Account = { id, server, user, lastUsedAt: new Date().toISOString() }
      f.accounts = [account, ...f.accounts.filter((a) => a.id !== id)]
      f.currentId = id
      f.lastServer = server
      writeAccounts(f)
      return statusOf(f)
    },
    cancelLogin: async () => {},
    logout: async () => {
      const f = readAccounts()
      f.currentId = null
      writeAccounts(f)
      return statusOf(f)
    },
    listAccounts: async () => {
      const f = readAccounts()
      return { accounts: f.accounts, currentId: f.currentId }
    },
    switchAccount: async (id) => {
      const f = readAccounts()
      const account = f.accounts.find((a) => a.id === id)
      if (!account) throw new Error('unknown account')
      account.lastUsedAt = new Date().toISOString()
      f.currentId = id
      f.lastServer = account.server
      writeAccounts(f)
      return statusOf(f)
    },
    removeAccount: async (id) => {
      const f = readAccounts()
      f.accounts = f.accounts.filter((a) => a.id !== id)
      if (f.currentId === id) f.currentId = null
      writeAccounts(f)
      return { accounts: f.accounts, currentId: f.currentId }
    },
    openExternal: async (url) => {
      window.open(url, '_blank', 'noopener,noreferrer')
    },
    pickFolder: async () => null,
    connectAcp: async () => {
      throw new Error('no local runtime in the browser host')
    },
  }
}

/** 取当前宿主：有 preload 注入就用它，否则降级 */
export function getHost(): HostApi {
  return window.monkeyai ?? createBrowserHost()
}
