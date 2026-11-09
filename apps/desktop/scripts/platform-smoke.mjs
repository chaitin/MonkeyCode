/**
 * [INPUT]: 依赖真实 Electron、现代平台与本机 HTTP 夹具。
 * [OUTPUT]: 验证协议响应、网络、视图生命周期、顶部直角裁切尺寸与恢复、导航与分区隔离。
 * [POS]: 平台原生烟测；只使用临时 profile，不加载用户账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { electronEnvironment } from './electron-environment.mjs'
import { writeModernPlatform } from './modern-platform-fixture.mjs'

const require = createRequire(import.meta.url)
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-platform-smoke-'))
writeModernPlatform(directory)
writeFileSync(join(directory, 'main.cjs'), String.raw`
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { app, BrowserWindow, protocol, session } = require('electron');
const { modernPlatform: platform } = require('./platform-modern.cjs');
app.setPath('userData', require('node:path').join(__dirname, 'profile'));
protocol.registerSchemesAsPrivileged([{ scheme: 'fixture', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.on('window-all-closed', () => {});
let owner, server;
app.whenReady().then(async () => {
  app.dock?.hide();
  platform.registerAppProtocol('fixture', request => new Response(request.url, { status: 202, headers: { 'x-fixture': 'app' } }));
  const appResponse = await platform.fetch('fixture://host/resource');
  assert.equal(appResponse.status, 202);
  assert.equal(appResponse.headers.get('x-fixture'), 'app');
  assert.equal(await appResponse.text(), 'fixture://host/resource');
  platform.registerPreviewProtocol('preview', 'fixture', request => new Response('preview:' + request.method));
  assert.equal(await (await session.fromPartition('preview').fetch('fixture://host/resource')).text(), 'preview:GET');
  assert.equal(await (await platform.fetch('fixture://host/resource')).text(), 'fixture://host/resource');
  server = createServer((req, res) => {
    if (req.url === '/echo') {
      assert.equal(req.headers['x-fixture'], 'network');
      res.setHeader('content-type', 'text/plain'); res.end(req.headers.cookie || 'no-cookie'); return;
    }
    res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>' + req.url + '</title>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  await session.defaultSession.cookies.set({ url: base, name: 'secret', value: 'fixture' });
  const response = await platform.fetch(base + '/echo', { credentials: 'omit', cache: 'no-store', headers: { 'x-fixture': 'network' } });
  assert.equal(await response.text(), 'no-cookie');
  await assert.rejects(platform.fetch(base, { signal: AbortSignal.abort() }));
  owner = new BrowserWindow({ show: false });
  const view = platform.createView(owner.id, 'browser-a');
  const native = owner.contentView.children.find(child => child.children?.some(clip => clip.children?.some(page => page.webContents === view.webContents)));
  const clip = native.children[0], page = clip.children[0];
  assert.equal(native.getVisible(), false);
  const prefs = view.webContents.getLastWebPreferences();
  assert.equal(prefs.sandbox, true); assert.equal(prefs.contextIsolation, true); assert.equal(prefs.nodeIntegration, false); assert.equal(prefs.webSecurity, true); assert.ok(!prefs.preload);
  view.setBounds({ x: 12, y: 15, width: 200, height: 150 }); view.setBorderRadius(8); view.setVisible(true);
  assert.deepEqual(native.getBounds(), { x: 12, y: 15, width: 200, height: 150 }); assert.equal(native.getVisible(), true);
  view.setBorderRadius(22, true);
  assert.deepEqual(clip.getBounds(), { x: 0, y: -22, width: 200, height: 172 });
  assert.deepEqual(page.getBounds(), { x: 0, y: 22, width: 200, height: 150 });
  view.setBounds({ x: 24, y: 30, width: 300, height: 220 });
  assert.deepEqual(page.getBounds(), { x: 0, y: 22, width: 300, height: 220 });
  view.setBorderRadius(8);
  assert.deepEqual(clip.getBounds(), { x: 0, y: 0, width: 300, height: 220 });
  assert.deepEqual(page.getBounds(), { x: 0, y: 0, width: 300, height: 220 });
  await view.webContents.loadURL(base + '/alpha');
  await view.webContents.loadURL(base + '/beta');
  assert.equal(view.canGoBack(), true);
  let loaded = once(view.webContents, 'did-finish-load'); view.goBack(); await loaded;
  assert.equal(view.webContents.getTitle(), '/alpha'); assert.equal(view.canGoForward(), true);
  loaded = once(view.webContents, 'did-finish-load'); view.goForward(); await loaded;
  assert.equal(view.webContents.getTitle(), '/beta');
  await view.webContents.session.cookies.set({ url: base, name: 'account', value: 'a' });
  const other = platform.createView(owner.id, 'browser-b');
  assert.deepEqual(await other.webContents.session.cookies.get({ url: base }), []);
  const blocked = (contents, url, isMainFrame) => {
    let prevented = false;
    contents.emit('will-frame-navigate', { url, isMainFrame, preventDefault() { prevented = true; } });
    return prevented;
  };
  platform.protectFrames(owner.webContents.id);
  assert.equal(blocked(owner.webContents, base, true), false);
  assert.equal(blocked(owner.webContents, base, false), true);
  assert.equal(blocked(owner.webContents, 'about:srcdoc', false), false);
  platform.protectFrames(view.webContents.id, () => false);
  assert.equal(blocked(view.webContents, 'about:blank', false), true);
  platform.protectFrames(other.webContents.id, url => new URL(url).origin === base);
  assert.equal(blocked(other.webContents, base + '/same', false), false);
  assert.equal(blocked(other.webContents, 'https://example.com', false), true);
  view.setVisible(false); assert.equal(native.getVisible(), false);
  const destroyed = once(view.webContents, 'destroyed'); view.dispose(); await destroyed; assert.equal(view.webContents.isDestroyed(), true); assert.ok(!owner.contentView.children.includes(native));
  const otherDestroyed = once(other.webContents, 'destroyed'); owner.destroy(); other.dispose(); await otherDestroyed; assert.equal(other.webContents.isDestroyed(), true);
  process.stdout.write('现代平台原生烟测通过：协议、网络、隔离、导航、frame 策略、视图释放\n');
}).then(() => app.exit(0)).catch(error => { process.stderr.write(String(error.stack || error) + '\n'); app.exit(1); }).finally(() => server?.close());
`)
try {
  const child = spawn(require('electron'), [join(directory, 'main.cjs')], { env: electronEnvironment(), stdio: 'inherit' })
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  try {
    process.exitCode = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', code => resolve(code ?? 1)) })
  } finally { clearTimeout(timer) }
} finally { rmSync(directory, { recursive: true, force: true }) }
