/**
 * [INPUT]: 依赖真实 Electron 网络栈、公开品牌读取函数与本机 HTTP 服务。
 * [OUTPUT]: 验证改名与 Logo 替换、删除绕过 HTTP 缓存，PNG 可解码，公开请求隔离 Cookie 并取消错误响应。
 * [POS]: 品牌传输的原生冒烟；只使用临时 profile，不接触用户账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { ErrorCode } from '@monkeyai/protocol'
import { electronBinary, electronEnvironment } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../../../packages/host-bridge/src/branding.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const logo = readFileSync(new URL('../../../packages/ui/src/assets/logo.png', import.meta.url)).toString('base64')
const winkLogo = readFileSync(new URL('../../../packages/ui/src/assets/logo-wink.png', import.meta.url)).toString('base64')
const dir = mkdtempSync(join(tmpdir(), 'monkeyai-branding-http-'))
writeFileSync(join(dir, 'main.cjs'), `
const assert = require('node:assert/strict');
const { app, net, nativeImage, session } = require('electron');
const { createServer } = require('node:http');
app.setPath('userData', ${JSON.stringify(join(dir, 'profile'))});
const moduleSource = { exports: {} };
new Function('require', 'exports', 'module', ${JSON.stringify(code)})(
  () => ({ ErrorCode: { invalidServer: ${JSON.stringify(ErrorCode.invalidServer)}, certificateUntrusted: ${JSON.stringify(ErrorCode.certificateUntrusted)} }, errorCode: error => error?.code }), moduleSource.exports, moduleSource);
app.whenReady().then(async () => {
  app.dock?.hide();
  const requests = [];
  let branding = { product_name: '旧产品', workspace_name: '旧团队' };
  let logo = ${JSON.stringify(logo)};
  let closeFailure;
  const failureClosed = new Promise(resolve => { closeFailure = resolve; });
  const server = createServer((req, res) => {
    requests.push({ path: req.url, cookie: req.headers.cookie, authorization: req.headers.authorization });
    if (req.url.startsWith('/api/auth/v1/branding/logo?')) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
      res.end(Buffer.from(logo, 'base64'));
      return;
    }
    if (req.url.startsWith('/failure/')) {
      res.on('close', closeFailure);
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.write('unavailable');
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(branding));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const read = url => moduleSource.exports.readServerBranding(url, (input, init) => net.fetch(input, init));
  try {
    await session.defaultSession.cookies.set({ url: base, name: 'session', value: 'fixture-must-not-send' });
    assert.deepEqual(await read(base), { productName: '旧产品', workspaceName: '旧团队' });
    branding = { product_name: '新产品', workspace_name: '新团队' };
    assert.deepEqual(await read(base), { productName: '新产品', workspaceName: '新团队' });
    assert.equal(requests.length, 2, '改名后的查询必须访问服务器');
    branding.logo_url = base + '/api/auth/v1/branding/logo?v=first';
    const branded = await read(base);
    assert.equal(branded.logoDataUrl, 'data:image/png;base64,' + logo);
    assert.equal(nativeImage.createFromDataURL(branded.logoDataUrl).isEmpty(), false, '真实 PNG 必须可解码');
    logo = ${JSON.stringify(winkLogo)};
    branding.logo_url = base + '/api/auth/v1/branding/logo?v=second';
    assert.equal((await read(base)).logoDataUrl, 'data:image/png;base64,' + logo);
    branding.logo_url = '';
    assert.equal((await read(base)).logoDataUrl, undefined, '清除 Logo 后不得沿用旧图');
    assert.deepEqual(requests.filter(request => request.path.includes('/logo?')).map(request => request.path), [
      '/api/auth/v1/branding/logo?v=first', '/api/auth/v1/branding/logo?v=second',
    ]);
    assert.equal(await read(base + '/failure'), null);
    let timer;
    try {
      await Promise.race([failureClosed, new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('错误响应没有取消')), 2000);
      })]);
    } finally { clearTimeout(timer); }
    assert.ok(requests.every(request => !request.cookie && !request.authorization), '公开品牌不得发送凭据');
    process.stdout.write('品牌原生冒烟通过：名称与 Logo 刷新、PNG 解码、删除回退、Cookie 隔离、错误响应取消\\n');
  } finally { server.closeAllConnections(); server.close(); }
}).then(() => app.exit(0)).catch(error => { process.stderr.write(String(error.stack || error) + '\\n'); app.exit(1); });
`)

try {
  const child = spawn(electronBinary(), [join(dir, 'main.cjs')], { env: electronEnvironment(), stdio: 'inherit' })
  const timer = setTimeout(() => child.kill(), 25_000)
  try {
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('exit', resolve)
    })
    process.exitCode = code ?? 1
  } finally { clearTimeout(timer) }
} finally { rmSync(dir, { recursive: true, force: true }) }
