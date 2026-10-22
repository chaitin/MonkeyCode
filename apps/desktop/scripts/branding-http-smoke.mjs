/**
 * [INPUT]: 依赖真实 Electron 网络栈、公开品牌读取函数与本机 HTTP 服务。
 * [OUTPUT]: 验证服务器改名绕过 HTTP 缓存、Cookie 隔离和错误响应取消。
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
const dir = mkdtempSync(join(tmpdir(), 'monkeyai-branding-http-'))
writeFileSync(join(dir, 'main.cjs'), `
const assert = require('node:assert/strict');
const { app, net, session } = require('electron');
const { createServer } = require('node:http');
app.setPath('userData', ${JSON.stringify(join(dir, 'profile'))});
const moduleSource = { exports: {} };
new Function('require', 'exports', 'module', ${JSON.stringify(code)})(
  () => ({ ErrorCode: { invalidServer: ${JSON.stringify(ErrorCode.invalidServer)} } }), moduleSource.exports, moduleSource);
app.whenReady().then(async () => {
  app.dock?.hide();
  const requests = [];
  let branding = { product_name: '旧产品', workspace_name: '旧团队' };
  let closeFailure;
  const failureClosed = new Promise(resolve => { closeFailure = resolve; });
  const server = createServer((req, res) => {
    requests.push({ path: req.url, cookie: req.headers.cookie, authorization: req.headers.authorization });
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
    assert.equal(await read(base + '/failure'), null);
    let timer;
    try {
      await Promise.race([failureClosed, new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('错误响应没有取消')), 2000);
      })]);
    } finally { clearTimeout(timer); }
    assert.ok(requests.every(request => !request.cookie && !request.authorization), '公开品牌不得发送凭据');
    process.stdout.write('品牌原生冒烟通过：改名刷新、Cookie 隔离、错误响应取消\\n');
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
