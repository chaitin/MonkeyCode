/**
 * [INPUT]: 依赖真实替换表单与资源弹窗、隔离 DOM、宿主选择和设置仓库替身。
 * [OUTPUT]: 验证预检阻止无效上传、换选清除旧错误、取消保留选择，以及版本冲突恢复和卸载隔离。
 * [POS]: 技能替换交互回归；只替换文件选择与网络，保留真实组件提交和错误状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const dom = createMarkdownDom()
Object.defineProperty(document.defaultView!, 'PointerEvent', { value: document.defaultView!.MouseEvent })
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

async function fixture(t: TestContext, options: {
  discover?: (paths: string[]) => Promise<unknown[]>
  upload?: () => Promise<void>
} = {}) {
  let chosen = [{ name: 'skill.zip', uri: 'file:///skill.zip' }]
  let closed = 0, reads = 0
  const checked: string[][] = [], uploads: unknown[][] = [], notices: string[] = []
  const settings = create(() => ({
    getResource: async () => { reads++; return { resource: { id: 'skill' }, etag: `"${reads}"` } },
    discoverSkills: async (paths: string[]) => {
      checked.push(paths)
      return options.discover ? options.discover(paths) : [{ path: paths[0], name: 'skill.zip', skillName: 'skill' }]
    },
    uploadSkill: async (...args: unknown[]) => { uploads.push(args); await options.upload?.() },
  }))
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    'react-i18next': fakeTranslation(),
    sonner: { toast: { success: (text: string) => notices.push(text), error: (text: string) => notices.push(text) } },
    '@/features/settings/store': { useSettings: settings },
    '@/services/host': { host: { pickFiles: async () => chosen } },
  })
  const { ReplaceSkillDialog } = loader.load(loader.source('pages/settings/sections/SkillReplaceDialog.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let mounted = true
  const unmount = async () => {
    if (!mounted) return
    mounted = false
    await React.act(async () => root.unmount())
    container.remove()
  }
  t.after(unmount)
  await React.act(async () => {
    root.render(React.createElement(ReplaceSkillDialog, { skill: { id: 'skill', name: 'skill' }, onClose: () => { closed++ } }))
    await tick()
  })
  function button(label: string) {
    const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === label)
    assert.ok(found, label)
    return found
  }
  async function click(label: string) { await React.act(async () => { button(label).click(); await tick() }) }
  return {
    checked, uploads, notices, button, click, unmount,
    reads: () => reads, closed: () => closed,
    alert: () => document.querySelector('[role="alert"]')?.textContent ?? '',
    choose: async (files = chosen) => { chosen = files; await click('settings.skills.chooseZip') },
  }
}

test('replacement waits for preflight and never uploads a rejected file', async t => {
  let finish!: (value: unknown[]) => void
  const f = await fixture(t, { discover: () => new Promise(resolve => { finish = resolve }) })
  await f.choose()
  assert.equal(f.button('settings.common.save').disabled, true)
  assert.match(document.querySelector('[role="status"]')!.textContent!, /settings.skills.parsingImport/)
  await React.act(async () => { finish([{ error: 'skill_content_too_large' }]); await tick() })
  assert.match(f.alert(), /settings.skills.manifestTooLarge/)
  assert.equal(f.button('settings.common.save').disabled, true)
  assert.equal(f.uploads.length, 0)
})

test('reselecting the same path clears its old upload error and preserves the server reason', async t => {
  let fail = true
  const f = await fixture(t, { upload: async () => { if (fail) throw { message: 'Invalid request', data: { reason: 'skill_package_rejected: 目录配额不足' } } } })
  await f.choose()
  await f.click('settings.common.save')
  assert.match(f.alert(), /settings.skills.importRejectedReason reason=目录配额不足/)
  assert.equal([...document.querySelectorAll('button')].some(node => node.textContent === 'settings.resources.reload'), false)
  await f.choose()
  assert.equal(f.alert(), '')
  assert.equal(f.checked.length, 2)
  fail = false
  await f.click('settings.common.save')
  assert.deepEqual(f.uploads, [['file:///skill.zip', 'skill', '"1"'], ['file:///skill.zip', 'skill', '"1"']])
  assert.equal(f.closed(), 1)
})

test('a corrected selection clears preflight failure and cancel preserves that selection', async t => {
  const f = await fixture(t, { discover: async paths => [{ error: paths[0].includes('bad') ? 'skill_manifest_missing' : undefined }] })
  await f.choose([{ name: 'bad.zip', uri: 'file:///bad.zip' }])
  assert.match(f.alert(), /settings.skills.missingManifest/)
  await f.choose([{ name: 'fixed.zip', uri: 'file:///fixed.zip' }])
  assert.equal(f.alert(), '')
  await f.choose([])
  assert.equal(f.button('settings.common.save').disabled, false)
  await f.click('settings.common.save')
  assert.deepEqual(f.uploads, [['file:///fixed.zip', 'skill', '"1"']])
})

test('revision conflict reloads the resource and submits the new observed version', async t => {
  let conflict = true
  const f = await fixture(t, { upload: async () => { if (conflict) throw new Error('HTTP 412') } })
  await f.choose()
  await f.click('settings.common.save')
  assert.match(f.alert(), /settings.resources.changed/)
  await f.click('settings.resources.reload')
  assert.equal(f.reads(), 2)
  assert.equal(f.alert(), '')
  assert.equal(f.checked.length, 1)
  conflict = false
  await f.click('settings.common.save')
  assert.equal(f.uploads[1]![2], '"2"')
})

test('late preflight completion after dismissal does not upload or show a notification', async t => {
  let finish!: (value: unknown[]) => void
  const f = await fixture(t, { discover: () => new Promise(resolve => { finish = resolve }) })
  await f.choose()
  await f.unmount()
  await React.act(async () => { finish([{ error: 'skill_manifest_missing' }]); await tick() })
  assert.equal(f.uploads.length, 0)
  assert.deepEqual(f.notices, [])
})
