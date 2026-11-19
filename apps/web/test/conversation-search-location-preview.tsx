/**
 * [INPUT]: 真实转录、工具卡片、搜索面板与本地运行时替身。
 * [OUTPUT]: 通过页面入口唤起真实搜索，提供单工具合并标题、覆盖标题的小结、文件导航、两条独立与三条合并工具的同词五结果，以及运行中长工具列表的定位场景。
 * [POS]: 搜索定位的隔离夹具，不连接账号、模型或真实工作区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { StoredMessage } from '@monkeyai/protocol'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import type { ViewToolCall } from '../src/features/sessions/types'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'
import '../src/app/emboss.css'

const scene = new URLSearchParams(location.search).get('scene')
const active = scene === 'active'
const tools: Record<string, ViewToolCall> = active
  ? Object.fromEntries(Array.from({ length: 60 }, (_, index) => {
    const id = 'active-' + index
    return [id, { id, name: index === 1 ? 'Skill' : 'Bash', title: index === 1 ? 'Skill' : 'Bash',
      status: index === 59 ? 'in_progress' : 'completed', startedAt: index + 1,
      input: index === 1 ? { skill: 'fixture-skill' } : { command: 'echo fixture', description: '执行步骤 ' + index },
      output: index === 2 ? '活动早段命中' : index === 55 ? '活动尾段命中' : '普通工具结果',
    }]
  }))
  : {
    'skill-parent': { id: 'skill-parent', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', summary: '准备设计资源', input: { code: 'fixture' } },
    'skill-child': { id: 'skill-child', parentToolCallId: 'skill-parent', name: 'Skill', title: 'Skill', status: 'completed', input: { skill: 'fixture-skill' }, output: '技能已加载' },
    'read-parent': { id: 'read-parent', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', summary: '核对资料内容', input: { code: 'fixture' } },
    'read-child': { id: 'read-child', parentToolCallId: 'read-parent', name: 'Read', title: 'Read', status: 'completed', input: { file_path: '/preview/search.md' }, output: '普通文件内容' },
  }
if (scene === 'five') {
  for (const id of Object.keys(tools)) delete tools[id]
  for (let index = 0; index < 5; index++) {
    const id = 'five-' + index
    const parent = index >= 2 ? id + '-parent' : undefined
    if (parent) tools[parent] = { id: parent, name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', summary: '准备资源 ' + index, input: { code: 'fixture' } }
    tools[id] = { id, ...(parent ? { parentToolCallId: parent } : {}), name: 'Skill', title: 'Skill', status: 'completed', input: { skill: 'fixture-' + index }, output: '技能已加载' }
  }
}
const target: StoredMessage = {
  id: 'target', role: 'assistant', at: active ? 10000 : 100, ...(active ? {} : { endedAt: 200 }),
  parts: [
    { type: 'text', text: '开始处理本轮任务。' },
    ...Object.keys(tools).flatMap(toolCallId => [
      { type: 'tool_call' as const, toolCallId },
      ...(scene === 'five' && !toolCallId.endsWith('-parent') ? [{ type: 'text' as const, text: '该操作之后的说明。\n\n'.repeat(10) }] : []),
    ]),
    ...(active ? [] : [{ type: 'text' as const, text: '本轮处理已完成。' }]),
  ],
}
const filler: StoredMessage[] = Array.from({ length: 12 }, (_, index) => ({
  id: 'filler-' + index, role: index % 2 ? 'assistant' : 'user', at: 1000 + index, endedAt: 1100 + index,
  parts: [{ type: 'text', text: '用于保持对话滚动空间的普通正文。'.repeat(8) }],
}))
const messages = active ? [...filler, target] : [target, ...filler]
const session = { id: 'search-location', cwd: '/preview', mode: 'auto', status: active ? 'running' : 'idle', createdAt: '', updatedAt: '' } as const
installPreviewRuntime(request => {
  if (request.method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  if (request.method === '_monkeyai/session/messages') return { session, messages, toolCalls: tools, olderCursor: null, newerCursor: null, eventSeq: 1 }
  if (request.method === '_monkeyai/workspace/resolve') return { sessionId: session.id, items: request.params.paths.map((input: string) => ({ input, status: 'resolved', path: input.replace('/preview/', ''), kind: 'file' })) }
  return {}
})
window.monkeyai = { ...createBrowserHost(), getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { connect } = await import('../src/services/acp')
await connect()
const { useSessions } = await import('../src/features/sessions/store')
const { emptyView } = await import('../src/features/sessions/transcript')
const { TranscriptView } = await import('../src/features/sessions/TranscriptView')
useSessions.setState({ ready: true, views: { [session.id]: { ...emptyView(session.id, session.cwd), status: session.status, messages, toolCalls: tools, historySeq: 1 } } })
function Preview() {
  const view = useSessions(state => state.views[session.id])
  return <main className="chat-page flex h-screen flex-col">
    <button type="button" onClick={() => useSessions.getState().openSearch(session.id)}>搜索当前对话</button>
    <div className="chat-body"><div className="chat-main">
      <TranscriptView view={view} summariesEnabled onOpenFile={() => {}} onOpenWorkspaceFile={() => {}} />
    </div></div>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
