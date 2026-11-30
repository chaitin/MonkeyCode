/**
 * [INPUT]: 使用已载入隔离账号的设置窗、设备工作台、候选包内工具栏及本地连接器目录。
 * [OUTPUT]: 提供两份具名凭据的测试连接器，核对模型和凭据菜单在十语切换中的选择、名称与方向。
 * [POS]: 已登录安装包验收的一段操作。仅在工作台草稿选用资源，不发送消息。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { DESKTOP_LOCALES, type DesktopLocale } from '@monkeyai/protocol/desktop-locale'

const connectorId = '99111111-1111-4111-8111-111111111111'
const personalId = '99222222-2222-4222-8222-222222222222'
const teamId = '99333333-3333-4333-8333-333333333333'
const teamName = 'فريق البحث'

export function composerConnector(serverUrl: string) {
  const credentials = [[personalId, 'Studio — 東京'], [teamId, teamName]].map(([id, name]) => ({
    id, connector_id: connectorId, name, revision: 1, authorization_status: 'authorized', connection_status: 'unknown',
    mcp_gateway: { url: serverUrl + '/mcp', transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' },
    tools: [],
  }))
  return { id: connectorId, name: 'Studio Files', ownership_type: 'system', authorization_mode: 'independent',
    authorization_method: 'http_header', capabilities: ['catalog', 'invoke'], credentials }
}

export async function verifyComposerMenus(settings: BrowserWindow, workspace: BrowserWindow, waitFor: (win: BrowserWindow, expression: string) => Promise<void>) {
  const run = (js: string) => workspace.webContents.executeJavaScript(js)
  const wait = (condition: string) => waitFor(workspace, condition)
  async function click(selector: string) {
    const element = 'document.querySelector(' + JSON.stringify(selector) + ')'
    await wait(element)
    await run(element + '.click()')
  }
  async function switchLanguage(locale: DesktopLocale) {
    await settings.webContents.executeJavaScript(`document.querySelector('[role=dialog] button span[lang="${locale}"]').closest('button').click()`)
    await wait(`document.documentElement.lang === '${locale}'`)
  }

  // -- 模型名与分享人资料独立。没有姓名或邮箱时才显示共享归属。 --
  await click('.composer-model:not(:disabled):not([aria-disabled=true])')
  const shared = '.composer-menu-model-row[data-category=shared]'
  await wait(`document.querySelector('${shared} .composer-model-owner')`)
  const owners = new Set<string>()
  for (const { value: locale } of DESKTOP_LOCALES) {
    await switchLanguage(locale)
    const [name, owner] = await run(`[
      document.querySelector('${shared} .composer-menu-model-name').textContent,
      document.querySelector('${shared} .composer-model-owner').textContent]`)
    assert.equal(name, 'Studio Shared')
    if (locale === 'ja-JP') assert.equal(owner, '共有モデル')
    owners.add(owner)
  }
  assert.equal(owners.size, DESKTOP_LOCALES.length)
  await click(shared)
  await wait("document.querySelector('.composer-model-name')?.textContent === 'Studio Shared'")

  // -- 已有凭据在当前草稿中选择。两种文字的名称按自身方向显示。 --
  await click('.composer-options')
  await click('[data-slot="dropdown-menu-sub-trigger"][aria-label^="الموصلات"]')
  await click(`[data-connector-id="server/${connectorId}"]`)
  const choices = '[role=menuitemradio] .capability-name'
  await wait(`document.querySelectorAll('${choices}').length === 2`)
  const hints = new Set<string>()
  for (const { value: locale } of DESKTOP_LOCALES) {
    await switchLanguage(locale)
    const [hint, names] = await run(`[document.querySelector('.capability-credential-hint').textContent,
      Array.from(document.querySelectorAll('${choices}'), node => [node.textContent, getComputedStyle(node).direction])]`)
    assert.deepEqual(names.sort(), [['Studio — 東京', 'ltr'], [teamName, 'rtl']].sort())
    if (locale === 'ar') assert.match(hint, /مجموعتان من بيانات الاعتماد/)
    hints.add(hint)
  }
  assert.equal(hints.size, DESKTOP_LOCALES.length)
  await run(`Array.from(document.querySelectorAll('${choices}')).find(node => node.textContent === ${JSON.stringify(teamName)}).closest('[role=menuitemradio]').click()`)
  await wait(`document.querySelector('.capability-credential [role=combobox]')?.textContent.includes(${JSON.stringify(teamName)})`)
}
