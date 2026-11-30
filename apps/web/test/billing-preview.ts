/**
 * [INPUT]: 依赖真实设置组件、预览宿主及 scenario、balance、locale、dark 查询参数。
 * [OUTPUT]: 提供积分页面交互夹具，可指定余额、错误状态、十语和主题；上一周期的混排项目保留原名及交易后余额。
 * [POS]: 本地浏览器验收入口；ACP 与桌面账号代理共享合成应答，不连接真实计费服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { createBrowserHost, type AccountRequestMethod, type AccountResponse } from '@monkeyai/host-bridge'
import { isCreditAmount, type BillingOverview, type CreditEntry, type CreditEntriesQuery } from '@monkeyai/protocol'
import { isDesktopLocale } from '@monkeyai/protocol/desktop-locale'
import '../src/app/styles.css'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'

const params = new URLSearchParams(location.search)
const scenario = params.get('scenario') ?? 'normal'
const now = new Date()
const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
const end = new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString()
const requestedBalance = params.get('balance')
const balance = isCreditAmount(requestedBalance) ? requestedBalance : scenario === 'negative' ? '-8.4' : '12480.52'
const data: BillingOverview = { account: { id: 'preview-account', user_id: 'preview-user', version: '1', balance, quota: '15000', period_start_at: start, period_end_at: end }, policy: { enabled: scenario !== 'disabled', charging_mode: 'local' }, fetchedAt: now.toISOString() }
const entries: CreditEntry[] = Array.from({ length: 23 }, (_, index) => ({ id: `entry-${index}`, transaction_id: index % 4 === 0 ? null : `2fd032bc-910b-45ae-8106-${String(index).padStart(12, '0')}`,
  item_name: index === 22 ? 'Atlas — أرشيف 2025' : index === 0 ? '团队通用模型' : index % 2 ? '文档检索' : '团队推理模型', category: index % 2 ? 'tool' : 'model', entry_type: index === 2 ? 'refund' : 'charge',
  credit_delta: index === 2 ? '0.48' : index === 1 ? '-0.000125' : '-1.48', balance_after: index === 22 ? '98.000125' : '12480.52', mode: index === 22 ? 'remote' : 'local',
  occurred_at: index === 22 ? new Date(Date.parse(start) - 1).toISOString() : new Date(now.getTime() - index * 3600000).toISOString(),
}))
const previewRequest = (request: { method: string; params: unknown }) => {
  if (request.method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  if (request.method === '_monkeyai/projects/list') return []
  if (request.method === '_monkeyai/billing/account') return ['unauthorized', 'unsupported', 'unavailable'].includes(scenario) ? { data: null, error: scenario } : { data: { ...data, fetchedAt: new Date().toISOString() }, error: null }
  if (request.method === '_monkeyai/billing/entries') {
    const query = request.params as CreditEntriesQuery
    const rows = entries.filter(entry => (!query.from || Date.parse(entry.occurred_at) >= Date.parse(query.from)) && (!query.until || Date.parse(entry.occurred_at) < Date.parse(query.until)) && (!query.content || entry.item_name.toLowerCase().includes(query.content.toLowerCase())) && (!query.category || query.category === entry.category) && (!query.entry_type || query.entry_type === entry.entry_type) && (!query.from || entry.occurred_at >= query.from) && (!query.until || entry.occurred_at < query.until))
    return { data: { items: rows.slice(((query.page ?? 1) - 1) * 20, (query.page ?? 1) * 20), total: rows.length, page: query.page ?? 1, page_size: 20 }, error: null }
  }
  return {}
}
installPreviewRuntime(previewRequest)
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT,
  accountRequest: async <T>(method: AccountRequestMethod, params: unknown): Promise<AccountResponse<T>> => ({ result: previewRequest({ method, params }) as T }),
}
const { initI18n } = await import('../src/shared/i18n')
const locale = params.get('locale')
await initI18n(isDesktopLocale(locale) ? locale : 'zh-CN')
if (params.has('dark')) document.documentElement.classList.add('dark')
const { useAuth } = await import('../src/entities/account/store')
useAuth.setState({ status: 'authenticated', account: { id: 'preview-account', server: { kind: 'official', url: 'https://preview.invalid' }, user: { id: 'preview-user', name: '示例账号', email: 'preview@example.invalid' }, lastUsedAt: now.toISOString() } })
const { useSessions } = await import('../src/features/sessions/store')
useSessions.setState({ ready: true })
const { useProjects } = await import('../src/features/projects/store')
useProjects.setState({ loaded: true, projects: [] })
const { AppShell } = await import('../src/app/shell/AppShell')
const { TooltipProvider } = await import('@monkeyai/ui/components/tooltip')
const routes = createMemoryRouter([{ path: '/', element: createElement(AppShell), children: [{ index: true, element: createElement('div', { style: { padding: '10vh 8vw', textAlign: 'center' } }, createElement('h1', { style: { fontSize: '24px' } }, '今天要做什么？'), createElement('p', { style: { marginTop: '12px', color: 'var(--muted-foreground)' } }, '说说你想做什么，也可以选择一个项目。')) }] }], { initialEntries: [params.has('home') ? '/' : '/?settings=billing'] })
createRoot(document.getElementById('root')!).render(createElement(TooltipProvider, null, createElement(RouterProvider, { router: routes })))
