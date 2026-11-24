/**
 * [INPUT]: 依赖宿主账号接口和 Zustand。
 * [OUTPUT]: 提供账号状态投影与工作台交接代次；临时授权链接直接交给本次调用方。
 * [POS]: 账号实体的界面状态，凭据权威保留在宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import type { Account, AccountSummary, AuthStatus as HostAuthStatus, LoginRequest, RemoveAccountOptions, ServerConfig } from '@monkeyai/host-bridge'
import { host } from '@/services/host'

// 登录态与账号列表的前端投影：账号是所有 feature 共用的实体，放在 entities 层。
// 权威在宿主（宿主负责 OAuth、凭证和 profile 目录），这里只缓存结果。

export type AuthStatus = 'unknown' | 'anonymous' | 'authenticated'

interface AuthState {
  status: AuthStatus
  account: Account | null
  lastServer: ServerConfig | null
  accounts: AccountSummary[]
  handoff: number
  hydrate(): Promise<void>
  login(server: ServerConfig, request?: LoginRequest): Promise<void>
  cancelLogin(requestId?: string): Promise<void>
  logout(): Promise<void>
  switchAccount(id: string, request?: LoginRequest): Promise<void>
  /** 移除账号；本机数据默认保留，`deleteData` 为真时一起删 */
  removeAccount(id: string, options?: RemoveAccountOptions): Promise<void>
}

const project = (s: HostAuthStatus) => ({
  status: (s.loggedIn ? 'authenticated' : 'anonymous') as AuthStatus,
  account: s.account,
  lastServer: s.lastServer,
})

export const useAuth = create<AuthState>((set) => {
  const select = async (s: HostAuthStatus, explicitSwitch: boolean) => {
    // 先换账号并遮住旧工作台。列表刷新不是撤权证明，也不应延迟交接提示。
    set(prev => {
      const changed = s.account && (prev.account || explicitSwitch)
        && (prev.account?.id !== s.account.id || prev.account?.server.url !== s.account.server.url)
      return { ...project(s), handoff: changed ? prev.handoff + 1 : prev.handoff }
    })
    // 切换已经生效，辅助列表读取失败不能让登录页把交接当作失败。
    const list = await host.listAccounts().catch(() => null)
    if (list) set(prev => prev.account === s.account ? { accounts: list.accounts } : prev)
  }
  return {
    status: 'unknown',
    account: null,
    lastServer: null,
    accounts: [],
    handoff: 0,
    hydrate: async () => {
      const [s, list] = await Promise.all([host.getAuthStatus(), host.listAccounts()])
      set({ ...project(s), accounts: list.accounts })
    },
    login: async (server, request) => select(await host.login(server, request), false),
    cancelLogin: requestId => host.cancelLogin(requestId),
    logout: async () => { set(project(await host.logout())) },
    switchAccount: async (id, request) => select(await host.switchAccount(id, request), true),
    removeAccount: async (id, options) => {
      const list = await host.removeAccount(id, options)
      const s = await host.getAuthStatus()
      set({ ...project(s), accounts: list.accounts })
    },
  }
})

/** 账号在列表里的显示：用户名 + 服务器主机名 */
export function accountLabel(a: Account): { name: string; host: string } {
  let hostName = a.server.url
  try {
    hostName = new URL(a.server.url).host
  } catch {
    /* 保留原样 */
  }
  return { name: a.user.name, host: hostName }
}
