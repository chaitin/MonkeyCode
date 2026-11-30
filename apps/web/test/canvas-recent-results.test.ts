/**
 * [INPUT]: 当前画布结果、真实 DOM、桌面语言和视口回调。
 * [OUTPUT]: 验证分组位置计数、显式定位、消费提示和切换语言保留队列。
 * [POS]: 画布新增结果的交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { CanvasDocument, CanvasNode, TextCanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

const image = (id: string, x = 5000): CanvasNode => ({ id, type: 'image', source: `assets/images/${id}.png`, x, y: 100, width: 300, height: 220, zIndex: 0 })
const text = (id: string, content = '分镜正文'): TextCanvasNode => ({ id, type: 'text', content, textRole: 'storyboard', x: 5000, y: 100, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 })
const documentOf = (nodes: CanvasNode[], id = 'canvas'): CanvasDocument => ({ id, schemaVersion: 1, title: '画布', nodes, createdAt: 1, updatedAt: 1 })

async function setup(t: { after(fn: () => Promise<void>): void }, initial = documentOf([image('old')])) {
  const i18n = await initTestI18n('zh-CN', 'ar')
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
  return { container, props, calls, reveals, render, click, i18n }
}

test('internal storyboard and video records neither announce new results nor steal the manuscript viewport', async t => {
  const f = await setup(t)
  f.props.followTextResults = true
  for (const kind of ['storyboard', 'video'] as const) {
    const record: CanvasNode = { ...text(kind), type: 'text', sourceNodeId: 'old', production: { version: 2, id: kind, kind, revision: 0, sealed: false, source: { nodeId: 'old', content: '来源快照' }, jobs: [] } }
    f.props.document = documentOf([...f.props.document.nodes, record])
    await f.render()
    assert.equal(f.container.querySelector('[role="status"]'), null)
    assert.deepEqual(f.reveals, [])
  }
})

test('offscreen new results offer explicit location without stealing the viewport, including tiny overview results', async t => {
  const f = await setup(t)
  assert.equal(f.container.querySelector('[role="status"]'), null, '初次读取旧作品不伪报新增')
  f.props.document = documentOf([image('old'), image('new')])
  await f.render()
  assert.match(f.container.textContent!, /有 1 处新增结果/)
  assert.deepEqual(f.calls, [], '新增节点不能自动平移或抢走正在看的位置')
  f.props.scale = 0.03
  await f.render()
  assert.ok(f.container.querySelector('[role="status"]'), '全图缩小到不可读不能算结果已被看见')
  f.props.scale = 1
  await f.render()
  await f.click('定位新增结果')
  assert.deepEqual(f.calls, ['new'])
  f.props.offset = { x: -4900, y: 0 }
  await f.render()
  assert.equal(f.container.querySelector('[role="status"]'), null, '足够可见时不遮挡画布')
  f.props.offset = { x: 0, y: 100 }; f.props.scale = 0.03
  await f.render()
  assert.equal(f.container.querySelector('[role="status"]'), null, '已定位的结果不因缩小到不可读而复活')
  f.props.document = documentOf([image('old'), image('new'), image('later', 9000)])
  await f.render()
  await f.click('关闭新增结果提示')
  assert.equal(f.container.querySelector('[role="status"]'), null)
})

test('collected members deduplicate to their visible group and stay locatable across scopes', async t => {
  const f = await setup(t)
  const group: CanvasNode = { id: 'roles', type: 'group', title: '角色图', x: 3000, y: 100, width: 300, height: 220, zIndex: 2 }
  f.props.document = documentOf([image('old'), { ...image('cat'), groupId: group.id }, { ...image('girl'), groupId: group.id }, group])
  await f.render()
  assert.match(f.container.textContent!, /有 1 处新增结果/)
  assert.match(f.container.textContent!, /下一个：角色图/)
  await f.click('定位新增结果')
  assert.deepEqual(f.calls, ['girl'], '主动定位进入容器并对准该批最新结果')
  f.props.activeGroupId = group.id
  f.props.offset = { x: -4900, y: 0 }
  await f.render()
  assert.equal(f.container.querySelector('[role="status"]'), null, '进入组且成员可见时不反复提示父组')
  f.props.activeGroupId = 'another-group'
  f.props.offset = { x: 0, y: 0 }
  await f.render()
  assert.equal(f.container.querySelector('[role="status"]'), null, '已定位的结果不因切到其他容器而复活')
  f.props.document = documentOf([image('old'), { ...image('cat'), groupId: group.id }, { ...image('girl'), groupId: group.id }, group, image('later', 9000)])
  await f.render()
  assert.match(f.container.textContent!, /下一个：图片/, '其他容器里的后续新增结果仍有找回入口')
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

test('cross-container destinations stay in arrival order and are not reshuffled by the camera', async t => {
  const f = await setup(t)
  const roles: CanvasNode = { id: 'roles', type: 'group', title: '角色图', x: 8000, y: 100, width: 300, height: 220, zIndex: 1 }
  const scenes: CanvasNode = { id: 'scenes', type: 'group', title: '场景图', x: 12000, y: 100, width: 300, height: 220, zIndex: 1 }
  f.props.document = documentOf([image('old', 100), { ...image('cat', 8000), groupId: roles.id }, roles, { ...image('room', 12000), groupId: scenes.id }, scenes])
  await f.render()
  assert.match(f.container.textContent!, /有 2 处新增结果/)
  assert.match(f.container.textContent!, /下一个：场景图/)
  f.props.offset = { x: -7000, y: 0 }
  await f.render()
  assert.match(f.container.textContent!, /下一个：场景图/, '视野变化不能把按钮目标改成先出现的容器')
  await f.click('定位新增结果')
  assert.deepEqual(f.calls, ['room'])
  assert.match(f.container.textContent!, /下一个：角色图/)
  assert.doesNotMatch(f.container.textContent!, /场景图/)
  await f.click('定位新增结果')
  assert.deepEqual(f.calls, ['room', 'cat'])
  assert.equal(f.container.querySelector('[role="status"]'), null)
})

test('agent follow stays inside the current container', async t => {
  const f = await setup(t, documentOf([text('old')]))
  f.props.followTextResults = true
  f.props.activeGroupId = 'current'
  f.props.document = documentOf([text('old'), text('outside')])
  await f.render()
  assert.deepEqual(f.reveals, [], '其他容器的新文稿不能把用户拽出当前容器')
  assert.match(f.container.textContent!, /下一个：分镜/)
  f.props.document = documentOf([text('old'), { ...text('inside', '组内正文'), groupId: 'current', x: 5000 }])
  await f.render()
  assert.deepEqual(f.reveals, ['inside'])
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

test('阿语两处结果使用双数，切换语言保留位置和用户标题', async t => {
  const f = await setup(t)
  const name = 'Design <v2> · قصة'
  f.props.document = documentOf([image('old'), image('a'), { ...image('b'), title: name }])
  await f.render()
  await React.act(async () => { await f.i18n.changeLanguage('ar') })
  const status = f.container.querySelector('[role=status]')!
  assert.ok(status.textContent?.includes('في موضعين'))
  assert.equal(status.querySelector('bdi[dir="auto"]')?.textContent, name)
  assert.deepEqual(f.calls, [])
  await f.click(f.i18n.t('canvasResults.locate'))
  assert.deepEqual(f.calls, ['b'])
  assert.ok(status.textContent?.includes('في موضع واحد'))
})
