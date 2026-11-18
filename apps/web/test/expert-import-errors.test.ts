/**
 * [INPUT]: 真实专家导入弹窗、中英文词表、隔离 DOM 和设置仓库替身。
 * [OUTPUT]: 验证预检失败显示依赖名称及本地化原因，阻止导入且允许关闭。 覆盖技能回执超时与主动继续。
 * [POS]: 专家包预检错误的界面回归，不发网络请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import enUS from '../src/shared/i18n/locales/en-US.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const dom = createMarkdownDom()
Object.defineProperty(document.defaultView!, 'PointerEvent', { value: document.defaultView!.MouseEvent })
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

async function dialogFixture(language: string, messages: typeof zhCN | typeof enUS, settings: unknown) {
  const translate = (key: string, values: Record<string, unknown> = {}) => {
    const text = key.split('.').reduce((value: any, key: string) => value?.[key], messages)
    return String(text ?? key).replace(/{{(\w+)}}/g, (_, key: string) => String(values[key] ?? ''))
  }
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
    '@hugeicons/react': await import('@hugeicons/react'),
    'react-i18next': { useTranslation: () => ({ t: translate, i18n: { language } }) },
    '@/features/settings/store': { useSettings: settings },
    '@/shared/markdown/Markdown': { Markdown: () => null },
  })
  const { ExpertImportDialog } = loader.load(loader.source('pages/settings/sections/ExpertImportDialog.tsx'))
  return { ExpertImportDialog, translate }
}

for (const [language, messages] of [['zh-CN', zhCN], ['en-US', enUS]] as const) {
  test(`expert preflight displays the dependency and translated cause in ${language}`, async context => {
    let imports = 0, closed = 0
    const settings = create(() => ({
      config: { server: { connectors: [] } },
      discoverExpert: async () => { throw Object.assign(new Error('Internal error'), { data: { details: '技能 "alpha" 预检失败: skill_import_missing_description' } }) },
      importExpert: async () => { imports++ },
    }))
    const { ExpertImportDialog, translate } = await dialogFixture(language, messages, settings)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    context.after(async () => { await React.act(async () => root.unmount()); container.remove() })
    await React.act(async () => {
      root.render(React.createElement(ExpertImportDialog, { path: '/expert.zip', onClose: () => { closed++ } }))
      await new Promise<void>(resolve => setImmediate(resolve))
    })
    const dialog = document.querySelector('[role="dialog"]')!
    const expected = language === 'zh-CN'
      ? '技能“alpha”预检失败：SKILL.md 的 description 必须填写非空文本，请补全后重新导入。'
      : 'Skill “alpha” failed validation: The description in SKILL.md must be non-empty text. Fill it in and import again.'
    assert.equal(dialog.querySelector('[role="alert"]')?.textContent, expected)
    const submit = [...dialog.querySelectorAll('button')].find(button => button.textContent === translate('settings.experts.confirmImport'))!
    assert.equal(submit.disabled, true)
    await React.act(async () => submit.click())
    assert.equal(imports, 0)
    const close = dialog.querySelector<HTMLButtonElement>(`button[aria-label="${translate('settings.common.close')}"]`)!
    await React.act(async () => close.click())
    assert.equal(closed, 1)
  })
}

test('上传超时显示技能与专家状态，用户确认后才核对并继续', async context => {
  let writes = 0
  const settings = create(() => ({
    config: { server: { connectors: [] } },
    discoverExpert: async () => ({ name: '商务投标专家', sha256: 'digest', skills: [], rules: [], connectors: [], ignoredFields: [] }),
    importExpert: async () => {
      writes++
      if (writes === 1) return {
        error: 'Expert import failed; creation outcome unknown, do not automatically retry',
        failedResource: 'skill:bid-fill', cause: 'timeout', outcomeUnknown: true, canResume: true,
        skills: [{ name: 'bid-generate', id: 'private-id' }], rules: [],
      }
      return { expert: { resource: { name: '商务投标专家' } }, skills: [{ name: 'bid-fill', id: 'filled', reused: true }], rules: [] }
    },
  }))
  const { ExpertImportDialog } = await dialogFixture('zh-CN', zhCN, settings)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  context.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  await React.act(async () => { root.render(React.createElement(ExpertImportDialog, { path: '/expert.zip', onClose() {} })) })
  const dialog = document.querySelector('[role="dialog"]')!
  const button = (text: string) => [...dialog.querySelectorAll('button')].find(item => item.textContent === text)!
  await React.act(async () => button('确认导入').click())
  assert.match(dialog.textContent!, /尚未确认技能「bid-fill」是否已保存.*等待服务器确认超时。.*专家本身尚未创建。.*bid-generate/s)
  assert.doesNotMatch(dialog.textContent!, /Expert import failed|skill:|private-id/)
  assert.equal(writes, 1)
  await React.act(async () => button('核对并继续').click())
  assert.equal(writes, 2)
  assert.match(dialog.textContent!, /商务投标专家.*已创建.*bid-fill.*复用已有资源/s)
  assert.equal(button('核对并继续'), undefined)
})
