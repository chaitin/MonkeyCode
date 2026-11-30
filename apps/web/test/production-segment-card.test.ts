/**
 * [INPUT]: 分组卡片、旧片段数据和桌面基础词表。
 * [OUTPUT]: 验证旧片段组只保留进入组内的入口。
 * [POS]: 兼容历史片段组的桌面回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test, { before } from 'node:test'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

for (const populated of [false, true]) test(`group cards expose only navigation, never production callbacks: populated=${populated}`, async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { CanvasGroupCard } = loader.load(loader.source('features/design-canvas/CanvasGroupCard.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  let entered = 0, productionCalls = 0
  const production = () => { productionCalls++ }
  await React.act(async () => mount.render(React.createElement(CanvasGroupCard, {
    node: { id: 'clip', type: 'group', title: '已改名的片段', width: 300, height: 220 },
    members: populated ? [{ id: 'video', type: 'video', title: '已有视频', source: 'assets/videos/saved.mp4' }] : [],
    onEnter: () => { entered++ },
    // Previously saved callers cannot restore deleted controls by passing old props.
    onGenerateVideo: production, onMakeVideo: production, onReviseVideo: production,
    onSegmentAction: production, onSourceChanges: production,
    segmentAction: { label: '生成此片段', status: '待制作' },
  })))
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')]
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0]!.textContent, '进入分组')
  assert.equal(container.querySelector('.design-canvas-group-actions'), null)
  await React.act(async () => buttons[0]!.click())
  assert.equal(entered, 1)
  assert.equal(productionCalls, 0)
})
