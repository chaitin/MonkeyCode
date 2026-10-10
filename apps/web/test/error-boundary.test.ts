/**
 * [INPUT]: 依赖 React、隔离 DOM 与共享源码加载器，加载真实错误边界组件。
 * [OUTPUT]: 验证异常隔离、手动重试、重置键恢复和助手消息纯文本回退。
 * [POS]: test 的错误边界回归入口；共享加载器提供源码路径和依赖替身。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)

function mount(t: any) {
  const dom = createMarkdownDom()
  const { createRoot } = require('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  // 边界接住的错误 React 会打到 console.error；测试里静音，只看界面结果
  const root = createRoot(container, { onCaughtError: () => {} })
  t.after(async () => {
    await React.act(async () => root.unmount())
    dom.close()
  })
  return { dom, root, container, render: (element: React.ReactNode) => React.act(async () => root.render(element)) }
}

test('a throwing child is contained, the fallback can retry, and changed reset keys clear the error', async (t) => {
  const { render, container } = mount(t)
  const loader = createSourceLoader({})
  const { ErrorBoundary } = loader.load(loader.source('shared/ErrorBoundary.tsx'))
  let shouldThrow = true
  const caught: string[] = []
  function Child() {
    if (shouldThrow) throw new Error('markdown exploded')
    return React.createElement('p', { id: 'ok' }, 'rendered')
  }
  const tree = (key: number) =>
    React.createElement(ErrorBoundary, {
      resetKeys: [key],
      onError: (error: Error) => caught.push(error.message),
      fallback: (error: Error, reset: () => void) => React.createElement('div', { role: 'alert' }, error.message, React.createElement('button', { onClick: reset }, 'retry')),
    }, React.createElement(Child))

  await render(tree(1))
  assert.equal(container.querySelector('[role="alert"]')!.textContent, 'markdown explodedretry')
  assert.deepEqual(caught, ['markdown exploded'])
  assert.equal(container.querySelector('#ok'), null)

  // 内容没变时重试仍然失败，边界必须再次接住而不是冒泡
  await React.act(async () => container.querySelector('button')!.click())
  assert.ok(container.querySelector('[role="alert"]'))
  assert.equal(caught.length, 2)

  shouldThrow = false
  await React.act(async () => container.querySelector('button')!.click())
  assert.equal(container.querySelector('#ok')!.textContent, 'rendered')

  shouldThrow = true
  await render(tree(1))
  assert.ok(container.querySelector('[role="alert"]'))
  shouldThrow = false
  await render(tree(2))
  assert.equal(container.querySelector('#ok')!.textContent, 'rendered', 'a changed reset key re-renders the children')
})

test('an assistant message that fails to render degrades to its plain text and offers a retry', async (t) => {
  const { render, container } = mount(t)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@monkeyai/ui/components/button': { Button: ({ children, onClick }: any) => React.createElement('button', { onClick }, children) },
  })
  const { AssistantMessageBoundary, plainText } = loader.load(loader.source('features/sessions/AssistantMessageBoundary.tsx'))
  const parts = [
    { type: 'thought', text: 'hidden reasoning' },
    { type: 'text', text: 'first paragraph' },
    { type: 'tool_call', toolCallId: 'call-1' },
    { type: 'text', text: 'second paragraph' },
  ]
  assert.equal(plainText(parts), 'first paragraph\n\nsecond paragraph')
  let broken = true
  function Markdown() {
    if (broken) throw new Error('mermaid parse error')
    return React.createElement('article', null, 'rich')
  }
  const tree = (streaming: boolean) => React.createElement(AssistantMessageBoundary, { messageId: 'a1', parts, streaming }, React.createElement(Markdown))
  await render(tree(true))
  const alert = container.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /session\.renderFailed message=mermaid parse error/)
  assert.equal(container.querySelector('pre')!.textContent, 'first paragraph\n\nsecond paragraph')
  // 流式结束是 resetKeys 之一：最终内容到齐后自动再渲染一次
  broken = false
  await render(tree(false))
  assert.equal(container.querySelector('article')!.textContent, 'rich')
  assert.equal(container.querySelector('[role="alert"]'), null)
  broken = true
  await render(tree(false))
  await render(tree(false))
  assert.ok(container.querySelector('[role="alert"]'))
  broken = false
  await React.act(async () => container.querySelector('button')!.click())
  assert.equal(container.querySelector('article')!.textContent, 'rich')
})
