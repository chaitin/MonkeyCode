/**
 * [INPUT]: 依赖源码加载器、隔离 DOM 与增益替身执行导出、字幕绘制和可取消等待。
 * [OUTPUT]: 验证原生与浏览器保存、WAV 编码与音轨连接、进度、字幕排版和取消语义。
 * [POS]: Web 媒体工程的导出边界回归；逐帧合成与混音由 adjustment-export 测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createMediaProjectGainMock } from './helpers/media-project-export-mock.ts'

const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} },
  '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/asset' }) }) },
})
const { encodeWav, drawSubtitle, exportMediaProjectWav } = loader.load(loader.source('features/design-canvas/media-project-export.ts')) as any
const { waitForMediaProjectTask } = loader.load(loader.source('features/design-canvas/media-project-abort.ts')) as typeof import('../src/features/design-canvas/media-project-abort.ts')

test('desktop media export uses native binary saving and waits for file completion', async t => {
  let finish!: (result: { saved: boolean; path?: string }) => void
  const gate = new Promise<{ saved: boolean; path?: string }>(resolve => { finish = resolve })
  const calls: { data: Uint8Array; name: string }[] = []
  const createUrl = t.mock.method(URL, 'createObjectURL', () => { throw new Error('desktop must not trigger a browser download') })
  const nativeLoader = createSourceLoader({
    '@/services/acp': {},
    '@/services/host': { host: { kind: 'electron', saveFile: async (data: Uint8Array, name: string) => { calls.push({ data, name }); return gate } } },
  })
  const { downloadMediaProject } = nativeLoader.load(nativeLoader.source('features/design-canvas/media-project-export.ts')) as typeof import('../src/features/design-canvas/media-project-export.ts')
  const bytes = new Uint8Array([0, 1, 2, 255])
  let settled = false
  const pending = downloadMediaProject(new Blob([bytes]), '视频/测试', 'mp4').then(result => { settled = true; return result })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  assert.deepEqual(calls, [{ data: bytes, name: '视频_测试.mp4' }])
  assert.equal(createUrl.mock.callCount(), 0)
  finish({ saved: true, path: '/Desktop/视频_测试.mp4' })
  assert.deepEqual(await pending, { saved: true, path: '/Desktop/视频_测试.mp4' })
})

test('native media saving propagates cancellation and write errors without browser fallback', async t => {
  t.mock.method(URL, 'createObjectURL', () => { throw new Error('must not fall back after a native save') })
  for (const fail of [false, true]) {
    const nativeLoader = createSourceLoader({ '@/services/acp': {}, '@/services/host': { host: { kind: 'electron', saveFile: async () => { if (fail) throw new Error('磁盘空间不足'); return { saved: false } } } } })
    const { downloadMediaProject } = nativeLoader.load(nativeLoader.source('features/design-canvas/media-project-export.ts')) as typeof import('../src/features/design-canvas/media-project-export.ts')
    const pending = downloadMediaProject(new Blob(['video']), '视频', 'mp4')
    if (fail) await assert.rejects(pending, /磁盘空间不足/)
    else assert.deepEqual(await pending, { saved: false })
  }
})

test('browser media export still downloads the Blob and releases its URL later', async t => {
  const dom = createMarkdownDom(); t.after(() => dom.close())
  const browserLoader = createSourceLoader({ '@/services/acp': {}, '@/services/host': { host: { kind: 'browser' } } })
  const { downloadMediaProject } = browserLoader.load(browserLoader.source('features/design-canvas/media-project-export.ts')) as typeof import('../src/features/design-canvas/media-project-export.ts')
  const blob = new Blob(['video'])
  const url = 'blob:https://app.example/video'
  const created = t.mock.method(URL, 'createObjectURL', () => url)
  const revoked = t.mock.method(URL, 'revokeObjectURL', () => {})
  let clicked: HTMLAnchorElement | undefined
  t.mock.method(window.HTMLAnchorElement.prototype, 'click', function (this: HTMLAnchorElement) { clicked = this })
  let release!: () => void
  t.mock.method(window, 'setTimeout', (callback: TimerHandler, delay?: number) => { assert.equal(delay, 60_000); release = callback as () => void; return 1 })
  await downloadMediaProject(blob, '', 'webm')
  assert.equal(created.mock.calls[0]!.arguments[0], blob)
  assert.equal(clicked!.download, '媒体工程.webm')
  assert.equal(clicked!.href, url)
  assert.equal(clicked!.isConnected, false)
  assert.equal(revoked.mock.callCount(), 0)
  release()
  assert.equal(revoked.mock.calls[0]!.arguments[0], url)
})

test('cancelable task waiting releases its listener and consumes late task failures', async t => {
  const controller = new AbortController()
  const removed = t.mock.method(controller.signal, 'removeEventListener')
  let fail!: (error: Error) => void
  const task = new Promise<void>((_resolve, reject) => { fail = reject })
  const pending = waitForMediaProjectTask(task, controller.signal)
  controller.abort()
  await assert.rejects(pending, (error: DOMException) => error.name === 'AbortError')
  assert.equal(removed.mock.calls[0]!.arguments[0], 'abort')
  fail(new Error('late shared processing failure'))
  await new Promise<void>(resolve => setImmediate(resolve))
})

test('cancelable task waiting preserves success/errors and handles an already-aborted signal', async () => {
  assert.equal(await waitForMediaProjectTask(Promise.resolve(42), new AbortController().signal), 42)
  await assert.rejects(waitForMediaProjectTask(Promise.reject(new Error('original error')), new AbortController().signal), /original error/)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(waitForMediaProjectTask(Promise.resolve(42), controller.signal), (error: DOMException) => error.name === 'AbortError')
})

test('media project WAV encoder writes stereo PCM with a valid RIFF header', async () => {
  const left = new Float32Array([-1, -.5, 0, 1]), right = new Float32Array([1, .5, 0, -1])
  const blob = encodeWav({ numberOfChannels: 2, length: 4, sampleRate: 44_100, getChannelData: (channel: number) => channel ? right : left }) as Blob
  const view = new DataView(await blob.arrayBuffer())
  const text = (from: number, length: number) => String.fromCharCode(...Array.from({ length }, (_, index) => view.getUint8(from + index)))
  assert.equal(blob.type, 'audio/wav')
  assert.equal(text(0, 4), 'RIFF')
  assert.equal(text(8, 4), 'WAVE')
  assert.equal(view.getUint16(22, true), 2)
  assert.equal(view.getUint32(24, true), 44_100)
  assert.equal(view.getInt16(44, true), -32_768)
  assert.equal(view.getInt16(46, true), 32_767)
})

test('subtitle renderer uses project text style and audio export honors cancellation', async () => {
  const calls: [string, number, number][] = []
  const translations: [number, number][] = []
  const context = {
    save() {}, restore() {}, scale() {}, translate: (x: number, y: number) => translations.push([x, y]), measureText: (value: string) => ({ width: value.length * 10 }), fillRect() {}, fillText: (value: string, x: number, y: number) => calls.push([value, x, y]),
    font: '', textAlign: 'left', textBaseline: 'middle', fillStyle: '', globalAlpha: 1,
  }
  drawSubtitle(context, '第一行\n第二行', { fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', textAlign: 'center', lineHeight: 1.3, letterSpacing: 0 }, 1280, 720)
  assert.deepEqual(calls.map(([text, x]) => [text, x]), [['第一行', 0], ['第二行', 0]], '文字在平移后的局部坐标绘制，不重复偏移锚点')
  assert.ok(Math.abs(calls[0]![2] + 31.2) < 1e-9)
  assert.ok(Math.abs(calls[1]![2] - 31.2) < 1e-9)
  assert.equal(translations[0]![0], 640)
  assert.ok(Math.abs(translations[0]![1] - (720 * .91 - (48 * 1.3 * 2 + 6) / 2)) < 1e-9, '字幕底边与预览的 bottom:9% 一致')
  assert.equal(context.font, '600 48px Arial')
  assert.equal(context.textAlign, 'center')

  const controller = new AbortController(); controller.abort()
  const node = { projectKind: 'audio', tracks: [{ id: 'audio', kind: 'audio', name: '音频', clips: [{ id: 'clip', kind: 'audio', source: 'assets/audio/test.wav', startMs: 0, durationMs: 1_000 }] }] }
  await assert.rejects(exportMediaProjectWav('s', '.monkeyai/design/s', node, { signal: controller.signal }), (error: DOMException) => error.name === 'AbortError')
})

test('audio export reports continuous overall progress across loading, mixing and encoding', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext')
  const volumes: number[][] = []
  const destination = {}
  const gainNodes: ReturnType<typeof createMediaProjectGainMock>[] = []
  const rendered = { numberOfChannels: 2, length: 1, sampleRate: 44_100, getChannelData: () => new Float32Array([0]) }
  Object.defineProperty(globalThis, 'OfflineAudioContext', { configurable: true, value: class {
    destination = destination
    async decodeAudioData() { return { duration: 1 } }
    createBufferSource() { return { connect: (gain: ReturnType<typeof createMediaProjectGainMock>) => gain, start() {} } }
    createGain() {
      const gain = createMediaProjectGainMock((value, time) => volumes.push([value, time]))
      gainNodes.push(gain)
      return gain
    }
    async startRendering() { return rendered }
  } })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'OfflineAudioContext', previous); else Reflect.deleteProperty(globalThis, 'OfflineAudioContext') })
  t.mock.method(globalThis, 'fetch', async () => new Response(new ArrayBuffer(8)))
  const progress: { phase: string; progress: number }[] = []
  const node = { projectKind: 'audio', tracks: [{ id: 'audio', kind: 'audio', clips: [
    { id: 'a', kind: 'audio', source: 'a.wav', startMs: 0, durationMs: 1_000 },
    { id: 'b', kind: 'audio', source: 'b.wav', startMs: 1_000, durationMs: 1_000 },
  ] }] }
  const blob = await exportMediaProjectWav('s', 'design', node, { onProgress: (value: typeof progress[number]) => progress.push(value) })
  assert.ok(blob.size > 0)
  assert.deepEqual(volumes, [[1, 0], [1, 1]])
  assert.equal(gainNodes.length, 2)
  for (const gain of gainNodes) {
    assert.equal(gain.connections.length, 1)
    assert.equal(gain.connections[0], destination)
  }
  assert.deepEqual([...new Set(progress.map(value => value.phase))], ['loading', 'mixing', 'encoding'])
  assert.equal(progress[0]!.progress, 0)
  assert.equal(progress.at(-1)!.progress, 1)
  for (let index = 1; index < progress.length; index++) {
    assert.ok(progress[index]!.progress >= progress[index - 1]!.progress, JSON.stringify(progress))
  }
  assert.ok(progress.filter(value => value.phase !== 'encoding').every(value => value.progress < 1), '文件完成前不能显示 100%')
})

test('subtitle export applies position and rotation once to both text and background', () => {
  const translations: number[][] = [], rotations: number[] = [], backgrounds: number[][] = [], textPositions: number[][] = []
  const context = {
    save() {}, restore() {}, scale() {},
    translate: (x: number, y: number) => translations.push([x, y]),
    rotate: (angle: number) => rotations.push(angle),
    measureText: () => ({ width: 100 }),
    fillRect: (...coordinates: number[]) => backgrounds.push(coordinates),
    fillText: (_text: string, x: number, y: number) => textPositions.push([x, y]),
  }
  drawSubtitle(context, '字幕', { fontFamily: 'Arial', fontSize: 40, fontWeight: 600, color: '#ffffff', textAlign: 'center', lineHeight: 1, letterSpacing: 0, backgroundColor: '#000000', x: .25, y: .5, rotation: 90 }, 1280, 720)
  assert.deepEqual(translations, [[320, 360]])
  assert.deepEqual(rotations, [Math.PI / 2])
  assert.deepEqual(textPositions, [[0, 0]])
  assert.deepEqual(backgrounds, [[-58, -23, 116, 46]])
})

test('export preserves large font sizes, centered text boxes and more than six lines', () => {
  const positions: number[][] = [], lines: string[] = []
  const context = {
    font: '', save() {}, restore() {}, scale() {}, translate() {},
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillText: (text: string, x: number, y: number) => { lines.push(text); positions.push([x, y]) },
  }
  drawSubtitle(context, Array.from({ length: 8 }, () => '标题').join('\n'), { fontFamily: 'Arial', fontSize: 200, fontWeight: 700, color: '#fff', textAlign: 'left', lineHeight: 1.2, letterSpacing: 0, x: .5, y: .5 }, 640, 360)
  assert.equal(context.font, '700 200px Arial', '不能按输出高度擅自限制字号')
  assert.equal(lines.length, 8)
  assert.ok(positions.every(position => position[0] === -10), '左对齐位于居中文本框的左侧，而不是把锚点当左边界')
})

test('export wraps Latin words at spaces and only breaks words that exceed the text box', () => {
  const lines: string[] = []
  const context = { save() {}, restore() {}, scale() {}, translate() {}, measureText: (text: string) => ({ width: text.length * 10 }), fillText: (text: string) => lines.push(text) }
  drawSubtitle(context, 'hello world', { fontFamily: 'Arial', fontSize: 20, fontWeight: 400, color: '#fff', textAlign: 'center', lineHeight: 1.2, letterSpacing: 0 }, 130, 100)
  assert.deepEqual(lines, ['hello', 'world'])
})

for (const [text, expected] of [
  ['这是一个测试。', ['这是一个测', '试。']],
  ['这是一个测试，下一句', ['这是一个测', '试，下一句']],
  ['这是一个（测试）', ['这是一个（测', '试）']],
  ['abcdefg。', ['abcdef', 'g。']],
] as const) test(`export respects Chinese line-start and line-end punctuation rules: ${text}`, () => {
  const lines: string[] = []
  const context = { save() {}, restore() {}, scale() {}, translate() {}, measureText: (text: string) => ({ width: text.length * 10 }), fillText: (text: string) => lines.push(text) }
  drawSubtitle(context, text, { fontFamily: 'Arial', fontSize: 20, fontWeight: 400, color: '#fff', textAlign: 'center', lineHeight: 1.2, letterSpacing: 0 }, (61 + 16) / .84, 200)
  assert.deepEqual(lines, expected)
})
