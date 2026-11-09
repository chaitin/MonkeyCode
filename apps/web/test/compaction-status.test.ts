/**
 * [INPUT]: 依赖真实会话投影、压缩通知和提示组件。
 * [OUTPUT]: 验证一次上下文压缩只显示一条提示，期间插入消息也不重复。
 * [POS]: 会话压缩状态回归，不连接模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { SessionNotification } from '@agentclientprotocol/sdk'
import { applyUpdate, emptyView } from '../src/features/sessions/transcript.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('一次压缩从开始到结束只保留一条提示', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createInstance } = await import('i18next')
  const i18n = createInstance()
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) },
    '@hugeicons/react': { HugeiconsIcon: (props: { className?: string; size?: number; 'aria-hidden'?: boolean }) => React.createElement('svg', { className: props.className, width: props.size, 'aria-hidden': props['aria-hidden'] }) },
    '@hugeicons/core-free-icons': { FileZipIcon: [] },
  })
  const resource = loader.load(loader.source('shared/i18n/locales/zh-CN.ts')).default
  await i18n.init({ lng: 'zh-CN', resources: { 'zh-CN': { translation: resource } } })
  const { CompactionNotice } = loader.load(loader.source('features/sessions/CompactionNotice.tsx'))
  const update = (status: string, id: string, meta: Record<string, unknown> = {}): SessionNotification => ({
    sessionId: 's',
    update: { sessionUpdate: 'compaction_update', compactionId: id, status, _meta: { kind: 'auto', ...meta } },
    _meta: { messageId: 'reply' },
  })
  const render = (view: ReturnType<typeof emptyView>) => renderToStaticMarkup(React.createElement(React.Fragment, null,
    ...view.messages.flatMap(message => message.parts.flatMap((part, index) => part.type === 'compaction'
      ? [React.createElement(CompactionNotice, { key: message.id + index, part })] : [])),
  ))
  let view = applyUpdate(emptyView('s', '/w'), update('in_progress', 'start'))
  assert.match(render(view), /开始压缩…/)
  assert.doesNotMatch(render(view), /已压缩|释放/)
  view = applyUpdate(view, update('completed', 'done', { tokensSaved: 41231 }))
  let html = render(view)
  assert.equal((html.match(/class="message-compaction"/g) ?? []).length, 1)
  assert.match(html, /上下文已压缩/)
  assert.match(html, /41,231/)
  assert.doesNotMatch(html, /开始压缩/)
  view = applyUpdate(view, update('in_progress', 'next-start'))
  view = applyUpdate(view, update('failed', 'next-failed'))
  html = render(view)
  assert.equal((html.match(/class="message-compaction"/g) ?? []).length, 2, '两次压缩各留一条结果')
  assert.match(html, /压缩失败/)
  assert.doesNotMatch(html, /开始压缩/)
  view = applyUpdate(view, update('in_progress', 'cancel-start'))
  view = applyUpdate(view, update('cancelled', 'cancel-done'))
  assert.match(render(view), /压缩已停止/)
})

test('压缩期间插入新消息也不追加第二条压缩提示', () => {
  const notification = (status: string, messageId: string): SessionNotification => ({
    sessionId: 's', update: { sessionUpdate: 'compaction_update', compactionId: status, status, _meta: { kind: 'auto' } },
    _meta: { messageId },
  })
  let view = applyUpdate(emptyView('s', '/w'), notification('in_progress', 'before'))
  view = applyUpdate(view, { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '继续' } }, _meta: { messageId: 'after' } })
  view = applyUpdate(view, notification('completed', 'after'))
  assert.equal(view.messages.length, 2)
  assert.deepEqual(view.messages[0].parts, [{ type: 'compaction', kind: 'auto' }])
  assert.deepEqual(view.messages[1].parts, [{ type: 'text', text: '继续' }])
})
