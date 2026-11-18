/**
 * [INPUT]: 真实转录、助手消息、生成图片组件、生产样式和隔离文件地址。
 * [OUTPUT]: 单条消息的媒体交互与真实转录的补早页、跨消息移动、系统提醒跳过、分页卸载恢复和默认选择保留验收页。
 * [POS]: 不连接真实账号或生图模型，不读取实际工作区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import type { MessagePart, StoredMessage } from '@monkeyai/protocol'
import type { SessionView } from '../src/features/sessions/types'
import type { ToolCallView } from '../src/entities/tool-call/types'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'
import '../src/app/emboss.css'

const sizes = [[1000, 1000], [1600, 900], [900, 1600]]
const imageUrl = (index: number) => {
  const [width, height] = sizes[index % sizes.length]!
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${['#bcd9ee', '#ead5b4', '#b7dac3'][index % 3]}"/><circle cx="50%" cy="42%" r="20%" fill="#ffffff" fill-opacity=".5"/><text x="50%" y="65%" font-family="sans-serif" font-size="80" text-anchor="middle" fill="#16304a">示例图片 ${index + 1}</text></svg>`)
}
installPreviewRuntime(request => {
  if (request.method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  if (request.method === '_monkeyai/workspace/link') {
    const index = Number(String(request.params.path).match(/image-(\d+)/)?.[1] ?? 0)
    return { url: imageUrl(index) }
  }
  return {}
})
window.monkeyai = { ...createBrowserHost(), getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const params = new URLSearchParams(location.search)
document.documentElement.classList.toggle('dark', params.has('dark'))
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { connect } = await import('../src/services/acp')
await connect()
const { AssistantMessage } = await import('../src/features/sessions/AssistantMessage')

function Preview() {
  const [count, setCount] = useState(14)
  const [complete, setComplete] = useState(false)
  const [ended, setEnded] = useState(false)
  const calls: ToolCallView[] = Array.from({ length: count }, (_, index) => {
    const status = index === 13 ? 'failed' : index === 12 && !complete ? 'in_progress' : 'completed'
    const [width, height] = sizes[index % sizes.length]!
    return { id: 'image-' + index, name: 'media_generate_image', title: '生成图片', status,
      input: { prompt: '示例图片 ' + (index + 1), parameters: { aspect_ratio: width + ':' + height } },
      ...(status === 'completed' ? { output: JSON.stringify({ source_path: '.monkeyai/media/generated/image-' + index + '.png', width, height }) } : {}),
    }
  })
  const parts: MessagePart[] = [
    { type: 'text', text: '先生成第一批图片。' },
    ...calls.slice(0, 2).map(call => ({ type: 'tool_call' as const, toolCallId: call.id })),
    { type: 'text', text: '中间穿插文字，再生成其他图片。' },
    ...calls.slice(2).map(call => ({ type: 'tool_call' as const, toolCallId: call.id })),
    { type: 'text', text: '本轮图片统一展示在下方，不按生成步骤拆开。' },
  ]
  return <main style={{ maxWidth: 700, margin: 'auto', padding: 24 }}>
    <h1>多图展示验收</h1>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBlock: 16 }}>
      <button onClick={() => setCount(count === 1 ? 14 : 1)}>切换单图与多图</button>
      <button onClick={() => setComplete(true)}>完成生成</button>
      <button onClick={() => setCount(value => value + 1)}>追加一张图</button>
      <button onClick={() => setEnded(true)}>结束回复</button>
    </div>
    <AssistantMessage sessionId="gallery-preview" parts={parts} toolCalls={Object.fromEntries(calls.map(call => [call.id, call]))} running={!ended} streaming={!ended} completed={ended} />
    <textarea aria-label="消息输入框" placeholder="输入消息" style={{ width: '100%', border: '1px solid var(--border)', padding: 8 }} />
    {Array.from({ length: 20 }, (_, index) => <p key={index} style={{ marginBlock: 24 }}>正文 {index + 1}：缩略图内滚动不切换主图，滚到边界后可继续滚动对话。</p>)}
  </main>
}
const { TranscriptView } = await import('../src/features/sessions/TranscriptView')
const { useSessions } = await import('../src/features/sessions/store')
const { emptyView } = await import('../src/features/sessions/transcript')
const { TooltipProvider } = await import('@monkeyai/ui/components/tooltip')
const transcriptId = 'turn-gallery-preview'
const transcriptCalls: Record<string, ToolCallView> = Object.fromEntries(Array.from({ length: 5 }, (_, index) => {
  const [width, height] = sizes[index % sizes.length]!
  const call: ToolCallView = {
    id: 'image-' + index, name: 'media_generate_image', title: '生成图片', status: 'completed',
    input: { prompt: '示例图片 ' + (index + 1) },
    output: JSON.stringify({ source_path: '.monkeyai/media/generated/image-' + index + '.png', width, height }),
  }
  return [call.id, call]
}))
const turnMessage = (id: string, indices: number[], turnId = 'turn-preview'): StoredMessage => ({
  id, turnId, role: 'assistant', at: 1000,
  parts: [
    { type: 'text', text: '正在处理本轮图片。' },
    ...indices.map(index => ({ type: 'tool_call' as const, toolCallId: 'image-' + index })),
    { type: 'text', text: id + ' 的答复正文。' },
  ],
})
if (params.has('transcript')) {
  useSessions.setState({ views: { [transcriptId]: {
    ...emptyView(transcriptId, '/preview'), status: 'running',
    messages: [turnMessage('later', [1])], toolCalls: transcriptCalls,
  } } })
}

function TranscriptPreview() {
  const view = useSessions(state => state.views[transcriptId]!)
  const [saved, setSaved] = useState<SessionView>()
  const update = (patch: Partial<SessionView>) => useSessions.setState(state => ({
    views: { ...state.views, [transcriptId]: { ...view, ...patch } },
  }))
  const has = (id: string) => view.messages.some(message => message.id === id)
  return <TooltipProvider><main style={{ maxWidth: 700, height: '100vh', margin: 'auto', padding: 24, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
    <h1>整轮图片历史验收</h1>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBlock: 16 }}>
      <button disabled={has('earlier') || Boolean(saved)} onClick={() => update({ messages: [turnMessage('earlier', [0]), ...view.messages] })}>补载更早历史</button>
      <button disabled={has('continued') || Boolean(saved)} onClick={() => update({ messages: [...view.messages, turnMessage('continued', [2])] })}>追加助手分段</button>
      <button disabled={has('closing') || Boolean(saved)} onClick={() => update({ messages: [...view.messages, turnMessage('closing', [])] })}>追加文字收尾</button>
      <button disabled={has('notice') || Boolean(saved)} onClick={() => update({ messages: [...view.messages, { id: 'notice', role: 'assistant', turnId: 'turn-preview', at: 2000, parts: [{ type: 'history_notice', text: '这是独立的历史提醒。' }] }] })}>加入系统提醒</button>
      <button disabled={Boolean(saved)} onClick={() => { setSaved(view); update({ messages: [turnMessage('other', [3, 4], 'other-turn')] }) }}>移出本轮历史</button>
      <button disabled={!saved} onClick={() => { if (saved) update(saved); setSaved(undefined) }}>恢复本轮历史</button>
      <button disabled={Boolean(saved)} onClick={() => update({ status: 'idle', messages: view.messages.map(message => ({ ...message, endedAt: 3000 })) })}>结束整轮回复</button>
    </div>
    <div className="chat-body" style={{ minHeight: 0, flex: 1 }}><div className="chat-main">
      <TranscriptView view={view} onOpenFile={() => {}} />
    </div></div>
    <textarea aria-label="历史验收输入框" placeholder="输入消息" style={{ width: '100%', border: '1px solid var(--border)', padding: 8 }} />
  </main></TooltipProvider>
}
createRoot(document.getElementById('root')!).render(params.has('transcript') ? <TranscriptPreview /> : <Preview />)
