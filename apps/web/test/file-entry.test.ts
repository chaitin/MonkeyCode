/**
 * [INPUT]: 真实消息 reducer、助手组件、文件验证协调器和可控执行设备应答。
 * [OUTPUT]: 验证执行记录临时文件、附件实时与历史入口、身份、重复通知、点击再验证、拖选、删除和迟到响应隔离。
 * [POS]: 两个文件入口的接线回归；只替换传输与无关媒体组件，不跳过文件验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { ClientContext, SessionNotification } from '@agentclientprotocol/sdk'
import type { MessagePart, WorkspaceReference } from '@monkeyai/protocol'
import { applyUpdate, emptyView } from '../src/features/sessions/transcript.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const sourceLoader = createSourceLoader({})
const { ClientFileReferences } = sourceLoader.load(sourceLoader.source('services/acp/file-references.ts')) as typeof import('../src/services/acp/file-references')
const identity = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc' }
const temporary = '@temporary/%2Fprivate%2Ftmp/readme.md'
const names: Record<string, string> = { 'files.reference.open': '查看文件', 'files.reference.missing': '文件不存在或已被删除', 'files.reference.outside': '工作区之外', 'files.reference.unavailable': '文件暂不可用' }

async function fixture(t: TestContext) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const requests: { sessionId: string; paths: string[] }[] = []
  const opened: unknown[][] = []
  let state: 'resolved' | 'missing' = 'resolved'
  let freeze = false
  let release: (() => void) | undefined
  const references = new ClientFileReferences()
  const resolve = (sessionId: string, input: string): WorkspaceReference => {
    const path = input.startsWith('file:') ? decodeURIComponent(new URL(input).pathname) : input
    if (path.startsWith('/outside/')) return { input, status: 'outside' }
    if (state === 'missing' && path.startsWith('/tmp/')) return { input, status: 'missing' }
    const normalized = path.startsWith('/tmp/') ? temporary : 'README.md'
    return { input, status: 'resolved', kind: 'file', path: normalized, fileRef: { ...identity, sessionId, path: normalized } }
  }
  const agent = { request: async (_method: string, params: { sessionId: string; paths: string[] }) => {
    requests.push(params)
    if (freeze) { freeze = false; await new Promise<void>(done => { release = done }) }
    return { sessionId: params.sessionId, items: params.paths.map(input => resolve(params.sessionId, input)) }
  } } as unknown as ClientContext
  references.attach(agent, { httpBase: 'http://127.0.0.1:1', token: 'fixture', target: { ...identity, transport: 'relay', name: '执行设备' } })
  const pass = ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    '@/services/acp': { onConnection: () => () => {}, connect: () => assert.fail('显示文件不得发起重连') },
    '@/services/acp/file-references': { clientFileReferences: references },
    '@hugeicons/react': { HugeiconsIcon: () => React.createElement('svg') },
    '@hugeicons/core-free-icons': new Proxy({}, { get: (_, name) => String(name) }),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => names[key] ?? key }) },
    'markstream-react': { InlineCodeNode: () => null, LinkNode: () => null },
    '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => React.createElement('p', null, text) },
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    './ActivityViewport': { ActivityViewport: pass },
    './ExecutionReveal': { ExecutionReveal: pass },
    './generation-copy': { useGenerationCopy: () => (_key: string, fallback: string) => fallback },
    './generated-image': { isImageGeneration: () => false, isPendingImageGeneration: () => false },
    './generated-video': { isVideoGeneration: () => false, isPendingVideoGeneration: () => false },
    './GeneratedImage': { GeneratedImage: () => null },
    './GeneratedImageRow': { GeneratedImageRow: pass },
    './GeneratedVideo': { GeneratedVideo: () => null, GeneratingVideo: () => null },
    './SubagentStep': { SubagentStep: () => null },
    './CompactionNotice': { CompactionNotice: () => null },
    './ErrorNotice': { ErrorNotice: () => null },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: () => null },
  })
  const { AssistantMessage } = loader.load(loader.source('features/sessions/AssistantMessage.tsx')) as typeof import('../src/features/sessions/AssistantMessage')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const settle = () => React.act(async () => { await new Promise(done => setTimeout(done, 60)) })
  const render = async (parts: MessagePart[], toolCalls: Record<string, any> = {}, extra: Record<string, unknown> = {}) => {
    await React.act(async () => root.render(React.createElement(AssistantMessage, {
      sessionId: 'source', cwd: '/repo', parts, toolCalls, running: true, streaming: true,
      onOpenWorkspaceFile: (...args: unknown[]) => { opened.push(args) }, ...extra,
    })))
    await settle()
  }
  const click = async (button: Element, detail = 1) => {
    await React.act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail })) })
    await settle()
  }
  t.after(async () => { references.detach(); await React.act(async () => root.unmount()); dom.close() })
  return { container, requests, opened, render, click, settle, missing: () => { state = 'missing' }, freeze: () => { freeze = true }, release: () => { assert.ok(release); release() } }
}

test('执行记录经设备验证打开临时文件，外部文件和临时目录不扩大入口，拖选不误开', async t => {
  const f = await fixture(t)
  await f.render([{ type: 'tool_call', toolCallId: 'read' }, { type: 'tool_call', toolCallId: 'outside' }, { type: 'tool_call', toolCallId: 'workspace' }, { type: 'tool_call', toolCallId: 'glob' }], {
    read: { id: 'read', name: 'Read', status: 'completed', input: { file_path: '/tmp/readme.md' } },
    outside: { id: 'outside', name: 'Read', status: 'completed', input: { file_path: '/outside/private.md' } },
    workspace: { id: 'workspace', name: 'Read', status: 'completed', input: { file_path: '/repo/README.md' } },
    glob: { id: 'glob', name: 'Glob', status: 'completed', input: { path: '/tmp/' } },
  })
  const button = f.container.querySelector<HTMLButtonElement>('button[aria-label="查看文件: /tmp/readme.md"]')!
  assert.ok(button, '临时文件必须经过真实 ToolStep 到验证组件的入口')
  assert.equal(f.container.querySelector('button[aria-label*="/outside/"]'), null)
  const workspaceButton = f.container.querySelector('button[aria-label="查看文件: README.md"]')
  assert.equal(workspaceButton?.getAttribute('title')?.split(String.fromCharCode(10))[0], 'README.md', '工作区内路径仍保持相对路径提示')
  assert.ok(!f.requests.flatMap(request => request.paths).includes('/tmp/'), '不向临时目录扩展浏览和搜索')
  const range = document.createRange()
  range.selectNodeContents(button)
  document.getSelection()!.addRange(range)
  const count = f.requests.length
  await f.click(button)
  assert.equal(f.requests.length, count)
  assert.equal(f.opened.length, 0)
  await f.click(button, 0)
  assert.equal(f.opened.length, 1, '键盘不受已有选区影响')
  assert.deepEqual(f.opened[0], ['/private/tmp/readme.md', { fileRef: { ...identity, sessionId: 'source', path: temporary }, kind: 'file', origin: { sessionId: 'source', cwd: '/repo' }, position: undefined }])
  document.getSelection()!.removeAllRanges()
  f.missing()
  await f.click(button)
  assert.equal(f.opened.length, 1, '点击再验证不能打开已删除文件')
  assert.equal(f.container.querySelector('button[aria-label*="/tmp/readme.md"]'), null)
})

test('同一事件的两个附件实时与历史均独立显示，普通文字不变成链接且附件不收入过程折叠', async t => {
  const f = await fixture(t)
  const ids = { nextId: () => 'a', now: () => 1 }
  let view = emptyView('source', '/repo')
  const contents = [
    { type: 'text', text: '查看文件' },
    { type: 'resource_link', name: 'readme.md', uri: 'file:///tmp/readme.md' },
    { type: 'resource_link', name: 'README.md', uri: 'file:///repo/README.md', _meta: { fileRef: { ...identity, sessionId: 'source', path: 'README.md' } } },
  ]
  const updates = contents.map((content, index) => ({ sessionId: 'source', update: { sessionUpdate: 'agent_message_chunk', content }, _meta: { messageId: 'a', eventSeq: 7, updateIndex: index } } as SessionNotification))
  for (const update of updates) view = applyUpdate(view, update, ids)
  view = applyUpdate(view, updates[2], ids)
  assert.deepEqual(view.messages[0].parts.map(part => part.type), ['text', 'file', 'file'])
  assert.deepEqual(view.messages[0].parts[2], { type: 'file', name: 'README.md', uri: 'file:///repo/README.md', fileRef: { ...identity, sessionId: 'source', path: 'README.md' } })
  const parts = [...view.messages[0].parts, { type: 'text' as const, text: '后续说明' }]
  for (const history of [false, true]) {
    await f.render(JSON.parse(JSON.stringify(parts)), {}, { key: String(history), completed: history, running: !history, streaming: !history })
    assert.equal(f.container.querySelectorAll('.markdown-file-row button').length, 2)
    assert.ok([...f.container.querySelectorAll('.markdown-file-row button')].every(button => !button.closest('.completed-reply-history-panel')), '每个附件都在折叠区之外')
    assert.equal([...f.container.querySelectorAll('button')].some(button => button.textContent === '查看文件'), false)
  }
  const first = f.container.querySelector('.markdown-file-row button')!
  f.missing()
  await f.click(first)
  assert.equal(f.opened.length, 0)
  assert.match(f.container.textContent!, /文件不存在或已被删除.*file:\/\/\/tmp\/readme.md/)
})

test('临时文件点击的迟到应答不能打开已切换会话', async t => {
  const f = await fixture(t)
  const parts: MessagePart[] = [{ type: 'file', name: 'readme.md', uri: 'file:///tmp/readme.md' }]
  await f.render(parts)
  f.freeze()
  await f.click(f.container.querySelector('button')!)
  await f.render(parts, {}, { sessionId: 'new-source', cwd: '/new-project' })
  f.release()
  await f.settle()
  assert.equal(f.opened.length, 0)
  await f.click(f.container.querySelector('button')!)
  assert.equal(f.opened.length, 1)
  assert.equal((f.opened[0][1] as any).origin.sessionId, 'new-source')
  assert.equal((f.opened[0][1] as any).fileRef.sessionId, 'new-source')
})
