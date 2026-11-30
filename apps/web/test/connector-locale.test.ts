/**
 * [INPUT]: 依赖桌面十语离线词表、真实连接器表单和隔离账号夹具。
 * [OUTPUT]: 核对凭据编辑、测试、撤销与授权等待的热切换。会话菜单按当前语言显示可用凭据数量，选择时只绑定一次原始 ID。
 * 设备定时连接器的列表、详情和开关使用窗口译名，写入使用原始服务键。
 * [POS]: 从设置目录进入实际表单，记录账号和设备偏好的写入。OAuth 使用本地返回值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act } from 'react'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { initTestI18n } from './helpers/load-source.ts'
import { connector, credential, fixture } from './helpers/connectors.ts'

const languages = DESKTOP_LOCALES.map(item => item.value)

test('设备定时连接器随窗口切换十语，保留真实服务键和用户连接名', async t => {
  const locale = await initTestI18n(...languages)
  const f = await fixture(t, connector(), false, 'session', locale)
  const state = f.settings.getState()
  const key = 'desktop_schedules'
  await act(async () => f.settings.setState({ sessionResources: { session: {
    ...state.sessionResources.session,
    snapshot: { items: [{ id: 'mcp-server/' + key, kind: 'mcp_server', source: 'mcp', name: key, enabled: true, available: true }] },
  } } }))
  await f.openTools()
  const row = () => document.querySelector<HTMLElement>('[data-connector-id="desktop_schedules"]')!
  for (const language of languages) {
    await act(async () => { await locale.changeLanguage(language) })
    assert.equal(row().querySelector('.capability-name')?.textContent, locale.t('schedule.title'), language)
  }
  await f.click(row())
  assert.equal(document.querySelector('.capability-detail-header .capability-name')?.textContent, locale.t('schedule.title'))
  await f.click(document.querySelector<HTMLElement>('.capability-detail-header [role="switch"]')!)
  assert.deepEqual(f.sessionWrites, [['session', 'mcp/desktop_schedules', false]])
  await act(async () => f.settings.setState({ config: { ...state.config, mcp: [{ name: key }] } }))
  assert.equal(document.querySelector('.capability-detail-header .capability-name')?.textContent, key)
})

test('同一会话切换十语后，选择具名凭据只启用当前会话的连接器', async t => {
  const locale = await initTestI18n(...languages)
  const names = ['Studio — 東京', 'فريق البحث']
  const item = connector({ credentials: [credential({ name: names[0] }), credential({ id: 'research', name: names[1] })] })
  const f = await fixture(t, item, false, 'session', locale)
  await f.openTools()
  await f.click(f.toggle())
  const choices = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  const selected = choices()[1]!
  await act(async () => selected.focus())
  for (const language of languages) {
    await act(async () => { await locale.changeLanguage(language) })
    const hint = document.querySelector('.capability-credential-hint')?.textContent
    assert.equal(hint, locale.t('capabilities.tools.chooseCredentialHint', { count: 2 }), language)
    if (language === 'ru-RU') assert.match(hint!, /2 набора учётных данных/)
    if (language === 'ja-JP') assert.match(hint!, /認証情報が 2 件/)
    if (language === 'ar') assert.match(hint!, /مجموعتان من بيانات الاعتماد/)
    assert.deepEqual(choices().map(option => option.querySelector('.capability-name')?.textContent), names)
    assert.equal(document.activeElement, selected)
    assert.equal(f.currentEnabled(), false)
  }
  assert.deepEqual(f.credentialWrites, [])
  await f.click(selected)
  assert.deepEqual(f.credentialWrites, [['session', 'docs', 'research']])
  assert.equal(f.currentEnabled(), true)
  assert.deepEqual(f.writes, [])
})

test('十语切换保留凭据草稿，替换标头、测试连接和撤销分别提交', async t => {
  const locale = await initTestI18n(...languages)
  const original = credential({ name: '文档 — Studio' })
  const f = await fixture(t, connector({ credentials: [original] }), false, undefined, locale)
  const updates: unknown[][] = [], tests: unknown[][] = [], revocations: unknown[][] = []
  let finishRevoke!: () => void
  const pendingRevoke = new Promise<void>(resolve => { finishRevoke = resolve })
  f.settings.setState({
    updateCredential: async (...args: unknown[]) => { updates.push(args) },
    testConnector: async (...args: unknown[]) => { tests.push(args); return { tool_count: 2 } },
    revokeCredential: async (...args: unknown[]) => { revocations.push(args); await pendingRevoke },
  })
  await f.click(f.button(locale.t('settings.tools.catalog.credentialsFor', { name: 'Documents' })))
  await f.click(f.button(locale.t('settings.common.edit')))
  await f.input('credential-name', '東京 — حساب العمل')
  await f.click(document.getElementById('credential-replace')!)
  const header = document.querySelector<HTMLInputElement>('#credential-header-0')!
  const value = document.querySelector<HTMLInputElement>('#credential-value-0')!
  await f.input(header, 'X-Workspace-Key')
  await f.input(value, 'fixture-value')
  await act(async () => value.focus())
  for (const language of languages) {
    await act(async () => { await locale.changeLanguage(language) })
    assert.equal(document.activeElement, value)
    assert.equal(value.value, 'fixture-value')
    assert.equal(header.dir, 'ltr')
    assert.equal(value.dir, 'ltr')
    assert.equal(document.querySelector<HTMLLabelElement>('[for="credential-replace"]')?.textContent, locale.t('settings.credentials.replace'))
    const errorHint = locale.t('settings.tools.credentialsManagedHint')
    assert.ok(errorHint.includes(locale.t('settings.credentials.manage')), language)
    assert.ok(locale.t('settings.credentials.enableSelectionHint').includes(locale.t('settings.credentials.enable')), language)
    assert.equal(updates.length + tests.length + revocations.length, 0)
  }
  await f.submit()
  assert.deepEqual(updates, [['docs', original.id, { name: '東京 — حساب العمل', http_headers: { 'X-Workspace-Key': 'fixture-value' } }, 'revision']])
  await f.click(f.button(locale.t('settings.tools.test')))
  assert.deepEqual(tests, [['docs', original.id]])
  assert.ok(f.messages.includes('تم الاتصال. عُثر على أداتين.'))
  await f.click(f.button(locale.t('settings.credentials.revoke')))
  for (const language of languages) {
    await act(async () => { await locale.changeLanguage(language) })
    assert.ok(document.body.textContent?.includes(locale.t('settings.credentials.revokeHint', { connector: 'Documents', name: original.name })), language)
  }
  assert.deepEqual(revocations, [])
  await f.submit()
  assert.deepEqual(revocations, [['docs', original.id, 'revision']])
  assert.ok(f.button(locale.t('settings.credentials.revoking')).disabled)
  await act(async () => { await locale.changeLanguage('ja-JP'); finishRevoke() })
  assert.ok(f.messages.includes('認証情報を失効させました。'))
  assert.deepEqual(f.writes, [])
})

test('授权等待与过期提示可切换十语，只有手动重试才再次打开浏览器', async t => {
  const locale = await initTestI18n(...languages)
  const f = await fixture(t, connector({ authorization_method: 'oauth' }), false, undefined, locale)
  let notifyPollStarted!: () => void
  const pollStarted = new Promise<void>(resolve => { notifyPollStarted = resolve })
  let expireAuthorization!: () => void
  const authorizationResult = new Promise<{ status: 'expired' }>(resolve => {
    expireAuthorization = () => resolve({ status: 'expired' })
  })
  const ids: string[] = [], requests: unknown[][] = []
  f.settings.setState({
    authorizeConnector: async (...args: unknown[]) => {
      requests.push(args)
      return { id: 'request-' + requests.length, authorization_url: 'https://example.invalid/oauth/' + requests.length }
    },
    getConnectorAuthorization: async (id: string) => {
      ids.push(id)
      notifyPollStarted()
      return authorizationResult
    },
  })
  await f.click(f.toggle())
  await f.click(f.button(locale.t('settings.credentials.add')))
  await f.input('credential-name', 'Work — 東京')
  await f.submit()
  await pollStarted
  for (const language of languages) {
    await act(async () => { await locale.changeLanguage(language) })
    assert.ok(document.body.textContent?.includes(locale.t('settings.tools.awaitingAuthorization')))
  }
  await act(async () => { expireAuthorization(); await authorizationResult })
  for (const language of languages) {
    await act(async () => { await locale.changeLanguage(language) })
    assert.equal(document.querySelector('form [role="alert"]')?.textContent, locale.t('settings.tools.authorizationExpired'))
    assert.equal(document.querySelector<HTMLInputElement>('#credential-name')?.value, 'Work — 東京')
  }
  assert.deepEqual(ids, ['request-1'])
  assert.deepEqual(f.opened, ['https://example.invalid/oauth/1'])
  await f.submit()
  assert.deepEqual(f.opened, ['https://example.invalid/oauth/1', 'https://example.invalid/oauth/2'])
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1])
  assert.deepEqual(f.writes, [])
})
