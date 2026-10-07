import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkspaceFiles } from './files.ts'
import { startHttpServer } from './server.ts'

// /files：签名地址给会话工作区里的文件与发布的页面；签名在路径里，页面的相对路径也带着它；出不了工作区。

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-files-'))
  const cwd = join(root, 'workspace')
  mkdirSync(join(cwd, 'deck', 'assets'), { recursive: true })
  writeFileSync(join(cwd, 'deck', 'assets', 'logo.png'), Buffer.from('0123456789'))
  writeFileSync(join(cwd, 'deck', 'index.html'), '<!doctype html><img src="assets/logo.png">')
  writeFileSync(join(cwd, 'notes.txt'), 'plain text is not served')
  writeFileSync(join(root, 'secret.png'), 'outside')
  // Windows 上没有权限建符号链接时跳过这一项，其余越界路径照样检查
  try { symlinkSync(join(root, 'secret.png'), join(cwd, 'escape.png')) } catch { /* 没有建链接的权限 */ }
  const files = new WorkspaceFiles(sessionId => (sessionId === 'session1' ? cwd : undefined))
  const server = await startHttpServer({ origins: ['app://monkeyai'], acp: () => {}, files: (request, response, grant, path) => files.serve(request, response, grant, path) })
  t.after(async () => { await server.close(); rmSync(root, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${server.port}`
  return { files, base, cwd }
}

test('a signed link serves workspace files without the runtime token, with ranges and media types', async (t) => {
  const f = await fixture(t)
  const url = f.base + f.files.link('session1', 'deck/assets/logo.png')
  const whole = await fetch(url)
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get('content-type'), 'image/png')
  assert.equal(await whole.text(), '0123456789')
  const part = await fetch(url, { headers: { range: 'bytes=2-4' } })
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), 'bytes 2-4/10')
  assert.equal(await part.text(), '234')
  assert.equal((await fetch(url, { headers: { range: 'bytes=20-30' } })).status, 416)
  // 结束位置超过末尾按到末尾（RFC 7233）
  const tail = await fetch(url, { headers: { range: 'bytes=8-30' } })
  assert.equal(tail.status, 206)
  assert.equal(tail.headers.get('content-range'), 'bytes 8-9/10')
  assert.equal(await tail.text(), '89')
  assert.equal((await fetch(url, { method: 'POST' })).status, 405)
  // 页面里的相对路径继承同一个授权前缀
  const page = await fetch(f.base + f.files.link('session1', 'deck/index.html'))
  assert.match(page.headers.get('content-security-policy')!, /connect-src 'none'/)
  assert.equal((await fetch(new URL('assets/logo.png', page.url))).status, 200)
})

test('links cannot leave the workspace, outlive their expiry, or be forged for another session', async (t) => {
  const f = await fixture(t)
  const grant = f.files.link('session1', 'deck/index.html').split('/')[2]
  for (const path of ['../secret.png', '%2e%2e/secret.png', 'deck/..%2F..%2Fsecret.png', 'escape.png', 'notes.txt', 'missing.png']) {
    // 有的路径在请求前就被 URL 规范化掉了前缀，落不到 /files 上；无论哪种都不能读到工作区外的文件
    const response = await fetch(`${f.base}/files/${grant}/${path}`)
    assert.ok([401, 404].includes(response.status), `${path}: ${response.status}`)
    assert.notEqual(await response.text(), 'outside')
  }
  const [session, expires, signature] = grant.split('.')
  assert.equal((await fetch(`${f.base}/files/${session}.${Number(expires) + 60}.${signature}/deck/index.html`)).status, 403, 'the expiry is signed')
  assert.equal((await fetch(`${f.base}/files/session2.${expires}.${signature}/deck/index.html`)).status, 403, 'the session is signed')
  const expired = f.files.link('session1', 'deck/index.html', 1000).split('/')[2]
  const [, expiredAt] = expired.split('.')
  assert.ok(Number(expiredAt) * 1000 - Date.now() <= 1000)
  assert.equal((await fetch(`${f.base}/files/${expired.replace(/\.\d+\./, `.${Math.floor(Date.now() / 1000) - 1}.`)}/deck/index.html`)).status, 403)
  assert.equal((await fetch(`${f.base}/files/session1.${expires}.${signature}/deck/index.html`, { headers: { origin: 'https://evil.example' } })).status, 403, 'foreign pages cannot read files')
  assert.throws(() => f.files.link('session1', '../outside.png'), /invalid_workspace_path/)
})

test('published pages are served from memory under the session path and are dropped with the session', async (t) => {
  const f = await fixture(t)
  const url = f.base + f.files.publish('session1', 'deck/index.html', '<!doctype html><head></head><video controls src="assets/intro.mp4"></video>')
  const page = await fetch(url)
  const html = await page.text()
  assert.ok(!/\scontrols/.test(html.replace('-webkit-media-controls', '')), 'decorative video loses its controls')
  assert.match(html, /data-prototype-media/)
  assert.equal((await fetch(new URL('assets/logo.png', url))).status, 200, 'assets next to the published page come from the workspace')
  f.files.forget('session1')
  assert.equal(await (await fetch(url)).text(), '<!doctype html><img src="assets/logo.png">', 'after forgetting, the file on disk is served')
  assert.throws(() => f.files.publish('session1', 'big.html', 'x'.repeat(3 * 1024 * 1024)), /invalid_html_preview/)
})
