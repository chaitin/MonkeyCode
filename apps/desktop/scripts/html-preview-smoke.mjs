/**
 * [INPUT]: 依赖真实 Electron、共享 CSP、现代平台源码及 esbuild/Vite 资源适配。
 * [OUTPUT]: 验证工作区资源与存储隔离，另用账号 HTML 报价表验证内嵌样式和实时计算。 检查缺省静态报价与显式启用的交互报价。
 * [POS]: 桌面原生烟测；安装现代平台后加载业务源码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Real Electron regression check. An optional snake.html argument also checks the reported game.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { designMediaCsp } from '@monkeyai/host-bridge'
import { electronEnvironment } from './electron-environment.mjs'
import { viteAssets } from '../../desktop-win7/scripts/vite-assets.mjs'

const require = createRequire(import.meta.url)
const { build } = createRequire(new URL('../../browser-extension/package.json', import.meta.url))('esbuild')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-html-preview-smoke-'))
const source = name => JSON.stringify(fileURLToPath(new URL(`../src/${name}.ts`, import.meta.url)))
writeFileSync(join(directory, 'input.json'), JSON.stringify({
  policy: designMediaCsp([]),
  game: process.argv[2] ? readFileSync(process.argv[2], 'utf8') : null,
}))
writeFileSync(join(directory, 'entry.cjs'), String.raw`
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { app, BrowserWindow, protocol, nativeImage } = require('electron');
const { createServer } = require('node:http');
const { join } = require('node:path');
require(${source('platform/index')}).installDesktopPlatform(require(${source('platform/modern')}).modernPlatform);
const { HtmlPreviewHost } = require(${source('main/html-preview-host')});
const { HTML_PREVIEW_SCHEME } = require(${source('main/html-preview')});
const input = require('./input.json');
app.setName('MonkeyAI HTML Preview Test');
app.setPath('userData', join(__dirname, 'profile'));
app.on('window-all-closed', () => {});
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true } },
  { scheme: HTML_PREVIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);
const host = new HtmlPreviewHost();
const scope = { accountId: 'a', sessionId: 's' };
const html = '<!doctype html><canvas id="game" width="20" height="20"></canvas><button id="start">Start</button><output id="state">ready</output><output id="best"></output><output id="key"></output><script>' +
  'document.getElementById("best").textContent = localStorage.getItem("best") || "0";' +
  'document.getElementById("start").addEventListener("click", () => {' +
  'document.getElementById("state").textContent="playing"; localStorage.setItem("best", "12");' +
  'const ctx=document.getElementById("game").getContext("2d");ctx.fillStyle="red";ctx.fillRect(0,0,20,20);});' +
  'window.addEventListener("keydown", event => {document.getElementById("key").textContent=event.key;});' +
  '</script>';
let owner, server, requests = 0, protectedImages = 0, phase = 'initialization';
app.on('web-contents-created', (_event, contents) => {
  contents.on('did-fail-load', (_event, code, description, url) => process.stderr.write('load failed ' + code + ' ' + description + ' ' + url + '\n'));
  contents.on('console-message', event => { if (event.message) process.stderr.write('page: ' + event.message + '\n'); });
});
app.whenReady().then(async () => {
  app.dock?.hide();
  const document = '<!doctype html><script>window.inlineHostRan=true</script><h1>Host</h1>';
  protocol.handle('app', () => new Response(document, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': input.policy } }));
  server = createServer((req, res) => {
    if (req.url === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Content-Security-Policy', input.policy); return res.end(document); }
    if (req.url === '/favicon.ico') { res.writeHead(404); return res.end(); }
    if (req.url === '/files/test-grant/photo.svg') {
      protectedImages++; res.setHeader('Content-Type', 'image/svg+xml');
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"><rect width="2" height="3" fill="red"/></svg>');
    }
    requests++; res.setHeader('Access-Control-Allow-Origin', '*'); res.end('network');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  owner = new BrowserWindow({ show: false, width: 900, height: 800, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await owner.loadURL('app://monkeyai/');
  await owner.webContents.executeJavaScript('localStorage.setItem("host-secret", "private")');
  assert.equal(await owner.webContents.executeJavaScript('window.inlineHostRan'), undefined, 'host still blocks inline scripts');
  async function load(account = scope, path = '/game.html', content = html, resources) {
    const url = await host.create(owner, account, path, content, resources);
    function pageContents(view) {
      if (view.webContents?.getURL() === url) return view.webContents;
      for (const child of view.children) {
        const contents = pageContents(child);
        if (contents) return contents;
      }
    }
    for (const view of owner.contentView.children) {
      const contents = pageContents(view);
      if (contents) return { url, view, contents };
    }
    assert.fail('native preview exists');
  }
  phase = 'knowledge HTML quote';
  const staticPage = await load({ accountId: scope.accountId }, 'document.html', '<title>静态报价</title><script>document.title="已计算"</script>');
  assert.equal(staticPage.contents.getTitle(), '静态报价');
  assert.equal(staticPage.contents.session.isPersistent(), false);
  assert.notEqual(staticPage.contents.session, owner.webContents.session);
  const blocked = await staticPage.contents.session.fetch('http://127.0.0.1:' + server.address().port + '/quote.css').then(() => false, () => true);
  assert.equal(blocked, true);
  assert.equal(requests, 0);
  host.revoke(owner, staticPage.url);
  const quote = await load({ accountId: scope.accountId, runScripts: true }, 'document.html',
    '<!doctype html><style>output{color:rgb(30,90,60)}</style><input value="3"><output></output><script>const n=document.querySelector("input");n.oninput=()=>document.querySelector("output").textContent=n.value*60;n.oninput()</script>');
  assert.equal(await quote.contents.executeJavaScript('document.querySelector("output").textContent'), '180');
  assert.equal(await quote.contents.executeJavaScript('getComputedStyle(document.querySelector("output")).color'), 'rgb(30, 90, 60)');
  assert.equal(await quote.contents.executeJavaScript('const n2=document.querySelector("input");n2.value=8;n2.dispatchEvent(new Event("input"));document.querySelector("output").textContent'), '480');
  assert.equal(await quote.contents.executeJavaScript('window.origin'), 'null');
  host.revoke(owner, quote.url);
  let preview = await load();
  phase = 'relative resources';
  const device = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003' };
  const resources = [];
  const asset = async path => {
    process.stdout.write('resource: ' + path + '\n');
    resources.push(path);
    if (path === 'style.css') return new Response('body{color:rgb(12,34,56)}', { headers: { 'Content-Type': 'text/css' } });
    if (path === 'module.js') return new Response('import {value} from "./nested/value.js";window.assetValue=value;localStorage.setItem("asset-count",String(Number(localStorage.getItem("asset-count")||0)+1));', { headers: { 'Content-Type': 'text/javascript' } });
    if (path === 'nested/value.js') return new Response('export const value = 42;', { headers: { 'Content-Type': 'text/javascript' } });
    if (path === 'image.svg') return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="red"/></svg>', { headers: { 'Content-Type': 'image/svg+xml' } });
    return new Response('missing', { status: 404 });
  };
  const resourceHtml = '<!doctype html><link rel="stylesheet" href="style.css"><img id="asset" src="image.svg"><script type="module" src="module.js"></script>';
  phase = 'first resource page';
  const remote = await load({ ...scope, device }, 'site/index.html', resourceHtml, asset);
  assert.equal(await remote.contents.executeJavaScript('window.assetValue'), 42);
  assert.equal(await remote.contents.executeJavaScript('getComputedStyle(document.body).color'), 'rgb(12, 34, 56)');
  assert.equal(await remote.contents.executeJavaScript('document.getElementById("asset").naturalWidth'), 2);
  assert.equal(await remote.contents.executeJavaScript('localStorage.getItem("asset-count")'), '1');
  assert.ok(resources.includes('nested/value.js'));
  assert.equal(await remote.contents.executeJavaScript('fetch("style.css").then(()=>false,()=>true)'), true, 'resource support does not grant script fetch');
  phase = 'resource refresh';
  const remoteRefresh = await load({ ...scope, device }, 'site/index.html', resourceHtml, asset);
  assert.equal(new URL(remote.url).host, new URL(remoteRefresh.url).host);
  assert.equal(await remoteRefresh.contents.executeJavaScript('localStorage.getItem("asset-count")'), '2');
  phase = 'second device resources';
  const otherDevice = await load({ ...scope, device: { ...device, machineId: '20000000-0000-4000-8000-000000000003' } }, 'site/index.html', resourceHtml, asset);
  assert.equal(await otherDevice.contents.executeJavaScript('localStorage.getItem("asset-count")'), '1');
  host.revoke(owner, remote.url); host.revoke(owner, remoteRefresh.url); host.revoke(owner, otherDevice.url);
  phase = 'base preview';
  const prefs = preview.contents.getLastWebPreferences();
  assert.equal(prefs.sandbox, true); assert.equal(prefs.contextIsolation, true); assert.equal(prefs.nodeIntegration, false); assert.ok(!prefs.preload);
  assert.equal(await preview.contents.executeJavaScript('document.compatMode'), 'CSS1Compat');
  assert.equal(await preview.contents.executeJavaScript('document.getElementById("best").textContent'), '0');
  assert.equal(await preview.contents.executeJavaScript('typeof window.monkeyai + ":" + typeof require'), 'undefined:undefined');
  assert.equal(await preview.contents.executeJavaScript('parent === window && opener === null'), true);
  assert.equal(await preview.contents.executeJavaScript('localStorage.getItem("host-secret")'), null);
  assert.equal(preview.view.getVisible(), false);
  host.show(owner, preview.url, { x: 10, y: 20, width: 300, height: 400 });
  assert.equal(preview.view.getVisible(), true);
  host.hide(owner, preview.url); assert.equal(preview.view.getVisible(), false);
  owner.webContents.setZoomFactor(1.25);
  host.show(owner, preview.url, { x: 10, y: 20, width: 300, height: 400 });
  assert.deepEqual(preview.view.getBounds(), { x: 13, y: 25, width: 375, height: 500 });
  await preview.contents.executeJavaScript('document.getElementById("start").click()');
  assert.equal(await preview.contents.executeJavaScript('document.getElementById("state").textContent'), 'playing');
  assert.equal(await preview.contents.executeJavaScript('document.getElementById("game").getContext("2d").getImageData(0,0,1,1).data[0]'), 255);
  owner.showInactive();
  preview.contents.focus();
  async function press(keyCode) {
    await preview.contents.executeJavaScript('document.getElementById("key").textContent=""');
    preview.contents.sendInputEvent({ type: 'keyDown', keyCode });
    preview.contents.sendInputEvent({ type: 'keyUp', keyCode });
    return preview.contents.executeJavaScript('new Promise(resolve => setTimeout(() => resolve(document.getElementById("key").textContent), 30))');
  }
  phase = 'native keyboard input';
  for (const [key, expected] of [['Space', ' '], ['Left', 'ArrowLeft'], ['Right', 'ArrowRight'], ['Up', 'ArrowUp'], ['Down', 'ArrowDown'], ['Return', 'Enter'], ['W', 'w']]) {
    assert.equal(await press(key), expected, key + ' must reach the preview through Chromium input');
  }
  const turns = [];
  const send = owner.webContents.send.bind(owner.webContents);
  owner.webContents.send = (channel, ...args) => { if (channel === 'workspace:html-preview:turn') turns.push(args[0]); return send(channel, ...args); };
  host.show(owner, preview.url, { x: 10, y: 20, width: 300, height: 400 }, true);
  for (const [key, delta, expected] of [['Right', 1, 'ArrowRight'], ['Left', -1, 'ArrowLeft'], ['Space', 1, ' ']]) {
    const before = turns.length;
    assert.equal(await press(key), expected, 'page turns preserve the complete Chromium key cycle');
    assert.equal(turns.length, before + 1, 'each key forwards exactly one page turn');
    assert.equal(turns.at(-1), delta);
  }
  host.show(owner, preview.url, { x: 10, y: 20, width: 300, height: 400 });
  assert.equal(await press('Space'), ' ', 'ordinary preview restores native keys');
  const contentsId = preview.contents.id;
  owner.showInactive();
  await preview.contents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const screenshot = await host.capture(owner, preview.url);
  assert.ok(!nativeImage.createFromDataURL(screenshot).isEmpty());
  assert.equal(preview.view.getVisible(), true, 'capture itself must not hide the live page');
  host.hide(owner, preview.url);
  host.show(owner, preview.url, { x: 10, y: 20, width: 300, height: 400 });
  assert.equal(preview.contents.id, contentsId);
  assert.equal(await preview.contents.executeJavaScript('document.getElementById("state").textContent'), 'playing');
  const devOrigin = 'http://127.0.0.1:' + server.address().port;
  const probe = devOrigin + '/probe';
  assert.equal(await preview.contents.executeJavaScript('fetch(' + JSON.stringify(probe) + ').then(()=>false,()=>true)'), true);
  assert.equal(requests, 0);
  phase = 'protected image CSP';
  const imageWidths = await preview.contents.executeJavaScript('Promise.all(' + JSON.stringify([devOrigin + '/files/test-grant/photo.svg', probe, devOrigin + '/files-not-granted/photo.svg']) + '.map(src => new Promise(resolve => {const image = new Image(); image.onload = () => resolve(image.naturalWidth); image.onerror = () => resolve(0); image.src = src; document.body.append(image);})))');
  assert.deepEqual(imageWidths, [2, 0, 0], 'only the protected file endpoint is allowed for local images');
  assert.equal(protectedImages, 1);
  assert.equal(requests, 0, 'unrelated loopback endpoints stay blocked before the network request');
  for (const destination of [probe, 'app://monkeyai/']) {
    phase = 'navigation rejection: ' + destination;
    const navigation = once(preview.contents, 'will-frame-navigate');
    await preview.contents.executeJavaScript('window.location.href=' + JSON.stringify(destination));
    await navigation;
    assert.equal(preview.contents.getURL(), preview.url);
  }
  assert.equal(requests, 0);
  phase = 'preview disposal';
  const destroyed = once(preview.contents, 'destroyed');
  host.revoke(owner, preview.url); await destroyed;
  preview = await load();
  assert.equal(await preview.contents.executeJavaScript('document.getElementById("best").textContent'), '12', 'refresh retains score');
  const otherFile = await load(scope, '/another.html');
  assert.equal(await otherFile.contents.executeJavaScript('document.getElementById("best").textContent'), '0');
  const otherAccount = await load({ ...scope, accountId: 'b' });
  assert.equal(await otherAccount.contents.executeJavaScript('document.getElementById("best").textContent'), '0');
  await otherAccount.contents.executeJavaScript('localStorage.setItem("best", "34")');
  phase = 'account storage cleanup';
  await host.removeAccount(scope.accountId);
  preview = await load();
  assert.equal(await preview.contents.executeJavaScript('document.getElementById("best").textContent'), '0', 'account removal clears preview storage');
  assert.equal(await otherAccount.contents.executeJavaScript('localStorage.getItem("best")'), '34');
  assert.equal(await owner.webContents.executeJavaScript('localStorage.getItem("host-secret")'), 'private');
  await owner.loadURL(devOrigin + '/');
  phase = 'development host';
  const dev = await load(scope, '/development.html');
  await dev.contents.executeJavaScript('document.getElementById("start").click()');
  assert.equal(await dev.contents.executeJavaScript('document.getElementById("state").textContent'), 'playing');
  if (input.game) {
    phase = 'reported game';
    const game = await load(scope, '/reported-snake.html', input.game);
    assert.equal(await game.contents.executeJavaScript('document.getElementById("game").style.width'), '480px');
    await game.contents.executeJavaScript('document.getElementById("startBtn").click()');
    assert.equal(await game.contents.executeJavaScript('document.getElementById("overlay").classList.contains("hidden")'), true);
    assert.equal(await game.contents.executeJavaScript('const event=new KeyboardEvent("keydown", {key:"ArrowRight",cancelable:true}); window.dispatchEvent(event); event.defaultPrevented'), true);
  }
  console.log(JSON.stringify({ knowledgeQuote: true, relativeResources: true, moduleImports: true, deviceStorage: true, inlineScript: true, canvas: true, keyboard: true, bounds: true, refreshStorage: true, isolatedStorage: true, hostCsp: true, hostIsolation: true, blockedNetwork: true, protectedImages: true, blockedNavigation: true, clearAccountStorage: true, developmentHost: true, reportedGame: input.game ? true : 'not provided' }));
}).catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  host.release();
  if (owner && !owner.isDestroyed()) owner.destroy();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  app.exit(process.exitCode || 0);
});
setTimeout(() => { console.error('HTML preview check timed out during ' + phase); app.exit(2); }, 25000).unref();
`)
let timer
try {
  // ---- 为独立 Node 入口提供与 electron-vite 相同的已构建模块路径 ----
  const bootstrap = join(directory, 'native-worker.cjs')
  await build({ entryPoints: [fileURLToPath(new URL('../src/native-worker.ts', import.meta.url))], outfile: bootstrap, bundle: true, platform: 'node', format: 'cjs' })
  const workerEntry = { name: 'native-worker-path', setup(plugin) {
    plugin.onResolve({ filter: /native-worker\.ts\?modulePath$/ }, () => ({ path: bootstrap, namespace: 'vite-asset' }))
  } }
  await build({ entryPoints: [join(directory, 'entry.cjs')], outfile: join(directory, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron', 'playwright-core'], plugins: [workerEntry, viteAssets()], logLevel: 'warning' })
  const proc = spawn(require('electron'), [join(directory, 'main.cjs')], { env: electronEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  proc.stdout.on('data', data => { stdout += data })
  proc.stderr.on('data', data => { stderr += data })
  timer = setTimeout(() => proc.kill('SIGKILL'), 30000)
  const code = await new Promise((resolve, reject) => { proc.once('error', reject); proc.once('exit', resolve) })
  assert.equal(code, 0, stderr + stdout)
  console.log('Native HTML preview verified:', stdout.trim())
} finally {
  clearTimeout(timer)
  rmSync(directory, { recursive: true, force: true })
}
