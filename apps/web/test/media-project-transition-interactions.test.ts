/**
 * [INPUT]: 加载媒体工程实现与真实桌面词表，在 DOM 中执行剪辑操作。
 * [OUTPUT]: 验证转场拖放、片段选择与锁定。
 * [POS]: 检查工程草稿和播放预览与用户操作的一致性。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

async function harness(t: TestContext, options: { transition?: boolean; locked?: boolean; projectLocked?: boolean } = {}) {
  const dom = createMarkdownDom()
  window.HTMLMediaElement.prototype.pause = function () {}
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ request: async (_method: string, params: { path: string }) => ({ url: params.path }) }) },
    '@/services/design': { designCall: async () => ({}) },
    './AudioNodeContent': { AudioClipWaveform: () => null },
  })
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as { MediaProjectEditor(props: Record<string, unknown>): React.ReactNode }
  const track: MediaProjectTrack = { id: 'v', name: '视频', kind: 'video', locked: options.locked, clips: [
    { id: 'a', kind: 'image', title: 'A', source: 'a.png', startMs: 0, durationMs: 4_000 },
    { id: 'b', kind: 'image', title: 'B', source: 'b.png', startMs: 4_000, durationMs: 4_000, ...(options.transition ? { transition: { kind: 'wipe' as const, durationMs: 1_200 } } : {}) },
  ] }
  const node = { id: 'p', projectKind: 'video', width: 640, height: 360, tracks: [track], locked: options.projectLocked }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let saved: MediaProjectTrack[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  const click = async (label: string) => React.act(async () => button(label).click())
  const lane = container.querySelector<HTMLElement>('[data-track-id="v"]')!
  Object.defineProperty(lane, 'getBoundingClientRect', { value: () => ({ left: 0, width: 1000, top: 0, height: 70, right: 1000, bottom: 70 }) })
  const drag = async (kind: string, timeMs: number, type = 'drop') => {
    const transfer = { types: ['application/x-monkeyai-media-transition'], getData: () => kind, dropEffect: '' }
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: timeMs / 20_000 * 1000 })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    await React.act(async () => lane.dispatchEvent(event))
    return transfer
  }
  const save = async () => { await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '保存')!.click()); return saved }
  return { container, lane, button, click, drag, save, track }
}

test('卡片点击不修改工程，拖入前片段右半区后独立选中转场，删除与撤销只作用于转场', async t => {
  const h = await harness(t)
  await h.click('转场')
  await h.click('选择片段 B')
  await h.click('转场 擦除')
  assert.equal(h.container.querySelector('.media-project-transition-boundary.is-applied'), null)
  assert.equal(h.button('撤销').disabled, true, '点击卡片不能创建历史')
  await h.drag('wipe', 3_000)
  assert.equal(h.button('编辑 擦除').getAttribute('aria-pressed'), 'true')
  assert.equal(h.button('选择片段 B').getAttribute('aria-pressed'), 'false')
  assert.equal(h.container.querySelectorAll('.media-project-trim-handle').length, 0, '转场选择不能误显示片段裁剪手柄')
  assert.ok(h.button('删除转场'))
  await h.click('删除转场')
  assert.equal(h.container.querySelector('.media-project-transition-boundary.is-applied'), null)
  assert.equal(h.container.querySelectorAll('.media-project-clip').length, 2)
  await h.click('撤销')
  assert.ok(h.button('编辑 擦除'))
  const saved = await h.save()
  assert.deepEqual(saved[0]!.clips.map(clip => ({ id: clip.id, startMs: clip.startMs, durationMs: clip.durationMs })), h.track.clips.map(clip => ({ id: clip.id, startMs: clip.startMs, durationMs: clip.durationMs })))
  assert.deepEqual((saved[0]!.clips[1] as { transition?: unknown }).transition, { kind: 'wipe', durationMs: 1_000 })
  await React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true })))
  assert.equal(h.container.querySelectorAll('.media-project-clip').length, 2)
  assert.equal(h.container.querySelector('.media-project-transition-boundary.is-applied'), null)
  await h.click('撤销')
  await h.click('重做')
  assert.equal(h.container.querySelector('.media-project-transition-boundary.is-applied'), null)
})

test('点击接缝直接打开七种转场弹层，换类型保留时长，滑块编辑与删除独立撤销', async t => {
  const i18n = await initTestI18n('zh-CN', 'fr-FR', 'ar')
  const h = await harness(t, { transition: true })
  await h.click('编辑 擦除')
  assert.equal(h.button('媒体').getAttribute('aria-pressed'), 'true', '编辑转场不跳回左侧转场素材库')
  const popup = document.querySelector<HTMLElement>('[aria-label="编辑转场"]')!
  assert.ok(popup)
  assert.equal(popup.querySelectorAll('[aria-label^="切换转场 "]').length, 7)
  assert.equal(h.button('切换转场 擦除').getAttribute('aria-pressed'), 'true')
  await h.click('切换转场 推动')
  assert.equal(document.querySelector('[aria-label="编辑转场"]'), null, '选择类型后关闭弹层')
  assert.equal(h.button('编辑 推动').getAttribute('aria-pressed'), 'true')
  assert.equal((await h.save())[0]!.clips[1]!.kind, 'image')
  await h.click('编辑 推动')
  const slider = document.querySelector<HTMLInputElement>('[aria-label="转场时长"]')!
  assert.equal(slider.value, '1200')
  await React.act(async () => { slider.focus(); await i18n.changeLanguage('fr-FR') })
  assert.equal(document.activeElement, slider)
  assert.equal(slider.getAttribute('aria-label'), 'Durée de la transition')
  assert.match(slider.getAttribute('aria-valuetext')!, /1,2/)
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.equal(slider.getAttribute('aria-label'), 'مدة الانتقال')
  assert.equal(slider.value, '1200')
  assert.equal(slider.dir, 'ltr')
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => { setter.call(slider, '1600'); slider.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(slider.value, '1600')
  await React.act(async () => { await i18n.changeLanguage('zh-CN') })
  const popupDelete = document.querySelector<HTMLButtonElement>('.media-project-transition-remove')!
  await React.act(async () => popupDelete.click())
  assert.equal(h.container.querySelectorAll('.media-project-clip').length, 2)
  await h.click('撤销')
  const saved = await h.save()
  assert.deepEqual((saved[0]!.clips[1] as { transition?: unknown }).transition, { kind: 'push', durationMs: 1_600 })
  await h.click('选择片段 A')
  assert.equal(h.container.querySelector('.media-project-transition-boundary.is-selected'), null)
  assert.equal(h.button('删除片段').disabled, false)
})

for (const locked of ['track', 'project']) test(`${locked} 锁定时转场可查看但不能修改或删除，拖放无效`, async t => {
  const h = await harness(t, { transition: true, locked: locked === 'track', projectLocked: locked === 'project' })
  await h.click('编辑 擦除')
  assert.equal(h.button('切换转场 推动').disabled, true)
  assert.equal(document.querySelector<HTMLInputElement>('[aria-label="转场时长"]')!.disabled, true)
  assert.equal(document.querySelector<HTMLButtonElement>('.media-project-transition-remove')!.disabled, true)
  await React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true })))
  assert.ok(h.button('编辑 擦除'))
  assert.equal((await h.drag('push', 5_000, 'dragover')).dropEffect, 'none')
  await h.drag('push', 5_000)
  assert.equal(h.button('撤销').disabled, true)
})
