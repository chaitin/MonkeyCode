/**
 * [INPUT]: 加载真实画布组件、视频控件与桌面词表。
 * [OUTPUT]: 验证调色、同名 LUT 区分、语言切换、GPU 失败及播放器交互。
 * [POS]: 桌面画布媒体预览回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

const identityCube = 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1'

test('GPU grading downsamples preview uploads and rejects unsupported full-resolution exports and GPU errors', t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const uploads: Array<{ width: number; height: number }> = []
  let error = 0
  const gl: any = new Proxy({
    MAX_TEXTURE_SIZE: 1, MAX_RENDERBUFFER_SIZE: 2, MAX_VIEWPORT_DIMS: 3, NO_ERROR: 0,
    getParameter: (key: number) => key === 3 ? [4096, 4096] : 4096,
    getShaderParameter: () => true, getProgramParameter: () => true, isContextLost: () => false,
    getError: () => error, getExtension: () => null,
    texImage2D: (...args: any[]) => { if (args.length !== 6) return; const source = args.at(-1); uploads.push({ width: source.width, height: source.height }) },
  }, { get: (target: any, key: string) => key in target ? target[key] : key.toUpperCase() === key ? 10 : () => ({}) })
  window.HTMLCanvasElement.prototype.getContext = ((kind: string) => kind === 'webgl2' ? gl : { clearRect() {}, drawImage() {} }) as any
  const loader = createSourceLoader({})
  const { ColorGradingRenderer } = loader.load(loader.source('features/design-canvas/color-grading-renderer.ts'))
  const { DEFAULT_COLOR_GRADING } = loader.load(loader.source('features/design-canvas/color-grading.ts'))
  const canvas = document.createElement('canvas'), source = document.createElement('canvas')
  source.width = 7680; source.height = 4320
  const renderer = new ColorGradingRenderer(canvas)
  t.after(() => renderer.dispose())
  renderer.render(source, source.width, source.height, DEFAULT_COLOR_GRADING, 0, 1280)
  assert.deepEqual(uploads, [{ width: 1280, height: 720 }])
  assert.equal(canvas.width, 1280)
  assert.throws(() => renderer.render(source, source.width, source.height, DEFAULT_COLOR_GRADING), { reason: 'gpuSize' })
  assert.equal(uploads.length, 1, '不支持的导出不得分配画布或上传超限纹理')
  error = 1281
  assert.throws(() => renderer.render(source, source.width, source.height, DEFAULT_COLOR_GRADING, 0, 1280), { reason: 'gpuFrame' })
})

test('built-in LUT presets match the color menu and stay distinct, finite looks', () => {
  const loader = createSourceLoader({})
  const { LUT_PRESETS, presetLut, matchingLutPreset } = loader.load(loader.source('features/design-canvas/color-grading.ts'))
  assert.deepEqual([...LUT_PRESETS], ['人像·暖调', '人像·柔光', '风光·鲜艳', '自然·胶片', '旅拍·明亮', '经典·黑白', '现代·黑白', '杂志风', '柔光·黑白', '复古拍立得'])
  const sample = (name: string, r: number, g: number, b: number) => {
    const lut = presetLut(name)
    const index = Math.round(r * (lut.size - 1))
    const green = Math.round(g * (lut.size - 1))
    const blue = Math.round(b * (lut.size - 1))
    return lut.data.slice((blue * lut.size * lut.size + green * lut.size + index) * 3, (blue * lut.size * lut.size + green * lut.size + index) * 3 + 3)
  }
  for (const name of LUT_PRESETS) {
    const lut = presetLut(name)
    assert.equal(lut.name, name)
    assert.equal(matchingLutPreset(JSON.parse(JSON.stringify(lut))), name)
    const other = { ...lut, data: lut.data.slice() }
    other.data[other.data.length - 1] -= .01
    assert.equal(matchingLutPreset(other), undefined, '同名文件只有像素映射也相同时才匹配内置预设')
    assert.equal(lut.size, 17)
    assert.equal(lut.data.length, 17 ** 3 * 3)
    assert.ok(lut.data.every((value: number) => value >= 0 && value <= 1))
  }
  const warm = sample('人像·暖调', 0.5, 0.5, 0.5)
  assert.ok(warm[0] > warm[2], '暖调中灰应偏暖')
  assert.ok(sample('人像·柔光', 0, 0, 0)[0] > 0.05)
  const vivid = sample('风光·鲜艳', 0.2, 0.45, 0.2)
  assert.ok(vivid[1] > vivid[0] && vivid[1] - vivid[0] > 0.2)
  assert.ok(sample('自然·胶片', 0, 0, 0)[0] > 0.04)
  assert.ok(sample('旅拍·明亮', 0.5, 0.5, 0.5)[0] > 0.55)
  const classic = sample('经典·黑白', 1, 0, 0)
  assert.ok(Math.abs(classic[0] - classic[1]) < 1e-9 && Math.abs(classic[1] - classic[2]) < 1e-9)
  assert.ok(sample('现代·黑白', 0.2, 0.2, 0.2)[0] < sample('经典·黑白', 0.2, 0.2, 0.2)[0])
  const magazine = sample('杂志风', 0.5, 0.5, 0.5)
  assert.ok(magazine[2] > magazine[0])
  assert.ok(sample('柔光·黑白', 0, 0, 0)[0] > 0.05)
  const polaroid = sample('复古拍立得', 0.5, 0.5, 0.5)
  assert.ok(polaroid[0] > polaroid[2] && sample('复古拍立得', 0, 0, 0)[0] > 0.05)
  assert.equal(presetLut('不存在'), undefined)
})

test('color parameters are neutral by default and cube LUT parser preserves RGB order and domains', () => {
  const loader = createSourceLoader({})
  const { DEFAULT_COLOR_GRADING, COLOR_GROUPS, hasColorGrading, parseCubeLut } = loader.load(loader.source('features/design-canvas/color-grading.ts'))
  assert.equal(COLOR_GROUPS.flatMap((group: any) => group.controls).length, 21)
  assert.equal(hasColorGrading(DEFAULT_COLOR_GRADING), false)
  assert.equal(hasColorGrading(null), false)
  for (const group of COLOR_GROUPS) for (const control of group.controls) assert.equal(hasColorGrading({ ...DEFAULT_COLOR_GRADING, [control.key]: 1 }), true)
  const lut = parseCubeLut(`\uFEFF# sample\nTITLE "Identity"\nDOMAIN_MIN -1 0 0\nDOMAIN_MAX 2 1 1\n${identityCube}`, 'look.cube')
  assert.equal(lut.name, 'Identity')
  assert.deepEqual(lut.domainMin, [-1, 0, 0])
  assert.deepEqual(lut.domainMax, [2, 1, 1])
  assert.deepEqual(lut.data.slice(0, 6), [0, 0, 0, 1, 0, 0])
  assert.equal(hasColorGrading({ ...DEFAULT_COLOR_GRADING, lut }), true)
  assert.equal(hasColorGrading({ ...DEFAULT_COLOR_GRADING, lut, lutIntensity: 0 }), false)
  for (const invalid of [
    'LUT_1D_SIZE 2\n0 0 0\n1 1 1', identityCube.replace('SIZE 2', 'SIZE 65'), identityCube.replace('0 0 0', 'NaN 0 0'),
    identityCube.replace('0 0 0', '0 0'), `${identityCube}\n0 0 0`, `${identityCube}\nLUT_3D_SIZE 2`,
    `DOMAIN_MIN 1 0 0\n${identityCube}`, 'LUT_3D_SIZE 2\n0 0 0',
  ]) assert.throws(() => parseCubeLut(invalid, 'bad.cube'))
})

test('color dialog previews all sliders, imports LUT, compares original, resets and only applies explicitly', async t => {
  const language = await initTestI18n('zh-CN', 'ja-JP')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  Object.defineProperties(window.HTMLVideoElement.prototype, { readyState: { configurable: true, get: () => 2 }, videoWidth: { configurable: true, get: () => 640 }, videoHeight: { configurable: true, get: () => 360 } })
  const renders: any[] = [], confirmed: any[] = []
  let disposed = 0, closed = 0
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/clip.mp4' }) }) },
    './color-grading-renderer': { ColorGradingRenderer: class {
      render(_source: unknown, _width: number, _height: number, grading: any) { renders.push(grading) }
      dispose() { disposed++ }
    } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  })
  const { VideoColorDialog } = loader.load(loader.source('features/design-canvas/VideoColorTools.tsx'))
  const { DEFAULT_COLOR_GRADING, COLOR_GROUPS } = loader.load(loader.source('features/design-canvas/color-grading.ts'))
  const node = { id: 'v1', type: 'video', source: 'assets/videos/clip.mp4', title: '测试视频', colorGrading: { ...DEFAULT_COLOR_GRADING, brightness: 5 } }
  const original = structuredClone(node)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoColorDialog, { node, sessionId: 's', designPath: '.monkeyai/design/s', onClose: () => { closed++ }, onConfirm: async (...args: any[]) => { confirmed.push(args) } })))
  const dialog = document.querySelector('[role="dialog"]')!
  assert.ok(dialog)
  assert.equal(dialog.querySelector('.video-color-group h3')?.textContent, '调色配方（LUT）')
  assert.ok(dialog.querySelector('[aria-label="调色配方（LUT）"]'))
  assert.equal(dialog.querySelectorAll('.video-color-slider').length, 22)
  assert.equal(dialog.querySelectorAll('select').length, 0)
  const change = async (name: string, value: number) => {
    const input = dialog.querySelector(`[aria-label="${name}"]`) as HTMLInputElement
    await React.act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, String(value)); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  }
  const click = async (text: string) => {
    const button = [...dialog.querySelectorAll('button')].find(button => button.textContent === text) as HTMLButtonElement
    assert.ok(button, text)
    await React.act(async () => button.click())
  }
  for (const group of COLOR_GROUPS) for (const control of group.controls) {
    await change(language.t('grading.controls.' + control.key), 30)
    assert.equal(renders.at(-1)[control.key], 30)
  }
  assert.deepEqual(node, original, '预览不能改写节点或原片')
  assert.equal(confirmed.length, 0)
  await click('对比原片')
  assert.equal((dialog.querySelector('[aria-label="调色视频预览"]') as HTMLCanvasElement).hidden, true)
  await click('对比原片')
  assert.equal((dialog.querySelector('[aria-label="调色视频预览"]') as HTMLCanvasElement).hidden, false)
  await React.act(async () => dialog.querySelector('[aria-label="亮度"]')!.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  assert.equal(renders.at(-1).brightness, 0)
  const fileInput = dialog.querySelector('[aria-label="导入 LUT 文件"]') as HTMLInputElement
  const file = { name: 'identity.cube', size: identityCube.length, text: async () => identityCube }
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
  await React.act(async () => fileInput.dispatchEvent(new window.Event('change', { bubbles: true })))
  assert.equal(renders.at(-1).lut.name, 'identity')
  await change('强度', 40)
  assert.equal(renders.at(-1).lutIntensity, 40)
  await click('应用')
  assert.equal(confirmed.length, 1)
  assert.equal(confirmed[0][0].lutIntensity, 40)
  assert.equal(confirmed[0][1], node.source)
  await change('强度', 0)
  await click('应用')
  assert.equal(confirmed[1][0].lutIntensity, 0)
  assert.equal(confirmed[1][0].lut.name, 'identity', '零强度也保留导入的 LUT，以便下次继续编辑')
  await click('重置')
  assert.equal((dialog.querySelector('[aria-label="亮度"]') as HTMLInputElement).value, '0')
  assert.equal((dialog.querySelector('[aria-label="强度"]') as HTMLInputElement).disabled, true)
  await click('应用')
  assert.equal(confirmed[2][0], null)
  await click('取消')
  assert.equal(closed, 1)
  await React.act(async () => root.render(null))
  assert.equal(disposed, 1)
})

test('color export processes frames, retains primary audio, respects trim and refuses incomplete conversion', async t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const context = {}
  window.HTMLCanvasElement.prototype.getContext = (() => context) as any
  let disposedInputs = 0, disposedRenderers = 0, invalid = false
  const conversions: any[] = [], renders: any[] = []
  const configLoader = createSourceLoader({})
  const { DEFAULT_COLOR_GRADING } = configLoader.load(configLoader.source('features/design-canvas/color-grading.ts'))
  const loader = createSourceLoader({
    './color-grading-renderer': { ColorGradingRenderer: class {
      render(...args: any[]) { renders.push(args) }
      dispose() { disposedRenderers++ }
    } },
    'mediabunny': {
      ALL_FORMATS: [], QUALITY_HIGH: 99, BlobSource: class {}, BufferTarget: class { buffer?: ArrayBuffer },
      Input: class { getPrimaryVideoTrack = async () => ({ getFirstTimestamp: async () => 5 }); getPrimaryAudioTrack = async () => ({ getFirstTimestamp: async () => 5 }); dispose() { disposedInputs++ } },
      Mp4OutputFormat: class {}, WebMOutputFormat: class {}, Output: class { options: any; constructor(options: any) { this.options = options } },
      Conversion: { init: async (options: any) => {
        conversions.push(options)
        return { isValid: !invalid, discardedTracks: invalid ? [{}] : [], execute: async () => {
          options.video.process({ displayWidth: 160, displayHeight: 90, timestamp: 5.2, draw: (target: any) => { assert.equal(target, context) } })
          options.output.options.target.buffer = new ArrayBuffer(8)
        } }
      } },
    },
  })
  const { exportColorGradedVideo } = loader.load(loader.source('features/design-canvas/color-grading-export.ts'))
  const blob = new Blob([new Uint8Array([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0])])
  const colorGrading = { ...DEFAULT_COLOR_GRADING, exposure: 30 }
  const result = await exportColorGradedVideo(blob, { colorGrading, trimStartMs: 1000, trimEndMs: 2000 })
  assert.equal(result.type, 'video/mp4')
  assert.equal(result.size, 8)
  assert.deepEqual(conversions[0].trim, { start: 6, end: 7 })
  assert.equal(conversions[0].tracks, 'primary')
  assert.equal(conversions[0].audio?.discard, undefined)
  assert.equal(conversions[0].video.forceTranscode, true)
  assert.equal(renders[0][3], colorGrading)
  assert.deepEqual(renders[0].slice(1, 3), [160, 90])
  invalid = true
  await assert.rejects(exportColorGradedVideo(blob, { colorGrading }), { reason: 'exportCodec' })
  assert.equal(disposedInputs, 2)
  assert.equal(disposedRenderers, 2)
})

test('color dialog lists preset LUTs and applies the selected look without touching the source', async t => {
  const language = await initTestI18n('zh-CN', 'fr-FR', 'ar')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  Object.defineProperties(window.HTMLVideoElement.prototype, { readyState: { configurable: true, get: () => 2 }, videoWidth: { configurable: true, get: () => 640 }, videoHeight: { configurable: true, get: () => 360 } })
  const renders: any[] = []
  const LutSelect = React.createContext<(value: string | null) => void>(() => {})
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/clip.mp4' }) }) },
    './color-grading-renderer': { ColorGradingRenderer: class { render(_source: unknown, _width: number, _height: number, grading: any) { renders.push(grading) } dispose() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/select': {
      Select: ({ value, onValueChange, children }: any) => React.createElement(LutSelect.Provider, { value: onValueChange }, React.createElement('div', { 'data-lut-value': value }, children)),
      SelectTrigger: ({ children }: any) => React.createElement('div', null, children),
      SelectValue: ({ children }: any) => React.createElement('span', null, children),
      SelectContent: ({ children }: any) => React.createElement('div', null, children),
      SelectGroup: ({ children }: any) => React.createElement('div', null, children),
      SelectLabel: ({ children }: any) => React.createElement('div', { className: 'lut-preset-label' }, children),
      SelectItem: function SelectItem({ value, children }: any) {
        const onValueChange = React.useContext(LutSelect)
        return React.createElement('button', { type: 'button', onClick: () => onValueChange(value) }, children)
      },
    },
  })
  const { VideoColorDialog } = loader.load(loader.source('features/design-canvas/VideoColorTools.tsx'))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'v1', type: 'video', source: 'assets/videos/clip.mp4', title: '测试视频' }
  await React.act(async () => root.render(React.createElement(VideoColorDialog, { node, sessionId: 's', designPath: '.monkeyai/design/s', onClose: () => {}, onConfirm: async () => {} })))
  const dialog = document.querySelector('[role="dialog"]')!
  assert.equal(dialog.querySelector('.lut-preset-label')!.textContent, '预设')
  const lutButtons = [...dialog.querySelectorAll('button')].map(button => button.textContent)
  for (const name of ['无', '人像·暖调', '人像·柔光', '风光·鲜艳', '自然·胶片', '旅拍·明亮', '经典·黑白', '现代·黑白', '杂志风', '柔光·黑白', '复古拍立得']) assert.ok(lutButtons.includes(name), name)
  const click = async (text: string) => {
    const button = [...dialog.querySelectorAll('button')].find(button => button.textContent === text) as HTMLButtonElement
    await React.act(async () => button.click())
  }
  await click('人像·暖调')
  assert.equal(dialog.querySelector('[data-lut-value]')!.getAttribute('data-lut-value'), '人像·暖调')
  assert.equal(renders.at(-1).lut.name, '人像·暖调')
  assert.equal(renders.at(-1).lut.size, 17)
  const selectedLut = renders.at(-1).lut
  await React.act(async () => { await language.changeLanguage('fr-FR') })
  assert.ok(dialog.textContent!.includes('Portrait chaleureux'))
  assert.equal(renders.at(-1).lut, selectedLut)
  const upload = dialog.querySelector<HTMLInputElement>('input[type=file]')!
  const data = 'TITLE "人像·暖调"\n' + identityCube
  Object.defineProperty(upload, 'files', { configurable: true, value: [{ name: 'same-name.cube', size: data.length, text: async () => data }] })
  await React.act(async () => { upload.dispatchEvent(new window.Event('change', { bubbles: true })) })
  assert.equal(dialog.querySelector('[data-lut-value]')?.getAttribute('data-lut-value'), 'imported')
  await React.act(async () => { await language.changeLanguage('ar') })
  assert.equal(renders.at(-1).lut.name, '人像·暖调')
  assert.equal(renders.at(-1).lut.size, 2)
  assert.ok(dialog.textContent!.includes('人像·暖调'))
  assert.ok(dialog.textContent!.includes('بورتريه دافئ'))
  await React.act(async () => { await language.changeLanguage('zh-CN') })
  assert.equal((dialog.querySelector('[aria-label="强度"]') as HTMLInputElement).disabled, false)
  assert.equal(node.source, 'assets/videos/clip.mp4')
  await click('无')
  assert.equal(dialog.querySelector('[data-lut-value]')!.getAttribute('data-lut-value'), 'none')
  assert.equal((dialog.querySelector('[aria-label="强度"]') as HTMLInputElement).disabled, true)
})

test('color preview keeps playing past a short metadata duration and only stops at a real trim', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  Object.defineProperties(window.HTMLVideoElement.prototype, { readyState: { configurable: true, get: () => 2 }, videoWidth: { configurable: true, get: () => 640 }, videoHeight: { configurable: true, get: () => 360 } })
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/clip.mp4' }) }) },
    './color-grading-renderer': { ColorGradingRenderer: class { render() {} dispose() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  })
  const { VideoColorDialog } = loader.load(loader.source('features/design-canvas/VideoColorTools.tsx'))
  const { DEFAULT_COLOR_GRADING } = loader.load(loader.source('features/design-canvas/color-grading.ts'))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'v1', type: 'video', source: 'assets/videos/clip.mp4', title: '测试视频', durationMs: 5000, trimStartMs: 0, trimEndMs: 5000, colorGrading: { ...DEFAULT_COLOR_GRADING, brightness: 5 } }
  await React.act(async () => root.render(React.createElement(VideoColorDialog, { node, sessionId: 's', designPath: '.monkeyai/design/s', onClose: () => {}, onConfirm: async () => {} })))
  const video = document.querySelector('video') as HTMLVideoElement
  assert.equal(video.className, 'is-texture-source')
  let duration = 0.2
  let currentTime = 0
  let pauses = 0
  Object.defineProperty(video, 'duration', { configurable: true, get: () => duration })
  Object.defineProperty(video, 'currentTime', { configurable: true, get: () => currentTime, set: value => { currentTime = value } })
  video.pause = () => { pauses += 1 }
  await React.act(async () => video.dispatchEvent(new window.Event('loadedmetadata')))
  currentTime = 0.2
  await React.act(async () => video.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(pauses, 0, '时长元数据尚未修正时，不能在 0.2 秒误判到尾并主动暂停')
  assert.equal(currentTime, 0.2, '误报的短时长不能把播放位置重置为开头')
  currentTime = 0.3
  await React.act(async () => video.dispatchEvent(new window.Event('play')))
  assert.equal(currentTime, 0.3, '恢复播放同样使用完整范围，不能按短时长重置位置')
  duration = 5
  await React.act(async () => video.dispatchEvent(new window.Event('durationchange')))
  currentTime = 0.6
  await React.act(async () => video.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(pauses, 0)
  assert.equal(document.querySelector('.video-playback-time')!.textContent, '00:00')
  assert.equal(document.querySelector('.video-playback-duration')!.textContent, '00:05')
  currentTime = 5
  await React.act(async () => video.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(pauses, 1)
})

for (const graded of [false, true]) test(`color preview shares trim bounds and honors native end without retrying (${graded ? 'graded' : 'original'})`, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  Object.defineProperties(window.HTMLVideoElement.prototype, {
    duration: { configurable: true, get: () => 0.2 },
    readyState: { configurable: true, get: () => 2 },
    videoWidth: { configurable: true, get: () => 640 },
    videoHeight: { configurable: true, get: () => 360 },
  })
  const loader = createSourceLoader({
    '@/services/acp': {},
    './color-grading-renderer': { ColorGradingRenderer: class { render() {} dispose() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  })
  const { ColorGradedVideo } = loader.load(loader.source('features/design-canvas/VideoColorTools.tsx'))
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const props = { url: 'https://media.example/clip.mp4', controlsLayout: 'inline', grading: graded ? { brightness: 5 } : null, startMs: 1000, endMs: 3000, durationMs: 6000 }
  await React.act(async () => root.render(React.createElement(ColorGradedVideo, props)))
  const media = host.querySelector('video')!
  let pauses = 0, plays = 0, currentTime = 1.2
  Object.defineProperty(media, 'currentTime', { configurable: true, get: () => currentTime, set: value => { currentTime = value } })
  media.pause = () => { pauses++ }
  media.play = async () => { plays++ }
  await React.act(async () => media.dispatchEvent(new window.Event('play')))
  assert.equal(currentTime, 1.2, '短元数据不能在真实裁剪区间内重置位置')
  await React.act(async () => media.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(pauses, 0)
  assert.equal(host.querySelector('.video-playback-duration')!.textContent, '00:02')
  currentTime = 3
  await React.act(async () => media.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(pauses, 1, '到达真实裁剪终点必须暂停')
  assert.equal(currentTime, 1)
  await React.act(async () => root.render(React.createElement(ColorGradedVideo, { ...props, startMs: 0, endMs: 6000 })))
  currentTime = 5.9
  await React.act(async () => media.dispatchEvent(new window.Event('ended')))
  assert.equal(currentTime, 0)
  assert.equal(plays, 0, '原生结束事件不能因保存时长略长而反复重试播放')
  media.dataset.hoverPreviewActive = 'true'
  await React.act(async () => media.dispatchEvent(new window.Event('ended')))
  assert.equal(plays, 1, '仅悬浮预览保留循环播放')
  delete media.dataset.hoverPreviewActive
  await React.act(async () => root.render(React.createElement(ColorGradedVideo, { ...props, startMs: 0, endMs: undefined, durationMs: undefined })))
  Object.defineProperty(media, 'duration', { configurable: true, get: () => Number.NaN })
  currentTime = 0.1
  await React.act(async () => media.dispatchEvent(new window.Event('play')))
  assert.equal(currentTime, 0.1, '未知时长不能当作零长度区间重置位置')
  await React.act(async () => media.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(pauses, 1)
})

test('color dialog uses a persistent single-row timeline below the picture with trim, sound and fullscreen', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const playing = new WeakSet<HTMLVideoElement>()
  const idleTimers = new Map<number, () => void>()
  let nextTimer = 0
  t.mock.method(window, 'setTimeout', (callback: () => void) => { const id = ++nextTimer; idleTimers.set(id, callback); return id })
  t.mock.method(window, 'clearTimeout', (id: number) => { idleTimers.delete(id) })
  Object.defineProperties(window.HTMLVideoElement.prototype, {
    paused: { configurable: true, get() { return !playing.has(this) } },
    duration: { configurable: true, get: () => 10 },
    readyState: { configurable: true, get: () => 2 },
    videoWidth: { configurable: true, get: () => 640 },
    videoHeight: { configurable: true, get: () => 360 },
    play: { configurable: true, value() { playing.add(this); this.dispatchEvent(new window.Event('play')); return Promise.resolve() } },
    pause: { configurable: true, value() { playing.delete(this); this.dispatchEvent(new window.Event('pause')) } },
  })
  let fullscreenTarget: HTMLElement | null = null
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreenTarget })
  Object.defineProperty(window.HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: async function () { fullscreenTarget = this; document.dispatchEvent(new window.Event('fullscreenchange')) } })
  document.exitFullscreen = async () => { fullscreenTarget = null; document.dispatchEvent(new window.Event('fullscreenchange')) }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/clip.mp4' }) }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  })
  const { VideoColorDialog } = loader.load(loader.source('features/design-canvas/VideoColorTools.tsx'))
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoColorDialog, {
    node: { id: 'v1', source: 'clip.mp4', trimStartMs: 1000, trimEndMs: 5000, durationMs: 10000 },
    sessionId: 's', designPath: '.monkeyai/design/s', onClose() {}, async onConfirm() {},
  })))
  const dialog = document.querySelector('[role="dialog"]')!
  const video = dialog.querySelector('video')!
  const controls = dialog.querySelector<HTMLElement>('.video-playback-controls.is-inline')!
  const picture = dialog.querySelector('.video-color-picture')!
  const row = controls.querySelector('.video-playback-row')!
  const range = controls.querySelector<HTMLInputElement>('[aria-label="视频播放位置"]')!
  assert.equal(picture.nextElementSibling, controls, '播放条独立于画面，不叠加遮挡')
  assert.equal(range.parentElement, row)
  assert.deepEqual([...row.children].map(element => element.getAttribute('aria-label') || element.textContent), ['播放视频', '00:00', '视频播放位置', '00:04', '静音', '全屏播放'])
  await React.act(async () => video.dispatchEvent(new window.Event('loadedmetadata')))
  assert.deepEqual([range.min, range.max], ['1', '5'])
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(range, '3')
    range.dispatchEvent(new window.Event('input', { bubbles: true }))
    range.dispatchEvent(new window.Event('pointerup', { bubbles: true }))
  })
  assert.equal(video.currentTime, 3)
  assert.equal(row.querySelector('.video-playback-time')!.textContent, '00:02')
  assert.equal(range.style.getPropertyValue('--video-progress'), '50%')
  await React.act(async () => (row.querySelector('[aria-label="播放视频"]') as HTMLButtonElement).click())
  assert.equal(video.paused, false)
  await React.act(async () => { [...idleTimers.values()].forEach(callback => callback()); idleTimers.clear() })
  assert.equal(controls.hidden, false, '独立播放条播放时仍常驻，不自动隐藏')
  await React.act(async () => (row.querySelector('[aria-label="暂停视频"]') as HTMLButtonElement).click())
  assert.equal(video.paused, true)
  await React.act(async () => (row.querySelector('[aria-label="静音"]') as HTMLButtonElement).click())
  assert.equal(video.muted, true)
  await React.act(async () => (row.querySelector('[aria-label="开启声音"]') as HTMLButtonElement).click())
  assert.equal(video.muted, false)
  await React.act(async () => (row.querySelector('[aria-label="全屏播放"]') as HTMLButtonElement).click())
  assert.equal(fullscreenTarget, picture.parentElement)
  assert.equal(controls.hidden, false)
  await React.act(async () => (row.querySelector('[aria-label="退出全屏"]') as HTMLButtonElement).click())
  assert.equal(fullscreenTarget, null)
})

test('color dialog retains draft and reports failures instead of silently applying', async t => {
  const language = await initTestI18n('zh-CN', 'fr-FR')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  Object.defineProperties(window.HTMLVideoElement.prototype, { readyState: { configurable: true, get: () => 2 }, videoWidth: { configurable: true, get: () => 640 }, videoHeight: { configurable: true, get: () => 360 } })
  const loader = createSourceLoader({ '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/clip.mp4' }) }) }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { VideoColorDialog } = loader.load(loader.source('features/design-canvas/VideoColorTools.tsx'))
  const host = document.createElement('div'), root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoColorDialog, { node: { id: 'v1', source: 'assets/videos/clip.mp4' }, sessionId: 's', designPath: '.monkeyai/design/s', onClose: () => {}, onConfirm: async () => { throw new Error('保存失败') } })))
  const dialog = document.querySelector('[role="dialog"]')!
  const fileInput = dialog.querySelector('[aria-label="导入 LUT 文件"]') as HTMLInputElement
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [{ name: 'invalid.cube', size: 10, text: async () => 'invalid' }] })
  await React.act(async () => fileInput.dispatchEvent(new window.Event('change', { bubbles: true })))
  assert.match(dialog.textContent!, /仅支持|无效/)
  await React.act(async () => { await language.changeLanguage('fr-FR') })
  assert.match(dialog.querySelector('.video-color-error')!.textContent!, /une seule LUT 3D/)
  await React.act(async () => { await language.changeLanguage('zh-CN') })
  const apply = [...dialog.querySelectorAll('button')].find(button => button.textContent === '应用') as HTMLButtonElement
  assert.equal(apply.disabled, false)
  await React.act(async () => apply.click())
  assert.match(dialog.textContent!, /保存失败/)
  assert.equal(apply.disabled, false)
})
