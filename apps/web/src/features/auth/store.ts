import { create } from 'zustand'
import type { Account, AuthStatus as HostAuthStatus, ServerConfig } from '@monkeyai/host-bridge'
import { host } from '@/services/host'

// 登录态与账号列表的前端投影。权威在宿主（宿主负责 OAuth、凭证和 profile 目录），这里只缓存结果。

export type AuthStatus = 'unknown' | 'anonymous' | 'authenticated'

interface AuthState {
  status: AuthStatus
  account: Account | null
  lastServer: ServerConfig | null
  accounts: Account[]
  hydrate(): Promise<void>
  login(server: ServerConfig): Promise<void>
  cancelLogin(): Promise<void>
  logout(): Promise<void>
  switchAccount(id: string): Promise<void>
  removeAccount(id: string): Promise<void>
}

const project = (s: HostAuthStatus) => ({
  status: (s.loggedIn ? 'authenticated' : 'anonymous') as AuthStatus,
  account: s.account,
  lastServer: s.lastServer,
})

export const useAuth = create<AuthState>((set) => ({
  status: 'unknown',
  account: null,
  lastServer: null,
  accounts: [],
  hydrate: async () => {
    const [s, list] = await Promise.all([host.getAuthStatus(), host.listAccounts()])
    set({ ...project(s), accounts: list.accounts })
  },
  login: async (server) => {
    const s = await host.login(server)
    const list = await host.listAccounts()
    set({ ...project(s), accounts: list.accounts })
  },
  cancelLogin: () => host.cancelLogin(),
  logout: async () => {
    const s = await host.logout()
    set(project(s))
  },
  switchAccount: async (id) => {
    const s = await host.switchAccount(id)
    const list = await host.listAccounts()
    set({ ...project(s), accounts: list.accounts })
  },
  removeAccount: async (id) => {
    const list = await host.removeAccount(id)
    const s = await host.getAuthStatus()
    set({ ...project(s), accounts: list.accounts })
  },
}))

/** IPC 抛过来的错误带一层 Electron 前缀，取出服务端/宿主给的那句 */
export function hostErrorMessage(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err)
  return m.replace(/^Error invoking remote method '[^']+': /, '').replace(/^(?:OAuthError|Error): /, '')
}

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
