/**
 * [INPUT]: 真实消息流、输入框、多段引用、混合附件与成果入口和隔离运行时。
 * [OUTPUT]: 提供不访问账号和真实模型的引用与原文下划线浏览器验收页；mixed 包含混合附件，annotation-only 验证单个批注附件，input-attachments 验证队列和视频参考附件，position 提供短列表，navigation 提供深处选段及首末滚动边界。
 * [POS]: message-quotes.browser.mjs 的独立夹具。草稿编辑走宿主定位回调，记录选中的标签和批注编号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { BrowserAnnotation, MessageQuote, ModelListing, SessionDelivery, StoredMessage } from '@monkeyai/protocol'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import { installSelectScope } from '../src/shared/select-scope'
import type { MessageQuoteControlsHandle } from '../src/features/sessions/MessageQuote'
import type { ComposerHandle } from '../src/features/sessions/ConversationComposer'
import '../src/app/styles.css'
import '../src/app/emboss.css'
import '../src/features/design-canvas/design-canvas.css'

installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { _meta: { messageQuotes: { version: 1, multiple: true } } } } : {})
const mixed = new URLSearchParams(location.search).has('mixed')
const annotationOnly = new URLSearchParams(location.search).has('annotation-only')
const navigation = new URLSearchParams(location.search).has('navigation')
const boundary = navigation ? new URLSearchParams(location.search).get('boundary') : null
const imageData = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="#dbe5da"/><circle cx="80" cy="50" r="30" fill="#7c9878"/></svg>')
const previewHost = createBrowserHost()
window.monkeyai = { ...previewHost, kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT,
  browser: { ...previewHost.browser,
    annotate: async (scope, command) => {
      if (command.type === 'locate' && command.id === previewAnnotation.id && previewAnnotation.items.some(item => item.id === command.itemId)) {
        return { ...scope, tabId: 'preview-page' }
      }
    },
    saveAnnotation: async (_scope, browserAnnotation) => ({ name: '网页批注.png', uri: 'file:///preview/annotation.png', browserAnnotation }),
  },
  previewAttachment: async () => ({ kind: 'image', dataUrl: imageData }) }
document.documentElement.classList.toggle('dark', new URLSearchParams(location.search).has('dark'))
installSelectScope()
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { useSessions } = await import('../src/features/sessions/store')
const { emptyView } = await import('../src/features/sessions/transcript')
const { connect } = await import('../src/services/acp')
const { ConversationComposer } = await import('../src/features/sessions/ConversationComposer')
const { PendingMessages } = await import('../src/features/sessions/PendingMessages')
const { VideoPromptComposer } = await import('../src/features/design-canvas/VideoTools')
const { TranscriptView } = await import('../src/features/sessions/TranscriptView')
const { DeliverableCards } = await import('../src/features/sessions/DeliverableCards')
const { UserMessage } = await import('../src/features/sessions/TranscriptView')
const { MessageQuoteCard, MessageQuoteControls } = await import('../src/features/sessions/MessageQuote')
await connect()
const positionText = '已完成单文件活动页。\n\n- 清新绿色视觉，内嵌原创矢量插画。\n- **三日白昼**按钮切换，支持键盘操作。\n- 包含嘉宾介绍、报名说明和可展开问答。\n- 所有样式与脚本均内嵌，无需网络。\n\n已验证按钮切换和主要交互。'
const messages: StoredMessage[] = [
  { id: 'source-a', role: 'assistant', at: 1000, endedAt: 2000, parts: navigation ? [
    { type: 'text', text: Array.from({ length: 24 }, (_, index) => '执行前的说明 ' + index).join('\n\n') },
    { type: 'tool_call', toolCallId: 'navigation-read' },
    { type: 'text', text: '最终答复开头。\n\n' + Array.from({ length: boundary === 'start' ? 0 : 20 }, (_, index) => '正文中间说明 ' + index).join('\n\n') + '\n\n**实际划线的那一段**\n\n正文结尾。' },
  ] : [{ type: 'text', text: new URLSearchParams(location.search).has('position') ? positionText : '第一条正文包含 **选段目标**，同一句与同一句。\n\n[普通链接](https://example.com)' }] },
  { id: 'source-b', role: 'user', at: 3000, parts: [{ type: 'text', text: '第二条正文只作为引用快照，不附带文件。' }] },
  ...Array.from({ length: 10 }, (_, index): StoredMessage => ({ id: 'later-' + index, role: index % 2 ? 'user' : 'assistant', at: 4000 + index, endedAt: 5000 + index, parts: [{ type: 'text', text: '阅读位置 ' + index + '\n\n保留滚动位置，引用不改变已有输入。' }] })),
]
if (boundary === 'end') messages.splice(1)
useSessions.setState({ ready: true, views: { s: { ...emptyView('s', '/preview'), status: 'idle', messages, ...(navigation ? { toolCalls: { 'navigation-read': { id: 'navigation-read', title: '读取资料', name: 'Read', status: 'completed', input: { file_path: '/preview/说明.md' }, output: '资料正文' } } } : {}) } } })
const previewAnnotation: BrowserAnnotation = { version: 1, id: 'preview-annotation', url: 'https://example.com', title: '活动页面', capturedAt: 1, width: 160, height: 100, baseUri: 'file:///preview/annotation-base.png', items: [
  { id: 'button', number: 1, text: '把按钮改成深蓝色。\n保留圆角。', rect: { x: .1, y: .2, width: .3, height: .2 } },
  { id: 'title', number: 2, text: '副标题保持单行。', rect: { x: .1, y: .5, width: .7, height: .1 } },
] }
const previewFiles = [
  { name: '活动海报.png', uri: 'file:///preview/poster.png', size: 12000 },
  { name: '产品方案与交付说明的超长文件名用于验证省略效果.pdf', uri: 'file:///preview/brief.pdf', size: 32000 },
  { name: '工具调用索引.jsonl', uri: 'file:///preview/tools.jsonl', size: 1000 },
  { name: '网页批注.png', uri: 'file:///preview/annotation.png', browserAnnotation: previewAnnotation },
]
const delivery: SessionDelivery = { id: 'preview-delivery', turnId: 'preview-turn', messageId: 'preview-reply', toolCallId: 'preview-tool', at: 1, first: true, revision: 1, failed: [], presentation: { status: 'not_requested' }, items: [
  { id: 'pdf', kind: 'file', title: '产品方案', target: '/preview/brief.pdf', index: 0, verifiedAt: 1 },
  { id: 'image', kind: 'file', title: '活动海报', target: '/preview/poster.png', index: 1, verifiedAt: 1 },
  { id: 'web', kind: 'url', title: '活动页面', target: 'https://example.com', index: 2, verifiedAt: 1 },
] }
function AttachmentInputs() {
  const quote: MessageQuote = { sessionId: 's', messageId: 'source-a', role: 'assistant', at: 1000, text: '队列中的长引用与其他附件保持相同宽度，完整正文留在预览中。' }
  const videoModel: ModelListing = {
    id: 'preview-video', model: 'agnes-video-2.5', display_name: '视频参考预览', protocol: 'video_generation', kind: 'video', source: 'system', ready: true, ownership_type: 'system',
    user: { id: 'preview', name: '预览', email: 'preview@example.invalid' }, credit_multiplier: 1, supports_vision: false, context_window_tokens: 0, max_output_tokens: 0,
    video_config: {
      modes: ['text_to_video', 'first_last_to_video', 'reference_image_to_video'], params: [], defaults: {}, prompt_max_characters: 2000,
      references: [
        { role: 'reference_image', max_count: 9, media_type: 'image', mime: [], max_bytes: 30000000 },
        { role: 'reference_audio', max_count: 3, media_type: 'audio', mime: [], max_bytes: 30000000 },
        { role: 'reference_video', max_count: 3, media_type: 'video', mime: [], max_bytes: 30000000 },
      ],
      reference_modes: [{ mode: 'reference_image_to_video', required_roles: [], optional_roles: ['reference_image', 'reference_audio', 'reference_video'] }],
    },
  }
  return <main style={{ display: 'grid', gap: 24, padding: 24 }}>
    <section data-composer="queue" className="chat-column">
      <ConversationComposer draftKey="attachment-inputs:s:s" sessionId="s" mode="auto" modelControl={null} onModeChange={() => {}} onSubmit={async () => {}}
        pendingSlot={<PendingMessages sessionId="s" disabled={false} onAction={async () => {}} onEdit={() => { document.documentElement.dataset.queueEdited = 'true' }}
          queue={{ paused: false, messages: [{ id: 'queued', text: '带附件的待发送消息', quote, attachments: previewFiles.map(file => ({ name: file.name, path: file.uri, isImage: file.name.endsWith('.png'), browserAnnotation: file.browserAnnotation })) }] }} />} />
    </section>
    <section data-composer="video" className="chat-column">
      <VideoPromptComposer sessionId="s" node={{ id: 'video-preview', type: 'video', empty: true, x: 0, y: 0, width: 800, height: 450, zIndex: 0 }} models={[videoModel]} onSubmit={() => {}}
        textOptions={[{ id: 'script', title: '分镜脚本', content: '镜头缓慢推进，保留主体与自然光。' }]}
        frameOptions={[{ id: 'image', title: '产品参考图', sourcePath: 'assets/preview.png' }]}
        mediaOptions={[{ id: 'audio', title: '配音参考', role: 'reference_audio', sourcePath: 'assets/voice.wav' }, { id: 'video', title: '动作参考', role: 'reference_video', sourcePath: 'assets/motion.mp4' }]} />
    </section>
  </main>
}

function Preview() {
  const [canvasNodes, setCanvasNodes] = useState(mixed ? [{ id: 'page', title: '春日活动页面', preview: '清新绿色视觉，内嵌插画与活动信息。' }, { id: 'text', title: '条虚构订单，覆盖五款产品的交付文案', preview: '完整产物描述不在附件栏中展开。' }] : [])
  const container = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const controls = useRef<MessageQuoteControlsHandle>(null)
  const viewSource = useCallback((quote: MessageQuote) => controls.current?.viewSource(quote), [])
  const view = useSessions(state => state.views.s)
  const quoteMessage = useCallback((quote: MessageQuote) => { void composer.current?.quoteMessage(quote) }, [])
  useEffect(() => {
    if (!mixed && !annotationOnly) return
    composer.current?.insertMessage('请统一调整这些附件', annotationOnly ? previewFiles.filter(file => file.browserAnnotation) : previewFiles)
    if (mixed) void composer.current?.quoteMessage({ sessionId: 's', messageId: 'source-a', role: 'assistant', at: 1000, text: '这是一条需要保持单行省略的长引用，查看完整内容不会改变发送快照。' })
  }, [])
  return <main className="chat-page flex h-screen flex-col">
    <MessageQuoteControls ref={controls} container={container} sessionId="s" messages={view.messages} draftKey="quote-preview:s:s" queuedMessages={view.queue?.messages} onQuote={quoteMessage} />
    <div className="chat-body" ref={container}>
      <div className="chat-main">
        <TranscriptView view={view} onOpenFile={() => {}} onQuoteMessage={quoteMessage} onViewQuoteSource={viewSource} />
        {mixed && <div className="chat-column flex flex-col gap-3 py-3">
          <UserMessage sessionId="s" id="preview-attachments" local parts={previewFiles.map(file => ({ type: 'file', name: file.name, uri: file.uri, browserAnnotation: file.browserAnnotation }))}>{null}</UserMessage>
          <DeliverableCards deliveries={[delivery]} sessionId="s" cwd="/preview" onOpenFile={() => {}} onOpenBrowser={() => {}} />
        </div>}
        <div className="chat-column shrink-0 pb-4 pt-2">
          <ConversationComposer ref={composer} draftKey="quote-preview:s:s" sessionId="s" mode="auto" modelControl={null} onModeChange={() => {}} quotesAvailable annotationsAvailable
            onAnnotationEdit={(target, id, itemId) => { document.documentElement.dataset.editedAnnotation = JSON.stringify({ target, id, itemId }) }}
            multipleQuotesAvailable selectedCanvasNodes={canvasNodes} onDismissCanvasNode={id => setCanvasNodes(nodes => nodes.filter(node => node.id !== id))}
            quoteControl={(quote, remove) => <MessageQuoteCard compact quote={quote} onRemove={remove} onViewSource={viewSource} />}
            onSubmit={async (text, _files, options) => {
              document.documentElement.dataset.sent = JSON.stringify({ text, quote: options?.quote, quotes: options?.quotes })
              useSessions.setState(state => ({ views: { ...state.views, s: { ...state.views.s, messages: [...state.views.s.messages, { id: 'sent', role: 'user', at: 6000, parts: [{ type: 'text', text }], quote: options?.quote, quotes: options?.quotes }], scrollTarget: { messageId: null, token: Date.now() } } } }))
            }} />
        </div>
      </div>
    </div>
  </main>
}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('input-attachments') ? <AttachmentInputs /> : <Preview />)
