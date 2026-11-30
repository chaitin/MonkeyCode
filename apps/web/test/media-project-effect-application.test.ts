/**
 * [INPUT]: 读取实际工程、效果目录和桌面语言资源，在隔离的 DOM 中运行编辑器。
 * [OUTPUT]: 验证效果应用、拖放目标、工程锁和保存行为。
 * [POS]: 工程时间线的效果交互回归。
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

async function applicationHarness(t: TestContext, locked = false) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = () => {}
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@/services/design': { designCall: async () => ({}) },
    './AudioNodeContent': { AudioClipWaveform: () => null },
  })
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as { MediaProjectEditor(props: Record<string, unknown>): React.ReactNode }
  const { MEDIA_PROJECT_EFFECT_DRAG_TYPE } = loader.load(loader.source('features/design-canvas/media-project-effects.ts')) as { MEDIA_PROJECT_EFFECT_DRAG_TYPE: string }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const tracks: MediaProjectTrack[] = [
    { id: 'v', kind: 'video', name: '视频', locked, clips: [
      { id: 'a', title: '第一段', kind: 'image', source: 'a.png', startMs: 0, durationMs: 4_000 },
      { id: 'b', title: '第二段', kind: 'image', source: 'b.png', startMs: 4_000, durationMs: 4_000 },
    ] },
    { id: 'audio', kind: 'audio', name: '音频', clips: [{ id: 'music', kind: 'audio', source: 'music.wav', startMs: 0, durationMs: 8_000 }] },
  ]
  let saved: MediaProjectTrack[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, {
    sessionId: 's', designPath: 'd', node: { id: 'project', projectKind: 'video', width: 640, height: 360, tracks }, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value },
  })))
  const button = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!
  const click = async (name: string) => { await React.act(async () => button(name).click()) }
  const doubleClick = async (name: string) => { await React.act(async () => button(name).dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))) }
  const save = async () => {
    await React.act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '保存')!.click())
    return saved
  }
  const values = new Map<string, string>()
  const transfer = { types: [MEDIA_PROJECT_EFFECT_DRAG_TYPE, 'text/plain'], effectAllowed: '', dropEffect: '', setData: (type: string, value: string) => values.set(type, value), getData: (type: string) => values.get(type) ?? '' }
  const drag = async (target: Element, type: string, clientX = 300) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    await React.act(async () => target.dispatchEvent(event))
  }
  const lane = (id: string) => {
    const element = host.querySelector<HTMLElement>(`.media-project-track-lane[data-track-id="${id}"]`)!
    Object.defineProperty(element, 'getBoundingClientRect', { configurable: true, value: () => ({ left: 0, width: 1_000 }) })
    return element
  }
  await click('效果')
  return { host, button, click, doubleClick, save, drag, lane, transfer, values, type: MEDIA_PROJECT_EFFECT_DRAG_TYPE }
}

test('single click leaves clips unchanged; double click applies to the selected clip without toggling it off', async t => {
  const h = await applicationHarness(t)
  assert.equal(h.host.querySelector('.media-project-effect-panel .media-project-library-hint'), null)
  assert.equal(h.button('应用效果 亮度').getAttribute('aria-disabled'), 'true')
  await h.click('选择片段 第二段')
  await h.click('应用效果 亮度')
  assert.equal(h.button('撤销').disabled, true)
  await h.doubleClick('应用效果 亮度')
  assert.equal(h.button('应用效果 亮度').getAttribute('aria-pressed'), 'true')
  await h.doubleClick('应用效果 亮度')
  assert.equal(h.button('应用效果 亮度').getAttribute('aria-pressed'), 'true', '重复应用不能误删效果')
  await h.click('撤销')
  assert.equal(h.button('应用效果 亮度').getAttribute('aria-pressed'), 'false', '重复应用不增加无意义的撤销步骤')
  await h.click('重做')
  const saved = await h.save()
  assert.equal((saved[0]!.clips[0] as any).effects, undefined)
  assert.deepEqual((saved[0]!.clips[1] as any).effects, [{ kind: 'brightness', intensity: .5 }])
})

test('dragging an effect highlights and applies to the drop target, not the current selection', async t => {
  const h = await applicationHarness(t)
  await h.click('选择片段 第一段')
  await h.drag(h.button('应用效果 暖色'), 'dragstart')
  assert.equal(h.values.get(h.type), 'warm')
  assert.equal(h.transfer.effectAllowed, 'copy')
  const lane = h.lane('v')
  await h.drag(lane, 'dragover', 800)
  assert.equal(h.transfer.dropEffect, 'none', '空隙不能接收效果')
  await h.drag(h.lane('audio'), 'dragover')
  assert.equal(h.transfer.dropEffect, 'none', '音频轨道不能接收画面效果')
  await h.drag(lane, 'dragover')
  assert.equal(h.transfer.dropEffect, 'copy')
  assert.ok(h.button('选择片段 第二段').classList.contains('is-effect-drop-target'))
  await h.drag(lane, 'drop')
  assert.equal(h.host.querySelector('.is-effect-drop-target'), null)
  assert.equal(h.button('选择片段 第二段').getAttribute('aria-pressed'), 'true')
  assert.equal(h.button('应用效果 暖色').getAttribute('aria-pressed'), 'true')
  await h.click('撤销')
  assert.equal(h.button('应用效果 暖色').getAttribute('aria-pressed'), 'false')
  await h.click('重做')
  const saved = await h.save()
  assert.equal((saved[0]!.clips[0] as any).effects, undefined)
  assert.deepEqual((saved[0]!.clips[1] as any).effects, [{ kind: 'warm', intensity: .5 }])
})

test('effects can be dragged without a selection; locked tracks and unknown payloads are rejected', async t => {
  const h = await applicationHarness(t, true)
  assert.equal(h.button('应用效果 亮度').draggable, true)
  await h.drag(h.button('应用效果 亮度'), 'dragstart')
  const lane = h.lane('v')
  await h.drag(lane, 'dragover')
  assert.equal(h.transfer.dropEffect, 'none')
  await h.drag(lane, 'drop')
  assert.equal(h.button('撤销').disabled, true)
  await h.click('解锁视频')
  h.values.set(h.type, 'unknown-effect')
  await h.drag(lane, 'drop')
  assert.equal(h.button('撤销').disabled, false, '目前只有解锁轨道这一步历史')
  const saved = await h.save()
  assert.ok(saved[0]!.clips.every(clip => !(clip as any).effects?.length))
  await h.drag(h.button('应用效果 亮度'), 'dragstart')
  await h.drag(lane, 'drop')
  assert.equal(h.button('选择片段 第二段').getAttribute('aria-pressed'), 'true', '未选中片段也能直接拖拽应用')
  const applied = await h.save()
  assert.deepEqual((applied[0]!.clips[1] as any).effects, [{ kind: 'brightness', intensity: .5 }])
})
