/**
 * [INPUT]: 依赖真实 Electron、正式资源协议和恢复策略，以及隔离的界面文件；受限 CI 容器可显式设置 MONKEYAI_TEST_NO_SANDBOX=1。
 * [OUTPUT]: 验证持续缺失通知、失败后重载、首页与脚本短暂不可读时自动恢复。
 * [POS]: 界面启动的集成回归；复用生产处理器，不复制协议实现或读取用户 profile。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-web-payload-smoke-'))
for (const name of ['web-security', 'web-protocol', 'web-payload']) {
  const source = readFileSync(new URL(`../src/main/${name}.ts`, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  writeFileSync(join(directory, `${name}.cjs`), compiled.replaceAll('require("./web-security")', 'require("./web-security.cjs")'))
}

// --- 先保留持续缺失的回归，再模拟升级后首次读取失败 ---
const web = join(directory, 'web')
mkdirSync(join(web, 'licenses'), { recursive: true })
writeFileSync(join(web, 'licenses/misans-font-license.pdf'), 'license')

writeFileSync(join(directory, 'main.cjs'), String.raw`
const assert = require('node:assert/strict');
const { app, BrowserWindow, protocol, net } = require('electron');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { WEB_SCHEME, WEB_URL } = require('./web-security.cjs');
const { createWebProtocolHandler } = require('./web-protocol.cjs');
const { createWebPayloadRecovery, webPayloadDialog } = require('./web-payload.cjs');
app.setName('MonkeyAI Web Payload Test');
app.setPath('userData', join(__dirname, 'profile'));
app.on('window-all-closed', () => {});
protocol.registerSchemesAsPrivileged([{ scheme: WEB_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

const webDir = join(__dirname, 'web');
const logs = [], reports = [];
let unavailable = 0, restoreFile = null, reload;
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const recovery = createWebPayloadRecovery({
    prompt: async () => 'update', update: () => {}, quit: () => assert.fail('不应退出'),
    reload: () => { reload = win.loadURL(WEB_URL); },
  });
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) recovery.loading();
  });
  protocol.handle(WEB_SCHEME, createWebProtocolHandler({
    webDir, fetchFile: url => net.fetch(url),
    log: (level, message) => {
      logs.push({ level, message });
      if (restoreFile && message.startsWith('web payload read failed')) {
        const restore = restoreFile;
        restoreFile = null;
        // 在首次真实读取失败后恢复文件；下一轮必须重新读取磁盘。
        setTimeout(restore, 40);
      }
    },
    onUnavailable: () => { unavailable++; reports.push(recovery.report()); },
  }));
  await win.loadURL(WEB_URL);
  await Promise.all(reports);
  const body = await win.webContents.executeJavaScript('document.body ? document.body.innerHTML.trim() : "no body"');
  const license = await win.webContents.executeJavaScript(
    'fetch("' + WEB_URL + 'licenses/misans-font-license.pdf").then(r => r.status).catch(() => "error")'
  );
  const favicon = await win.webContents.executeJavaScript(
    'fetch("' + WEB_URL + 'favicon.ico").then(r => r.status).catch(() => "error")'
  );
  const dialog = webPayloadDialog('zh-CN', true);
  assert.equal(unavailable, 1, '持续缺失必须通知主进程，可选资源不应重复提示');
  assert.equal(body, '', '文档是空的，页面就是一片白');
  assert.equal(license, 200, '产物里存在的文件仍然正常返回');
  assert.equal(favicon, 404, 'favicon 缺失仍然是普通的 404');
  assert.equal(dialog.buttons[dialog.retryIndex], '重新加载');
  assert.equal(dialog.buttons[dialog.updateIndex], '检查更新');

  // 恢复文件后再次唤起：进程仍存活，但必须重载原来的空白页面。
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><body>ready</body>');
  assert.equal(recovery.retry(), true);
  await reload;
  assert.equal(await win.webContents.executeJavaScript('document.body.textContent'), 'ready');
  assert.equal(recovery.retry(), false, '恢复后正常唤起不重载');

  // 首页短暂不可读：在协议返回之前恢复，不产生新错误提示。
  rmSync(join(webDir, 'index.html'));
  restoreFile = () => writeFileSync(join(webDir, 'index.html'), '<!doctype html><body>recovered</body>');
  await win.loadURL(WEB_URL);
  assert.equal(await win.webContents.executeJavaScript('document.body.textContent'), 'recovered');

  // 首页已就绪，首个脚本稍后可读：真实 module 加载也必须恢复。
  mkdirSync(join(webDir, 'assets'));
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><body><script type="module" src="/assets/app.js"></script></body>');
  restoreFile = () => writeFileSync(join(webDir, 'assets/app.js'), 'document.body.textContent = "script ready";');
  await win.loadURL(WEB_URL);
  assert.equal(await win.webContents.executeJavaScript('document.body.textContent'), 'script ready');
  assert.equal(unavailable, 1, '短暂不可读自动恢复后不应弹出错误提示');
  assert.equal(logs.filter(entry => entry.message.startsWith('web payload recovered')).length, 2);
  console.log(JSON.stringify({ ok: true, unavailable, blankBody: body === '', manualReload: true, automaticRecoveries: 2, faviconStatus: favicon, dialogButtons: dialog.buttons }));
  win.destroy();
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
setTimeout(() => { console.error('web payload check timed out'); app.exit(2); }, 30000).unref();
`)

const child = spawn(require('electron'), electronSmokeArguments(join(directory, 'main.cjs')), { env: electronEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
let stdout = '', stderr = ''
child.stdout.on('data', chunk => { stdout += chunk })
child.stderr.on('data', chunk => { stderr += chunk })
const timer = setTimeout(() => child.kill('SIGKILL'), 35000)
try {
  const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject) })
  assert.equal(code, 0, stderr || stdout)
  const result = JSON.parse(stdout.trim().split('\n').at(-1))
  assert.equal(result.ok, true)
  console.log('Web payload recovery verified in Electron: ' + JSON.stringify(result))
} finally {
  clearTimeout(timer)
  rmSync(directory, { recursive: true, force: true })
}
