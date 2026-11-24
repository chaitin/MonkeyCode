/**
 * [INPUT]: 依赖真实知识库表单、账号客户端、共用头像字段与隔离 React DOM。
 * [OUTPUT]: 验证创建与更换随表单保存、保留和撤销、原 ETag、失败草稿、准备状态与卸载隔离。
 * [POS]: 知识库图标上传界面回归；仅替换图片解码和账号传输，不创建真实资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import type { KnowledgeBaseInput } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const IMAGE = 'data:image/webp;base64,bmV3', OLD_IMAGE = 'data:image/png;base64,b2xk'
const path = '/api/v1/kb/library/avatar?v=old'
const tick = () => new Promise(resolve => setImmediate(resolve))

async function fixture(t: TestContext, { editing = false, allowed = true, save }: { editing?: boolean; allowed?: boolean; save?: () => Promise<void> } = {}) {
  const auth = create(() => ({ account: { user: { id: 'owner' }, server: { url: 'https://test.invalid' } } }))
  const calls: { input: KnowledgeBaseInput; id?: string; etag?: string }[] = []
  let prepare: (file: File) => Promise<string> = async () => IMAGE, closed = 0
  const kb = { id: 'library', name: '原名称', description: '原简介', avatar_path: path, permissions: { can_manage_knowledge_base: allowed } }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => React.createElement('svg') },
    '@hugeicons/core-free-icons': {},
    sonner: { toast: { success() {}, error() {} } },
    '@/entities/account/store': { useAuth: auth },
    '@/features/settings/store': { useSettings: () => undefined },
    '@/features/settings/avatar-image': { AVATAR_ACCEPT: 'image/png,image/jpeg,image/webp', prepareAvatarImage: (file: File) => prepare(file) },
    './account': { requestAccount: async (method: string, params: { userId: string; serverUrl: string; input: KnowledgeBaseInput; id?: string; etag?: string }) => {
      assert.equal(params.userId, 'owner'); assert.equal(params.serverUrl, 'https://test.invalid')
      if (method === '_monkeyai/kb/get') return { resource: kb, etag: '"3"' }
      if (method === '_monkeyai/kb/image') return { path, dataUrl: OLD_IMAGE }
      assert.equal(method, '_monkeyai/kb/save')
      calls.push({ input: params.input, id: params.id, etag: params.etag })
      await save?.()
      return { resource: kb, etag: '"4"' }
    } },
  })
  const { knowledgeClient } = loader.load(loader.source('services/knowledge-bases.ts'))
  const client = knowledgeClient({ userId: 'owner', serverUrl: 'https://test.invalid' }, () => auth.getState().account.user.id === 'owner')
  const { KnowledgeBaseDialog } = loader.load(loader.source('pages/settings/sections/KnowledgeBaseDialogs.tsx'))
  const view = document.createElement('div'); document.body.append(view)
  const root = createRoot(view)
  await React.act(async () => { root.render(React.createElement(KnowledgeBaseDialog, { client, id: editing ? 'library' : undefined, onClose: () => { closed++ }, onSaved() {} })); await tick() })
  let mounted = true
  const unmount = async () => { if (mounted) { mounted = false; await React.act(async () => root.unmount()); view.remove() } }
  t.after(unmount)
  return { calls, auth, closed: () => closed, unmount, prepare: (next: typeof prepare) => { prepare = next } }
}

async function fill(id: string, value: string) {
  const input = document.getElementById(id) as HTMLInputElement
  const proto = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function pick() {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
  await React.act(async () => {
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['image'], 'icon.png', { type: 'image/png' })] })
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    await tick()
  })
}
async function submit() {
  await React.act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick() })
}
const image = () => document.querySelector<HTMLImageElement>('.resource-avatar-image img')?.src
const clear = () => document.querySelector<HTMLButtonElement>('.resource-avatar-remove')
async function undo() { await React.act(async () => { assert.ok(clear()); clear()!.click(); await tick() }) }

test('知识库创建时选图只更新草稿，名称简介和图标通过账号通道一次保存', async t => {
  const f = await fixture(t)
  await submit()
  assert.equal(document.activeElement?.id, 'kb-name')
  assert.equal(document.activeElement?.getAttribute('aria-describedby'), 'kb-name-error')
  assert.deepEqual(f.calls, [])
  await fill('kb-name', '  新资料  '); await fill('kb-description', '完整\n简介')
  await pick()
  assert.equal(f.calls.length, 0)
  assert.equal(image(), IMAGE)
  await submit()
  assert.deepEqual(f.calls, [{ input: { name: '新资料', description: '完整\n简介', avatar: IMAGE }, id: undefined, etag: undefined }])
  assert.equal(f.closed(), 1)
})

test('未更换保留原图，撤销新选图恢复原图并仍使用原 ETag', async t => {
  const f = await fixture(t, { editing: true })
  assert.equal(image(), OLD_IMAGE)
  assert.equal(clear(), null, '已保存图标不提供未支持的删除动作')
  await pick(); assert.equal(image(), IMAGE)
  await undo(); assert.equal(image(), OLD_IMAGE)
  await fill('kb-name', '改名')
  await submit()
  assert.deepEqual(f.calls, [{ input: { name: '改名', description: '原简介' }, id: 'library', etag: '"3"' }])
})

test('新建撤销选图后可用默认图标保存', async t => {
  const f = await fixture(t)
  await fill('kb-name', '默认资料')
  await pick(); await undo()
  assert.equal(image(), undefined)
  await submit()
  assert.equal(Object.hasOwn(f.calls[0].input, 'avatar'), false)
})

test('图标保存失败保留草稿，显式重试保持图标和原版本', async t => {
  let attempts = 0
  const f = await fixture(t, { editing: true, save: async () => { if (++attempts === 1) throw new Error('kb_avatar_unavailable') } })
  await pick(); await fill('kb-description', '新简介')
  await submit()
  assert.equal(f.closed(), 0)
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /knowledgeBases.avatar.serverUnavailable/)
  assert.equal(image(), IMAGE)
  assert.equal((document.getElementById('kb-description') as HTMLTextAreaElement).value, '新简介')
  assert.equal(f.calls.length, 1)
  await submit()
  assert.deepEqual(f.calls[1], f.calls[0])
  assert.equal(f.calls[1].etag, '"3"')
  assert.equal(f.closed(), 1)
})

test('图片准备中禁止保存，卸载后迟到结果不提交', async t => {
  const f = await fixture(t)
  await fill('kb-name', '资料')
  let finish!: (value: string) => void
  f.prepare(() => new Promise(resolve => { finish = resolve }))
  await pick()
  assert.equal(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled, true)
  await submit(); assert.equal(f.calls.length, 0)
  await f.unmount()
  await React.act(async () => { finish(IMAGE); await tick() })
  assert.equal(f.calls.length, 0)
})

test('选图失败保留原图，重选同一文件可恢复', async t => {
  const f = await fixture(t, { editing: true })
  f.prepare(async () => { throw new Error('unsupported') })
  await pick()
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /knowledgeBases.avatar.unsupported/)
  assert.equal(image(), OLD_IMAGE)
  f.prepare(async () => IMAGE)
  await pick()
  assert.equal(document.querySelector('[role="alert"]'), null)
  await submit(); assert.equal(f.calls[0].input.avatar, IMAGE)
})

test('无管理权限不能选图或提交，旧账号表单不能写入新账号', async t => {
  const denied = await fixture(t, { editing: true, allowed: false })
  assert.equal(document.querySelector<HTMLInputElement>('input[type="file"]')?.disabled, true)
  await pick(); await submit(); assert.equal(denied.calls.length, 0)
  await denied.unmount()
  const old = await fixture(t, { editing: true })
  await pick()
  await React.act(async () => { old.auth.setState({ account: { user: { id: 'other' }, server: { url: 'https://test.invalid' } } }); await tick() })
  await submit(); assert.equal(old.calls.length, 0)
})
