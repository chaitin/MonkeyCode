/**
 * [INPUT]: 真实输入框、独立备份界面和浏览器 IndexedDB，隔离的 ACP 能力。
 * [OUTPUT]: 提供带双向文件名的引用、版本选择与发送回执。可在备份失败、批注超额和执行设备升级前后切换十语。
 * [POS]: 独立补漏预览，不改既有测试或引用预览，不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef, useState } from 'react'
import { Toaster } from 'sonner'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { DESKTOP_LOCALES, isDesktopLocale } from '@monkeyai/protocol/desktop-locale'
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
const { initI18n, setLocale } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { connect } = await import('../src/services/acp')
const { ConversationComposer } = await import('../src/features/sessions/ConversationComposer')
const { MessageQuoteCard } = await import('../src/features/sessions/MessageQuote')
const { QuoteRecovery } = await import('../src/features/sessions/QuoteRecovery')
await connect()
const quote: MessageQuote = { sessionId: 's', messageId: 'source', role: 'assistant', at: 1000, text: '这是需要独立恢复的旧引用，不应混入等待期间的新稿。' }
if (query.has('files')) quote.attachments = [{ name: 'Atlas 7.txt', index: 0 }, { name: 'تفاصيل (2).pdf', index: 1 }]
const draftKey = 'quote-gaps:' + (query.get('scope') ?? 'preview') + ':s:s'
function Preview() {
  const composer = useRef<ComposerHandle>(null), recovery = useRef<QuoteRecoveryHandle>(null)
  const nextScreenshot = useRef(1)
  const [supportsAnnotations, setSupportsAnnotations] = useState(true)
  return <main className="chat-page flex h-screen flex-col overflow-y-auto">
    <div className="chat-column m-auto w-full space-y-2 py-4">
      <select aria-label="预览界面语言" defaultValue="zh-CN" onChange={event => { if (isDesktopLocale(event.target.value)) void setLocale(event.target.value) }}>
        {DESKTOP_LOCALES.map(locale => <option key={locale.value} value={locale.value}>{locale.label}</option>)}
      </select>
      <button type="button" onClick={() => { void composer.current!.quoteMessage(quote) }}>添加测试引用</button>
      {query.has('annotations') && <>
        <button type="button" onClick={() => {
          const id = 'capture-' + nextScreenshot.current++
          composer.current!.insertAnnotation({ name: id + '.png', uri: 'file:///preview/' + id + '.png', browserAnnotation: {
            version: 1, id, url: 'https://example.com/', title: 'Atlas', capturedAt: 1, width: 100, height: 100,
            items: [{ id: 'button', number: 1, text: 'Use the primary button.', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } }],
          } })
        }}>添加批注截图</button>
        <label><input type="checkbox" checked={supportsAnnotations} onChange={event => setSupportsAnnotations(event.target.checked)} />执行设备支持批注</label>
        <Toaster position="top-right" />
      </>}
      <QuoteRecovery ref={recovery} draftKey={draftKey} sessionId="s" onRestore={draft => composer.current!.restoreQuoteDraft(draft)} />
      <ConversationComposer ref={composer} draftKey={draftKey} sessionId="s" mode="auto" modelControl={null} onModeChange={() => {}} quotesAvailable quoteFilesAvailable
        annotationsAvailable={supportsAnnotations} prepareQuoteSend={draft => recovery.current!.prepare(draft)}
        checkQuoteVersions={query.has('changed') ? async quotes => quotes.flatMap(item => (item.attachments ?? [])
          .filter(file => file.index === 1 && !file.acceptedSha256)
          .map(file => ({ messageId: item.messageId, index: file.index, name: file.name, status: 'changed', sha256: 'a'.repeat(64) }))) : undefined}
        quoteControl={(value, remove, removeFile) => <MessageQuoteCard compact quote={value} onRemove={remove} onRemoveFile={removeFile} />}
        onSubmit={async (text, files, options) => {
          document.documentElement.dataset.sentQuote = JSON.stringify({ text, quote: options?.quote, annotations: files.map(file => file.browserAnnotation?.id) })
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
