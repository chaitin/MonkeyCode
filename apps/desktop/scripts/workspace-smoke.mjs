/**
 * [INPUT]: 依赖真实 Electron、现代平台与隔离的临时夹具。
 * [OUTPUT]: 验证原生视图、页面隔离与宿主交互。
 * [POS]: 桌面原生烟测；安装现代平台后加载业务源码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { writeModernPlatform } from './modern-platform-fixture.mjs'
// Native integration check. Only temporary profiles, fixture pages, and a /bin/sh PTY are used.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { electronEnvironment } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const dir = mkdtempSync(join(tmpdir(), 'monkeyai-workspace-smoke-'))
writeModernPlatform(dir)
const compile = (source, output) => {
  const code = ts.transpileModule(readFileSync(new URL(source, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  writeFileSync(join(dir, output), code.replaceAll('require("../platform")', 'require("./platform.cjs")').replaceAll('require("@monkeyai/host-bridge")', 'require("./browser-url.cjs")'))
}
compile('../src/main/preview-page-turn.ts', 'preview-page-turn.cjs')
compile('../src/main/chrome-login.ts', 'chrome-login.cjs')
compile('../src/main/dpapi.ts', 'dpapi.cjs')
compile('../src/main/browser-host.ts', 'browser-host.cjs')
compile('../src/main/terminal-host.ts', 'terminal-host.cjs')
compile('../../../packages/host-bridge/src/browser-url.ts', 'browser-url.cjs')
const ptyPath = process.argv[2] ? resolve(process.argv[2]) : dirname(require.resolve('node-pty/package.json'))
writeFileSync(join(dir, 'main.cjs'), `
const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');
const { createServer } = require('node:http');
const { join } = require('node:path');
require('./platform.cjs').installDesktopPlatform(require('./platform-modern.cjs').modernPlatform);
const { BrowserHost } = require('./browser-host.cjs');
const { TerminalHost } = require('./terminal-host.cjs');
const pty = require(${JSON.stringify(ptyPath)});
app.setName('MonkeyAI Workspace Test');
app.setPath('userData', join(__dirname, 'profile'));
const browser = new BrowserHost();
const terminals = new TerminalHost((_shell, _args, options) => pty.spawn(process.platform === 'win32' ? process.env.COMSPEC : '/bin/sh', [], options));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) { const end = Date.now() + 8000; while (!check()) { if (Date.now() > end) throw new Error('native check timeout'); await pause(20); } }
let owner, server;
app.whenReady().then(async () => {
  app.dock?.hide();
  const cookies = [];
  server = createServer((req, res) => {
    if (req.url === '/alpha') res.setHeader('Set-Cookie', 'fixture=account-a; Path=/');
    if (req.url === '/probe') cookies.push(req.headers.cookie || '');
    res.setHeader('X-Frame-Options', 'DENY');
    res.end('<!doctype html><title>' + (req.url === '/alpha' ? 'Alpha' : 'Beta') + '</title><h1>fixture page</h1>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  owner = new BrowserWindow({ show: false, width: 900, height: 650, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await owner.loadURL('about:blank');
  const a = { accountId: 'account-a', sessionId: 'session-a' }, b = { accountId: 'account-b', sessionId: 'session-a' };
  const bounds = { x: 400, y: 80, width: 450, height: 500 };
  const before = new Set(owner.contentView.children);
  browser.show(owner, a, bounds);
  const view = owner.contentView.children.find(child => !before.has(child));
  assert.ok(view && view.webContents);
  const prefs = view.webContents.getLastWebPreferences();
  assert.equal(prefs.nodeIntegration, false); assert.equal(prefs.contextIsolation, true); assert.equal(prefs.sandbox, true); assert.ok(!prefs.preload);
  browser.navigate(owner, a, base + '/alpha');
  await until(() => browser.show(owner, a, bounds).title === 'Alpha');
  const viewId = view.webContents.id;
  browser.hide(owner, a); assert.equal(view.getVisible(), false);
  browser.show(owner, a, bounds); assert.equal(view.webContents.id, viewId);
  browser.navigate(owner, a, base + '/beta');
  await until(() => browser.show(owner, a, bounds).title === 'Beta');
  assert.equal(browser.show(owner, a, bounds).canGoBack, true);
  browser.action(owner, a, 'back');
  await until(() => browser.show(owner, a, bounds).title === 'Alpha');
  assert.equal(browser.show(owner, a, bounds).canGoForward, true);
  browser.navigate(owner, b, base + '/probe');
  await until(() => cookies.length === 1);
  assert.equal(cookies[0], '');
  assert.throws(() => browser.navigate(owner, a, 'file:///private/secret'), /invalid_browser_url/);
  owner.webContents.setZoomFactor(1.25);
  browser.show(owner, a, { x: 10, y: 20, width: 200, height: 180 });
  assert.deepEqual(view.getBounds(), { x: 13, y: 25, width: 250, height: 225 });
  const events = [];
  const term = terminals.open(a, owner.id, __dirname, 80, 24, event => events.push(event), 'first');
  terminals.write(a, owner.id, term.id, process.platform === 'win32' ? 'echo TERMINAL_READY\\r' : "printf 'TERMINAL_''READY\\\\n'\\r");
  await until(() => events.some(event => event.data?.includes('TERMINAL_READY')));
  assert.equal(terminals.open(a, owner.id, __dirname, 97, 31, event => events.push(event), 'second').id, term.id);
  terminals.detach(a, owner.id, term.id, 'first');
  const marker = events.length;
  terminals.write(a, owner.id, term.id, process.platform === 'win32' ? 'echo STILL_ATTACHED\\r' : "printf 'STILL_''ATTACHED\\\\n'\\r");
  await until(() => events.slice(marker).some(event => event.data?.includes('STILL_ATTACHED')));
  terminals.resize(a, owner.id, term.id, 97, 31);
  if (process.platform !== 'win32') {
    terminals.write(a, owner.id, term.id, 'stty size\\r');
    await until(() => events.some(event => event.data?.includes('31 97')));
    terminals.write(a, owner.id, term.id, 'sleep 20\\r'); await pause(80);
    terminals.write(a, owner.id, term.id, '\\x03');
    terminals.write(a, owner.id, term.id, "printf 'INTERRUPTED_''OK\\\\n'\\r");
    await until(() => events.some(event => event.data?.includes('INTERRUPTED_OK')));
  }
  terminals.detach(a, owner.id, term.id, 'second');
  terminals.write(a, owner.id, term.id, process.platform === 'win32' ? 'echo BACKGROUND_OK\\r' : "printf 'BACKGROUND_''OK\\\\n'\\r");
  await pause(100);
  assert.ok(terminals.open(a, owner.id, __dirname, 80, 24, event => events.push(event), 'third').output.includes('BACKGROUND_OK'));
  assert.throws(() => terminals.write(b, owner.id, term.id, 'bad'), /terminal_not_found/);
  console.log(JSON.stringify({ browser: true, history: true, isolatedCookies: true, bounds: true, terminal: true, resize: true, reconnect: true, interrupt: true }));
}).catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  terminals.release(); browser.release();
  if (owner && !owner.isDestroyed()) owner.destroy();
  if (server) await new Promise(resolve => server.close(resolve));
  app.exit(process.exitCode || 0);
});
setTimeout(() => { terminals.release(); browser.release(); app.exit(2); }, 25000).unref();
`)
const proc = spawn(require('electron'), [join(dir, 'main.cjs')], { env: electronEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
let stdout = '', stderr = ''
proc.stdout.on('data', data => { stdout += data })
proc.stderr.on('data', data => { stderr += data })
const timer = setTimeout(() => proc.kill('SIGKILL'), 30000)
try {
  const code = await new Promise(resolve => proc.once('exit', resolve))
  assert.equal(code, 0, stderr)
  const result = JSON.parse(stdout.trim().split('\n').at(-1))
  assert.ok(Object.values(result).every(value => value === true))
  console.log('Native workspace verified:', JSON.stringify(result))
} finally { clearTimeout(timer); rmSync(dir, { recursive: true, force: true }) }
