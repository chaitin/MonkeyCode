/**
 * [INPUT]: 依赖真实 Electron、Vite/React 文件 URL、平台与设备 session 源码、协议设计来源常量和临时 profile。
 * [OUTPUT]: 验证存储迁移与清理、响应头 CSP、HTTP/WS，以及 React 开发页面加载与热更新。
 * [POS]: 远程窗口存储的原生冒烟；不读取用户账号，不连接真实控制面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { writeModernPlatform } from './modern-platform-fixture.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ErrorCode } from '@monkeyai/protocol'
import { electronEnvironment } from './electron-environment.mjs'
import { listenViteServer } from '../../web/test/helpers/vite-server.mjs'

const require = createRequire(import.meta.url), ts = require('typescript')
const legacy = process.argv.includes('--legacy')
const electronRequire = legacy ? createRequire(new URL('../../desktop-win7/package.json', import.meta.url)) : require
// Windows 临时目录可能是 8.3 短名（ADMINI~1），Vite 会拒绝含 `~` 的路径；native 展开为长名。
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'monkeyai-device-session-')))
if (legacy) {
  await electronRequire('esbuild').build({ stdin: { contents: `import './apps/desktop-win7/src/compat/install.ts'; import './apps/desktop-win7/src/adapters/install.ts'; export { desktopPlatform } from './apps/desktop/src/platform/index.ts';`, resolveDir: fileURLToPath(new URL('../../../', import.meta.url)), loader: 'ts' }, outfile: join(dir, 'platform.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node16.17', external: ['electron'], logLevel: 'warning' })
} else writeModernPlatform(dir)
const profile = join(dir, 'profile'), web = join(dir, 'web')
mkdirSync(profile); mkdirSync(web)
const html = `<!doctype html><html><head><meta charset="utf-8"><script src="/operations.js"></script><title>设备窗口测试</title></head><body><p>device window</p></body></html>`
writeFileSync(join(web, 'index.html'), html)
const sources = Object.fromEntries(Object.entries({
  errors: '../../../packages/protocol/src/errors.ts',
  devices: '../../../packages/protocol/src/devices.ts',
  design: '../../../packages/protocol/src/design.ts',
  security: '../src/main/web-security.ts',
  designCsp: '../src/main/design-csp.ts',
  sharedCsp: '../../../packages/host-bridge/src/design-csp.ts',
  sessions: '../src/main/device-session.ts',
  './server-certificates': '../src/main/server-certificates.ts',
  './runtime-bin': '../src/main/runtime-bin.ts',
  './runtime-env': '../src/main/runtime-env.ts',
  './paths': '../src/main/paths.ts',
  storage: '../../web/src/services/acp/operation-storage.ts',
  database: '../../web/src/services/acp/record-database.ts',
  uploads: '../../../packages/protocol/src/uploads.ts',
  resourceWrites: '../../../packages/protocol/src/resource-writes.ts',
  uploadStorage: '../../web/src/services/acp/upload-storage.ts',
}).map(([key, file]) => [key, ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText]))
// 浏览器按普通脚本加载实际存储代码；不放宽 CSP，也不使用 eval。
const wrapped = (code, dependencies) => `(() => { const module = { exports: {} }, exports = module.exports; const require = ${dependencies}; ${code}\nreturn module.exports; })()`
const browserBundle = `(() => {
  const errors = { ErrorCode: ${JSON.stringify(ErrorCode)} };
  const devices = ${wrapped(sources.devices, '() => errors')};
  const protocol = { ...errors, ...devices, ...${wrapped(sources.uploads, "id => id === './devices.ts' ? devices : errors")}, ...${wrapped(sources.resourceWrites, '() => errors')} };
  const database = ${wrapped(sources.database, '() => errors')};
  const storage = ${wrapped(sources.storage, "id => id === './record-database' ? database : protocol")};
  const uploads = ${wrapped(sources.uploadStorage, "id => id === './record-database' ? database : protocol")};
  window.operationStorage = new storage.IndexedOperationStorage();
  window.operationKey = storage.operationKey;
  window.uploadStorage = new uploads.IndexedUploadStorage();
  window.uploadKey = uploads.uploadKey;
})();`
new Script(browserBundle)
writeFileSync(join(web, 'operations.js'), browserBundle)

// 使用真实 Vite 变换与 React Refresh，避免手写 preamble 掩盖插件注入顺序问题。
const webRequire = createRequire(new URL('../../web/package.json', import.meta.url))
const react = (await import(pathToFileURL(webRequire.resolve('@vitejs/plugin-react')).href)).default
const probeSource = label => `import { useState } from 'react';
export default function Probe() { const [count, setCount] = useState(0); return <button id="react-probe" onClick={() => setCount(count + 1)}>${label} {count}</button>; }`
writeFileSync(join(web, 'Probe.tsx'), probeSource('ready'))
writeFileSync(join(web, 'probe-entry.tsx'), `import { createRoot } from 'react-dom/client'; import Probe from './Probe'; createRoot(document.getElementById('react-root')).render(<Probe />);`)
const vite = await listenViteServer({
  configFile: false, root: web, cacheDir: join(dir, 'vite-cache'), logLevel: 'error',
  resolve: { alias: Object.fromEntries(['react', 'react-dom'].map(name => [name, join(webRequire.resolve(`${name}/package.json`), '..')])) },
  plugins: [react(), { name: 'smoke-react-entry', transformIndexHtml: () => [
    { tag: 'div', attrs: { id: 'react-root' }, injectTo: 'body' },
    { tag: 'script', attrs: { type: 'module', src: '/probe-entry.tsx' }, injectTo: 'body' },
  ] }],
  server: { fs: { allow: [web, fileURLToPath(new URL('../../../', import.meta.url))] } },
})
try {
  const viteUrl = `http://127.0.0.1:${vite.port}/`

  writeFileSync(join(dir, 'main.cjs'), `
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { createHash } = require('node:crypto');
const { app, BrowserWindow, protocol } = require('electron');
const platform = require('./platform.cjs');${legacy ? '' : "platform.installDesktopPlatform(require('./platform-modern.cjs').modernPlatform);"}
app.commandLine.appendSwitch('host-resolver-rules', 'MAP control.test 127.0.0.1');
// 测试控制面只走回环；宿主请求的独立网络分区也不能继承系统代理。
app.commandLine.appendSwitch('no-proxy-server');
app.setPath('userData', ${JSON.stringify(profile)});
app.setPath('sessionData', ${JSON.stringify(profile)});
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
app.on('window-all-closed', () => {});
const sources = ${JSON.stringify(sources)}, modules = {};
const errors = ${wrapped(sources.errors, '() => { throw new Error("Unexpected error module dependency") }')};
function load(name) {
  if (modules[name]) return modules[name].exports;
  const module = modules[name] = { exports: {} };
  new Function('require', 'exports', 'module', '__dirname', sources[name])(id => {
    if(id === '../platform')return platform;
    if (id === './errors.ts') return errors;
    if (id === '@monkeyai/protocol') return { ...errors, ...load('devices'), ...load('design') };
    if (id === './web-security') return load('security');
    if (id === './design-csp') return load('designCsp');
    if (id === '@monkeyai/host-bridge') return load('sharedCsp');
    if (id.startsWith('./') && Object.hasOwn(sources, id)) return load(id);
    return require(id);
  }, module.exports, module, ${JSON.stringify(fileURLToPath(new URL('../src/main/', import.meta.url)))});
  return module.exports;
}
const { deviceSession, clearDeviceSessions } = load('sessions');
const target = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'Win' };
const second = { ...target, machineId: '20000000-0000-4000-8000-000000000003' };
const third = { ...target, machineId: '30000000-0000-4000-8000-000000000003' };
const windows = [], migrations = new Map(), phase = process.argv.find(value => ['seed', 'migrate', 'clear'].includes(value));
async function open(account, device, devUrl, serverUrl = 'https://control.test:9443') {
  const isolated = deviceSession(account, device, serverUrl, ${JSON.stringify(web)}, devUrl);
  const hash = value => createHash('sha256').update(value).digest('hex');
  migrations.set(isolated.getStoragePath(), require('node:path').join(app.getPath('sessionData'), 'Partitions', 'monkeyai-device-' + hash(account) + '-' + hash(load('devices').deviceKey(device))));
  const win = new BrowserWindow({ show: false, webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.smokeMessages = [];
  win.webContents.on('console-message', (...args) => { const [event, _level, message, line, source] = args; win.smokeMessages.push((event.message ?? message) + ' (' + (event.sourceId ?? source) + ':' + (event.lineNumber ?? line) + ')'); });
  windows.push(win);
  await win.loadURL(devUrl || 'app://monkeyai/');
  // 使用新 URL 读取完整响应，避免旧内核的 304 响应没有 CSP 头。
  const policy = await win.webContents.executeJavaScript(${JSON.stringify('fetch(location.href + "?cspSmoke=" + Date.now()).then(response => response.headers.get("Content-Security-Policy"))')});
  assert.equal(typeof policy, 'string', 'page response must include CSP: ' + (devUrl || 'app://monkeyai/'));
  assert.ok(policy.includes(new URL(serverUrl).origin + ' ' + new URL(serverUrl).origin.replace('http', 'ws')));
  const scripts = policy.split(';').find(value => value.trim().startsWith('script-src ')).trim();
  assert.match(scripts, /^script-src 'self'/);
  assert.doesNotMatch(scripts, /unsafe-inline|unsafe-eval/);
  if (!devUrl) assert.equal(scripts, "script-src 'self'");
  return win;
}
const read = win => win.webContents.executeJavaScript('localStorage.getItem("draft")');
const write = (win, value) => win.webContents.executeJavaScript('localStorage.setItem("draft", ' + JSON.stringify(value) + ')');
const identity = device => ({ serverId: device.serverId, userId: device.userId, machineId: device.machineId });
const readOperations = (win, device) => win.webContents.executeJavaScript('window.operationStorage.list(' + JSON.stringify(identity(device)) + ')');
const readUploads = (win, device) => win.webContents.executeJavaScript('window.uploadStorage.list(' + JSON.stringify(identity(device)) + ')');
const writeUpload = (win, device) => {
  const entry = { version: 1, key: '', target: identity(device), sessionId: 'session', uri: 'monkeyai-upload-source:40000000-0000-4000-8000-000000000001', uploadId: '60000000-0000-4000-8000-000000000001', name: 'photo.png', size: 10, sha256: 'a'.repeat(64), created: false };
  return win.webContents.executeJavaScript('(() => { const entry = ' + JSON.stringify(entry) + '; entry.key = window.uploadKey(entry.target, entry.sessionId, entry.uri); return window.uploadStorage.put(entry); })()');
};
const writeOperation = (win, device) => {
  const target = identity(device), operationId = '50000000-0000-4000-8000-000000000001';
  const entry = { version: 1, key: '', operationId, target, method: 'session/new', params: { cwd: '', _meta: { operationId } }, createdAt: 1, state: 'pending' };
  return win.webContents.executeJavaScript('(() => { const entry = ' + JSON.stringify(entry) + '; entry.key = window.operationKey(entry.target, entry.operationId); return window.operationStorage.put(entry); })()');
};
const waitForProbe = async (win, expected) => {
  try { await win.webContents.executeJavaScript('new Promise((resolve, reject) => { const timeout = setTimeout(() => { clearInterval(poll); reject(new Error("React probe timeout")); }, 5000); const poll = setInterval(() => { if (document.getElementById("react-probe")?.textContent === ' + JSON.stringify(expected) + ') { clearTimeout(timeout); clearInterval(poll); resolve(true); } }, 20); })'); }
  catch (error) { throw new Error('Expected ' + expected + ': ' + win.smokeMessages.join(' | ') + ' | ' + await win.webContents.executeJavaScript('document.body.innerText'), { cause: error }); }
};
app.whenReady().then(async () => {
  app.dock?.hide();
  try {
    if (phase === 'seed') {
      const first = await open('account-a', target);
      assert.equal(await first.webContents.executeJavaScript('(() => { const script = document.createElement("script"); script.textContent = "window.untrustedInline = true"; document.head.appendChild(script); return typeof window.untrustedInline; })()'), 'undefined');
      await write(first, 'first draft');
      await writeOperation(first, target);
      await writeUpload(first, target);
      assert.equal((await readOperations(first, target)).length, 1);
      const otherDevice = await open('account-a', second);
      assert.equal(await read(otherDevice), null);
      await write(otherDevice, 'second draft');
      assert.equal((await readOperations(otherDevice, target)).length, 0);
      await writeOperation(otherDevice, second);
      await writeUpload(otherDevice, second);
      const otherAccount = await open('account-b', target);
      assert.equal(await read(otherAccount), null);
      await write(otherAccount, 'retained draft');
      await writeOperation(otherAccount, target);
      await writeUpload(otherAccount, target);
      assert.equal(await read(first), 'first draft');
      const reactWindow = await open('account-react', target, ${JSON.stringify(viteUrl)});
      await waitForProbe(reactWindow, 'ready 0');
      assert.equal(await reactWindow.webContents.executeJavaScript('typeof window.$RefreshReg$'), 'function');
      await reactWindow.webContents.executeJavaScript('document.getElementById("react-probe").click()');
      await waitForProbe(reactWindow, 'ready 1');
      require('node:fs').writeFileSync(${JSON.stringify(join(web, 'Probe.tsx'))}, ${JSON.stringify(probeSource('updated'))});
      await waitForProbe(reactWindow, 'updated 1');
      assert.equal(await reactWindow.webContents.executeJavaScript('(() => { const script = document.createElement("script"); script.textContent = "window.untrustedInline = true"; document.head.appendChild(script); return typeof window.untrustedInline; })()'), 'undefined');
      await reactWindow.loadURL(${JSON.stringify(new URL('/sessions/csp-smoke', viteUrl).href)});
      await waitForProbe(reactWindow, 'updated 0');
      const server = createServer((req, res) => {
        if (req.url === '/operations.js') { res.setHeader('Content-Type', 'application/javascript'); res.end(${JSON.stringify(browserBundle)}); return; }
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Content-Type', req.url === '/marker' ? 'text/plain' : 'text/html');
        res.end(req.url === '/marker' ? 'dev response' : ${JSON.stringify(html)});
      });
      const sockets = new Set();
      server.on('upgrade', (req, socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const dev = await open('account-a', third, 'http://127.0.0.1:' + server.address().port);
        assert.equal(await dev.webContents.executeJavaScript('fetch("/marker").then(response => response.text())'), 'dev response');
        const httpOrigin = 'http://control.test:' + server.address().port;
        for (const devUrl of [undefined, 'http://127.0.0.1:' + server.address().port]) {
          const remote = await open('account-http-' + Boolean(devUrl), target, devUrl, httpOrigin);
          assert.equal(await remote.webContents.executeJavaScript('fetch(' + JSON.stringify(httpOrigin + '/marker') + ').then(response => response.text())'), 'dev response');
          await remote.webContents.executeJavaScript('new Promise((resolve, reject) => { const socket = new WebSocket(' + JSON.stringify(httpOrigin.replace('http', 'ws') + '/acp') + '); const timer = setTimeout(() => { socket.close(); reject(new Error("WS timeout")); }, 5000); socket.onopen = () => { clearTimeout(timer); socket.close(); resolve(true); }; socket.onerror = () => { clearTimeout(timer); reject(new Error("WS failed")); }; })');
        }
      } finally { for (const socket of sockets) socket.destroy(); server.closeAllConnections(); server.close(); }
      for (const win of windows) win.webContents.session.flushStorageData();
      require('node:fs').writeFileSync(require('node:path').join(__dirname, 'migrations.json'), JSON.stringify([...migrations]));
    } else if (phase === 'migrate') {
      for (const [account, device, draft] of [['account-a', target, 'first draft'], ['account-a', second, 'second draft'], ['account-b', target, 'retained draft']]) {
        const win = await open(account, device);
        assert.equal(await read(win), draft);
        assert.equal((await readOperations(win, device)).length, 1);
        assert.equal((await readUploads(win, device)).length, 1);
      }
    } else {
      // 未打开该账号的任何 session；清理必须从 Chromium 的磁盘目录发现它们。
      await clearDeviceSessions('account-a');
      const first = await open('account-a', target), otherDevice = await open('account-a', second), otherAccount = await open('account-b', target);
      assert.equal(await read(first), null);
      assert.equal(await read(otherDevice), null);
      assert.equal(await read(otherAccount), 'retained draft');
      assert.equal((await readOperations(first, target)).length, 0);
      assert.equal((await readOperations(otherDevice, second)).length, 0);
      const retained = await readOperations(otherAccount, target);
      assert.equal(retained.length, 1);
      assert.equal(retained[0].state, 'pending');
      assert.equal((await readUploads(first, target)).length, 0);
      assert.equal((await readUploads(otherDevice, second)).length, 0);
      const retainedUploads = await readUploads(otherAccount, target);
      assert.equal(retainedUploads.length, 1);
      assert.equal(retainedUploads[0].uploadId, '60000000-0000-4000-8000-000000000001');
    }
  } finally { for (const win of windows) if (!win.isDestroyed()) win.destroy(); }
}).then(() => { process.stdout.write('device-session ' + phase + ' passed\\n'); app.quit(); }).catch(error => { process.stderr.write(String(error.stack || error) + '\\n'); app.exit(1); });
`)

  new Script(readFileSync(join(dir, 'main.cjs'), 'utf8'));
  for (const phase of ['seed', 'migrate', 'clear']) {
    // 上一进程已退出，换回旧目录名；下一进程必须搬迁真实数据库并读回未确认记录。
    if (phase === 'migrate') for (const [current, previous] of JSON.parse(readFileSync(join(dir, 'migrations.json'), 'utf8'))) renameSync(current, previous)
    const child = spawn(electronRequire('electron'), [join(dir, 'main.cjs'), phase], { env: electronEnvironment(), stdio: 'inherit' })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill() }, 30_000)
    try {
      const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve) })
      assert.equal(timedOut, false, `device-session ${phase} timed out`)
      assert.equal(code, 0, `device-session ${phase} failed`)
    } finally { clearTimeout(timer) }
  }
} finally {
  await vite.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
}
