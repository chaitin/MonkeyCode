/**
 * [INPUT]: 真实对话大纲、消息流、生产样式与隔离的历史数据。
 * [OUTPUT]: 刻度预览、跨历史换页与流式输出验收页；不展示完整大纲。
 * [POS]: 浏览器夹具；只替换历史数据，不连接账号或执行模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { ViewMessage } from '../src/features/sessions/types'
import '../src/app/styles.css'
import { installPreviewRuntime } from './helpers/preview-runtime'

installPreviewRuntime(() => ({}))
window.monkeyai = createBrowserHost()
const params = new URLSearchParams(location.search)
document.documentElement.classList.toggle('dark', params.has('dark'))
const { initI18n } = await import('../src/shared/i18n')
await initI18n(params.has('en') ? 'en-US' : 'zh-CN')
const { TooltipProvider } = await import('@monkeyai/ui/components/tooltip')
const { useSessions } = await import('../src/features/sessions/store')
const { emptyView } = await import('../src/features/sessions/transcript')
const { ConversationOutline } = await import('../src/features/sessions/ConversationOutline')
const { TranscriptView } = await import('../src/features/sessions/TranscriptView')
const questions = ['把对话历史的大纲换成更轻量的导航。', '刻度的悬停预览是什么效果？', '只保留刻度，方便快速回到很早以前的提问。', '长对话里没有加载的历史也要能跳转。', '正在回答时，我往上看旧消息，不要把我拉回底部。', '深色模式和窄窗口也一起看看。']
const outline = Array.from({ length: 40 }, (_, index) => ({ id: `u${index}`, text: `${index + 1}. ${questions[index % questions.length]}`, at: Date.now() - (40 - index) * 120_000, attachments: 0, cursor: `cursor-${index}` }))
const messages: ViewMessage[] = outline.flatMap((entry, index) => [
  { id: entry.id, role: 'user', at: entry.at, parts: [{ type: 'text', text: entry.text }] },
  { id: `a${index}`, role: 'assistant', at: entry.at + 10_000, endedAt: entry.at + 12_000, parts: [{ type: 'text', text: '可以。导航按你的提问分轮，平时只显示一列细刻度。\n\n把指针移到刻度上，就能看到那一轮的问题摘要。点击可以直接回到对应的消息，不需要从头翻找。\n\n不再额外显示完整大纲，尚未加载的历史会先读取，再定位到消息。' }] },
])
const patch = (change: object) => useSessions.setState(state => ({ views: { ...state.views, preview: { ...state.views.preview, ...change } } }))
const latest = () => patch({ messages: messages.slice(-12), olderCursor: 'older', newerCursor: null, scrollTarget: { messageId: null } })
useSessions.setState({
  views: { preview: { ...emptyView('preview', '/preview'), outline, messages: messages.slice(-12), olderCursor: 'older' } },
  loadOlder: async () => {},
  loadNewer: async () => {},
  revealMessage: (_sessionId, messageId, cursor) => {
    document.documentElement.dataset.jump = JSON.stringify({ messageId, cursor })
    const index = messages.findIndex(message => message.id === messageId)
    patch({ messages: messages.slice(index, index + 12), olderCursor: index > 0 ? 'older' : null, newerCursor: index + 12 < messages.length ? 'newer' : null, scrollTarget: { messageId } })
  },
  showLatest: async () => latest(),
})
function Preview() {
  const transcriptRef = useRef<HTMLDivElement>(null)
  const view = useSessions(state => state.views.preview)
  return <TooltipProvider><main style={{ display: 'flex', flexDirection: 'column', width: 'min(880px, calc(100% - 24px))', height: 'calc(100svh - 32px)', margin: '16px auto', border: '1px solid var(--border)', borderRadius: 14, background: 'var(--card)', overflow: 'hidden' }}>
    <header style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
      <strong>对话导航预览</strong>
      <button onClick={() => {
        const current = useSessions.getState().views.preview
        patch({ status: 'running', messages: current.messages.map((message, index) => index === current.messages.length - 1 ? { ...message, parts: [...message.parts, { type: 'text', text: '\n\n这是本地追加的流式内容，用来检查回看历史时不会被自动拉回底部。'.repeat(8) }] } : message) })
      }}>追加输出</button>
    </header>
    <div ref={transcriptRef} className="chat-body">
      <ConversationOutline sessionId={view.id} transcriptRef={transcriptRef} />
      <div className="chat-main">
        <TranscriptView view={view} onOpenFile={() => {}} />
        <div className="chat-column" style={{ paddingBlock: 12 }}><textarea aria-label="输入消息" placeholder="输入消息…" style={{ width: '100%', resize: 'none', border: '1px solid var(--border)', borderRadius: 12, padding: 12 }} /></div>
      </div>
    </div>
  </main></TooltipProvider>
}
createRoot(document.getElementById('root')!).render(<Preview />)
