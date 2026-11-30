/**
 * [INPUT]: 依赖项目创建表单、真实弹窗、随包词表和可控原生目录选择。
 * [OUTPUT]: 验证本机目录选择、名称补全、缺失字段定位、取消、切换语言后的失败恢复与 Unicode 名称上限。
 * [POS]: 项目表单回归；远程选择另由 directory-picker 测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { ProjectInput } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

async function fixture(t: any, kind = 'electron', i18n?: Awaited<ReturnType<typeof initTestI18n>>, mode: 'create' | 'relocate' | 'rename' = 'create') {
  const dom = createMarkdownDom()
  const window = document.defaultView!
  const globals = ['HTMLInputElement', 'HTMLButtonElement', 'HTMLDivElement', 'HTMLAnchorElement', 'SVGElement', 'Document', 'ShadowRoot']
  const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as any)[name] }))
  let pick: () => Promise<string | null> = async () => null
  let createError: unknown
  const submitted: ProjectInput[] = []
  const created: unknown[] = []
  let closed = 0
  const loader = createSourceLoader({
    'react-i18next': i18n ? createRequire(import.meta.url)('react-i18next') : fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/host': { host: { kind, pickFolder: () => pick() }, windowTarget: () => null },
    '@/entities/account/store': { useAuth: (select: any) => select({ account: { id: 'account' } }) },
    './store': { useProjects: (selector: any) => selector({ relocate: async (_id: string, cwd: string) => {
      submitted.push({ name: 'Test', cwd })
      if (createError) throw createError
    }, create: async (input: ProjectInput) => {
      submitted.push(input)
      if (createError) throw createError
      return { id: 'project', ...input, createdAt: '' }
    } }) },
  })
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const root = createRoot(document.createElement('div'))
  const { CreateProjectDialog } = loader.load(loader.source('features/projects/CreateProjectDialog.tsx'))
  t.after(async () => {
    await React.act(async () => root.unmount())
    globals.forEach((name, index) => previous[index] ? Object.defineProperty(globalThis, name, previous[index]!) : Reflect.deleteProperty(globalThis, name))
    dom.close()
  })
  const onClose = () => { closed++ }
  const element = mode === 'rename'
    ? React.createElement(loader.load(loader.source('app/shell/NameDialog.tsx')).NameDialog, {
        title: 'Rename', value: 'Test', open: true, onClose, onSave: async (name: string) => {
          submitted.push({ name, cwd: '/old' })
          if (createError) throw createError
        },
      })
    : mode === 'relocate'
    ? React.createElement(loader.load(loader.source('features/projects/RelocateProjectDialog.tsx')).RelocateProjectDialog,
        { project: { id: 'p', cwd: '/old', name: 'Test' }, onClose })
    : React.createElement(CreateProjectDialog, { onClose, onCreated: (project: unknown) => created.push(project) })
  const provider = createRequire(import.meta.url)('react-i18next').I18nextProvider
  await React.act(async () => root.render(i18n ? React.createElement(provider, { i18n }, element) : element))
  const folder = () => document.getElementById(mode === 'relocate' ? 'relocate-folder' : 'project-folder') as HTMLInputElement
  const name = () => document.getElementById('project-name') as HTMLInputElement
  const browse = () => document.querySelector<HTMLButtonElement>('button[aria-label="composer.chooseProjectFolder"]')!
  const fill = async (input: HTMLInputElement, value: string) => React.act(async () => {
    assert.ok(input)
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const submit = async () => React.act(async () => {
    document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  })
  return { folder, name, browse, fill, submit, submitted, created, closed: () => closed, setPicker: (fn: typeof pick) => { pick = fn }, setCreateError: (error?: unknown) => { createError = error } }
}

test('a project folder can be typed without a native picker and only the suggested name follows the path', async t => {
  const f = await fixture(t, 'browser')
  assert.equal(f.folder().disabled, false)
  assert.equal(f.browse().disabled, true)
  await f.fill(f.folder(), '/workspace/first')
  assert.equal(f.name().value, 'first')
  await f.fill(f.folder(), '/workspace/second/')
  assert.equal(f.name().value, 'second')
  await f.fill(f.name(), ' My project ')
  await f.fill(f.folder(), '   ')
  const save = document.querySelector<HTMLButtonElement>('button[type="submit"]')!
  assert.equal(save.disabled, false)
  await React.act(async () => save.click())
  assert.equal(document.activeElement, f.folder())
  assert.equal(f.folder().getAttribute('aria-describedby'), 'project-folder-error')
  assert.deepEqual(f.submitted, [])
  await f.fill(f.folder(), '  /workspace/a folder with spaces  ')
  assert.equal(f.name().value, ' My project ')
  await f.fill(f.name(), '   ')
  await f.submit()
  assert.equal(document.activeElement, f.name())
  assert.equal(document.getElementById('project-folder-error'), null)
  assert.deepEqual(f.submitted, [])
  await f.fill(f.name(), ' My project ')
  await f.submit()
  assert.deepEqual(f.submitted, [{ name: 'My project', cwd: '/workspace/a folder with spaces' }])
  assert.equal(f.created.length, 1)
  assert.equal(f.closed(), 1)
})

test('a chosen directory keeps its exact path including trailing spaces', async t => {
  const f = await fixture(t)
  const selected = '/workspace/project '
  f.setPicker(async () => selected)
  await React.act(async () => f.browse().click())
  await f.submit()
  assert.deepEqual(f.submitted, [{ name: 'project', cwd: selected }])
})

test('choosing a folder updates the editable path, preserves custom names and handles cancellation and failure', async t => {
  const f = await fixture(t)
  let resolve!: (path: string | null) => void
  f.setPicker(() => new Promise(done => { resolve = done }))
  await React.act(async () => f.browse().click())
  assert.equal(f.folder().disabled, true)
  await React.act(async () => resolve('/workspace/chosen'))
  assert.equal(f.folder().value, '/workspace/chosen')
  assert.equal(f.name().value, 'chosen')
  await f.fill(f.folder(), '/workspace/edited')
  assert.equal(f.name().value, 'edited')
  await f.fill(f.name(), 'Custom name')
  f.setPicker(async () => 'C:\\Workspace\\Second project\\')
  await React.act(async () => f.browse().click())
  assert.equal(f.folder().value, 'C:\\Workspace\\Second project\\')
  assert.equal(f.name().value, 'Custom name')
  f.setPicker(async () => null)
  await React.act(async () => f.browse().click())
  assert.equal(f.folder().value, 'C:\\Workspace\\Second project\\')
  assert.equal(f.name().value, 'Custom name')
  f.setPicker(async () => { throw new Error('Picker unavailable') })
  await React.act(async () => f.browse().click())
  assert.equal(document.querySelector('[role="alert"]')!.textContent, 'Picker unavailable')
  assert.equal(f.folder().disabled, false)
  assert.deepEqual(f.submitted, [], 'choosing a folder must not submit the form')
})

test('a rejected manually entered path remains editable and can be corrected and submitted again', async t => {
  const f = await fixture(t)
  await f.fill(f.folder(), '/missing/folder')
  // 运行时的原因码在 ACP 错误的结构化字段里，message 只是信封；直接读 message 会把 Invalid params 显示给用户
  f.setCreateError(Object.assign(new Error('Invalid params'), { code: -32602, data: { reason: 'project_folder_invalid' } }))
  await f.submit()
  assert.equal(document.querySelector('[role="alert"]')!.textContent, 'projects.errors.project_folder_invalid')
  assert.equal(f.folder().disabled, false)
  assert.equal(f.closed(), 0)
  await f.fill(f.folder(), '/workspace/existing')
  assert.equal(document.querySelector('[role="alert"]'), null)
  // 旧版引擎只把原因塞进 data.details，同样要能认出来
  f.setCreateError(Object.assign(new Error('Internal error'), { code: -32603, data: { details: 'project_folder_exists' } }))
  await f.submit()
  assert.equal(document.querySelector('[role="alert"]')!.textContent, 'projects.errors.project_folder_exists')
  f.setCreateError()
  await f.submit()
  assert.deepEqual(f.submitted.at(-1), { name: 'existing', cwd: '/workspace/existing' })
  assert.equal(f.closed(), 1)
})


for (const relocate of [false, true]) {
  test(`${relocate ? '重新指定' : '创建'}项目时已有的错误随语言切换，保留路径且不重发`, async t => {
    const locale = await initTestI18n('ja-JP', 'ar', 'de-DE', 'es-419', 'ru-RU', 'zh-CN', 'zh-TW', 'en-US', 'fr-FR', 'ko-KR')
    const f = await fixture(t, 'electron', locale, relocate ? 'relocate' : 'create')
    const path = '/workspace/مشروع 01'
    await f.fill(f.folder(), path)
    f.setCreateError(Object.assign(new Error('Invalid params'), { data: { reason: 'project_folder_exists' } }))
    await f.submit()
    for (const language of Object.keys(locale.options.resources!)) {
      await React.act(async () => { await locale.changeLanguage(language) })
      assert.equal(document.querySelector('[role="alert"]')?.textContent, locale.t('projects.errors.project_folder_exists'))
      assert.equal(f.folder().dir, 'ltr')
      assert.equal(f.folder().value, path)
      assert.equal(f.submitted.length, 1)
      assert.equal(f.closed(), 0)
    }
    f.setCreateError()
    await f.fill(f.folder(), '/new')
    await f.submit()
    assert.equal(f.closed(), 1)
  })
}

test('项目名按执行端的码点数计长，目录建议名保留完整字符', async t => {
  const f = await fixture(t)
  const limit = '𠮷'.repeat(80)
  await f.fill(f.folder(), '/work/' + limit + '野')
  assert.equal(f.name().value, limit)
  await f.fill(f.name(), limit + '野')
  await f.submit()
  assert.equal(f.submitted.length, 0)
  assert.equal(document.activeElement, f.name())
  await f.fill(f.name(), limit)
  await f.submit()
  assert.equal(f.submitted[0]?.name, limit)
})

test('重命名允许 80 个补充平面字符，切换语言后仍可修改并重试', async t => {
  const locale = await initTestI18n('ar', 'ja-JP')
  const f = await fixture(t, 'electron', locale, 'rename')
  const input = document.querySelector<HTMLInputElement>('form input')!
  const limit = '𠮷'.repeat(80)
  await f.fill(input, limit + '野')
  await f.submit()
  assert.equal(f.submitted.length, 0)
  assert.equal(document.querySelector('[role="alert"]')?.textContent, locale.t('projects.errors.project_name_invalid'))
  await f.fill(input, limit)
  f.setCreateError(new Error('project_not_found'))
  await f.submit()
  await React.act(async () => { await locale.changeLanguage('ja-JP') })
  assert.equal(input.value, limit)
  assert.equal(document.querySelector('[role="alert"]')?.textContent, locale.t('projects.notFound'))
  assert.equal(f.submitted.length, 1)
  f.setCreateError()
  await f.submit()
  assert.equal(f.submitted.at(-1)?.name, limit)
  assert.equal(f.closed(), 1)
})
