import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { CanvasDocument, CanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const image = (id: string, x = 5000): CanvasNode => ({ id, type: 'image', source: `assets/images/${id}.png`, x, y: 100, width: 300, height: 220, zIndex: 0 })
const text = (id: string, content = '分镜正文'): CanvasNode => ({ id, type: 'text', content, textRole: 'storyboard', x: 5000, y: 100, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 })
const documentOf = (nodes: CanvasNode[], id = 'canvas'): CanvasDocument => ({ id, schemaVersion: 1, title: '画布', nodes, createdAt: 1, updatedAt: 1 })

async function setup(t: { after(fn: () => Promise<void>): void }, initial = documentOf([image('old')])) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({})
  const { CanvasRecentResults } = loader.load(loader.source('features/design-canvas/CanvasRecentResults.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const calls: string[] = [], reveals: string[] = []
  const props = { document: initial, activeGroupId: undefined as string | undefined, offset: { x: 0, y: 0 }, scale: 1, size: { width: 1000, height: 700 }, onLocate: (id: string) => calls.push(id), followTextResults: false, onReveal: (id: string) => reveals.push(id) }
  const render = () => React.act(async () => root.render(React.createElement(CanvasRecentResults, props)))
  await render()
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(button => button.textContent === label || button.getAttribute('aria-label') === label)
    assert.ok(button, label)
    await React.act(async () => button.click())
  }
  return { container, props, calls, reveals, render, click }
}

test('offscreen new results offer explicit location without stealing the viewport, including tiny overview results', async t => {
  const f = await setup(t)
  assert.equal(f.container.querySelector('[role="status"]'), null, '初次读取旧作品不伪报新增')
  f.props.document = documentOf([image('old'), image('new')])
  await f.render()
  assert.match(f.container.textContent!, /有 1 处新增结果/)
  assert.deepEqual(f.calls, [], '新增节点不能自动平移或抢走正在看的位置')
  await f.click('定位新增结果')
  assert.deepEqual(f.calls, ['new'])
  f.props.offset = { x: -4900, y: 0 }
  await f.render()
  assert.equal(f.container.querySelector('[role="status"]'), null, '足够可见时不遮挡画布')
  f.props.offset = { x: 0, y: 100 }; f.props.scale = 0.03
  await f.render()
  assert.ok(f.container.querySelector('[role="status"]'), '全图缩小到不可读不能算结果已被看见')
  await f.click('关闭新增结果提示')
  assert.equal(f.container.querySelector('[role="status"]'), null)
})

test('collected members deduplicate to their visible group and stay locatable across scopes', async t => {
  const f = await setup(t)
  const group: CanvasNode = { id: 'roles', type: 'group', title: '角色图', x: 3000, y: 100, width: 300, height: 220, zIndex: 2 }
  f.props.document = documentOf([image('old'), { ...image('cat'), groupId: group.id }, { ...image('girl'), groupId: group.id }, group])
  await f.render()
  assert.match(f.container.textContent!, /有 1 处新增结果/)
  await f.click('定位新增结果')
  assert.deepEqual(f.calls, [group.id], '应定位可见收纳卡而非主画布不可见的成员')
  f.props.activeGroupId = group.id
  f.props.offset = { x: -4900, y: 0 }
  await f.render()
  assert.equal(f.container.querySelector('[role="status"]'), null, '进入组且成员可见时不反复提示父组')
  f.props.activeGroupId = 'another-group'
  await f.render()
  assert.ok(f.container.querySelector('[role="status"]'), '其他层级里的新增结果仍有找回入口')
})

test('agent-generated text is revealed once when ready and follows collection without changing selection', async t => {
  const f = await setup(t, documentOf([text('old')]))
  f.props.followTextResults = true
  await f.render()
  assert.deepEqual(f.reveals, [], '旧文稿和恢复会话不自动跳转')
  f.props.document = documentOf([text('old'), text('new', '')])
  await f.render()
  assert.deepEqual(f.reveals, [], '空占位不定位')
  f.props.document = documentOf([text('old'), text('new')])
  await f.render()
  assert.deepEqual(f.reveals, ['new'])
  f.props.offset = { x: 10, y: 10 }
  await f.render()
  assert.deepEqual(f.reveals, ['new'], '用户平移不触发再次抢镜头')
  const group: CanvasNode = { id: 'shots', type: 'group', x: 3000, y: 100, width: 300, height: 220, zIndex: 3 }
  f.props.document = documentOf([text('old'), { ...text('new'), groupId: group.id }, group])
  await f.render()
  assert.deepEqual(f.reveals, ['new', group.id], '收纳后定位主画布可见的分镜组')
  assert.deepEqual(f.calls, [], '自动呈现和用户主动选择使用不同回调')
  f.props.followTextResults = false
  f.props.document = documentOf([text('old'), text('next')])
  await f.render()
  assert.deepEqual(f.reveals, ['new', group.id], '手动编辑或操作期间只保留定位提示')
})

test('visible generated text does not move the camera and offscreen batches reveal only the latest target', async t => {
  const f = await setup(t)
  f.props.followTextResults = true
  f.props.document = documentOf([image('old'), { ...text('visible'), x: 100 }])
  await f.render()
  assert.deepEqual(f.reveals, [])
  f.props.document = documentOf([image('old'), text('first'), text('last')])
  await f.render()
  assert.deepEqual(f.reveals, ['last'])
})

test('empty placeholders wait for real content and deletion, dismissal or document switches clear stale hints', async t => {
  const f = await setup(t)
  const blank = { ...image('new'), empty: true } as CanvasNode
  f.props.document = documentOf([image('old'), blank])
  await f.render()
  assert.equal(f.container.querySelector('[role="status"]'), null)
  f.props.document = documentOf([image('old'), image('new')])
  await f.render()
  assert.ok(f.container.querySelector('[role="status"]'))
  f.props.document = documentOf([image('old')])
  await f.render()
  assert.equal(f.container.querySelector('[role="status"]'), null)
  f.props.document = documentOf([image('another')], 'other-canvas')
  await f.render()
  assert.equal(f.container.querySelector('[role="status"]'), null)
})
