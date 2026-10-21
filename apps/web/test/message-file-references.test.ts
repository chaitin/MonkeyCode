/**
 * [INPUT]: 消息文件适配器、实际 React 生命周期与可控 ACP 连接事件。
 * [OUTPUT]: 验证来源会话传递、断线不自动重连，以及重连后的验证恢复。
 * [POS]: 会话正文到元数据服务、工作区打开回调的接线回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { MarkdownFiles } from '../src/shared/markdown/MarkdownFile'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

test('message files bind source identity and never start a new connection when disconnected', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let available = true
  let notify!: (available: boolean) => void
  const invalidated: string[] = [], requests: unknown[] = [], opened: unknown[] = []
  const loader = createSourceLoader({
    '@/services/acp': { connect: () => assert.fail('rendering must not connect'), onConnection: (listener: typeof notify) => { notify = listener; return () => {} } },
    '@/services/acp/file-references': { clientFileReferences: {
      invalidate: (sessionId: string) => invalidated.push(sessionId),
      resolveCurrent: async (...args: unknown[]) => { if (!available) throw new Error('runtime_unavailable'); requests.push(args); return { input: 'src/a.ts', status: 'resolved', path: 'src/a.ts', kind: 'file' } },
    } },
  })
  const { useMessageFiles } = loader.load(loader.source('features/sessions/useMessageFiles.ts')) as typeof import('../src/features/sessions/useMessageFiles')
  let adapter!: MarkdownFiles
  const files = [
    { path: '/child/project/src/a.ts', operation: 'updated' as const, toolCallId: 'write', messageId: 'earlier-reply' },
    { path: 'src/a.ts', operation: 'updated' as const, toolCallId: 'write', messageId: 'earlier-reply' },
    { path: '/other/project/private.ts', operation: 'updated' as const, toolCallId: 'write', messageId: 'earlier-reply' },
    { path: 'deleted.ts', operation: 'deleted' as const, toolCallId: 'delete', messageId: 'earlier-reply' },
  ]
  const open = (...args: unknown[]) => { opened.push(args) }
  function Message() { adapter = useMessageFiles('child', '/child/project', files, false, open)!; return null }
  const container = document.createElement('div')
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Message)))
  assert.deepEqual(adapter.paths, ['src/a.ts'])
  const result = await adapter.resolve('src/a.ts')
  assert.deepEqual(requests, [['child', 'src/a.ts', undefined]])
  assert.equal(result.status, 'resolved')
  if (result.status === 'resolved') adapter.open(result, { line: 3, column: 2 })
  assert.deepEqual(opened, [['src/a.ts', { fileRef: undefined, kind: 'file', origin: { sessionId: 'child', cwd: '/child/project' }, position: { line: 3, column: 2 }, mode: 'content' }]])
  available = false
  await React.act(async () => notify(false))
  await assert.rejects(adapter.resolve('src/a.ts'), /runtime_unavailable/)
  // A newly mounted history row has not received the disconnect event either.
  await React.act(async () => root.render(React.createElement(Message, { key: 'new-history-row' })))
  await assert.rejects(adapter.resolve('src/a.ts'), /runtime_unavailable/)
  available = true
  await React.act(async () => notify(true))
  await adapter.resolve('src/a.ts', true)
  assert.deepEqual(requests.at(-1), ['child', 'src/a.ts', true])
  assert.deepEqual(invalidated, ['child', 'child'])
})
