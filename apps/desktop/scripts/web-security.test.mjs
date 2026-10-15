/**
 * [INPUT]: 依赖界面路径解析与临时文件、符号链接。
 * [OUTPUT]: 验证来源隔离、路径边界、SPA 回落和文件错误诊断。
 * [POS]: 本地资源访问边界回归；不启动 Electron。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isTrustedNavigation, isWebPayloadMissing, resolveWebResource, webOrigin } from '../src/main/web-security.ts'

test('main-window navigation uses the configured app authority, including before the first page loads', () => {
  for (const url of ['app://monkeyai/', 'app://monkeyai/sessions/s?view=files#latest']) assert.equal(isTrustedNavigation(url), true)
  for (const url of ['file:///tmp/page.html', 'data:text/html,hello', 'about:blank', 'javascript:void(0)', 'app://attacker/', 'app://monkeyai:80/', 'app://user:secret@monkeyai/', 'https://monkeyai/', 'invalid']) {
    assert.equal(isTrustedNavigation(url), false, url)
  }
})

test('development navigation permits only its HTTP(S) origin', () => {
  const dev = 'http://localhost:5180/'
  assert.equal(isTrustedNavigation(dev + 'sessions/s', dev), true)
  for (const url of ['http://localhost:5181/', 'https://localhost:5180/', 'http://127.0.0.1:5180/', 'app://monkeyai/', 'file:///tmp/page', 'http://user@localhost:5180/', 'blob:http://localhost:5180/fixture']) {
    assert.equal(isTrustedNavigation(url, dev), false, url)
  }
  for (const invalid of ['app://monkeyai/', 'file:///tmp/page', 'data:text/html,test', 'invalid', 'http://user@localhost:5180/']) assert.equal(isTrustedNavigation(invalid, invalid), false)
})

// 运行时的本机 HTTP 面按这个值核对页面的 Origin；Chromium 实际发出的值由 smoke:resources 在真实 Electron 里核对
test('the page origin admitted by the runtime is the app origin, or the dev server origin in development', () => {
  assert.equal(webOrigin(), 'app://monkeyai')
  assert.equal(new URL('app://monkeyai/').origin, 'null', 'Node cannot derive the origin of a custom scheme')
  assert.equal(webOrigin('http://localhost:5180/'), 'http://localhost:5180')
  assert.equal(webOrigin('https://127.0.0.1:5180/app/index.html?x=1'), 'https://127.0.0.1:5180')
})

// 产物损坏时页面全白、控制台只有一条 404，主进程要靠这个判断决定是否弹兜底对话框；
// favicon 这类顺带请求缺了页面照常能用，误判会把正常启动的应用也拦下来。
test('only the document and the build output count as a broken frontend payload', () => {
  for (const url of ['app://monkeyai/', 'app://monkeyai/index.html', 'app://monkeyai/sessions/s', 'app://monkeyai/sessions/s?view=files#latest', 'app://monkeyai/assets/index-1s6xy5CH.js', 'app://monkeyai/assets/index-B1Yps9ve.css']) {
    assert.equal(isWebPayloadMissing(url), true, url)
  }
  for (const url of ['app://monkeyai/favicon.ico', 'app://monkeyai/apple-touch-icon.png', 'app://monkeyai/licenses/misans-font-license.pdf', 'app://attacker/assets/index.js', 'https://example.com/assets/index.js', 'file:///assets/index.js', 'app://monkeyai/%ZZ.js', 'invalid']) {
    assert.equal(isWebPayloadMissing(url), false, url)
  }
})

test('every SPA route that cannot reach index.html is reported as a broken payload', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'monkeyai-web-payload-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const root = join(await realpath(temp), 'web')
  // 这次线上事故的产物形态：只有 public/ 下的 licenses，index.html 和 assets/ 都没拷进去
  await mkdir(join(root, 'licenses'), { recursive: true })
  await writeFile(join(root, 'licenses/misans-font-license.pdf'), 'license')
  for (const url of ['app://monkeyai/', 'app://monkeyai/sessions/s', 'app://monkeyai/assets/index-1s6xy5CH.js']) {
    const result = await resolveWebResource(root, url)
    assert.equal(result.status, 404, url)
    assert.equal(result.error.code, 'ENOENT')
    assert.equal(result.error.path, url.includes('/assets/') ? join(root, 'assets/index-1s6xy5CH.js') : join(root, 'index.html'))
    assert.equal(isWebPayloadMissing(url), true, url)
  }
  // 同一份产物里存在的文件照常返回，不会被当成损坏
  assert.deepEqual(await resolveWebResource(root, 'app://monkeyai/licenses/misans-font-license.pdf'), { path: join(root, 'licenses/misans-font-license.pdf') })
  assert.equal((await resolveWebResource(root, 'app://monkeyai/favicon.ico')).status, 404)
  assert.equal(isWebPayloadMissing('app://monkeyai/favicon.ico'), false)
})

test('static resources reject sibling-prefix traversal, bad authorities and malformed paths while retaining SPA routes', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'monkeyai-web-security-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const root = join(await realpath(temp), 'web')
  await mkdir(root)
  await mkdir(root + '-backup')
  await writeFile(join(root, 'index.html'), '<h1>app</h1>')
  await writeFile(join(root, '资源 #1.js'), 'export default 1')
  await writeFile(join(root + '-backup', 'secret.json'), 'private')
  assert.deepEqual(await resolveWebResource(root, 'app://monkeyai/sessions/s?x=1'), { path: join(root, 'index.html') })
  assert.deepEqual(await resolveWebResource(root, 'app://monkeyai/' + encodeURIComponent('资源 #1.js')), { path: join(root, '资源 #1.js') })
  for (const url of ['app://monkeyai/%2e%2e%2fweb-backup/secret.json', 'app://monkeyai/%2e%2e%2fweb-backup/secret', 'app://other/index.html', 'app://monkeyai:80/index.html', 'app://user@monkeyai/index.html', 'file:///index.html']) {
    assert.deepEqual(await resolveWebResource(root, url), { status: 403 }, url)
  }
  for (const path of ['%ZZ.js', '%00.js', '..%5cweb-backup%5csecret.json']) assert.deepEqual(await resolveWebResource(root, 'app://monkeyai/' + path), { status: 400 })
  assert.equal((await resolveWebResource(root, 'app://monkeyai/missing.js')).status, 404)
  if (process.platform !== 'win32') {
    await symlink(root + '-backup', join(root, 'outside'))
    assert.deepEqual(await resolveWebResource(root, 'app://monkeyai/outside/secret.json'), { status: 403 })
    await rm(join(root, 'index.html'))
    await symlink(join(root + '-backup', 'secret.json'), join(root, 'index.html'))
    assert.deepEqual(await resolveWebResource(root, 'app://monkeyai/sessions/s'), { status: 403 })
  }
})
