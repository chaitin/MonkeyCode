/**
 * [INPUT]: 依赖真实 Electron、浏览器宿主、页面适配器与临时本机下载服务。
 * [OUTPUT]: 在现代与 Electron 22 内核验证登录态下载、进度、重名、失败后重试、取消和撤权。
 * [POS]: 独立下载烟测，不要求两代内核的离屏视图具有相同布局行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, type DownloadItem } from 'electron'
import { BrowserHost } from '../../src/main/browser-host'
import { bindEmbeddedBrowser } from '../../src/main/browser/research'
import { EmbeddedBrowser } from '../../src/main/browser/embedded'
import { installDesktopPlatform } from '../../src/platform'
import { modernPlatform } from '../../src/platform/modern'
import type { BrowserDownload, BrowserToolArguments, BrowserToolName } from '@monkeyai/protocol/browser'

app.setPath('userData', process.argv[2])
app.whenReady().then(async () => {
  app.dock?.hide()
  const legacy = process.argv[3] === 'legacy'
  assert.equal(process.versions.electron.startsWith('22.'), legacy)
  installDesktopPlatform(modernPlatform)
  let rejectRetry = true
  const site = createServer((req, res) => {
    if (req.url === '/') { res.end('<!doctype html><title>Download fixture</title>Downloads'); return }
    if (!req.headers.cookie?.includes('login=allowed')) { res.writeHead(403); res.end('Login required'); return }
    if (req.url === '/retry' && rejectRetry) { req.socket.destroy(); return }
    if (req.url === '/missing') { res.writeHead(404); res.end('Not found'); return }
    if (req.url === '/redirect') { res.writeHead(302, { Location: '/file' }); res.end(); return }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="source.bin"', 'Content-Length': ['/file', '/retry'].includes(req.url ?? '') ? 16 : 1024 * 1024 })
    res.write('download-fixture')
    if (['/file', '/retry'].includes(req.url ?? '')) res.end()
  })
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + (site.address() as { port: number }).port
  const directory = join(process.argv[2], 'downloads')
  mkdirSync(directory, { recursive: true })
  const owner = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } })
  const host = new BrowserHost({ downloadsDir: () => directory, notify() {}, reveal() {} })
  bindEmbeddedBrowser(host)
  const browser = new EmbeddedBrowser()
  const scope = { accountId: 'download-account', sessionId: 'download-session' }
  try {
    host.navigate(owner, scope, base)
    const contents = host.contents(owner, scope)
    if (contents.isLoading()) await once(contents, 'did-finish-load')
    await contents.session.cookies.set({ url: base, name: 'login', value: 'allowed' })
    const [tab] = await browser.list(scope)
    const grant = { id: 'download-grant', tabId: tab.tabId, revision: 1, expiresAt: 0 }
    await browser.request(scope, { kind: 'grant', grant })
    let sequence = 0
    const call = async (tool: BrowserToolName, args: BrowserToolArguments = {}, timeout = 10_000) => (await browser.request(scope, { kind: 'execute', operationId: 'download-' + ++sequence, grantId: grant.id, revision: 1, tool, args, deadline: Date.now() + timeout })).data
    const complete = async (id: string) => {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const result = (await call('browser_list_downloads') as BrowserDownload[]).find(item => item.id === id)
        if (result?.state === 'complete') return result
        assert.notEqual(result?.state, 'interrupted')
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error('download completion timeout')
    }
    const file = await call('browser_download', { url: base + '/redirect', filename: 'report.bin' }) as BrowserDownload
    const saved = await complete(file.id)
    assert.equal(saved.path, join(directory, 'report.bin'))
    assert.equal(readFileSync(saved.path!, 'utf8'), 'download-fixture')
    const second = await call('browser_download', { url: base + '/file', filename: 'report.bin' }) as BrowserDownload
    assert.equal((await complete(second.id)).path, join(directory, 'report (1).bin'))
    const slow = await call('browser_download', { url: base + '/slow' }) as BrowserDownload
    assert.equal(slow.state, 'in_progress')
    assert.ok(slow.totalBytes > 0)
    assert.equal(slow.path, undefined)
    const cancelled = await call('browser_cancel_download', { downloadId: slow.id }) as BrowserDownload
    assert.equal(cancelled.state, 'interrupted')
    assert.equal(cancelled.error, 'cancelled')
    const failed = async (path: string) => {
      let result: BrowserDownload
      try { result = await call('browser_download', { url: base + path }, 2000) as BrowserDownload }
      catch (error) {
        assert.ok(['cancelled', 'download_failed'].includes((error as { code: string }).code), String(error))
        return
      }
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        result = (await call('browser_list_downloads') as BrowserDownload[]).find(item => item.id === result.id)!
        assert.notEqual(result.state, 'complete', 'a failed HTTP request must never be delivered as a complete file')
        assert.equal(result.path, undefined)
        if (result.state === 'interrupted') return
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error('failed download was left in progress')
    }
    await failed('/missing')
    await failed('/retry')
    rejectRetry = false
    const retry = await call('browser_download', { url: base + '/retry' }) as BrowserDownload
    assert.equal(readFileSync((await complete(retry.id)).path!, 'utf8'), 'download-fixture')
    const nativeItem = new Promise<DownloadItem>(resolve => contents.session.once('will-download', (_event, item) => resolve(item)))
    const pending = call('browser_download', { url: base + '/revoke' })
    const item = await nativeItem
    await pending
    const done = once(item, 'done')
    await browser.request(scope, { kind: 'revoke', grantId: grant.id })
    assert.equal((await done)[1], 'cancelled')
    assert.equal(existsSync(saved.path!), true)
    await assert.rejects(browser.request(scope, { kind: 'execute', operationId: 'revoked-list', grantId: grant.id, revision: 1, tool: 'browser_list_downloads', args: {}, deadline: Date.now() + 1000 }), /tab_not_granted/)
    console.log('内置下载真实内核验收通过：Electron ' + process.versions.electron + '，登录态、重定向、完整文件、重名避让、进度、HTTP/网络失败、失败后重试、取消与撤权')
  } finally {
    host.release()
    owner.destroy()
    site.closeAllConnections()
    site.close()
  }
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
