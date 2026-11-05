/**
 * [INPUT]: 真实专家表单、图片准备器、React DOM 与可控设置仓库。
 * [OUTPUT]: 验证头像草稿的创建、保留、移除、失败重试、关闭及账号隔离，校验缩放和资源释放。
 * [POS]: 专家头像上传的界面回归；网络保存由替身记录，不创建真实资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const IMAGE = 'data:image/webp;base64,dGVzdA=='
const OLD_IMAGE = 'data:image/png;base64,b2xk'
let prepare: (file: File) => Promise<string> = async () => IMAGE
let settings: any
const auth = create(() => ({ account: { user: { id: 'me' }, server: { url: 'https://server.test' } } }))
const loader = createSourceLoader({
  'react-i18next': fakeTranslation(),
  '@hugeicons/react': { HugeiconsIcon: () => null },
  '@hugeicons/core-free-icons': {},
  sonner: { toast: { success() {}, error() {} } },
  '@/entities/account/store': { useAuth: auth },
  '@/features/settings/store': { useSettings: (select: any) => settings(select) },
  '@/features/settings/expert-avatar': { EXPERT_AVATAR_ACCEPT: 'image/png,image/jpeg,image/webp', prepareExpertAvatar: (file: File) => prepare(file) },
})
const { ServerExpertDialog } = loader.load(loader.source('pages/settings/sections/ServerExpertDialog.tsx'))
const tick = () => new Promise(resolve => setImmediate(resolve))

async function mount(t: TestContext, editing = false, save?: (...args: any[]) => Promise<unknown>) {
  prepare = async () => IMAGE
  auth.setState({ account: { user: { id: 'me' }, server: { url: 'https://server.test' } } })
  const calls: any[][] = []
  let closed = 0
  settings = create(() => ({
    config: { models: { all: [] }, server: { experts: [], rules: [], skills: [], connectors: [] } },
    getResourceImage: async () => ({ dataUrl: OLD_IMAGE }),
    getResource: async () => ({ resource: { id: 'writer', name: 'Writer', prompt: 'Write clearly', avatar_path: '/api/v1/experts/writer/avatar?v=1' }, etag: '"7"' }),
    saveResource: async (...args: any[]) => { calls.push(args); return save?.(...args) },
  }))
  const view = document.createElement('div')
  document.body.append(view)
  const root = createRoot(view)
  await React.act(async () => { root.render(React.createElement(ServerExpertDialog, { id: editing ? 'writer' : null, onClose: () => { closed++ } })); await tick() })
  let unmounted = false
  const unmount = async () => { if (!unmounted) { unmounted = true; await React.act(async () => root.unmount()); view.remove() } }
  t.after(unmount)
  return { calls, closed: () => closed, unmount }
}
async function fill(id: string, value: string) {
  const input = document.getElementById(id) as HTMLInputElement
  const proto = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function pick(file?: File) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
  assert.ok(input)
  await React.act(async () => {
    Object.defineProperty(input, 'files', { configurable: true, value: file ? [file] : [] })
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    await tick()
  })
}
async function submit() {
  await React.act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick() })
}
function button(key: string) {
  const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === key)
  assert.ok(node, key)
  return node
}
async function click(key: string) { await React.act(async () => { button(key).click(); await tick() }) }
const file = () => new File(['image'], 'avatar.png', { type: 'image/png' })

test('创建时选图只更新预览，保存时头像和专家内容一起提交', async t => {
  const f = await mount(t)
  await fill('server-expert-name', 'Writer')
  await fill('server-expert-prompt', 'Write clearly')
  await pick(file())
  assert.equal(f.calls.length, 0)
  assert.equal(document.querySelector('img')?.getAttribute('src'), IMAGE)
  await submit()
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0][0], 'expert')
  assert.equal(f.calls[0][1].avatar, IMAGE)
  assert.equal(f.calls[0][1].prompt, 'Write clearly')
  assert.equal(f.closed(), 1)
})

test('图片准备期间禁止保存，关闭后不保存迟到的头像', async t => {
  const f = await mount(t)
  await fill('server-expert-name', 'Writer')
  await fill('server-expert-prompt', 'Write clearly')
  let finish!: (value: string) => void
  prepare = () => new Promise(resolve => { finish = resolve })
  await pick(file())
  assert.equal(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled, true)
  await submit()
  assert.equal(f.calls.length, 0)
  await f.unmount()
  await React.act(async () => { finish(IMAGE); await tick() })
  assert.equal(f.calls.length, 0)
})

test('编辑未改头像时省略字段，保留原头像和版本', async t => {
  const f = await mount(t, true)
  assert.equal(document.querySelector('img')?.getAttribute('src'), OLD_IMAGE)
  await pick()
  await fill('server-expert-name', 'Renamed')
  await submit()
  assert.deepEqual(f.calls, [['expert', { name: 'Renamed' }, 'writer', '"7"']])
})

test('替换后保存失败保留头像与正文，重试仍提交同一草稿', async t => {
  let attempts = 0
  const f = await mount(t, true, async () => { if (++attempts === 1) throw new Error('offline') })
  await pick(file())
  await fill('server-expert-name', 'Renamed')
  await submit()
  assert.equal(f.closed(), 0)
  assert.equal(document.querySelector('img')?.getAttribute('src'), IMAGE)
  assert.equal((document.getElementById('server-expert-name') as HTMLInputElement).value, 'Renamed')
  await submit()
  assert.deepEqual(f.calls[0], ['expert', { name: 'Renamed', avatar: IMAGE }, 'writer', '"7"'])
  assert.deepEqual(f.calls[1], f.calls[0])
  assert.equal(f.closed(), 1)
})

test('移除已有头像提交 null，新建时撤销选图不提交头像字段', async t => {
  const editing = await mount(t, true)
  await click('settings.experts.avatar.remove')
  assert.equal(document.querySelector('img'), null)
  await submit()
  assert.equal(editing.calls[0][1].avatar, null)
  await editing.unmount()
  const creating = await mount(t)
  await fill('server-expert-name', 'Writer')
  await fill('server-expert-prompt', 'Write clearly')
  await pick(file())
  await click('settings.experts.avatar.remove')
  await submit()
  assert.equal(Object.hasOwn(creating.calls[0][1], 'avatar'), false)
})

test('选图失败保留原头像，可以重新选择同一文件', async t => {
  const f = await mount(t, true)
  prepare = async () => { throw new Error('unsupported') }
  await pick(file())
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /avatar.unsupported/)
  assert.equal(document.querySelector('img')?.getAttribute('src'), OLD_IMAGE)
  prepare = async () => IMAGE
  await pick(file())
  assert.equal(document.querySelector('[role="alert"]'), null)
  await submit()
  assert.equal(f.calls[0][1].avatar, IMAGE)
})

test('服务端不支持头像时明确提示并保留草稿，移除选图后可以继续保存', async t => {
  const f = await mount(t, false, async (_kind, input) => { if (input.avatar) throw new Error('expert_avatar_unsupported') })
  await fill('server-expert-name', 'Writer')
  await fill('server-expert-prompt', 'Write clearly')
  await pick(file())
  await submit()
  assert.equal(f.closed(), 0)
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /avatar.serverUnsupported/)
  assert.equal(document.querySelector('img')?.getAttribute('src'), IMAGE)
  await click('settings.experts.avatar.remove')
  await submit()
  assert.equal(Object.hasOwn(f.calls[1][1], 'avatar'), false)
  assert.equal(f.closed(), 1)
})

test('换账号清除表单并丢弃上个账号尚未完成的选图', async t => {
  const f = await mount(t)
  let finish!: (value: string) => void
  prepare = () => new Promise(resolve => { finish = resolve })
  await fill('server-expert-name', 'Old account draft')
  await pick(file())
  await React.act(async () => { auth.setState({ account: { user: { id: 'another' }, server: { url: 'https://server.test' } } }); await tick() })
  await React.act(async () => { finish(IMAGE); await tick() })
  assert.equal((document.getElementById('server-expert-name') as HTMLInputElement).value, '')
  assert.equal(document.querySelector('img'), null)
  assert.equal(f.calls.length, 0)
})

test('真实图片准备器限制文件类型和大小，等比缩小并释放位图', async t => {
  const actual = createSourceLoader({})
  const { prepareExpertAvatar } = actual.load(actual.source('features/settings/expert-avatar.ts')) as typeof import('../src/features/settings/expert-avatar')
  await assert.rejects(prepareExpertAvatar(new File(['<svg/>'], 'avatar.svg', { type: 'image/svg+xml' })), /unsupported/)
  await assert.rejects(prepareExpertAvatar(new File([], 'empty.png', { type: 'image/png' })), /invalidImage/)
  await assert.rejects(prepareExpertAvatar(new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' })), /tooLarge/)
  let closed = 0
  const bitmap = { width: 1000, height: 500, close: () => { closed++ } }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap')
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async () => bitmap })
  t.after(() => { if (original) Object.defineProperty(globalThis, 'createImageBitmap', original); else Reflect.deleteProperty(globalThis, 'createImageBitmap') })
  const draws: unknown[][] = []
  t.mock.method(window.HTMLCanvasElement.prototype, 'getContext', () => ({ drawImage: (...args: unknown[]) => draws.push(args) }) as any)
  t.mock.method(window.HTMLCanvasElement.prototype, 'toDataURL', function(this: HTMLCanvasElement, mime: string, quality: number) {
    assert.equal(this.width, 256); assert.equal(this.height, 128)
    assert.equal(mime, 'image/webp'); assert.equal(quality, 0.9)
    return IMAGE
  })
  assert.equal(await prepareExpertAvatar(file()), IMAGE)
  assert.deepEqual(draws[0], [bitmap, 0, 0, 256, 128])
  assert.equal(closed, 1)
  bitmap.width = 25_000_001; bitmap.height = 1
  await assert.rejects(prepareExpertAvatar(file()), /tooLarge/)
  assert.equal(closed, 2)
})
