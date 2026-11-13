/**
 * [INPUT]: 实际 ACP 通知、验证协调器、助手消息与统一文件预览器，使用隔离运行时和文件内容。
 * [OUTPUT]: 提供执行记录、实时附件、历史重开与本机/远程预览的真实接线；不连接账号或真实设备。
 * [POS]: file-entry.browser.mjs 的交互夹具；远程签发与原生字节读取仅在夹具内替换。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { DeviceFileRef, MessagePart, SessionFilePreview, WorkspaceReference } from '@monkeyai/protocol'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import { installSelectScope } from '../src/shared/select-scope'
import type { OpenWorkspaceFile } from '../src/shared/workspace-reference'
import '../src/app/styles.css'
import '../src/app/emboss.css'
import '../src/features/workspace/workspace.css'

const query = new URLSearchParams(location.search)
const remote = query.has('remote')
const identity = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc' }
const temporary = '@temporary/%2Fprivate%2Ftmp/readme.md'
const target = { ...identity, transport: 'relay' as const, name: '验收设备' }
const endpoint = remote ? { ...PREVIEW_ENDPOINT, httpBase: PREVIEW_ENDPOINT.httpBase + '/api/v1/endpoints/' + identity.machineId + '/proxy/', target } : PREVIEW_ENDPOINT
const reads: unknown[] = []
let missing = false
const resolve = (sessionId: string, input: string): WorkspaceReference => {
  const path = input.startsWith('file:') ? decodeURIComponent(new URL(input).pathname) : input
  if (path.startsWith('/outside/')) return { input, status: 'outside' }
  if (missing && (path.includes('/tmp/') || path.startsWith('@temporary/'))) return { input, status: 'missing' }
  const normalized = path.includes('/tmp/') || path.startsWith('@temporary/') ? temporary : 'README.md'
  return { input, status: 'resolved', kind: 'file', path: normalized, ...(remote ? { fileRef: { ...identity, sessionId, path: normalized } } : {}) }
}
const content = (path: string): SessionFilePreview => ({ path, kind: 'markdown', content: path.includes('README') ? '# 项目说明\n\n工作区 README 正文可以读取和复制。' : '# 临时报告\n\n临时报告正文可以读取和复制。\n\n' + '滚动核对行。\n\n'.repeat(25) })
const record = (value: unknown) => { reads.push(value); document.documentElement.dataset.reads = JSON.stringify(reads) }
const runtime = installPreviewRuntime(request => {
  if (request.method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { _meta: { fileLinks: { version: 1, scope: 'file', maxTtlSeconds: 300, purposes: ['resource', 'download'] } } } }
  if (request.method === '_monkeyai/workspace/resolve') return { sessionId: request.params.sessionId, items: request.params.paths.map((input: string) => resolve(request.params.sessionId, input)) }
  if (request.method === '_monkeyai/workspace/read') { record(request.params); return content(request.params.path) }
  if (request.method === '_monkeyai/files/link') {
    const ref = request.params.fileRef as DeviceFileRef
    const claims = { type: 'monkeyai.file-grant.v1', version: 1, purpose: request.params.purpose, session_id: ref.sessionId, path: ref.path, authorization: { server_id: ref.serverId, owner_user_id: ref.userId, machine_id: ref.machineId } }
    const payload = btoa(JSON.stringify(claims)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
    const grant = 'fg1.' + payload + '.' + 'A'.repeat(86)
    return { fileRef: ref, url: endpoint.httpBase + 'files/' + grant + '/' + ref.path.split('/').map(encodeURIComponent).join('/'), expires_at: new Date(Date.now() + 60_000).toISOString(), expires_in: 60 }
  }
  return {}
})
const browserHost = createBrowserHost()
window.monkeyai = { ...browserHost, kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => endpoint,
  files: { preview: async link => { record(link.fileRef); return content(link.fileRef.path) }, chooseSave: async () => null, save: async () => {}, cancel: async () => {}, media: async () => { throw new Error('本夹具不读取媒体') }, releaseMedia: async () => {} },
}
document.documentElement.classList.toggle('dark', query.has('dark'))
installSelectScope()
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { connect, setHandlers, disconnect } = await import('../src/services/acp')
const { applyMessage, applyUpdate, emptyView } = await import('../src/features/sessions/transcript')
const { AssistantMessage } = await import('../src/features/sessions/AssistantMessage')
const { FileViewer } = await import('../src/features/workspace/FileViewer')
const { useWorkspacePanel } = await import('../src/features/workspace/store')
await connect()
const scope = { accountId: 'file-entry-fixture', sessionId: 'source' }
const ids = { nextId: () => 'a', now: () => 1 }
const files: [] = []
const calls = {
  read: { id: 'read', name: 'Read', title: 'Read /tmp/readme.md', status: 'completed' as const, input: { file_path: '/tmp/readme.md' } },
  outside: { id: 'outside', name: 'Read', title: 'Read /outside/private.md', status: 'completed' as const, input: { file_path: '/outside/private.md' } },
  workspace: { id: 'workspace', name: 'Read', title: 'Read /repo/README.md', status: 'completed' as const, input: { file_path: '/repo/README.md' } },
}
const parts: MessagePart[] = [{ type: 'tool_call', toolCallId: 'read' }, { type: 'tool_call', toolCallId: 'outside' }, { type: 'tool_call', toolCallId: 'workspace' }]
function Preview() {
  const [view, setView] = useState(() => emptyView('source', '/repo'))
  const [history, setHistory] = useState(false)
  const selected = useWorkspacePanel(state => state.views[scope.accountId + ':' + scope.sessionId]?.files)
  useEffect(() => { setHandlers({
    onUpdate: update => setView(current => applyUpdate(current, update, ids)),
    onMessage: message => setView(current => applyMessage(current, message)),
    onSessionState() {}, onPermission: async () => ({ outcome: { outcome: 'cancelled' } }), onQuestion: async () => ({ cancelled: true }),
    onRequestCancelled() {}, onDisconnect() {}, onConfigChanged() {},
  }) }, [])
  const open = useCallback<OpenWorkspaceFile>((path, options) => {
    document.documentElement.dataset.openCount = String(Number(document.documentElement.dataset.openCount ?? 0) + 1)
    useWorkspacePanel.getState().selectFile(scope, { source: 'workspace', path, mode: options?.mode ?? 'preview', fileRef: options?.fileRef, origin: options?.origin })
  }, [])
  const send = () => {
    setHistory(false)
    const contents = [{ type: 'text', text: '查看文件' }, { type: 'resource_link', name: 'readme.md', uri: 'file:///tmp/readme.md' }, { type: 'resource_link', name: 'README.md', uri: 'file:///repo/README.md' }]
    contents.forEach((content, updateIndex) => runtime.notify('session/update', { sessionId: 'source', update: { sessionUpdate: 'agent_message_chunk', content }, _meta: { messageId: 'a', eventSeq: 10, updateIndex } }))
  }
  return <main className="p-6" style={{ maxWidth: 1200, margin: 'auto' }}>
    <div className="flex flex-wrap gap-3 mb-4">
      <button onClick={send}>发送附件</button>
      <button onClick={() => { setHistory(true); view.messages.forEach(message => runtime.notify('_monkeyai/session/message', { sessionId: 'source', message: JSON.parse(JSON.stringify(message)), toolCalls: {}, eventSeq: 11 })) }}>历史重开</button>
      <button onClick={() => { missing = true }}>删除临时文件</button>
      <button onClick={() => disconnect()}>断开连接</button>
      <input aria-label="兼容输入" placeholder="输入检查" className="border rounded px-2" />
    </div>
    <section data-tool-entry><AssistantMessage sessionId="source" cwd="/repo" parts={parts} toolCalls={calls} running streaming files={files} onOpenWorkspaceFile={open} /></section>
    <section data-attachments className="my-4">{view.messages.map(message => <AssistantMessage key={message.id + history} sessionId="source" cwd="/repo" parts={message.parts} toolCalls={{}} running={!history} streaming={!history} completed={history} files={files} onOpenWorkspaceFile={open} />)}</section>
    <section data-preview className="workspace-panel border rounded" style={{ height: 320, minWidth: 0 }}>{selected && <FileViewer scope={scope} file={selected} cwd="/repo" active />}</section>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
