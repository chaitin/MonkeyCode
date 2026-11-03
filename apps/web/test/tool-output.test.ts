/**
 * [INPUT]: 真实工具详情、截断投影与按调用区分的全文读取替身。
 * [OUTPUT]: 验证独立结果和合并技术记录均按需读取全文、不改投影，失败可重试。
 * [POS]: 工具全文补读的组件回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

// 运行时只把工具输出的头部放进投影；卡片展开后按需读取全文，全文留在组件里，不进 store。

test('a truncated tool output shows its full length and loads the complete text on demand without touching the call', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const requests: unknown[] = []
  let fail = false
  const loader = createSourceLoader({
    react: React,
    'react/jsx-runtime': await import('react/jsx-runtime'),
    'react-i18next': fakeTranslation(),
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    '@/services/browser': { browserOperation: async () => null, browserArtifact: async () => null, browserState: async () => ({ opens: [] }), onBrowserState: () => () => {} },
    '@/services/host': { host: { kind: 'electron', browserControl: { resolveOpen: async () => {} } } },
    '@/entities/account/store': { useAuth: () => 'account1' },
    './output': {
      fetchToolOutput: async (sessionId: string, toolCallId: string) => {
        requests.push([sessionId, toolCallId])
        if (fail) throw new Error('offline')
        return 'head and the rest of the output'
      },
    },
  })
  const { ToolDetails } = loader.load(loader.source('entities/tool-call/ToolDetails.tsx'))
  const call = { id: 'call-1', name: 'Bash', title: 'Bash', kind: 'execute', status: 'completed', input: { command: 'cat big.log' }, output: 'head', outputTruncated: true, outputLength: 120_000 }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
    dom.close()
  })
  const render = (props: Record<string, unknown>) => React.act(async () => root.render(React.createElement(ToolDetails, { call, cwd: '/w', ...props })))
  const status = () => container.querySelector('.tool-truncated')
  const button = () => [...container.querySelectorAll('button')].find((element) => element.textContent === 'tools.loadFullOutput')

  // 没有会话上下文（例如审批卡片）只提示截断，没有加载入口
  await render({})
  assert.ok(status()?.textContent?.includes('tools.outputTruncated count=120000'))
  assert.equal(button(), undefined)
  assert.ok(container.querySelector('.tool-result-details .tool-text')?.textContent === 'head')

  // 有会话时可以加载全文：只请求一次，全文替换预览，提示消失，call 对象本身不变
  await render({ sessionId: 's' })
  fail = true
  await React.act(async () => button()!.click())
  assert.deepEqual(requests, [['s', 'call-1']])
  assert.ok(status()?.textContent?.includes('tools.loadFullOutputFailed'))
  fail = false
  await React.act(async () => button()!.click())
  assert.equal(requests.length, 2)
  assert.equal(status(), null)
  assert.equal(container.querySelector('.tool-result-details .tool-text')?.textContent, 'head and the rest of the output')
  assert.equal(call.output, 'head', 'the projection keeps only the preview')
})

test('merged call records load the parent once, retry failures and isolate late responses and new previews', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const requests: { sessionId: string; toolCallId: string; resolve: (output: string) => void; reject: (error: Error) => void }[] = []
  const loader = createSourceLoader({
    react: React,
    'react/jsx-runtime': await import('react/jsx-runtime'),
    'react-i18next': fakeTranslation(),
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    './BrowserToolDetails': { BrowserToolDetails: () => null },
    './output': { fetchToolOutput: (sessionId: string, toolCallId: string) => new Promise<string>((resolve, reject) => {
      requests.push({ sessionId, toolCallId, resolve, reject })
    }) },
  })
  const { ToolDetails } = loader.load(loader.source('entities/tool-call/ToolDetails.tsx'))
  const child = { id: 'child', name: 'Bash', title: 'Bash', status: 'completed', input: { command: 'pwd' }, output: '/workspace' }
  const parent = { id: 'parent', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', input: { code: 'original-script' }, output: 'parent-preview', outputTruncated: true, outputLength: 120_000 }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
    dom.close()
  })
  const render = (sessionId: string, recordCall = parent) => React.act(async () => root.render(React.createElement(ToolDetails, { call: child, recordCall, sessionId })))
  const technical = () => container.querySelector<HTMLDetailsElement>('.tool-call-details')!
  const load = () => technical().querySelector<HTMLButtonElement>('.tool-truncated button')!
  const record = () => technical().querySelector('.tool-section:last-child pre')!.textContent!
  await render('source')
  technical().open = true
  assert.equal(requests.length, 0, '打开技术记录不自动加载完整输出')
  assert.equal(container.querySelectorAll('.tool-call-details').length, 1)
  assert.equal(container.querySelectorAll('.tool-truncated').length, 1, '父调用只有一个全文加载入口')
  await React.act(async () => load().click())
  assert.deepEqual(requests.map(({ sessionId, toolCallId }) => [sessionId, toolCallId]), [['source', 'parent']])
  await React.act(async () => requests[0].reject(new Error('offline')))
  assert.ok(technical().textContent?.includes('tools.loadFullOutputFailed'))
  await React.act(async () => load().click())
  const next = { ...parent, id: 'parent-next', output: 'next-preview' }
  await render('next-session', next)
  assert.equal(technical().open, true)
  assert.ok(record().includes('next-preview'))
  assert.equal(requests.length, 2, '来源变化不自动重放加载')
  await React.act(async () => load().click())
  await React.act(async () => requests[1].resolve('STALE_PARENT_FULL'))
  assert.ok(!record().includes('STALE_PARENT_FULL'), '迟到的旧会话返回不能串进新记录')
  const fullOutput = JSON.stringify({ output: '/workspace', diagnostics: 'LATEST_PARENT_FULL' })
  await React.act(async () => requests[2].resolve(fullOutput))
  const parsed = JSON.parse(record())
  assert.equal(parsed.call.output, fullOutput)
  assert.equal(parsed.call.outputTruncated, false)
  assert.equal(parsed.operation.id, 'child')
  assert.equal(parsed.operation.input.command, 'pwd')
  assert.equal(technical().querySelector('.tool-truncated'), null)
  assert.equal(parent.output, 'parent-preview')
  assert.equal(next.output, 'next-preview')
  await render('next-session', { ...next, outputLength: 140_000 })
  assert.ok(!record().includes('LATEST_PARENT_FULL'), '预览相同但全文长度变化也要丢弃旧全文')
  assert.ok(load())
  await render('next-session', { ...next, output: 'newer-preview' })
  assert.ok(record().includes('newer-preview'))
  assert.ok(!record().includes('LATEST_PARENT_FULL'), '同一调用新输出也不能沿用旧全文')
  assert.ok(load())
})
