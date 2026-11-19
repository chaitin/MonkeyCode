/**
 * [INPUT]: 真实转录、媒体播放器和生产样式，隔离文件链接。
 * [OUTPUT]: 同轮多视频、补早页、跨消息选择、生成完成与过程折叠验收页。
 * [POS]: 本地浏览器验收，不登录账号、不调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import type { StoredMessage } from '@monkeyai/protocol'
import type { ToolCallView } from '../src/entities/tool-call/types'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'
import '../src/app/emboss.css'

installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  : request.method === '_monkeyai/workspace/link' ? { url: new URL('/test/gallery-sample.webm?index=' + String(request.params.path).match(/clip-(\d+)/)?.[1], location.href).href } : {})
window.monkeyai = { ...createBrowserHost(), getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
document.documentElement.classList.toggle('dark', new URLSearchParams(location.search).has('dark'))
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { connect } = await import('../src/services/acp')
await connect()
const { TranscriptView } = await import('../src/features/sessions/TranscriptView')
const { useSessions } = await import('../src/features/sessions/store')
const { emptyView } = await import('../src/features/sessions/transcript')
const { TooltipProvider } = await import('@monkeyai/ui/components/tooltip')
const id = 'video-gallery-preview'
const calls: Record<string, ToolCallView> = Object.fromEntries(Array.from({ length: 14 }, (_, index) => {
  const [width, height] = [[640, 360], [360, 640], [480, 480]][index % 3]!
  const call: ToolCallView = { id: 'clip-' + index, name: 'media_generate_video', title: '生成视频', status: index === 12 ? 'in_progress' : 'completed',
    input: { prompt: '示例视频 ' + (index + 1) },
    output: JSON.stringify({ source_path: '.monkeyai/media/generated/clip-' + index + '.webm', width, height, duration_ms: 4000 }) }
  return [call.id, call]
}))
const message = (key: string, indices: number[]): StoredMessage => ({
  id: key, role: 'assistant', turnId: 'turn', at: 1000, parts: [
    { type: 'text', text: '分批生成视频。' },
    ...indices.map(index => ({ type: 'tool_call' as const, toolCallId: 'clip-' + index })),
    { type: 'text', text: '本轮视频统一展示。' },
  ],
})
useSessions.setState({ views: { [id]: { ...emptyView(id, '/preview'), status: 'running', messages: [message('first', [0, 1]), message('second', Array.from({ length: 12 }, (_, index) => index + 2))], toolCalls: calls } } })
function Preview() {
  const view = useSessions(state => state.views[id]!)
  const [single, setSingle] = useState(false)
  const update = (patch: Partial<typeof view>) => useSessions.setState({ views: { [id]: { ...view, ...patch } } })
  return <TooltipProvider><main style={{ maxWidth: 700, height: '100vh', margin: 'auto', padding: 24, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
    <h1>多视频展示验收</h1>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBlock: 16 }}>
      <button onClick={() => { setSingle(!single); update({ messages: [message('first', single ? [0, 1] : [0]), ...(single ? [message('second', Array.from({ length: 12 }, (_, index) => index + 2))] : [])] }) }}>切换单视频</button>
      <button onClick={() => update({ toolCalls: { ...view.toolCalls, 'clip-12': { ...view.toolCalls['clip-12']!, status: 'completed' } } })}>完成生成</button>
      <button onClick={() => update({ messages: [...view.messages, message('closing', [])] })}>追加文字收尾</button>
      <button onClick={() => update({ status: 'idle', messages: view.messages.map(item => ({ ...item, endedAt: 3000 })) })}>结束回复</button>
    </div>
    <div className="chat-body" style={{ minHeight: 0, flex: 1 }}><div className="chat-main"><TranscriptView view={view} onOpenFile={() => {}} /></div></div>
    <textarea aria-label="消息输入框" placeholder="输入消息" style={{ width: '100%', border: '1px solid var(--border)', padding: 8 }} />
  </main></TooltipProvider>
}
createRoot(document.getElementById('root')!).render(<Preview />)
