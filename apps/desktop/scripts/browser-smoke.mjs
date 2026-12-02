/**
 * [INPUT]: 依赖真实 Chrome、浏览器扩展、Native Host 与已认证的 MCP 服务。
 * [OUTPUT]: 验证扩展工具和桌面控制界面，保存截图与失败诊断；明确完成的脚本异常不锁页。
 * [POS]: 浏览器端到端验收；只要求覆盖扩展工具，宿主内置浏览器由桌面测试验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { NativeBrowserBridge } from '../src/main/browser/native-bridge.ts'
import { BrowserService } from '../src/main/browser/service.ts'
import { BrowserOperationStore } from '../src/main/browser/operations.ts'
import { browserExtensionId } from '../src/main/browser/native-registration.ts'
import { BROWSER_EXTENSION_TOOL_NAMES } from '@monkeyai/protocol/browser'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const mentionMode = process.argv.includes('--mentions')
const require = createRequire(join(root, 'apps/browser-extension/package.json'))
const { build } = require('esbuild')
const platform = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]
function chromePath() {
  if (process.env.MONKEYAI_TEST_CHROME) return process.env.MONKEYAI_TEST_CHROME
  const cache = join(homedir(), '.cache/puppeteer/chrome')
  if (existsSync(cache)) for (const version of readdirSync(cache).sort().reverse()) {
    const relative = process.platform === 'darwin' ? 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' : process.platform === 'win32' ? 'chrome-win64/chrome.exe' : 'chrome-linux64/chrome'
    const path = join(cache, version, relative)
    if (existsSync(path)) return path
  }
  throw new Error('Set MONKEYAI_TEST_CHROME to the Chrome for Testing executable')
}
async function until(read, label, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { const result = await read(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 50)) }
  throw new Error('Timed out: ' + label)
}
class CDP {
  seq = 0
  pending = new Map()
  constructor(ws) {
    this.ws = ws
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.id) { const item = this.pending.get(message.id); if (item) { clearTimeout(item.timer); this.pending.delete(message.id); message.error ? item.reject(new Error(JSON.stringify(message.error))) : item.resolve(message.result) } }
    })
  }
  call(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)) }, 10000)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }
  async evaluate(expression, sessionId) {
    const result = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId)
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  close() { for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(new Error('CDP closed')) }; this.pending.clear(); this.ws.close() }
}

const suffix = randomUUID().slice(0, 8), directory = mkdtempSync(join(tmpdir(), 'monkeyai-browser-e2e-'))
const hostName = 'com.chaitin.monkeyai.browser.test_' + suffix
const helper = join(directory, `monkeyai-browser-host-test-${suffix}${process.platform === 'win32' ? '.exe' : ''}`)
const profile = join(directory, 'chrome'), extension = join(directory, 'extension')
mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true }); mkdirSync(extension)
mkdirSync(join(profile, 'Default'), { recursive: true })
mkdirSync(join(directory, 'downloads'))
writeFileSync(join(profile, 'Default/Preferences'), JSON.stringify({download:{default_directory:join(directory,'downloads'),prompt_for_download:false}}))
const manifest = JSON.parse(readFileSync(join(root, 'apps/browser-extension/manifest.json'), 'utf8'))
// This disposable profile simulates the user having approved optional downloads.
manifest.permissions.push('downloads')
manifest.optional_permissions = []
const extensionId = browserExtensionId(join(root, 'apps/browser-extension'))
const sourceHelper = join(root, 'apps/desktop/resources/bin', `${platform}-${process.arch}`, 'monkeyai-browser-host' + (process.platform === 'win32' ? '.exe' : ''))
assert.ok(existsSync(sourceHelper), 'Run pnpm browser:prepare first')
copyFileSync(sourceHelper, helper); chmodSync(helper, 0o700)
writeFileSync(join(extension, 'manifest.json'), JSON.stringify(manifest))
for (const file of ['popup.html', 'popup.css']) copyFileSync(join(root, 'apps/browser-extension/src', file), join(extension, file))
mkdirSync(join(extension, 'icons'))
for (const size of [16, 32, 48, 128]) copyFileSync(join(root, `apps/browser-extension/icons/${size}.png`), join(extension, `icons/${size}.png`))
// 清单声明了 default_locale，Chrome 要求 _locales 子树在场，否则整个扩展拒绝加载
cpSync(join(root, 'apps/browser-extension/_locales'), join(extension, '_locales'), { recursive: true })
await build({ entryPoints: ['worker', 'popup'].map(name => join(root, 'apps/browser-extension/src', name + '.ts')), outdir: extension, bundle: true, platform: 'browser', format: 'esm', target: 'chrome125', define: { __MONKEYAI_BROWSER_NATIVE_HOST__: JSON.stringify(hostName) } })
const nativeManifestPath = join(profile, 'NativeMessagingHosts', hostName + '.json')
writeFileSync(nativeManifestPath, JSON.stringify({ name: hostName, description: 'MonkeyAI disposable test host', path: helper, type: 'stdio', allowed_origins: [`chrome-extension://${extensionId}/`] }))
let registryKey
if (process.platform === 'win32') {
  registryKey = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${hostName}`
  execFileSync('reg.exe', ['ADD', registryKey, '/ve', '/t', 'REG_SZ', '/d', nativeManifestPath, '/f'])
}
let submissions = 0, frameKeys = 0, uploaded = ''
const frameInputs = []
const site = createServer((req, res) => {
  if (req.url?.startsWith('/frame/')) {
    const label = req.url.slice('/frame/'.length).replace(/[^a-z]/g, '')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<title>Frame ${label}</title><body style="margin:16px;min-height:650px"><label>${label} input <input aria-label="${label} input"></label><button onclick="document.querySelector('p').textContent='Clicked ${label}'">${label} action</button><p>Idle ${label}</p>${label === 'same' ? '<iframe name="nested" src="/frame/nested" style="margin:20px;border:4px solid;width:400px;height:160px"></iframe>' : ''}<script>addEventListener('focus',e=>{if(e.target===window)document.querySelector('input').focus()});addEventListener('keydown',e=>{if(e.key==='Enter')fetch('/frame-key')});for(const type of ['pointerdown','pointerup','click'])addEventListener(type,e=>{document.body.dataset.pointer=JSON.stringify({type,x:e.clientX,y:e.clientY,target:e.target.outerHTML.slice(0,200)})});addEventListener('input',e=>fetch('/frame-input?value='+encodeURIComponent(e.target.value)))</script></body>`)
    return
  }
  if (req.url === '/upload') { void (async()=>{ for await(const chunk of req) uploaded += chunk.toString(); res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({ok:uploaded.includes('UPLOAD-FIXTURE')})) })(); return }
  if (req.url === '/frame-key') { frameKeys++; res.writeHead(200).end('ok'); return }
  if (req.url?.startsWith('/frame-input?')) { frameInputs.push(new URL(req.url, 'http://fixture').searchParams.get('value')); res.writeHead(200).end('ok'); return }
  if (req.url === '/download') { res.writeHead(200, {'content-type':'text/csv','content-disposition':'attachment; filename=fixture.csv'}).end(req.headers.cookie?.includes('session=fixture') ? 'SIGNED-IN,DOWNLOAD-FIXTURE' : 'NO-SESSION'); return }
  if (req.url === '/slow-download') {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename=slow-fixture.bin', 'content-length': String(2 * 1024 * 1024) })
    const chunk = Buffer.alloc(16 * 1024)
    let remaining = 2 * 1024 * 1024 - chunk.length
    res.write(chunk)
    const timer = setInterval(() => { res.write(chunk); remaining -= chunk.length; if (remaining <= 0) { clearInterval(timer); res.end() } }, 100)
    res.once('close', () => clearInterval(timer))
    return
  }
  if (req.url === '/submit') { submissions++; res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ submissions })); return }
  if (req.url === '/popup') { res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Popup fixture</title><h1>Popup opened</h1>'); return }
  if (mentionMode && ['/orders/123', '/orders/456'].includes(req.url)) {
    const count = !req.headers.cookie?.includes('session=fixture') ? 12 : req.url.endsWith('123') ? 48 : 71
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>订单详情</title><p>订单数量：' + count + '</p>'); return
  }
  if (req.url === '/account') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>Account</title><h1>' + (req.headers.cookie?.includes('session=fixture') ? 'Signed in as Fixture User' : 'Not signed in') + '</h1>'); return }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'session=fixture; HttpOnly; SameSite=Lax; Path=/' }).end(`<!doctype html><html><head><title>MonkeyAI browser fixture</title></head><body style="font:20px system-ui;padding:40px;min-height:1600px"><h1>Order form</h1><label>Order number <input aria-label="Order number" value="OLD"></label><button id="submit">Submit order</button><p id="result">No submissions</p><label>Password <input type="password" aria-label="Password" value="private-test-value"></label><div id="shadow"></div><iframe name="same" src="/frame/same" style="margin:30px;border:5px solid;width:650px;height:330px"></iframe><iframe name="cross" src="http://localhost:${site.address().port}/frame/cross" style="margin:25px;border:7px solid;width:650px;height:220px"></iframe><p id="shadow-result">Shadow idle</p><button onclick="document.querySelector('iframe[name=cross]').contentWindow.focus()">Focus cross frame</button><button onclick="document.querySelector('input[type=password]').focus()">Focus password</button><input aria-label="Redirecting input" onfocus="document.querySelector('iframe[name=cross]').contentWindow.focus()"><button onclick="document.querySelector('#dialog-result').textContent=confirm('Confirm fixture change?')?'Accepted':'Dismissed'">Open confirm</button><button onclick="document.querySelector('#dialog-result').textContent=prompt('Fixture text?','initial')||'Cancelled'">Open prompt</button><button onclick="window.open('/popup','_blank')">Open popup</button><p id="dialog-result">No dialog</p><label>Upload file<input type="file" aria-label="Upload file" style="display:none" onchange="const form=new FormData();form.append('file',this.files[0]);fetch('/upload',{method:'POST',body:form}).then(r=>r.json()).then(r=>document.querySelector('#upload-result').textContent=r.ok?'Upload verified':'Upload failed')"></label><p id="upload-result">No upload</p><script>document.querySelector('#submit').onclick=async()=>{const r=await fetch('/submit').then(r=>r.json());document.querySelector('#result').textContent='Submitted '+r.submissions+' order: '+document.querySelector('input').value;};const shadow=document.querySelector('#shadow').attachShadow({mode:'closed'});shadow.innerHTML='<button>Shadow action</button><input aria-label="Shadow value">';shadow.querySelector('button').onclick=()=>document.querySelector('#shadow-result').textContent='Shadow clicked';</script></body></html>`)
})
await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${site.address().port}/`
assert.match(await (await fetch(url)).text(), /MonkeyAI browser fixture/, 'fixture HTTP endpoint is reachable')
const bridge = new NativeBrowserBridge(helper)
const operations = new BrowserOperationStore(join(directory, 'operations'))
const mentionRunner = mentionMode ? await import('./fixtures/browser-mention-runner.mjs') : null
const mentionPeer = await mentionRunner?.startMentionPeer(build, directory, url + 'orders/123')
const service = new BrowserService(bridge, () => operations, undefined, undefined, mentionPeer)
await bridge.start(); await service.start()
const descriptor = service.activateRuntime('test-account')
service.register({ sessionId: 'test-session', mode: 'auto', enabled: true, tools: BROWSER_EXTENSION_TOOL_NAMES, supportsImages: true })
let stderr = '', cdp, browser
const artifacts = resolve(process.env.MONKEYAI_BROWSER_ARTIFACT_DIR ?? join(root, '.cache/browser-tests'), suffix)
mkdirSync(artifacts, { recursive: true })
try {
  // Only this disposable profile uses the testing keychain. The user's browser
  // and the desktop application's credential storage are never reconfigured.
  browser = spawn(chromePath(), ['--headless=new', '--window-size=1280,1000', '--disable-gpu', '--use-mock-keychain', '--password-store=basic', '--enable-automation', '--disable-search-engine-choice-screen', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', ...(process.env.MONKEYAI_TEST_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), '--remote-debugging-port=0', '--enable-unsafe-extension-debugging', '--user-data-dir=' + profile, '--load-extension=' + extension, '--disable-extensions-except=' + extension, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  browser.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-12000) })
  await until(() => existsSync(join(profile, 'DevToolsActivePort')), 'browser debugging endpoint')
  const [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n')
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }) })
  cdp = new CDP(ws)
  const { targetId } = await cdp.call('Target.createTarget', { url: 'about:blank' })
  const { sessionId: fixtureSession } = await cdp.call('Target.attachToTarget', { targetId, flatten: true })
  await cdp.call('Page.enable', {}, fixtureSession)
  const navigation = await cdp.call('Page.navigate', { url }, fixtureSession)
  assert.ok(!navigation.errorText, JSON.stringify(navigation))
  await until(async () => await cdp.evaluate('document.title === "MonkeyAI browser fixture"', fixtureSession), 'fixture page navigation')
  await cdp.call('Target.detachFromTarget', { sessionId: fixtureSession })
  const { targetId: popupId } = await cdp.call('Target.createTarget', { url: `chrome-extension://${extensionId}/popup.html` })
  const { sessionId: popupSession } = await cdp.call('Target.attachToTarget', { targetId: popupId, flatten: true })
  await until(async () => await cdp.evaluate('typeof chrome.runtime?.sendMessage === "function"', popupSession), 'extension popup')
  const browserTabId = await cdp.evaluate(`(async()=>{const targets=await chrome.debugger.getTargets(); const page=targets.find(t=>t.id===${JSON.stringify(targetId)}); if(!page?.tabId) throw Error('Fixture tab not found'); await chrome.tabs.update(page.tabId,{active:true}); return page.tabId})()`, popupSession)
  await until(async () => await cdp.evaluate(`chrome.debugger.getTargets().then(targets=>targets.some(t=>t.tabId===${browserTabId}&&t.title==='MonkeyAI browser fixture'))`, popupSession), 'fixture document committed')
  await until(() => service.listConnections().length, 'native messaging connection')
  await until(async () => (await cdp.evaluate('chrome.runtime.sendMessage({action:"status"})', popupSession))?.connected, 'extension connection acknowledgement')
  let sequence = 0
  const exercisedTools = new Set()
  const tool = async (name, args, callId = 'call-' + ++sequence, expectedError) => {
    const response = await fetch(descriptor.endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + descriptor.bearer, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args, _meta: { session_id: 'test-session', tool_call_id: callId } } }) })
    assert.equal(response.status, 200)
    const envelope = await response.json()
    assert.ok(envelope.result, JSON.stringify(envelope))
    assert.equal(envelope.result.isError, Boolean(expectedError), JSON.stringify({ name, args, result: envelope.result }))
    if (expectedError) assert.equal(envelope.result.structuredContent.error.code, expectedError)
    else if (BROWSER_EXTENSION_TOOL_NAMES.includes(name)) exercisedTools.add(name)
    return envelope.result
  }
  if (mentionRunner) {
    await mentionRunner.verifyLiveMentions({ service, scope: { accountId: 'test-account', sessionId: 'test-session' }, tool, until, bridge, url, open: url => cdp.call('Target.createTarget', { url }) })
  } else {
  // A tab is listed and taken on first use; nothing is shared by hand.
  const tab = await until(async () => (await tool('browser_tabs', {})).structuredContent.data.find(item => item.url === url && item.revision === 0), 'fixture tab listed')
  await tool('browser_wait', { tabId: tab.id, condition: 'text', value: 'Order form', timeoutMs: 3000 })
  const snapshot = (await tool('browser_snapshot', { tabId: tab.id })).structuredContent.data
  assert.ok(!JSON.stringify(snapshot).includes('private-test-value'))
  const input = snapshot.nodes.find(n => n.name === 'Order number' && n.role === 'textbox')
  assert.ok(input?.ref, JSON.stringify(snapshot))
  assert.equal((await tool('browser_fill', { tabId: tab.id, snapshotId: snapshot.snapshotId, ref: input.ref, text: '' })).structuredContent.data.valueMatches, true)
  assert.equal((await tool('browser_fill', { tabId: tab.id, snapshotId: snapshot.snapshotId, ref: input.ref, text: 'ORDER-42' })).structuredContent.data.valueMatches, true)
  await tool('browser_press_key', { tabId: tab.id, snapshotId: snapshot.snapshotId, key: 'Tab' })
  const current = (await tool('browser_snapshot', { tabId: tab.id })).structuredContent.data
  const button = current.nodes.find(n => n.name === 'Submit order' && n.role === 'button')
  const click = { tabId: tab.id, snapshotId: current.snapshotId, ref: button.ref }
  await tool('browser_click', click, 'click-once')
  await tool('browser_click', click, 'click-once')
  await tool('browser_wait', { tabId: tab.id, condition: 'text', value: 'Submitted 1 order: ORDER-42', timeoutMs: 3000 })
  assert.equal(submissions, 1, 'a repeated tool call must not submit twice')
  const shadowSnapshot = (await tool('browser_snapshot', { tabId: tab.id })).structuredContent.data
  const shadowButton = shadowSnapshot.nodes.find(node => node.role === 'button' && node.name === 'Shadow action')
  assert.ok(shadowButton?.ref)
  const shadowInput = shadowSnapshot.nodes.find(node => node.role === 'textbox' && node.name === 'Shadow value')
  assert.ok(shadowInput?.ref)
  assert.equal((await tool('browser_fill', { tabId: tab.id, snapshotId: shadowSnapshot.snapshotId, ref: shadowInput.ref, text: 'SHADOW-INPUT' })).structuredContent.data.valueMatches, true)
  await tool('browser_click', { tabId: tab.id, snapshotId: shadowSnapshot.snapshotId, ref: shadowButton.ref })
  await tool('browser_wait', { tabId: tab.id, condition: 'text', value: 'Shadow clicked', timeoutMs: 3000 })
  const frames = await until(async () => {
    const result = (await tool('browser_frames', { tabId: tab.id })).structuredContent.data
    return ['same', 'nested', 'cross'].every(name => result.some(frame => frame.name === name && frame.allowed)) ? result : null
  }, 'all frame documents ready')
  for (const name of ['same', 'nested', 'cross']) {
    const available = (await tool('browser_frames', { tabId: tab.id })).structuredContent.data
    const frame = available.find(frame => frame.name === name)
    assert.ok(frame?.allowed, JSON.stringify(available))
    const observed = (await tool('browser_snapshot', { tabId: tab.id, frameId: frame.id })).structuredContent.data
    const field = observed.nodes.find(node => node.role === 'textbox' && node.name === name + ' input')
    const button = observed.nodes.find(node => node.role === 'button' && node.name === name + ' action')
    assert.ok(field?.ref && button?.ref, JSON.stringify(observed))
    assert.equal((await tool('browser_fill', { tabId: tab.id, snapshotId: observed.snapshotId, ref: field.ref, text: 'FRAME-' + name })).structuredContent.data.valueMatches, true)
    if (name === 'cross') await tool('browser_evaluate', { tabId: tab.id, expression: "window.addEventListener('pointerdown',e=>document.body.dataset.pointer=JSON.stringify({x:e.clientX,y:e.clientY,target:e.target.outerHTML.slice(0,200)}))" })
    await tool('browser_click', { tabId: tab.id, snapshotId: observed.snapshotId, ref: button.ref })
    try { await tool('browser_wait', { tabId: tab.id, frameId: frame.id, condition: 'text', value: 'Clicked ' + name, timeoutMs: 3000 }) }
    catch (error) {
      const probe = await tool('browser_evaluate', { tabId: tab.id, frameId: frame.id, expression: '({pointer:document.body.dataset.pointer,rect:document.querySelector("button").getBoundingClientRect().toJSON(),scrollY})' })
      const parentProbe = await tool('browser_evaluate', { tabId: tab.id, expression: '({pointer:document.body.dataset.pointer,rect:document.querySelector("iframe[name=cross]").getBoundingClientRect().toJSON(),scrollY})' })
      console.error('Frame click diagnostic:', name, probe.structuredContent.data, parentProbe.structuredContent.data)
      throw error
    }
  }
  await tool('browser_evaluate', { tabId: tab.id, expression: `document.body.insertAdjacentHTML('afterbegin', '<button>Drag source</button><button style="margin-left:100px">Drag target</button><select aria-label="Stage"><option value="draft">Draft</option><option value="done">Done</option></select>'); document.title` })
  const controls = (await tool('browser_snapshot', { tabId: tab.id })).structuredContent.data
  const reference = name => ({ tabId: tab.id, snapshotId: controls.snapshotId, ref: controls.nodes.find(node => node.name === name && node.ref).ref })
  await tool('browser_hover', reference('Drag source'))
  await tool('browser_drag', { ...reference('Drag source'), targetRef: reference('Drag target').ref })
  await tool('browser_select', { ...reference('Stage'), values: ['done'] })
  assert.equal((await tool('browser_fill', { ...reference('Password'), text: 'new-fixture-password' })).structuredContent.data.valueMatches, true)
  assert.ok(!JSON.stringify((await tool('browser_snapshot', { tabId: tab.id })).structuredContent.data).includes('new-fixture-password'))
  assert.match((await tool('browser_read', { tabId: tab.id, offset: 0, limit: 10000 })).structuredContent.data.text, /Order form/)
  await tool('browser_evaluate', { tabId: tab.id, expression: 'document.body.append(document.createTextNode("Recovery fixture marker")); throw new Error("fixture-after-mutation")' }, 'completed-script-exception', 'page_script_failed')
  const inspected = (await tool('browser_snapshot', { tabId: tab.id })).structuredContent.data
  assert.ok(inspected.nodes.some(node => node.name === 'Recovery fixture marker'), 'changes before a completed script exception stay on the page')
  await tool('browser_recover', { tabId: tab.id, snapshotId: inspected.snapshotId }, 'recover-completed-script', 'stale_ref')
  const continued = (await tool('browser_snapshot', { tabId: tab.id })).structuredContent.data
  assert.equal(continued.nodes.filter(node => node.name === 'Recovery fixture marker' && node.role === 'StaticText').length, 1, 'a completed script exception must not lock the page or replay the script')
  const clickRoot = async label => {
    const snapshot = (await tool('browser_snapshot', { tabId: tab.id })).structuredContent.data
    const button = snapshot.nodes.find(node => node.role === 'button' && node.name === label)
    assert.ok(button?.ref, JSON.stringify(snapshot))
    return tool('browser_click', { tabId: tab.id, snapshotId: snapshot.snapshotId, ref: button.ref })
  }
  await clickRoot('Open confirm')
  let dialogs = (await tool('browser_dialogs', { tabId: tab.id })).structuredContent.data
  assert.equal(dialogs[0].message, 'Confirm fixture change?')
  await tool('browser_handle_dialog', { tabId: tab.id, dialogId: 'wrong-dialog', action: 'accept' }, 'wrong-dialog-call', 'stale_dialog')
  await tool('browser_handle_dialog', { tabId: tab.id, dialogId: dialogs[0].id, action: 'dismiss' })
  await tool('browser_wait', { tabId: tab.id, condition: 'text', value: 'Dismissed', timeoutMs: 3000 })
  await clickRoot('Open prompt')
  dialogs = (await tool('browser_dialogs', { tabId: tab.id })).structuredContent.data
  assert.equal(dialogs[0].type, 'prompt')
  await tool('browser_handle_dialog', { tabId: tab.id, dialogId: dialogs[0].id, action: 'accept', promptText: 'Dialog handled' })
  await tool('browser_wait', { tabId: tab.id, condition: 'text', value: 'Dialog handled', timeoutMs: 3000 })
  const scriptDialog = (await tool('browser_evaluate', { tabId: tab.id, expression: 'document.querySelector("#dialog-result").textContent = confirm("Script confirmation?") ? "Script accepted" : "Script dismissed"' })).structuredContent.data
  assert.equal(scriptDialog.executionPending, true)
  await tool('browser_handle_dialog', { tabId: tab.id, dialogId: scriptDialog.dialog.id, action: 'dismiss' })
  await tool('browser_wait', { tabId: tab.id, condition: 'text', value: 'Script dismissed', timeoutMs: 3000 })
  await clickRoot('Open popup')
  // A popup is an ordinary tab now: listed, not controlled until it is used.
  const popped = await until(async () => (await tool('browser_tabs', {})).structuredContent.data.find(item => item.revision === 0 && item.id !== tab.id), 'popup listed')
  assert.ok(popped, 'a popup the page opened shows up as a tab')
  await tool('browser_close_tab', { tabId: popped.id }, 'close-page-popup')
  const created = await tool('browser_open_tab', { url: url + 'account' }, 'create-once')
  const childId = created.structuredContent.data.tab.id
  const again = await tool('browser_open_tab', { url: url + 'account' }, 'create-once')
  assert.equal(again.structuredContent.data.tab.id, childId)
  assert.equal(created.structuredContent.data.tab.createdByAgent, true)
  await tool('browser_wait', { tabId: childId, condition: 'text', value: 'Signed in as Fixture User', timeoutMs: 3000 })
  await tool('browser_focus_tab', { tabId: childId })
  await tool('browser_close_tab', { tabId: childId })
  await tool('browser_focus_tab', { tabId: tab.id })
  const source = join(directory, 'fixture-input.txt')
  writeFileSync(source, 'UPLOAD-FIXTURE')
  const selected = await service.prepareUploads({ accountId: 'test-account', sessionId: 'test-session' }, tab.id, [source])
  writeFileSync(source, 'SOURCE-CHANGED')
  const listed = (await tool('browser_upload_files', { tabId: tab.id })).structuredContent.data
  assert.equal(listed[0].id, selected[0].id)
  assert.ok(!JSON.stringify(listed).includes(directory), 'model-visible files have no local path')
  const uploadInputs = (await tool('browser_file_inputs', { tabId: tab.id })).structuredContent.data
  const uploadInput = uploadInputs.nodes.find(node => node.name === 'Upload file')
  assert.ok(uploadInput?.ref, JSON.stringify(uploadInputs))
  await tool('browser_upload', { tabId: tab.id, snapshotId: uploadInputs.snapshotId, ref: uploadInput.ref, fileIds: [selected[0].id] })
  await tool('browser_wait', { tabId: tab.id, condition: 'text', value: 'Upload verified', timeoutMs: 5000 })
  assert.ok(uploaded.includes('UPLOAD-FIXTURE') && !uploaded.includes('SOURCE-CHANGED'))
  uploaded = ''
  writeFileSync(source, 'UPLOAD-FIXTURE-FROM-PATH')
  await tool('browser_upload', { tabId: tab.id, snapshotId: uploadInputs.snapshotId, ref: uploadInput.ref, paths: [source] })
  await until(() => uploaded.includes('UPLOAD-FIXTURE-FROM-PATH'), 'path upload reaches the real page')
  const laterFile = (await tool('browser_evaluate', { tabId: tab.id, expression: 'document.querySelector("input[type=file]").files[0].text()' })).structuredContent.data
  assert.equal(laterFile.value, 'UPLOAD-FIXTURE-FROM-PATH', 'the selected file remains readable after the upload tool has returned')
  assert.equal(operations.uploads.list('test-session', tab.id).length, 1, 'path uploads leave no reusable staged handle')
  const download = (await tool('browser_download', { tabId: tab.id, url: url + 'download', filename: 'monkeyai-fixture.csv' })).structuredContent.data
  const completed = await until(async () => {
    const downloads = (await tool('browser_list_downloads', { tabId: tab.id })).structuredContent.data
    return downloads.find(item => item.id === download.id && item.state === 'complete' && item.path)
  }, 'authenticated download')
  assert.ok(completed.path.startsWith(join(directory, 'downloads')))
  assert.equal(readFileSync(completed.path, 'utf8'), 'SIGNED-IN,DOWNLOAD-FIXTURE')
  const slow = (await tool('browser_download', { tabId: tab.id, url: url + 'slow-download', filename: 'slow-fixture.bin' })).structuredContent.data
  await tool('browser_cancel_download', { tabId: tab.id, downloadId: slow.id })
  await until(async () => (await tool('browser_list_downloads', { tabId: tab.id })).structuredContent.data.some(item => item.id === slow.id && item.state === 'interrupted'), 'download cancellation')
  const screenshot = await tool('browser_screenshot', { tabId: tab.id })
  assert.ok(screenshot.content.some(block => block.type === 'image'))
  const destination = join(artifacts, 'browser.jpg')
  writeFileSync(destination, Buffer.from(screenshot.content.find(block => block.type === 'image').data, 'base64'))
  const scrollSnapshot = (await tool('browser_snapshot', { tabId: tab.id })).structuredContent.data
  assert.ok((await tool('browser_scroll', { tabId: tab.id, snapshotId: scrollSnapshot.snapshotId, direction: 'down', pixels: 400 })).structuredContent.data.scrollY > 0)
  await tool('browser_navigate', { tabId: tab.id, url: url + 'account' })
  await tool('browser_wait', { tabId: tab.id, condition: 'text', value: 'Signed in as Fixture User', timeoutMs: 3000 })
  await tool('browser_click', click, 'stale-click', 'stale_ref')
  await service.control({ accountId: 'test-account', sessionId: 'test-session' }, tab.id, 'pause')
  assert.equal(service.state({ accountId: 'test-account', sessionId: 'test-session' }).tabs[0].state, 'paused')
  await tool('browser_snapshot', { tabId: tab.id }, 'paused-read', 'paused')
  await service.control({ accountId: 'test-account', sessionId: 'test-session' }, tab.id, 'resume')
  await tool('browser_snapshot', { tabId: tab.id })
  assert.deepEqual([...exercisedTools].sort(), [...BROWSER_EXTENSION_TOOL_NAMES].sort(), 'every extension browser tool must run successfully against the real extension')
  const verified = ['extension connection', 'native messaging', 'MCP identity', 'every extension browser tool', 'same-origin, nested and cross-process frames', 'dialogs', 'new tabs and ownership', 'scoped immutable upload', 'authenticated managed download and cancellation', 'password input and snapshot masking', 'direct path upload', 'page scripts and recovery without replay', 'input verification', 'closed Shadow DOM', 'deduplication', 'existing login session', 'stale reference rejection', 'pause and resume']
  if (process.env.MONKEYAI_BROWSER_PREVIEW_URL) {
    await tool('browser_download', { tabId: tab.id, url: url + 'slow-download', filename: 'revoked-download.bin' })
    await service.control({ accountId: 'test-account', sessionId: 'test-session' }, tab.id, 'revoke')
    await until(async () => await cdp.evaluate(`chrome.downloads.search({url:${JSON.stringify(url + 'slow-download')}}).then(items=>items.length>=2&&items.every(item=>item.state!=='in_progress'))`, popupSession), 'revocation cancels unfinished downloads')
    await operations.uploads.collect()
    assert.deepEqual(readdirSync(join(directory, 'operations/sessions/test-session/uploads')), [], 'revocation removes staged upload copies')
    const previewUrl = process.env.MONKEYAI_BROWSER_PREVIEW_URL
    assert.ok(new URL(previewUrl).hostname === '127.0.0.1' || new URL(previewUrl).hostname === 'localhost', 'preview must be a local test fixture')
    await cdp.evaluate(`chrome.tabs.update(${browserTabId},{url:${JSON.stringify(previewUrl)},active:true})`, popupSession)
    await until(async () => await cdp.evaluate(`chrome.debugger.getTargets().then(targets=>targets.some(t=>t.tabId===${browserTabId}&&t.title==='Browser control preview'))`, popupSession), 'UI preview loaded')
    const preview = await until(async () => (await tool('browser_tabs', {})).structuredContent.data.find(item => item.url === previewUrl && item.revision === 0), 'preview tab listed')
    await tool('browser_wait', { tabId: preview.id, condition: 'ready', timeoutMs: 5000 })
    const clickText = async label => {
      const snapshot = (await tool('browser_snapshot', { tabId: preview.id })).structuredContent.data
      const candidates = snapshot.nodes.filter(node => node.name === label && node.ref && ['button', 'radio', 'DisclosureTriangle'].includes(node.role))
      assert.equal(candidates.length, 1, JSON.stringify({ label, nodes: snapshot.nodes }))
      await tool('browser_click', { tabId: preview.id, snapshotId: snapshot.snapshotId, ref: candidates[0].ref })
    }
    const waitText = value => tool('browser_wait', { tabId: preview.id, condition: 'text', value, timeoutMs: 5000 })
    await tool('browser_wait', { tabId: preview.id, condition: 'text', value: '允许此对话使用浏览器', timeoutMs: 30_000 })
    await clickText('允许此对话使用浏览器'); await waitText('可供 AI 使用')
    await clickText('查看网页'); await waitText('已切换到网页')
    await clickText('暂停 AI 操作'); await waitText('AI 已暂停')
    await waitText('已暂停 AI 操作')
    await clickText('继续 AI 操作'); await waitText('可供 AI 使用')
    await waitText('已恢复 AI 操作')
    const image = await tool('browser_screenshot', { tabId: preview.id })
    writeFileSync(join(artifacts, 'browser-controls.jpg'), Buffer.from(image.content.find(block => block.type === 'image').data, 'base64'))
    await clickText('停止使用此网页'); await waitText('已停止使用此网页')
    const endedImage = await tool('browser_screenshot', { tabId: preview.id })
    writeFileSync(join(artifacts, 'browser-ended.jpg'), Buffer.from(endedImage.content.find(block => block.type === 'image').data, 'base64'))
    await clickText('连接管理'); await clickText('断开外部浏览器连接'); await waitText('开始连接')
    verified.push('desktop controls UI: enable, focus, pause, resume, revoke and success toasts')
    verified.push('desktop connection settings: disable local connection')
    // Exercise the first-run UI in a narrow workspace as well as the connected
    // controls above. These fixtures have no real account or browser connection.
    await tool('browser_navigate', { tabId: preview.id, url: process.env.MONKEYAI_BROWSER_PREVIEW_URL + '?scenario=setup&narrow' })
    await waitText('开始连接')
    const setupImage = await tool('browser_screenshot', { tabId: preview.id })
    writeFileSync(join(artifacts, 'browser-setup.jpg'), Buffer.from(setupImage.content.find(block => block.type === 'image').data, 'base64'))
    await clickText('开始连接'); await waitText('选择你平时使用的浏览器')
    await clickText('Microsoft Edge'); await waitText('edge://extensions')
    const installImage = await tool('browser_screenshot', { tabId: preview.id })
    writeFileSync(join(artifacts, 'browser-install.jpg'), Buffer.from(installImage.content.find(block => block.type === 'image').data, 'base64'))
    await tool('browser_navigate', { tabId: preview.id, url: process.env.MONKEYAI_BROWSER_PREVIEW_URL + '?scenario=ready&narrow&lang=en&theme=dark' })
    await waitText('Ready when you are')
    const readyImage = await tool('browser_screenshot', { tabId: preview.id })
    writeFileSync(join(artifacts, 'browser-ready-dark.jpg'), Buffer.from(readyImage.content.find(block => block.type === 'image').data, 'base64'))
    verified.push('desktop setup UI: automatic registration, browser-specific install guide, narrow layout and dark English empty state')
    verified.push('revocation cleans unfinished downloads and upload copies')
    // A site's focus() call must not turn a parent-page key into input in an
    // ungranted cross-origin frame. Observe and test the actual native focus.
    await service.control({ accountId: 'test-account', sessionId: 'test-session' }, preview.id, 'revoke')
    await cdp.evaluate(`chrome.tabs.update(${browserTabId},{url:${JSON.stringify(url)},active:true})`, popupSession)
    await until(async () => await cdp.evaluate(`chrome.debugger.getTargets().then(targets=>targets.some(t=>t.tabId===${browserTabId}&&t.title==='MonkeyAI browser fixture'))`, popupSession), 'focus fixture loaded')
    const restricted = await until(async () => (await tool('browser_tabs', {})).structuredContent.data.find(item => item.url === url && item.revision === 0), 'focus fixture listed')
    await tool('browser_wait', { tabId: restricted.id, condition: 'ready', timeoutMs: 5000 })
    const observed = (await tool('browser_snapshot', { tabId: restricted.id })).structuredContent.data
    const focus = observed.nodes.find(node => node.name === 'Focus cross frame' && node.role === 'button')
    assert.ok(focus?.ref)
    await tool('browser_click', { tabId: restricted.id, snapshotId: observed.snapshotId, ref: focus.ref })
    const passwordFocus = observed.nodes.find(node => node.name === 'Focus password' && node.role === 'button')
    await tool('browser_click', { tabId: restricted.id, snapshotId: observed.snapshotId, ref: passwordFocus.ref })
    await tool('browser_press_key', { tabId: restricted.id, snapshotId: observed.snapshotId, key: 'Delete' }, 'password-key')
    const redirectInput = observed.nodes.find(node => node.name === 'Redirecting input' && node.role === 'textbox')
    await tool('browser_fill', { tabId: restricted.id, snapshotId: observed.snapshotId, ref: redirectInput.ref, text: 'UNGRANTED-SECRET' }, 'redirected-fill', 'outcome_unknown')
    assert.ok(!frameInputs.includes('UNGRANTED-SECRET'), 'redirected focus must not receive the intended field contents')
    verified.push('password keyboard input works; redirected text input still checks the intended control')
    // A tab the user simply has open is listed and usable on first touch.
    const opened = await cdp.evaluate(`chrome.tabs.create({url:${JSON.stringify(url + 'account')},active:false}).then(tab=>tab.id)`, popupSession)
    // revision 0 marks a listed-but-unattached tab, apart from this session's own history.
    const listed = await until(async () => (await tool('browser_tabs', {})).structuredContent.data.find(item => item.url.endsWith('/account') && item.revision === 0), 'a newly opened tab is listed')
    await tool('browser_wait', { tabId: listed.id, condition: 'text', value: 'Signed in as Fixture User', timeoutMs: 5000 })
    assert.ok(service.state({ accountId: 'test-account', sessionId: 'test-session' }).tabs.some(item => item.id === listed.id), 'first use takes the tab')
    await cdp.evaluate(`chrome.tabs.remove(${opened})`, popupSession)
    verified.push('any tab in the browser is listed and taken on first use')
  }
  console.log(JSON.stringify({ passed: true, submissions, observedNodes: current.nodes.length, artifacts, verified }, null, 2))
  }
} catch (error) {
  console.error(stderr)
  const tab = service.state({ accountId: 'test-account', sessionId: 'test-session' }).tabs.filter(tab => tab.state === 'ready').at(-1)
  if (tab) for (const name of ['browser_snapshot', 'browser_screenshot']) {
    try {
      const response = await fetch(descriptor.endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + descriptor.bearer, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 900001, method: 'tools/call', params: { name, arguments: { tabId: tab.id }, _meta: { session_id: 'test-session', tool_call_id: 'failure-' + name } } }) })
      const result = (await response.json()).result
      if (name === 'browser_snapshot') {
        writeFileSync(join(artifacts, 'failure-snapshot.json'), JSON.stringify(result, null, 2))
        console.error('Failure page:', result?.structuredContent?.data?.nodes?.map(node => node.name).join('\n').slice(0, 8000))
      } else {
        const image = result?.content?.find(block => block.type === 'image')
        if (image) writeFileSync(join(artifacts, 'failure.jpg'), Buffer.from(image.data, 'base64'))
      }
    } catch { /* Preserve the original failure if the browser already disconnected. */ }
  }
  console.error('Browser artifacts:', artifacts)
  throw error
}
finally {
  cdp?.close()
  if (browser && browser.exitCode === null) { const exited = once(browser, 'exit'); browser.kill(); const timer = setTimeout(() => browser.kill('SIGKILL'), 2000); await exited; clearTimeout(timer) }
  await service.close(); await bridge.stop(); await mentionPeer?.close()
  site.closeAllConnections(); await new Promise(resolve => site.close(resolve))
  if (registryKey) execFileSync('reg.exe', ['DELETE', registryKey, '/f'])
  rmSync(directory, { recursive: true, force: true })
}
