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
  assert.ok([...container.querySelectorAll('.tool-text')].at(-1)?.textContent === 'head')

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
  assert.equal([...container.querySelectorAll('.tool-text')].at(-1)?.textContent, 'head and the rest of the output')
  assert.equal(call.output, 'head', 'the projection keeps only the preview')
})
