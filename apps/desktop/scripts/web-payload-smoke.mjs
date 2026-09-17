// 真 Electron 回归：前端产物损坏时窗口一片白，控制台只有一条 404，渲染进程不会发出任何 IPC。
// 单元测试只能覆盖判断逻辑，这里要确认的是集成部分：顶层文档的 404 确实会走到 protocol.handle 的回调，
// 主进程因此能在渲染进程完全没起来的情况下拿到通知，把兜底对话框和托盘更新入口接上去。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { electronEnvironment } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-web-payload-smoke-'))
for (const name of ['locale', 'web-security', 'web-payload']) {
  const source = readFileSync(new URL(`../src/main/${name}.ts`, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  writeFileSync(join(directory, `${name}.cjs`), compiled.replaceAll('require("./locale")', 'require("./locale.cjs")'))
}

// 事故当天的产物形态：electron-builder 拷 extraResources 时，另一个平台的 vite build 刚清空 apps/web/dist
// 并拷完 public/，于是包里只剩下 licenses/，index.html 和 assets/ 都不在。
const web = join(directory, 'web')
mkdirSync(join(web, 'licenses'), { recursive: true })
writeFileSync(join(web, 'licenses/source-han-sans-OFL.txt'), 'license')

writeFileSync(join(directory, 'main.cjs'), String.raw`
const assert = require('node:assert/strict');
const { app, BrowserWindow, protocol, net } = require('electron');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { isWebPayloadMissing, resolveWebResource, WEB_SCHEME, WEB_URL } = require('./web-security.cjs');
const { webPayloadDialog } = require('./web-payload.cjs');
app.setName('MonkeyAI Web Payload Test');
app.setPath('userData', join(__dirname, 'profile'));
app.on('window-all-closed', () => {});
protocol.registerSchemesAsPrivileged([{ scheme: WEB_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

const webDir = join(__dirname, 'web');
const missing = [];
const served = [];
app.whenReady().then(async () => {
  protocol.handle(WEB_SCHEME, async (request) => {
    const resource = await resolveWebResource(webDir, request.url);
    if ('status' in resource) {
      if (resource.status === 404 && isWebPayloadMissing(request.url)) missing.push(request.url);
      return new Response(null, { status: resource.status });
    }
    served.push(request.url);
    return net.fetch(pathToFileURL(resource.path).toString());
  });
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await win.loadURL(WEB_URL);
  // 渲染进程确实什么都没起来：这正是用户看到的白屏
  const body = await win.webContents.executeJavaScript('document.body ? document.body.innerHTML.trim() : "no body"');
  // 产物里还在的文件照常可以取到，不会被误判成损坏
  const license = await win.webContents.executeJavaScript(
    'fetch("' + WEB_URL + 'licenses/source-han-sans-OFL.txt").then(r => r.status).catch(() => "error")'
  );
  // favicon 这类顺带请求的 404 不能算产物损坏，否则正常的应用也会弹出对话框
  const favicon = await win.webContents.executeJavaScript(
    'fetch("' + WEB_URL + 'favicon.ico").then(r => r.status).catch(() => "error")'
  );
  const dialog = webPayloadDialog('zh-CN', true);
  assert.deepEqual(missing, [WEB_URL], '顶层文档的 404 必须通知到主进程');
  assert.equal(body, '', '文档是空的，页面就是一片白');
  assert.equal(license, 200, '产物里存在的文件仍然正常返回');
  assert.equal(favicon, 404, 'favicon 缺失仍然是普通的 404');
  assert.deepEqual(missing, [WEB_URL], 'favicon 的 404 不能被算成产物损坏');
  assert.equal(dialog.buttons.length, 2);
  assert.equal(dialog.updateIndex, 0);
  console.log(JSON.stringify({ ok: true, missing, blankBody: body === '', servedExisting: served.length, faviconStatus: favicon, dialogButtons: dialog.buttons }));
  win.destroy();
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
setTimeout(() => { console.error('web payload check timed out'); app.exit(2); }, 20000).unref();
`)

const child = spawn(require('electron'), [join(directory, 'main.cjs')], { env: electronEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
let stdout = '', stderr = ''
child.stdout.on('data', chunk => { stdout += chunk })
child.stderr.on('data', chunk => { stderr += chunk })
const timer = setTimeout(() => child.kill('SIGKILL'), 25000)
try {
  const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject) })
  assert.equal(code, 0, stderr || stdout)
  const result = JSON.parse(stdout.trim().split('\n').at(-1))
  assert.equal(result.ok, true)
  console.log('Broken frontend payload reaches the main process: ' + JSON.stringify(result))
} finally {
  clearTimeout(timer)
  rmSync(directory, { recursive: true, force: true })
}
