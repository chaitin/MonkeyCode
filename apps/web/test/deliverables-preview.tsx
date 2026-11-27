/**
 * [INPUT]: 真实成果卡片、工作区和路由回调，以及隔离运行时。
 * [OUTPUT]: 提供真实四边布局下的完整数量入口、右侧窄列居中无路径同款卡片和菜单、文件打开、网址导航、输入与滚动的深浅主题浏览器验收页。
 * [POS]: 不访问真实账号、工作目录或外部网址；浏览器导航仅展示选择状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { SessionDelivery } from '@monkeyai/protocol'
import type { SessionChatSide } from '../src/shared/session-ui-state'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'
import '../src/app/emboss.css'

installPreviewRuntime(request => {
  if (request.method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  if (request.method === '_monkeyai/workspace/read') return { path: request.params.path, kind: 'markdown', content: '# 产物预览\n\n来源文件：' + request.params.path }
  if (request.method === '_monkeyai/workspace/list') return { path: '/preview', entries: [{ name: 'report.md', kind: 'file', path: '/preview/report.md' }], nextOffset: null }
  if (request.method === '_monkeyai/workspace/changes') return { git: false, files: [] }
  return {}
})
window.monkeyai = { ...createBrowserHost(), getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
document.documentElement.classList.toggle('dark', new URLSearchParams(location.search).has('dark'))
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { connect } = await import('../src/services/acp')
const { DeliverableCards, DeliverableCard } = await import('../src/features/sessions/DeliverableCards')
const { WorkspacePanel } = await import('../src/features/workspace/WorkspacePanel')
const { useContextPanel } = await import('../src/features/workspace/useContextPanel')
const { SessionWorkspace, WorkspaceToolsPortal } = await import('../src/features/workspace/SessionWorkspace')
const { usePrefs } = await import('../src/shared/prefs/store')
const { writeSessionUiState } = await import('../src/shared/session-ui-state')
const requestedSide = new URLSearchParams(location.search).get('side')
const side: SessionChatSide = requestedSide === 'top' || requestedSide === 'bottom' || requestedSide === 'left' ? requestedSide : 'right'
usePrefs.setState({ hydrated: true, workspaceChatSide: side, workspaceChatWidth: 440, workspaceChatHeight: 320 })
writeSessionUiState(':s', { workspaceChatSide: side, workspaceChatWidth: 440, workspaceChatHeight: 320 })
await connect()
const delivery: SessionDelivery = { id: 'preview-delivery', turnId: 'turn', messageId: 'reply', toolCallId: 'tool', at: 1, first: true, revision: 1, failed: [], presentation: { status: 'not_requested' }, items: [
  ...Array.from({ length: 39 }, (_, index) => ({ id: String(index), kind: 'file' as const, title: index === 1 ? '需要保持省略的很长产物文件名'.repeat(6) : '交付报告 ' + index, target: '/preview/report' + index + '.md', index, verifiedAt: 1 })),
  { id: 'web', kind: 'url', title: '活动网页', target: 'https://example.com', index: 39, verifiedAt: 1 },
] }
function Conversation() {
  const draft = useRef<HTMLTextAreaElement>(null)
  const addToChat = (text: string) => {
    if (!draft.current) return
    draft.current.value = [draft.current.value, text].filter(Boolean).join('\n')
    draft.current.focus()
  }
  const panel = useContextPanel()
  return <>
    <section className="chat-page flex min-h-0 flex-1 flex-col">
      <header data-slot="page-header" className="flex items-center text-sm">产物预览验收</header>
      <div className="chat-body flex min-h-0 flex-1 flex-col gap-3 p-3">
        <div className="preview-chat-scroll min-h-0 flex-1 overflow-y-auto">
          {Array.from({ length: 12 }, (_, index) => <p key={index} className="py-3 text-sm">正文 {index + 1}：产物只保留一张预览，查看更多会在对话右侧打开工作区。</p>)}
          <DeliverableCards deliveries={[delivery]} sessionId="s" cwd="/preview" onOpenFile={panel.openWorkspaceFile} onOpenBrowser={panel.openBrowser} />
        </div>
        <textarea ref={draft} className="shrink-0 rounded-lg border border-border p-2 text-sm" aria-label="消息输入框" placeholder="输入消息" />
      </div>
    </section>
    <WorkspaceToolsPortal>{panel.panels.includes('files') && <WorkspacePanel cwd="/preview" fixedTab="files"
      renderDeliverable={(item, origin) => <DeliverableCard item={item} sessionId={origin.sessionId} cwd={origin.cwd} onOpenFile={panel.openWorkspaceFile} onOpenBrowser={panel.openBrowser} onAddToChat={addToChat} />} />}</WorkspaceToolsPortal>
    <output hidden data-navigation={panel.view.navigation?.url ?? ''} />
  </>
}
function Preview() {
  const panel = useContextPanel()
  return <main className="flex h-screen min-h-0 flex-col">
    <SessionWorkspace scope={panel.scope} visible={panel.visible}><Conversation /></SessionWorkspace>
  </main>
}
createRoot(document.getElementById('root')!).render(<MemoryRouter initialEntries={['/sessions/s']}><Preview /></MemoryRouter>)
