/**
 * [INPUT]: 依赖共享源码加载器加载设计画布的浏览器预览规则。
 * [OUTPUT]: 验证预览资格与产物筛选，排除隐藏、草稿和空容器。
 * [POS]: test 的画布预览规则回归入口；验证产物决定预览资格。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({})
const { previewableArtifacts, previewablePages, supportsBrowserPreview } = loader.load(loader.source('features/design-canvas/browser-preview.ts'))

const page = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'html', title: id, entry: `artifacts/${id}/index.html`, x: 0, y: 0, width: 1440, height: 900, zIndex: 0, ...extra })

test('browser preview belongs to visible canvas artifacts, not to a session type', () => {
  assert.equal(supportsBrowserPreview('prototype', []), false, '没有产物时不打开空预览')
  assert.equal(supportsBrowserPreview('slide_deck', []), false, '没有页面时不打开空演示预览')
  assert.equal(supportsBrowserPreview(undefined, [page('home')]), true, '通用会话只要有 HTML 页面就能进浏览器预览')
  assert.equal(supportsBrowserPreview(undefined, []), false, '通用会话还没有页面时不要把浏览器占成空白预览')
  assert.equal(supportsBrowserPreview('image', [page('overlay')]), true, 'HTML 文字图层也能独立预览')
  assert.equal(supportsBrowserPreview('image', [{ id: 'poster', type: 'image' }]), true, '图片和合成图片统一走浏览器预览')
  assert.equal(supportsBrowserPreview('prototype', [page('empty-html', { empty: true })]), false, '空 HTML 容器不应打开空白网页')
  assert.equal(supportsBrowserPreview('image', [{ id: 'empty-image', type: 'image', empty: true }]), false, '空图片容器不应占用浏览器预览')
})

test('hidden and draft pages never reach the browser preview', () => {
  const nodes = [page('home'), page('hidden', { hidden: true }), page('draft', { draft: true }), page('empty-html', { empty: true }), page('both', { hidden: true, draft: true })]
  assert.deepEqual(previewablePages(nodes).map((node: { id: string }) => node.id), ['home'])
  assert.deepEqual(previewablePages([{ id: 'cover', type: 'image', source: 'assets/a.png', x: 0, y: 0, width: 1, height: 1, zIndex: 0 }]).map((node: { id: string }) => node.id), [])
  assert.deepEqual(previewablePages(undefined), [])
  assert.deepEqual(previewableArtifacts([page('home'), page('draft', { draft: true }), page('empty-html', { empty: true }), { id: 'poster', type: 'image', source: 'outputs/poster.png' }, { id: 'empty-image', type: 'image', empty: true }]).map((node: { id: string }) => node.id), ['home', 'poster'])
})
