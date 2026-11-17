/**
 * [INPUT]: 真实消息流、输入框、引用交互和隔离运行时。
 * [OUTPUT]: 提供不访问账号和真实模型的引用浏览器验收页，position 参数提供短列表定位夹具。
 * [POS]: message-quotes.browser.mjs 的独立夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { MessageQuote, StoredMessage } from '@monkeyai/protocol'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import { installSelectScope } from '../src/shared/select-scope'
import type { MessageQuoteControlsHandle } from '../src/features/sessions/MessageQuote'
import type { ComposerHandle } from '../src/features/sessions/ConversationComposer'
import '../src/app/styles.css'
import '../src/app/emboss.css'

installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { _meta: { messageQuotes: { version: 1 } } } } : {})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
document.documentElement.classList.toggle('dark', new URLSearchParams(location.search).has('dark'))
installSelectScope()
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { useSessions } = await import('../src/features/sessions/store')
const { emptyView } = await import('../src/features/sessions/transcript')
const { connect } = await import('../src/services/acp')
const { ConversationComposer } = await import('../src/features/sessions/ConversationComposer')
const { TranscriptView } = await import('../src/features/sessions/TranscriptView')
const { MessageQuoteCard, MessageQuoteControls } = await import('../src/features/sessions/MessageQuote')
await connect()
const positionText = '已完成单文件活动页。\n\n- 清新绿色视觉，内嵌原创矢量插画。\n- **三日白昼**按钮切换，支持键盘操作。\n- 包含嘉宾介绍、报名说明和可展开问答。\n- 所有样式与脚本均内嵌，无需网络。\n\n已验证按钮切换和主要交互。'
const messages: StoredMessage[] = [
  { id: 'source-a', role: 'assistant', at: 1000, endedAt: 2000, parts: [{ type: 'text', text: new URLSearchParams(location.search).has('position') ? positionText : '第一条正文包含 **选段目标**，同一句与同一句。\n\n[普通链接](https://example.com)' }] },
  { id: 'source-b', role: 'user', at: 3000, parts: [{ type: 'text', text: '第二条正文只作为引用快照，不附带文件。' }] },
  ...Array.from({ length: 10 }, (_, index): StoredMessage => ({ id: 'later-' + index, role: index % 2 ? 'user' : 'assistant', at: 4000 + index, endedAt: 5000 + index, parts: [{ type: 'text', text: '阅读位置 ' + index + '\n\n保留滚动位置，引用不改变已有输入。' }] })),
]
useSessions.setState({ ready: true, views: { s: { ...emptyView('s', '/preview'), status: 'idle', messages } } })
function Preview() {
  const container = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const controls = useRef<MessageQuoteControlsHandle>(null)
  const viewSource = useCallback((quote: MessageQuote) => controls.current?.viewSource(quote), [])
  const view = useSessions(state => state.views.s)
  const quoteMessage = useCallback((quote: MessageQuote) => { void composer.current?.quoteMessage(quote) }, [])
  return <main className="chat-page flex h-screen flex-col">
    <MessageQuoteControls ref={controls} scope="preview:s" container={container} sessionId="s" messages={view.messages} onQuote={quoteMessage} />
    <div className="chat-body" ref={container}>
      <div className="chat-main">
        <TranscriptView view={view} onOpenFile={() => {}} onQuoteMessage={quoteMessage} onViewQuoteSource={viewSource} />
        <div className="chat-column shrink-0 pb-4 pt-2">
          <ConversationComposer ref={composer} draftKey="quote-preview:s:s" sessionId="s" mode="auto" modelControl={null} onModeChange={() => {}} quotesAvailable
            confirmQuoteReplacement={() => controls.current!.confirm()}
            quoteControl={(quote, remove) => <MessageQuoteCard compact quote={quote} onRemove={remove} onViewSource={viewSource} />}
            onSubmit={async (text, _files, options) => {
              document.documentElement.dataset.sent = JSON.stringify({ text, quote: options?.quote })
              useSessions.setState(state => ({ views: { ...state.views, s: { ...state.views.s, messages: [...state.views.s.messages, { id: 'sent', role: 'user', at: 6000, parts: [{ type: 'text', text }], quote: options?.quote }], scrollTarget: { messageId: null, token: Date.now() } } } }))
            }} />
        </div>
      </div>
    </div>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
