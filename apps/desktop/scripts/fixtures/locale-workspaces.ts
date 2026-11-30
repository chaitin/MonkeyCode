/**
 * [INPUT]: 使用候选包的 runtime、引擎、preload 与 Web，给隔离账号提供设备、知识库和更新状态。
 * [OUTPUT]: 验证四窗同步十语及工作台操作。远端目录故障后，核对主窗口切换语言期间重试次数与恢复结果。
 * [POS]: locale-package 的已登录阶段。两个执行端使用不同的临时目录及回环地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { BrowserWindow, ipcMain } from 'electron'
import { DESKTOP_LOCALES, desktopLanguageDirection, type DesktopLocale } from '@monkeyai/protocol/desktop-locale'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { KNOWLEDGE_DOCUMENT_MAX_BYTES, type CloudEnvironment, type DeviceTarget, type FeedbackSubmitRequest, type KnowledgeDocumentInput } from '@monkeyai/protocol'
import type { Account } from '@monkeyai/host-bridge'
import { WEB_URL } from '../../src/main/web-security'
import { encodeCapture } from '../../src/main/capture'
import { composerConnector, verifyComposerMenus } from './locale-composer'
import { verifyFeedbackDraft } from './locale-feedback'
import { verifyUpdateDialog } from './locale-update'

const userId = '11111111-1111-4111-8111-111111111111'
const serverId = '22222222-2222-4222-8222-222222222222'
const libraryId = '33333333-3333-4333-8333-333333333333'
const libraryName = 'Notes — 東京 · القاهرة'
const folderId = '66666666-6666-4666-8666-666666666666'
const documentId = '55555555-5555-4555-8555-555555555555'
const documentName = 'Field notes.txt'
const cloud: CloudEnvironment = {
  id: '77777777-7777-4777-8777-777777777777', user_id: userId, name: 'Atlas 7 · مختبر', machine_id: null,
  desired: 'stopped', phase: 'stopped', generation: 3, observed_generation: 3, connectable: false,
  runtime_ready: false, storage_retained: true, workload_verified: false, stale: false, reason: '',
  spec: { resource: { cpu_millis: 2000, memory_bytes: 4 * 1024 ** 3 } },
  billing: { state: 'stopped', hourly_credits: '1234.000001', settled_credits: '2468.000002', prepaid_until: '2026-12-03T23:59:08Z' },
}
const saveLabels: Record<DesktopLocale, string> = {
  'zh-CN': '保存', 'en-US': 'Save', 'zh-TW': '儲存', 'ja-JP': '保存', 'ko-KR': '저장',
  'es-419': 'Guardar', 'fr-FR': 'Enregistrer', 'de-DE': 'Speichern', 'ru-RU': 'Сохранить', ar: 'حفظ',
}
const askWhenNeeded: Record<DesktopLocale, string> = {
  'zh-CN': '按需确认', 'en-US': 'Ask when needed', 'zh-TW': '視需要詢問', 'ja-JP': '必要に応じて確認', 'ko-KR': '필요할 때 승인 요청',
  'es-419': 'Preguntar cuando sea necesario', 'fr-FR': 'Demander si nécessaire', 'de-DE': 'Bei Bedarf nachfragen',
  'ru-RU': 'Спрашивать при необходимости', ar: 'طلب الإذن عند الحاجة',
}
const remote: DeviceTarget = { userId, serverId, machineId: '44444444-4444-4444-8444-444444444444', transport: 'relay', name: 'Studio — 東京' }
type WaitFor = (window: BrowserWindow, expression: string) => Promise<void>

// --- 两个真实执行进程，各自使用独立的工作区和启动密钥 ---
async function startRuntime(resources: string, profile: string, serverUrl: string, name: string, children: ChildProcess[]) {
  mkdirSync(profile, { recursive: true })
  const binary = (program: string) => join(resources, 'bin', program + (process.platform === 'win32' ? '.exe' : ''))
  const child = spawn(binary('monkeyai-runtime'), ['serve', '--profile-dir', profile, '--engine-bin', binary('ohmyagent')], { stdio: ['pipe', 'pipe', 'pipe'] })
  children.push(child)
  child.stderr.resume()
  const token = randomBytes(32).toString('base64url')
  const credentials = {
    server: serverUrl, tokens: { accessToken: 'locale-fixture-' + name, refreshToken: 'locale-fixture', expiresAt: '2099-01-01T00:00:00Z' },
    gatewayKey: { id: 'fixture', api_key: 'locale-fixture', key_prefix: 'locale', scopes: ['model:invoke', 'mcp:invoke'], expires_at: null },
  }
  const lines = createInterface({ input: child.stdout })
  const ready = new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(name + ' runtime 启动超时')), 12_000)
    child.once('error', reject)
    child.once('exit', code => { clearTimeout(timer); reject(new Error(name + ' runtime 已退出 ' + code)) })
    lines.on('line', line => {
      const event = JSON.parse(line)
      if (event.event === 'ready') { clearTimeout(timer); resolve(event.port) }
    })
  })
  child.stdin.write(JSON.stringify({ type: 'init', serverUrl, userId, machineId: name === 'studio' ? remote.machineId : randomUUID(),
    deviceName: name, dataKey: randomBytes(32).toString('base64'), token, credentials, webOrigin: 'app://monkeyai' }) + '\n')
  return { httpBase: 'http://127.0.0.1:' + await ready, token }
}

export async function verifyWorkspaces(resources: string, profile: string, allowedHosts: Set<string>, waitFor: WaitFor) {
  const children: ChildProcess[] = [], windows: BrowserWindow[] = []
  let catalogUnavailable = false
  let pendingCatalog: Promise<void> | undefined
  let resumeCatalog: (() => void) | undefined
  let recoveryRequests = 0
  const server = createServer(async (req, res) => {
    const kind = new URL(req.url!, 'http://127.0.0.1').pathname.split('/').at(-1)!
    res.setHeader('Content-Type', 'application/json')
    if (kind === 'models' && req.headers.authorization === 'Bearer locale-fixture-studio') {
      if (catalogUnavailable) { res.writeHead(503).end('{}'); return }
      if (pendingCatalog) { recoveryRequests++; await pendingCatalog }
    }
    if (kind === 'models') res.end(JSON.stringify({
      version: '1', model_gateway: { base_url: serverUrl + '/v1', authentication: 'api_key' },
      models: [{ id: 'studio-model', model: 'studio-model', display_name: 'Studio Model', protocol: 'openai_chat_completions',
        ownership_type: 'system', user: { id: userId, name: 'Studio' }, context_window_tokens: 32000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 },
      { id: 'studio-shared', model: 'studio-shared', display_name: 'Studio Shared', protocol: 'openai_chat_completions',
        ownership_type: 'user', user: { id: 'other', name: '' }, context_window_tokens: 32000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }],
    }))
    else if (kind === 'connectors') res.end(JSON.stringify({ version: '1', connectors: [composerConnector(serverUrl)] }))
    else if (['skills', 'experts', 'rules'].includes(kind)) res.end(JSON.stringify({ version: '1', [kind]: [] }))
    else res.writeHead(404).end('{}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const serverUrl = 'http://127.0.0.1:' + address.port
  const account: Account = { id: userId, user: { id: userId, name: 'Studio User' }, lastUsedAt: '2026-01-01T00:00:00Z', server: { kind: 'private', url: serverUrl } }
  const otherId = '99999999-9999-4999-8999-999999999999'
  const otherAccount: Account = { ...account, id: otherId, user: { id: otherId, name: account.user.name, email: 'studio@archive.example.test' }, server: { kind: 'private', url: 'https://archive.example.test' } }
  try {
    const [localEndpoint, deviceEndpoint] = await Promise.all(['local', 'studio'].map(name => startRuntime(resources, join(profile, name), serverUrl, name, children)))
    assert.ok(localEndpoint && deviceEndpoint && localEndpoint.httpBase !== deviceEndpoint.httpBase)
    for (const url of [serverUrl, localEndpoint.httpBase, deviceEndpoint.httpBase]) allowedHosts.add(new URL(url).host)
    const options = { show: false, width: 1024, height: 760, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: join(resources, 'app.asar', 'out', 'preload', 'index.js') } }
    const main = new BrowserWindow(options), device = new BrowserWindow(options), library = new BrowserWindow(options)
    const planner = new BrowserWindow(options)
    windows.push(main, device, library, planner)
    const endpoints = new Set<number>(), reads: string[] = []
    const saves: KnowledgeDocumentInput[] = []
    let cloudChanges = 0
    let feedbackCaptures = 0
    const feedbackRequests: FeedbackSubmitRequest[] = []
    ipcMain.handle('feedback:capture', async event => {
      assert.equal(event.sender.id, planner.webContents.id)
      feedbackCaptures++
      return encodeCapture(await event.sender.capturePage())
    })
    let writable = true
    const folder = { id: folderId, kb_id: libraryId, node_type: 'folder', title: 'Notes تقرير', revision: 1 }
    const documentData = { id: documentId, kb_id: libraryId, parent_id: folderId, node_type: 'document', title: documentName, file_name: documentName,
      source_type: 'file', mime_type: 'text/plain', content: 'Field notes', size_bytes: 11, revision: 7, status: 'learned', chunk_count: 1 }
    ipcMain.handle('auth:status', () => ({ loggedIn: true, account, lastServer: account.server }))
    ipcMain.handle('hotkeys:set', () => undefined)
    ipcMain.handle('linux:desktopEntry:status', () => ({ applicable: false, installed: false, current: false, path: '' }))
    let removed = false
    const accountList = () => ({ accounts: (removed ? [account] : [account, otherAccount]).map(item => ({ ...item, loggedIn: true })), currentId: userId })
    ipcMain.handle('accounts:list', accountList)
    ipcMain.handle('accounts:remove', (_event, id, deleteData) => {
      assert.equal(id, otherId)
      assert.equal(deleteData, true)
      assert.equal(removed, false)
      removed = true
      return accountList()
    })
    ipcMain.handle('devices:target', event => event.sender === device.webContents ? remote : null)
    ipcMain.handle('devices:list', () => ({ supported: true, devices: [] }))
    ipcMain.handle('device:remote:status', () => ({ supported: true, phase: 'disabled' }))
    ipcMain.handle('runtime:endpoint', event => {
      assert.notEqual(event.sender.id, library.webContents.id, '知识库窗口只使用账号代理')
      endpoints.add(event.sender.id)
      // planner 是第二台设备自身的桌面。远程窗口仍需协商中继能力才可管理计划。
      if (event.sender === planner.webContents) return deviceEndpoint
      return event.sender === device.webContents ? { ...deviceEndpoint, target: remote } : localEndpoint
    })
    ipcMain.handle('account:request', (event, method, params) => {
      if (method === M.feedbackSubmit.name) {
        assert.equal(event.sender.id, planner.webContents.id)
        feedbackRequests.push(params)
        return { result: feedbackRequests.length === 1 ? { data: null, error: 'conflict' } : {
          data: { id: 'feedback-test', created_at: '2026-01-01T00:00:00Z', attachments: [], created: true }, error: null,
        } }
      }
      if (event.sender === planner.webContents && method === M.environmentsList.name) {
        assert.equal(params.userId, userId)
        assert.equal(params.serverUrl, serverUrl)
        return { result: { data: { items: [cloud], page: 1, page_size: params.page_size } } }
      }
      if (method === M.environmentsChange.name) {
        cloudChanges++
        return { error: { code: -32600, message: 'unexpected_cloud_change' } }
      }
      if (event.sender === library.webContents) {
        assert.equal(params.id, libraryId)
        assert.equal(params.userId, userId)
        assert.equal(params.serverUrl, serverUrl)
        if (method === M.knowledgeDocumentsSave.name) {
          assert.equal(params.documentId, documentId)
          saves.push(params.input)
          if (saves.length === 2) writable = false
          return { error: { code: -32600, message: writable ? 'document_revision_conflict' : 'kb_write_forbidden' } }
        }
        reads.push(method)
        if (method === M.knowledgeBasesGet.name) return { result: { resource: { id: libraryId, name: libraryName, enabled: true,
          ownership_type: 'user', user: account.user, permissions: { can_read: true, can_write_content: writable } }, etag: '"1"' } }
        if (method === M.knowledgeDocumentsList.name) return { result: { items: [folder, documentData], total_count: 2, page: 1, page_size: params.page_size } }
        if (method === M.knowledgeDocumentsGet.name && params.documentId === documentId) return { result: documentData }
        throw new Error('知识库界面意外提交了操作 ' + method)
      }
      return { error: { code: -32601, message: 'unsupported' } }
    })
    await Promise.all([main.loadURL(WEB_URL + '?settings=appearance'), device.loadURL(WEB_URL),
      library.loadURL(WEB_URL + 'knowledge-bases/' + libraryId), planner.loadURL(WEB_URL + 'schedules')])
    const planName = 'فريق Studio · 東京'
    await waitFor(planner, "document.querySelectorAll('.schedule-starter-file').length === 3")
    const files: string[] = await planner.webContents.executeJavaScript("Array.from(document.querySelectorAll('.schedule-starter-file'), el => el.textContent.trim())")
    await planner.webContents.executeJavaScript("document.querySelector('.schedule-starter-files').closest('button').click()")
    await waitFor(planner, "document.querySelector('.schedule-editor .schedule-task-title')")
    await planner.webContents.executeJavaScript("const nameField = document.querySelector('.schedule-task-title'); nameField.focus(); nameField.select()")
    await planner.webContents.insertText(planName)
    // 模拟系统粘贴的阿拉伯数字。只改编辑器，提交前任务库仍为空。
    await planner.webContents.executeJavaScript(`{
      const data = new DataTransfer(); data.setData('text/plain', '١٣:٤٥')
      document.querySelector('#schedule-start-hour').dispatchEvent(new ClipboardEvent('paste', {clipboardData:data,bubbles:true,cancelable:true}))
    }`)
    await waitFor(main, "document.querySelector('[role=dialog] button span[lang]')")
    await waitFor(library, "document.querySelector('.knowledge-detail h1')?.textContent === " + JSON.stringify(libraryName))
    await waitFor(device, "document.querySelector('.conversation-composer [contenteditable=true], .conversation-composer textarea:not(:disabled)')")
    const composer = '.conversation-composer [contenteditable=true], .conversation-composer textarea:not(:disabled)'
    await device.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(composer)}).focus()`)
    const conversation = 'مشروع 東京 — 07:30'
    await device.webContents.insertText(conversation)
    const treeItem = '[data-node-id="' + documentId + '"]'
    await waitFor(library, `document.querySelector('${treeItem}')`)
    const folderItem = '[data-node-id="' + folderId + '"]'
    await library.webContents.executeJavaScript(`document.querySelector('${folderItem}').focus()`)
    // 前一进程持久化了阿语。向右收起当前文件夹，向左展开并进入子项。
    const key = (value: string) => library.webContents.executeJavaScript(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${value}', bubbles: true }))`)
    await key('ArrowRight')
    await waitFor(library, `document.querySelector('${folderItem}').getAttribute('aria-expanded') === 'false'`)
    await key('ArrowLeft')
    await waitFor(library, `document.querySelector('${treeItem}')`)
    await key('ArrowLeft')
    await waitFor(library, `document.activeElement.matches('${treeItem}')`)
    assert.deepEqual(await library.webContents.executeJavaScript("(() => { const style = getComputedStyle(document.activeElement); return [style.paddingRight, style.paddingLeft] })()"), ['26px', '10px'])
    await library.webContents.executeJavaScript(`document.querySelector('${treeItem}').click()`)
    await waitFor(library, "document.querySelector('.knowledge-document-actions button:not(:disabled)')")
    await library.webContents.executeJavaScript("document.querySelector('.knowledge-document-actions button').click()")
    await waitFor(library, "document.querySelector('textarea#kb-doc-content')?.value === 'Field notes'")
    await library.webContents.executeJavaScript(`
      const importFile = file => {
        const picker = document.querySelector('.knowledge-document-editor input[type=file]')
        const transfer = new DataTransfer()
        transfer.items.add(file)
        picker.files = transfer.files
        picker.dispatchEvent(new Event('change', { bubbles: true }))
      }
      importFile(new File([new Uint8Array([255])], 'unreadable.md'))
    `)
    await waitFor(library, "document.querySelector('.knowledge-editor-error')?.textContent.includes('UTF-8')")
    assert.equal(await library.webContents.executeJavaScript("document.querySelector('#kb-doc-content').value"), 'Field notes')
    await library.webContents.executeJavaScript(`importFile(new File(['東京 · دليل'], ${JSON.stringify(documentName)}))`)
    await waitFor(library, "document.querySelector('#kb-doc-content').value === '東京 · دليل' && !document.querySelector('.knowledge-editor-error')")
    assert.equal(saves.length, 0)
    const draft = 'مسودة المراجعة — 東京の下書き'
    assert.equal(await library.webContents.executeJavaScript("getComputedStyle(document.querySelector('#kb-doc-content')).direction"), 'ltr')
    await library.webContents.executeJavaScript("const field = document.querySelector('#kb-doc-content'); field.focus(); field.select()")
    await library.webContents.insertText(draft)
    const save = ".knowledge-document-editor button[type=submit]"
    await library.webContents.executeJavaScript(`document.querySelector('${save}').click()`)
    const alert = ".knowledge-document-editor [role=alert]"
    await waitFor(library, `document.querySelector('${alert}')?.textContent`)
    const initialConflict = await library.webContents.executeJavaScript(`document.querySelector('${alert}').textContent`)
    const conflicts = new Set<string>()
    await library.webContents.executeJavaScript("document.querySelector('.knowledge-directory input').focus()")
    const search = 'Notes تقرير'
    await library.webContents.insertText(search)
    for (const { value: locale } of DESKTOP_LOCALES) {
      await main.webContents.executeJavaScript(`document.querySelector('[role=dialog] button span[lang="${locale}"]').closest('button').click()`)
      for (const win of windows) await waitFor(win, `document.documentElement.lang === '${locale}' && document.documentElement.dir === '${desktopLanguageDirection(locale)}'`)
      await waitFor(main, `document.querySelector('[role=dialog] button span[lang="${locale}"]').closest('button').getAttribute('aria-pressed') === 'true'`)
      const state = await device.webContents.executeJavaScript(`(() => { const node = document.querySelector(${JSON.stringify(composer)}); return [node.value ?? node.textContent, document.activeElement === node] })()`)
      assert.deepEqual(state, [conversation, true])
      const permission = await device.webContents.executeJavaScript("(() => { const button = document.querySelector('.composer-permission-menu'); return [button.dataset.mode, button.innerText.trim(), button.getAttribute('aria-label')] })()")
      assert.equal(permission[0], 'auto')
      assert.equal(permission[1], askWhenNeeded[locale])
      assert.ok(permission[2].includes(askWhenNeeded[locale]))
      const [hint, action, toggle, accessible] = await device.webContents.executeJavaScript(`[
        document.querySelector('.sidebar-empty').textContent, document.querySelector('.sidebar-compose span').textContent,
        document.querySelector('.sidebar-brand-actions [data-sidebar=trigger]').getAttribute('aria-label'),
        document.querySelector('.sidebar-brand-actions [data-sidebar=trigger] .sr-only').textContent]`)
      assert.ok(action && hint.includes(action), locale)
      assert.ok(toggle && toggle !== 'Toggle Sidebar' && accessible === toggle, locale)
      assert.deepEqual(await planner.webContents.executeJavaScript(`[
        nameField.value,
        document.querySelector('.schedule-clock-face').getAttribute('dir'),
        ...Array.from(document.querySelectorAll('.schedule-clock-face input'), el => Number(el.getAttribute('aria-valuenow')))
      ]`), [planName, 'ltr', 13, 45])
      assert.deepEqual(await library.webContents.executeJavaScript("(() => { const input = document.querySelector('.knowledge-directory input'); return [input.value, document.activeElement === input, document.title] })()"), [search, true, libraryName])
      const [conflict, ...editor] = await library.webContents.executeJavaScript(`[document.querySelector('${alert}').textContent, field === document.querySelector('#kb-doc-content'), field.value, getComputedStyle(field).direction, document.querySelector('#kb-doc-title').value, document.querySelector('${save}').textContent]`)
      assert.deepEqual(editor, [true, draft, 'rtl', documentName, saveLabels[locale]])
      const usage = await library.webContents.executeJavaScript("document.querySelector('#kb-doc-usage').textContent")
      assert.ok(usage.includes(Buffer.byteLength(draft).toLocaleString(locale)), locale)
      assert.ok(usage.includes(KNOWLEDGE_DOCUMENT_MAX_BYTES.toLocaleString(locale)), locale)
      assert.equal(conflict === initialConflict, locale === 'ar', '已显示的保存冲突必须随窗口语言更新：' + locale)
      conflicts.add(conflict)
      assert.equal(saves.length, 1)
      if (locale === 'de-DE') {
        await library.webContents.executeJavaScript(`document.querySelector('${folderItem}').focus()`)
        await key('ArrowRight')
        await waitFor(library, `document.activeElement.matches('${treeItem}')`)
        assert.equal(await library.webContents.executeJavaScript('getComputedStyle(document.activeElement).paddingLeft'), '26px')
        await key('ArrowLeft')
        await waitFor(library, `document.activeElement.matches('${folderItem}')`)
        await library.webContents.executeJavaScript("document.querySelector('.knowledge-directory input').focus()")
      }
    }
    assert.equal(conflicts.size, DESKTOP_LOCALES.length)
    await library.webContents.executeJavaScript(`document.querySelector('${save}').click()`)
    await waitFor(library, `field.readOnly && document.querySelector('${save}').disabled`)
    assert.deepEqual(saves.map(input => [input.title, input.content, input.expected_revision]), Array(2).fill([documentName, draft, 7]))
    const readonlyState = await library.webContents.executeJavaScript(`[field.value, document.querySelectorAll('${alert}').length, document.querySelector('${alert}').textContent]`)
    assert.deepEqual(readonlyState.slice(0, 2), [draft, 1])
    assert.match(readonlyState[2], /انسخ/)
    const savePlan = '.schedule-editor button[type=submit]'
    await waitFor(planner, `document.querySelector('${savePlan}')?.disabled === false`)
    await planner.webContents.executeJavaScript(`document.querySelector('${savePlan}').click()`)
    await waitFor(planner, "!document.querySelector('.schedule-editor')")
    // 从同一账号的两个真实执行端重读，分别检查目标上的持久计划和本机的空列表。
    await Promise.all([planner.loadURL(WEB_URL + 'schedules'), main.loadURL(WEB_URL + 'schedules')])
    await waitFor(main, "document.querySelector('.schedule-empty-plans') && document.querySelector('.schedule-filters')")
    await waitFor(planner, `document.querySelector('.schedule-name')?.textContent === ${JSON.stringify(planName)}`)
    await planner.webContents.executeJavaScript("document.querySelector('.schedule-name').click()")
    await waitFor(planner, "document.querySelectorAll('.sd-attachments li[title]').length === 3")
    assert.deepEqual(await planner.webContents.executeJavaScript("Array.from(document.querySelectorAll('.sd-attachments li[title]'), li => li.title).sort()"), files.sort())
    await planner.webContents.executeJavaScript("document.querySelector('.schedule-detail-dialog [role=switch]').click()")
    await waitFor(planner, "document.querySelector('.sd-status')?.dataset.state === 'paused'")
    await planner.webContents.executeJavaScript("document.querySelector('.schedule-detail-dialog .schedule-more').click()")
    await waitFor(planner, "document.querySelector('.schedule-menu-danger')")
    await planner.webContents.executeJavaScript("document.querySelector('.schedule-menu-danger').click()")
    await waitFor(planner, `document.querySelector('.schedule-confirm-dialog')?.textContent.includes(${JSON.stringify(planName)})`)
    await planner.webContents.executeJavaScript("document.querySelector('.schedule-confirm button:last-child').click()")
    await waitFor(planner, "document.querySelector('.schedule-empty-plans') && !document.querySelector('.schedule-confirm')")
    await Promise.all([main.loadURL(WEB_URL + '?settings=appearance'), planner.loadURL(WEB_URL)])
    await waitFor(main, "document.querySelector('[role=dialog] button span[lang]')")
    await verifyComposerMenus(main, planner, waitFor)
    await planner.loadURL(WEB_URL + '?settings=devices')
    const start = `[data-cloud-row="${cloud.id}"] button.col-start-3`
    await waitFor(planner, `document.querySelector('${start}')?.disabled === false`)
    await planner.webContents.executeJavaScript(`document.querySelector('${start}').click()`)
    const until = cloud.billing!.prepaid_until!
    const time = `time[datetime="${until}"]`
    for (const { value: locale } of DESKTOP_LOCALES) {
      await main.webContents.executeJavaScript(`document.querySelector('[role=dialog] button span[lang="${locale}"]').closest('button').click()`)
      await waitFor(planner, `document.documentElement.lang === '${locale}' && document.querySelector('${time}')?.textContent === new Intl.DateTimeFormat('${locale}', {
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
      }).format(new Date('${until}'))`)
      const modal = `document.querySelector('${time}').closest('[role=dialog]')`
      await waitFor(planner, `${modal}.textContent.includes(new Intl.NumberFormat('${locale}', { maximumFractionDigits: 6 }).format(1234.000001))`)
      const title: string = await planner.webContents.executeJavaScript(`${modal}.querySelector('h2').textContent`)
      assert.ok(title.includes(cloud.name), locale)
      if (locale === 'ar') assert.ok(title.includes('\u2068' + cloud.name + '\u2069'))
    }
    await planner.webContents.executeJavaScript(`document.querySelector('${time}').closest('[role=dialog]').querySelector('[data-slot=dialog-footer] button').click()`)
    await waitFor(planner, `!document.querySelector('${time}') && document.querySelector('${start}')?.disabled === false`)
    assert.equal(cloudChanges, 0, '切换语言和关闭确认框不能启动云电脑')
    await planner.loadURL(WEB_URL + '?settings=account')
    const row = "Array.from(document.querySelectorAll('[role=dialog] li')).find(row => row.textContent.includes('archive.example.test'))"
    const removeButton = row + "?.querySelector('button:last-child')"
    const popup = "document.querySelector('[role=alertdialog]')"
    const checkbox = popup + "?.querySelector('[role=checkbox]')"
    const action = popup + "?.querySelector('[data-slot=alert-dialog-action]')"
    await waitFor(planner, removeButton)
    await planner.webContents.executeJavaScript(removeButton + '.click()')
    await waitFor(planner, checkbox + "?.getAttribute('aria-checked') === 'false'")
    await planner.webContents.executeJavaScript(checkbox + '.click()')
    const labels = new Set<string>()
    for (const { value: locale } of DESKTOP_LOCALES) {
      await main.webContents.executeJavaScript(`document.querySelector('[role=dialog] span[lang="${locale}"]').closest('button').click()`)
      await waitFor(planner, `document.documentElement.lang === '${locale}' && ${checkbox}?.getAttribute('aria-checked') === 'true'`)
      assert.deepEqual(await planner.webContents.executeJavaScript(`Array.from(${popup}.querySelectorAll('bdi[dir=ltr]'), el => el.textContent)`), [otherAccount.user.email, otherAccount.server.url])
      labels.add(await planner.webContents.executeJavaScript(action + '.innerText.trim()'))
      assert.equal(removed, false)
    }
    assert.equal(labels.size, DESKTOP_LOCALES.length)
    assert.ok(labels.has('Remove and delete local data'))
    const closingTitles = await planner.webContents.executeJavaScript(`new Promise(resolve => {
      const dialog = ${popup}, title = dialog.querySelector('[data-slot=alert-dialog-title]')
      const seen = new Set([title.textContent])
      const observer = new MutationObserver(() => {
        if (dialog.isConnected) seen.add(title.textContent)
        else { observer.disconnect(); resolve(Array.from(seen)) }
      })
      observer.observe(document.body, { subtree: true, childList: true, characterData: true })
      dialog.querySelector('[data-slot=alert-dialog-cancel]').click()
    })`)
    assert.equal(closingTitles.length, 1, '退场动画结束前须保留同一账号与操作标题')
    assert.ok(closingTitles[0].includes(otherAccount.user.name))
    await waitFor(planner, '!' + popup)
    await planner.webContents.executeJavaScript(removeButton + '.click()')
    await waitFor(planner, checkbox + "?.getAttribute('aria-checked') === 'false'")
    await planner.webContents.executeJavaScript(checkbox + '.click()')
    await waitFor(planner, checkbox + "?.getAttribute('aria-checked') === 'true'")
    await planner.webContents.executeJavaScript(action + '.click()')
    await waitFor(planner, `!${popup} && !${row} && document.querySelector('[role=dialog] li')`)
    assert.equal(removed, true)
    await planner.loadURL(WEB_URL)
    await verifyFeedbackDraft(main, planner, waitFor, feedbackRequests)
    assert.equal(feedbackCaptures, 1, '切换语言和重试不会再次截取当前窗口')
    await verifyUpdateDialog(main, planner, waitFor)
    // 在真实执行进程返回 503 后发起一次重试。由另一个窗口切换语言，再放行同一请求。
    await device.loadURL(WEB_URL + '?settings=models')
    const changeLanguage = (locale: DesktopLocale) => main.webContents.executeJavaScript(
      `document.querySelector('[role=dialog] span[lang="${locale}"]').closest('button').click()`)
    await changeLanguage('zh-CN')
    const refresh = `document.querySelector('[role=dialog] button[aria-label="刷新资源"]:not(:disabled)')`
    await waitFor(device, refresh)
    catalogUnavailable = true
    await device.webContents.executeJavaScript(refresh + '.click()')
    const retryButton = `Array.from(document.querySelectorAll('[data-sonner-toast] [data-action]')).find(button => button.textContent === '重试连接')`
    await waitFor(device, retryButton)
    catalogUnavailable = false
    pendingCatalog = new Promise<void>(resolve => { resumeCatalog = resolve })
    await device.webContents.executeJavaScript(`(() => {
      const button = ${retryButton}
      button.closest('[data-sonner-toast]').dataset.recoveryProbe = 'true'
      button.click()
    })()`)
    const loading = `document.querySelector('[data-sonner-toast][data-type="loading"]')`
    const titles = new Set<string>()
    for (const { value } of DESKTOP_LOCALES) {
      if (value !== 'zh-CN') await changeLanguage(value)
      await waitFor(device, `document.documentElement.lang === '${value}' && ${loading}?.querySelector('[data-title]') && !${loading}.querySelector('[data-action]')`)
      titles.add(await device.webContents.executeJavaScript(loading + ".querySelector('[data-title]').textContent"))
    }
    assert.equal(titles.size, DESKTOP_LOCALES.length)
    assert.equal(recoveryRequests, 1, '跨窗口换语言只重试一次远端目录')
    resumeCatalog!()
    pendingCatalog = undefined
    await waitFor(device, "!document.querySelector('[data-recovery-probe]')")
    // 本夹具的远端没有配置读取数据通道。恢复账号连接后，能力提示独立显示并随窗口换语言。
    const warnings: string[] = await device.webContents.executeJavaScript("Array.from(document.querySelectorAll('[data-sonner-toast] [data-title]'), node => node.textContent)")
    for (const warning of warnings) assert.ok(warning.includes('حدّث تطبيق سطح المكتب'), warning)
    assert.deepEqual([...endpoints].sort(), [main.webContents.id, device.webContents.id, planner.webContents.id].sort())
    assert.ok(reads.includes(M.knowledgeBasesGet.name) && reads.includes(M.knowledgeDocumentsList.name))
  } finally {
    resumeCatalog?.()
    for (const win of windows) if (!win.isDestroyed()) win.destroy()
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode) return
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }))
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}
