// 本地交互验收夹具：真实组件与 ACP 传输，示例数据；不连接账号、模型或计费服务。
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { ACP_PORT_MESSAGE, createBrowserHost } from '@monkeyai/host-bridge'
import type { BillingOverview, CreditEntry, CreditEntriesQuery } from '@monkeyai/protocol'
import '../src/app/styles.css'

const params = new URLSearchParams(location.search)
const scenario = params.get('scenario') ?? 'normal'
const now = new Date()
const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
const end = new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString()
const balance = scenario === 'reserved' ? '18.6' : scenario === 'negative' ? '-8.4' : '12480.52'
const data: BillingOverview = { account: { id: 'preview-account', user_id: 'preview-user', version: '1', balance, available: scenario === 'reserved' ? '-23.4' : balance, frozen: scenario === 'reserved' ? '42' : '0', quota: '15000', period_start_at: start, period_end_at: end }, policy: { enabled: scenario !== 'disabled', charging_mode: 'local' }, fetchedAt: now.toISOString() }
const entries: CreditEntry[] = Array.from({ length: 23 }, (_, index) => ({ id: `entry-${index}`, transaction_id: index % 4 === 0 ? null : `2fd032bc-910b-45ae-8106-${String(index).padStart(12, '0')}`,
  item_name: index === 0 ? '团队通用模型' : index % 2 ? '文档检索' : '团队推理模型', category: index % 2 ? 'tool' : 'model', entry_type: index === 2 ? 'refund' : 'charge',
  credit_delta: index === 2 ? '0.48' : index === 1 ? '-0.000125' : '-1.48', balance_after: '12480.52', mode: 'local', occurred_at: new Date(now.getTime() - index * 3600000).toISOString(),
}))
window.monkeyai = {
  ...createBrowserHost(), kind: 'electron', platform: 'darwin',
  connectAcp: async requestId => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data: request }) => {
      if (request.id === undefined || request.id === null) return
      let result: unknown = {}
      if (request.method === 'initialize') result = { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
      else if (request.method === '_monkeyai/projects/list') result = []
      else if (request.method === '_monkeyai/billing/account') result = ['unauthorized', 'unsupported', 'unavailable'].includes(scenario) ? { data: null, error: scenario } : { data: { ...data, fetchedAt: new Date().toISOString() }, error: null }
      else if (request.method === '_monkeyai/billing/entries') {
        const query = request.params as CreditEntriesQuery
        const rows = entries.filter(entry => (!query.content || entry.item_name.includes(query.content)) && (!query.category || query.category === entry.category) && (!query.entry_type || query.entry_type === entry.entry_type) && (!query.from || entry.occurred_at >= query.from) && (!query.until || entry.occurred_at < query.until))
        result = { data: { items: rows.slice(((query.page ?? 1) - 1) * 20, (query.page ?? 1) * 20), total: rows.length, page: query.page ?? 1, page_size: 20 }, error: null }
      }
      port1.postMessage({ jsonrpc: '2.0', id: request.id, result })
    }
    window.postMessage({ type: ACP_PORT_MESSAGE, requestId }, '*', [port2])
  },
}
const { initI18n } = await import('../src/shared/i18n')
await initI18n(params.get('locale') === 'en-US' ? 'en-US' : 'zh-CN')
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
