/**
 * [INPUT]: 依赖真实工程组件、桌面语言资源与隔离 DOM。
 * [OUTPUT]: 验证媒体工程草稿重开、时间轴恢复与保存。
 * [POS]: 桌面媒体工程交互回归，由宿主替身提供素材与保存结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { before, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectCanvasNode, MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

const project = (): MediaProjectCanvasNode => ({
  id: 'project', type: 'media-project', projectKind: 'video', width: 640, height: 360, x: 0, y: 0, zIndex: 0, durationMs: 8_000,
  tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [
    { id: 'a', title: '第一段', kind: 'image', source: 'assets/images/a.png', startMs: 0, durationMs: 4_000 },
    { id: 'b', title: '第二段', kind: 'image', source: 'assets/images/b.png', startMs: 4_000, durationMs: 4_000 },
  ] }],
})

async function setup(t: TestContext) {
  const dom = createMarkdownDom()
  window.HTMLMediaElement.prototype.pause = () => {}
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@/services/design': { designCall: async () => ({}) },
    './AudioNodeContent': { AudioClipWaveform: () => null },
  })
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx'))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let node = project(), key = 0, dirty = false
  let failSave = false
  let finishSave: (() => void) | undefined
  let waitForSave = false
  const saves: MediaProjectTrack[][] = []
  const render = async (next = node, reopen = false) => {
    node = next
    if (reopen) key++
    await React.act(async () => root.render(React.createElement(MediaProjectEditor, {
      key, sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onDirtyChange(value: boolean) { dirty = value },
      async onConfirm(tracks: MediaProjectTrack[], durationMs: number, size: { width: number; height: number }) {
        saves.push(structuredClone(tracks))
        if (failSave) throw new Error('保存失败，请重试')
        await render({ ...node, tracks: structuredClone(tracks), durationMs, ...size })
        if (waitForSave) await new Promise<void>(resolve => { finishSave = resolve })
      },
    })))
  }
  await render()
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  const click = async (label: string) => { await React.act(async () => button(label).click()) }
  const saveButton = () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '保存')!
  const save = async () => { await React.act(async () => saveButton().click()) }
  const shortcut = async (metaKey: boolean, target: EventTarget = document) => {
    const event = new window.KeyboardEvent('keydown', { key: 's', metaKey, ctrlKey: !metaKey, bubbles: true, cancelable: true })
    await React.act(async () => target.dispatchEvent(event))
    return event
  }
  const addEffect = async () => {
    await click('选择片段 第二段')
    await click('效果')
    await React.act(async () => button('应用效果 暖色').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  }
  return { host, button, click, save, saveButton, shortcut, addEffect, render, saves, node: () => node, dirty: () => dirty,
    failSave: (value: boolean) => { failSave = value }, waitForSave: () => { waitForSave = true },
    finishSave: async () => { await React.act(async () => finishSave!()) },
  }
}

for (const metaKey of [true, false]) test(`${metaKey ? 'Cmd' : 'Ctrl'}+S saves effects and transitions instead of splitting a clip`, async t => {
  const h = await setup(t)
  const node = project()
  Object.assign(node.tracks[0]!.clips[1]!, { transition: { kind: 'wipe', durationMs: 700 } })
  await h.render(node, true)
  await h.addEffect()
  const ruler = h.host.querySelector<HTMLElement>('[aria-label="时间轴播放头"]')!
  await React.act(async () => ruler.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  const event = await h.shortcut(metaKey)
  assert.equal(event.defaultPrevented, true)
  assert.equal(h.saves.length, 1)
  assert.equal(h.saves[0]![0]!.clips.length, 2, '保存不能误触分割')
  assert.deepEqual((h.saves[0]![0]!.clips[1] as any).effects, [{ kind: 'warm', intensity: .5 }])
  assert.deepEqual((h.saves[0]![0]!.clips[1] as any).transition, { kind: 'wipe', durationMs: 700 })
  assert.equal(h.dirty(), false)
  await h.render(h.node(), true)
  await h.click('选择片段 第二段')
  await h.click('效果')
  assert.equal(h.button('应用效果 暖色').getAttribute('aria-pressed'), 'true')
  assert.ok(h.button('编辑 擦除'))
})

test('save shortcut also works from a focused input and retains drafts after a failed save', async t => {
  const h = await setup(t)
  await h.addEffect()
  h.failSave(true)
  const input = h.host.querySelector<HTMLInputElement>('input')!
  assert.equal((await h.shortcut(true, input)).defaultPrevented, true)
  assert.match(h.host.querySelector('[role="alert"]')!.textContent!, /保存失败/)
  assert.equal(h.dirty(), true)
  assert.equal(h.button('应用效果 暖色').getAttribute('aria-pressed'), 'true')
  h.failSave(false)
  await h.shortcut(false, input)
  assert.equal(h.saves.length, 2)
  assert.equal(h.dirty(), false)
})

test('locking an open project freezes edits and history without losing its draft', async t => {
  const h = await setup(t)
  await h.addEffect()
  await h.render({ ...h.node(), locked: true })
  assert.equal(h.button('撤销').disabled, true)
  for (const shiftKey of [false, true]) await React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey, bubbles: true, cancelable: true })))
  await h.click('撤销')
  assert.equal(h.button('应用效果 暖色').getAttribute('aria-pressed'), 'true')
  assert.equal(h.dirty(), true)
  await h.shortcut(true)
  assert.equal(h.saves.length, 0)
  await h.render({ ...h.node(), locked: false })
  await h.click('撤销')
  assert.equal(h.dirty(), false)
  await h.render({ ...h.node(), locked: true })
  assert.equal(h.button('重做').disabled, true)
  await React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })))
  assert.equal(h.dirty(), false)
  await h.render({ ...h.node(), locked: false })
  await h.click('重做')
  assert.equal(h.dirty(), true)
  await h.save()
  assert.equal(h.saves.length, 1)
  assert.equal(h.dirty(), false)
})

test('a clean editor adopts incoming effects, transition parameters and resolution before saving', async t => {
  const h = await setup(t)
  const next = project()
  next.width = 1920
  next.height = 1080
  Object.assign(next.tracks[0]!.clips[1]!, {
    effects: [{ kind: 'brightness', intensity: 0, enabled: false, params: { value: -25 } }],
    transition: { kind: 'cross-dissolve', durationMs: 600 },
  })
  await h.render(next)
  assert.equal(h.dirty(), false)
  assert.ok(h.button('编辑 交叉淡化'))
  await h.save()
  assert.deepEqual(h.saves[0], next.tracks)
  assert.equal(h.node().width, 1920)
})

test('incoming changes cannot overwrite a dirty draft or be overwritten by saving it', async t => {
  const h = await setup(t)
  await h.addEffect()
  const next = project()
  Object.assign(next.tracks[0]!.clips[1]!, { transition: { kind: 'wipe', durationMs: 600 } })
  await h.render(next)
  assert.match(h.host.querySelector('[role="alert"]')?.textContent ?? '', /工程已在其他地方更新/)
  assert.equal(h.button('应用效果 暖色').getAttribute('aria-pressed'), 'true', '冲突不能清掉本地草稿')
  assert.equal(h.saveButton().disabled, true)
  await h.shortcut(true)
  assert.equal(h.saves.length, 0)
  await h.click('撤销')
  assert.equal(h.dirty(), false)
  assert.ok(h.button('编辑 擦除'), '草稿撤回后读取外部已保存版本')
  await h.save()
  assert.deepEqual(h.saves[0], next.tracks)
})

test('acknowledging an in-flight save preserves edits made while waiting for it', async t => {
  const h = await setup(t)
  await h.addEffect()
  h.waitForSave()
  await h.save()
  await h.click('将视频静音')
  await h.finishSave()
  assert.equal(h.dirty(), true, '保存期间的新编辑仍然未保存')
  assert.equal(h.host.querySelector('[role="alert"]'), null, '自己的保存回传不是外部冲突')
  assert.equal(h.button('应用效果 暖色').getAttribute('aria-pressed'), 'true')
  assert.equal(h.button('取消视频静音').getAttribute('aria-pressed'), 'true')
})
