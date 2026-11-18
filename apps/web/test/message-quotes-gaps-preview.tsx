/**
 * [INPUT]: 真实输入框、独立备份界面和浏览器 IndexedDB，隔离的 ACP 能力。
 * [OUTPUT]: 提供失败、新稿保护、重载和手动恢复的浏览器验收页。
 * [POS]: 独立补漏预览，不改既有测试或引用预览，不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { MessageQuote } from '@monkeyai/protocol'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import type { ComposerHandle } from '../src/features/sessions/ConversationComposer'
import type { QuoteRecoveryHandle } from '../src/features/sessions/QuoteRecovery'
import '../src/app/styles.css'
import '../src/app/emboss.css'

installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { _meta: { messageQuotes: { version: 1 } } } } : {})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const query = new URLSearchParams(location.search)
document.documentElement.classList.toggle('dark', query.has('dark'))
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { connect } = await import('../src/services/acp')
const { ConversationComposer } = await import('../src/features/sessions/ConversationComposer')
const { MessageQuoteCard } = await import('../src/features/sessions/MessageQuote')
const { QuoteRecovery } = await import('../src/features/sessions/QuoteRecovery')
await connect()
const quote: MessageQuote = { sessionId: 's', messageId: 'source', role: 'assistant', at: 1000, text: '这是需要独立恢复的旧引用，不应混入等待期间的新稿。' }
const draftKey = 'quote-gaps:' + (query.get('scope') ?? 'preview') + ':s:s'
function Preview() {
  const composer = useRef<ComposerHandle>(null), recovery = useRef<QuoteRecoveryHandle>(null)
  return <main className="chat-page flex h-screen flex-col overflow-y-auto">
    <div className="chat-column m-auto w-full space-y-2 py-4">
      <button type="button" onClick={() => { void composer.current!.quoteMessage(quote) }}>添加测试引用</button>
      <QuoteRecovery ref={recovery} draftKey={draftKey} sessionId="s" onRestore={draft => composer.current!.restoreQuoteDraft(draft)} />
      <ConversationComposer ref={composer} draftKey={draftKey} sessionId="s" mode="auto" modelControl={null} onModeChange={() => {}} quotesAvailable
        prepareQuoteSend={draft => recovery.current!.prepare(draft)}
        quoteControl={(value, remove) => <MessageQuoteCard quote={value} onRemove={remove} />}
        onSubmit={async () => {
          document.documentElement.dataset.attempts = String(Number(document.documentElement.dataset.attempts ?? 0) + 1)
          document.documentElement.dataset.sending = 'true'
          await new Promise<void>((resolve, reject) => {
            document.addEventListener('quote-test:fail', () => { delete document.documentElement.dataset.sending; reject(new Error('模拟断线')) }, { once: true })
            document.addEventListener('quote-test:accept', () => { delete document.documentElement.dataset.sending; resolve() }, { once: true })
          })
        }} />
    </div>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
