/**
 * [INPUT]: 使用真实桌面词表、多轨编辑器和带有原文的旧工程。截获最终下载的字幕文件。
 * [OUTPUT]: 验证切换语言、分割、锁定、字幕交换及重新打开工程的结果。
 * [POS]: 桌面媒体工程的跨语言操作回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import * as React from 'react'
import type { MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

test('切换语言后保留轨道名、分割位置和 SRT 原文，保存的草稿可重新打开', async t => {
  const dom = createMarkdownDom()
  const i18n = await initTestI18n('ja-JP', 'ar', 'fr-FR')
  const require = createRequire(import.meta.url)
  const { createRoot } = require('react-dom/client')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  window.HTMLMediaElement.prototype.pause = () => {}
  let downloaded: Blob | undefined
  const loader = createSourceLoader({
    '@/services/host': { windowTarget: () => null, host: {} },
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    './media-project-export': { downloadMediaProject: async (file: Blob) => { downloaded = file } },
  })
  const { MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as {
    MediaProjectEditor(props: Record<string, unknown>): React.ReactNode
  }
  const original: MediaProjectTrack[] = [{ id: 'v', kind: 'video', name: '夜景 / Plan B', clips: [
    { id: 'image', kind: 'image', source: 'night.png', title: 'لقطة ٢', startMs: 0, durationMs: 3000 },
  ] }]
  let saved: MediaProjectTrack[] = []
  const open = (tracks: MediaProjectTrack[], key: string) => React.act(async () => root.render(React.createElement(MediaProjectEditor, {
    key, sessionId: 's', designPath: 'd', node: { id: 'p', projectKind: 'video', width: 640, height: 360, durationMs: 3000, tracks }, nodes: [],
    onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = structuredClone(value) },
  })))
  const get = <E extends HTMLElement = HTMLButtonElement>(selector: string) => {
    const element = host.querySelector<E>(selector)
    assert.ok(element, selector)
    return element
  }
  const click = (selector: string) => React.act(async () => get(selector).click())
  const change = (locale: string) => React.act(async () => { await i18n.changeLanguage(locale) })
  const input = () => get<HTMLInputElement>('input[accept=".srt,text/plain"]')
  const importSrt = (text: string) => React.act(async () => {
    Object.defineProperty(input(), 'files', { configurable: true, value: [{ text: async () => text }] })
    input().dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await open(original, 'first')
  const trigger = get('.media-project-track-add > button')
  await React.act(async () => { trigger.focus(); trigger.click() })
  assert.equal(get('.media-project-track-menu button').textContent, 'ビデオトラック')
  await change('ar')
  assert.equal(document.activeElement, trigger)
  assert.equal(get('.media-project-track-menu button').textContent, 'مسار فيديو')
  assert.equal(get('.media-project-tracks').dir, 'ltr')
  await click('.media-project-track-menu button:nth-child(2)')
  const newName = get('[data-kind="audio"] .media-project-track-name strong').textContent
  assert.equal(newName, i18n.t('canvasCreate.audioTrack', { count: 1 }))
  await click('[data-kind="audio"] .media-project-track-controls button:nth-child(2)')
  await click('[data-kind="audio"] .media-project-track-controls button:nth-child(3)')
  await click('[data-media-clip="image"]')
  const ruler = get('[role="slider"].media-project-ruler-track')
  await React.act(async () => {
    ruler.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  })
  assert.equal(ruler.getAttribute('aria-valuenow'), '100')
  await click('[aria-label="تقسيم المقطع عند رأس التشغيل"]')
  await importSrt('invalid')
  const error = get('[role="alert"]')
  assert.equal(error.textContent, i18n.t('mediaTimeline.library.invalidSrt'))
  await change('fr-FR')
  assert.equal(error.textContent, 'Ce fichier ne contient aucun sous-titre SRT valide.')
  const file = '1\n00:00:01,250 --> 00:00:02,750\nلقطة ٢ / 夜景'
  await importSrt(file)
  assert.equal(host.querySelector('[role="alert"]'), null)
  await click('.media-project-subtitle-menu > button')
  await click('.media-project-subtitle-popover button:last-child')
  assert.ok(downloaded)
  assert.equal(await downloaded.text(), file)
  await click('.media-project-topbar-actions > button')
  assert.deepEqual(saved[0]!.clips.map(c => [c.startMs, c.durationMs]), [[0, 100], [100, 2900]])
  assert.equal(saved[0]!.name, original[0]!.name)
  assert.equal(original[0]!.clips.length, 1)
  assert.equal(saved[1]!.name, newName)
  assert.ok(saved[1]!.locked && saved[1]!.muted)
  assert.equal(saved[2]!.name, 'Piste de sous-titres')
  await change('ja-JP')
  await open(saved, 'reopened')
  assert.deepEqual([...host.querySelectorAll('.media-project-track-name strong')].map(e => e.textContent), [original[0]!.name, newName, 'Piste de sous-titres'])
  assert.equal(get('[data-kind="subtitle"] .media-project-clip-label strong').textContent, 'لقطة ٢ / 夜景')
})
