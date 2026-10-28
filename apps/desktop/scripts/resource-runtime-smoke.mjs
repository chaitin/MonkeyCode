/**
 * [INPUT]: 依赖真实 Electron、Go runtime、引擎与回环控制面替身；受限 CI 容器可显式设置 MONKEYAI_TEST_NO_SANDBOX=1。
 * [OUTPUT]: 验证桌面握手、资源配置、逐轮规则启停和来源隔离。
 * [POS]: 桌面资源烟测；按本轮用户内容定位模型请求，所有运行数据使用临时 profile。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// main 与 runtime 之间只有 init 行（stdin）与 ready 状态行（stdout）：main 自己也经 WebSocket 连 /acp（不带 Origin 的本机客户端），
// 页面一侧：隐藏窗口加载 app://monkeyai，用真实 Chromium 的 WebSocket 连运行时的本机 HTTP 面；外来来源的页面必须被拒。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { electronBinary, electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const desktop = join(root, 'apps/desktop')
const platform = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]
const bin = join(desktop, 'resources/bin', `${platform}-${process.arch}`)
const engine = join(bin, process.platform === 'win32' ? 'ohmyagent.exe' : 'ohmyagent')
const runtime = join(bin, process.platform === 'win32' ? 'monkeyai-runtime.exe' : 'monkeyai-runtime')
assert.ok(existsSync(runtime), 'Build the Go runtime (pnpm runtime:go) before running the desktop resource smoke test')
assert.ok(existsSync(engine), 'Build the engine (pnpm engine) before running the desktop resource smoke test')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-desktop-resources-'))
const profile = join(directory, 'profile')
const skillSource = join(directory, 'skill-source')
mkdirSync(skillSource, { recursive: true })
writeFileSync(join(skillSource, 'SKILL.md'), '---\nname: desktop-check\ndescription: Desktop verification\n---\nCheck the desktop runtime.')
const requests = []
// 记录每个控制面请求的路径与令牌：公开端点（品牌、OAuth 发现）本来就不带令牌，
// 只按令牌集合比较会把它们当成「漏带了令牌」。
const controlPlaneCalls = []
let url
const server = createServer(async (request, response) => {
  response.setHeader('Content-Type', 'application/json')
  if (request.url === '/v1/chat/completions') {
    let text = ''
    for await (const chunk of request) text += chunk
    const body = JSON.parse(text)
    requests.push(body)
    if (!body.stream) { response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Desktop check' } }] })); return }
    response.setHeader('Content-Type', 'text/event-stream')
    for (const delta of [{ role: 'assistant', content: 'Desktop verified.' }, {}]) response.write('data: ' + JSON.stringify({ id: 'desktop', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: delta.content ? null : 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } }) + '\n\n')
    response.end('data: [DONE]\n\n')
    return
  }
  controlPlaneCalls.push({ path: request.url, authorization: request.headers.authorization })
  // 列表请求带分页参数（?page=1&page_size=100），按路径最后一段分派
  const kind = new URL(request.url, url).pathname.split('/').at(-1)
  if (kind === 'models') {
    response.end(JSON.stringify({ version: '1', model_gateway: { base_url: url + '/v1', authentication: 'api_key' }, models: [{ id: 'desktop-model', model: 'desktop-model', display_name: 'Desktop model', protocol: 'openai_chat_completions', ownership_type: 'system', user: { id: '', name: 'Owner' }, context_window_tokens: 32000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }] }))
  } else if (kind === 'rules') response.end(JSON.stringify({ version: '1', rules: [
    { id: '11111111-1111-4111-8111-111111111111', name: 'Team rule', content: 'DESKTOP_TEAM_RULE_MARKER', sha256: 'team-rule', ownership_type: 'system', required: false },
    { id: '22222222-2222-4222-8222-222222222222', name: 'My rule', content: 'DESKTOP_PERSONAL_RULE_MARKER', sha256: 'personal-rule', ownership_type: 'user', user: { id: 'fixture', name: 'Fixture' }, required: false },
  ] }))
  else if (['skills', 'experts', 'connectors'].includes(kind)) response.end(JSON.stringify({ version: '1', [kind]: [] }))
  else response.writeHead(404).end('{}')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
url = 'http://127.0.0.1:' + server.address().port
const options = { profile, runtime, engine, serverUrl: url, skillSource }
writeFileSync(join(directory, 'main.cjs'), `
const assert = require('node:assert/strict');
assert.equal(process.type, 'browser', 'The resource check must run in the Electron browser process');
const { app, BrowserWindow, protocol } = require('electron');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const options = ${JSON.stringify(options)};
app.setName('MonkeyAI Resource Test');
app.setPath('userData', require('node:path').join(__dirname, 'data'));
// 与 src/main/index.ts 一样注册页面协议，页面的来源才是 app://monkeyai
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
// 在页面里执行：经 WebSocket 连 /acp，initialize 后读一个会话的历史
async function pageClient({ port, token, sessionId }) {
  const socket = new WebSocket('ws://127.0.0.1:' + port + '/acp', ['monkeyai.v1', 'monkeyai.token.' + token]);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('websocket refused')); });
  const pending = new Map(); let next = 0;
  socket.onmessage = event => { const data = JSON.parse(event.data); const p = data.method ? undefined : pending.get(data.id); if (p) { pending.delete(data.id); data.error ? p.reject(new Error(data.error.message)) : p.resolve(data.result); } };
  const call = (method, params) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); });
  await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const history = await call('_monkeyai/session/messages', { sessionId });
  socket.close();
  return { origin: location.origin, protocol: socket.protocol, messages: history.messages.length };
}
const inPage = (win, args) => win.webContents.executeJavaScript('(' + pageClient.toString() + ')(' + JSON.stringify(args) + ')');
app.whenReady().then(async () => {
  app.dock?.hide();
  protocol.handle('app', () => new Response('<!doctype html><title>MonkeyAI</title>', { headers: { 'content-type': 'text/html' } }));
  // 像 src/main/runtime.ts 一样拉起 Go 运行时：init 行经 stdin，ready 状态行从 stdout 读
  const token = randomBytes(32).toString('base64url');
  const child = spawn(options.runtime, ['serve', '--profile-dir', options.profile, '--engine-bin', options.engine], { stdio: ['pipe', 'pipe', 'pipe'] });
  let logs = '';
  child.stderr.on('data', chunk => { logs += chunk; process.stderr.write(chunk); });
  let code = 1, socket, pending = '';
  const timer = setTimeout(() => { child.kill(); app.exit(2); }, 40000);
  child.on('exit', () => { clearTimeout(timer); app.exit(code); });
  child.stdout.on('data', chunk => {
    pending += chunk;
    let newline;
    while ((newline = pending.indexOf('\\n')) !== -1) {
      const line = pending.slice(0, newline); pending = pending.slice(newline + 1); logs += line + '\\n';
      let event; try { event = JSON.parse(line); } catch { continue; }
      if (event.event === 'ready') onReady({ port: event.port, token });
    }
  });
  async function onReady(http) {
    try {
      assert.ok(Number.isInteger(http.port) && http.port > 0, 'the runtime reports its local HTTP port');
      assert.ok(!require('node:fs').readFileSync(require('node:path').join(options.profile, 'credentials.enc.json'), 'utf8').includes('fixture-access'), 'handed-over tokens are sealed before ready');
      socket = new WebSocket('ws://127.0.0.1:' + http.port + '/acp', ['monkeyai.v1', 'monkeyai.token.' + http.token]);
      await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('main websocket refused')); });
      const pending = new Map(); let next = 0;
      socket.onmessage = event => { const data = JSON.parse(event.data); if (data.id !== undefined && !data.method) { const p = pending.get(data.id); if (p) { pending.delete(data.id); data.error ? p.reject(new Error(data.error.message)) : p.resolve(data.result); } } };
      const call = (method, params) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); });
      await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
      await call('_monkeyai/config/sync', {});
      assert.equal(require('node:fs').readFileSync(require('node:path').join(options.profile, 'runtime/ohmyagent/rules/team/11111111-1111-4111-8111-111111111111.md'), 'utf8'), 'DESKTOP_TEAM_RULE_MARKER');
      // 本机技能与专家经 runtime 的方法导入，和设置页一样
      await call('_monkeyai/config/skills/import', { path: options.skillSource });
      await call('_monkeyai/config/experts/set', { experts: [{ id: 'desktop-check', name: 'Desktop check', description: '', prompt: 'DESKTOP_EXPERT_MARKER', default_model: '', builtin_tools: {}, skill_ids: [], rule_ids: [], connectors: [] }] });
      const created = await call('session/new', { cwd: options.profile, mcpServers: [], _meta: { model: 'desktop-model', profile: 'desktop-check' } });
      assert.equal(created._meta.expertId, 'desktop-check');
      const other = await call('session/new', { cwd: options.profile, mcpServers: [], _meta: { model: 'desktop-model' } });
      const rules = (await call('_monkeyai/session/resources', { sessionId: created.sessionId })).snapshot.items.filter(i => i.kind === 'rule');
      assert.ok(rules.some(i => i.id === 'rule/server/11111111-1111-4111-8111-111111111111' && i.enabled && i.available));
      assert.ok(rules.some(i => i.id === 'rule/server/22222222-2222-4222-8222-222222222222' && !i.enabled));
      const prompt = await call('session/prompt', { sessionId: created.sessionId, prompt: [{ type: 'text', text: 'Verify desktop integration.' }] });
      assert.equal(prompt.stopReason, 'end_turn');
      const personalRule = { kind: 'resource', id: 'rule/server/22222222-2222-4222-8222-222222222222' };
      await call('_monkeyai/session/resources/set', { sessionId: created.sessionId, change: { ...personalRule, enabled: true } });
      await call('session/prompt', { sessionId: created.sessionId, prompt: [{ type: 'text', text: 'Verify enabled personal rule.' }] });
      await call('_monkeyai/session/resources/set', { sessionId: created.sessionId, change: { ...personalRule, enabled: false } });
      await call('session/prompt', { sessionId: created.sessionId, prompt: [{ type: 'text', text: 'Verify disabled personal rule.' }] });
      assert.equal(require('node:fs').existsSync(require('node:path').join(options.profile, 'runtime/ohmyagent/cache/rule-contexts')), false);
      await call('_monkeyai/session/resources/set', { sessionId: created.sessionId, change: { kind: 'resource', id: 'skill/local/desktop-check', enabled: false } });
      const state = await call('_monkeyai/session/resources', { sessionId: created.sessionId });
      assert.equal(state.expert.id, 'desktop-check');
      // 技能按会话选择、默认不启用，选择记在 preferences 里，不出现在引擎快照中
      assert.equal(state.preferences.enabled['skill/local/desktop-check'], false);
      const otherState = await call('_monkeyai/session/resources', { sessionId: other.sessionId });
      assert.equal(otherState.preferences.enabled['skill/local/desktop-check'], undefined);
      await call('_monkeyai/resources/preferences/set', { connector_bindings: {}, enabled: { 'skill/local/desktop-check': false }, tool_states: {}, builtin_tools: {} });
      assert.equal((await call('_monkeyai/session/resources', { sessionId: other.sessionId })).preferences.enabled['skill/local/desktop-check'], undefined);
      await call('session/close', { sessionId: created.sessionId });
      await call('session/load', { sessionId: created.sessionId, cwd: options.profile, mcpServers: [] });
      const history = await call('_monkeyai/session/messages', { sessionId: created.sessionId });
      assert.equal(history.session.expertId, 'desktop-check');
      assert.equal(history.session.resourcePreferences.enabled['skill/local/desktop-check'], false);
      assert.equal(history.session.resourcePreferences.enabled[personalRule.id], false);
      assert.ok(history.messages.some(m => m.parts.some(p => p.type === 'text' && p.text.includes('Desktop verified'))));
      const status = await call('_monkeyai/runtime/status', {});
      const page = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true } });
      await page.loadURL('app://monkeyai/');
      const websocket = await inPage(page, { ...http, sessionId: created.sessionId });
      assert.deepEqual(websocket, { origin: 'app://monkeyai', protocol: 'monkeyai.v1', messages: history.messages.length }, 'the page reads the same session over WebSocket');
      const foreign = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true } });
      await foreign.loadURL('data:text/html,<title>foreign</title>');
      await assert.rejects(inPage(foreign, { ...http, sessionId: created.sessionId }), /websocket refused/);
      page.destroy(); foreign.destroy();
      assert.ok(!logs.includes(http.token), 'the HTTP token never reaches the logs');
      console.log(JSON.stringify({ ok: true, engine: status.engine.version, revision: history.session.resourceRevision, messages: history.messages.length, websocket }));
      code = 0;
    } catch (error) { console.error(error.stack); }
    finally { socket?.close(); child.stdin.end(); }
  }
  // 刚登录的 token 与旧版本存在 main 那边的网关密钥随 init 交给 runtime（独立运行与迁移用的通道；桌面端的登录由 login 子命令直接落盘）
  const credentials = { server: options.serverUrl, tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', expiresAt: '2099-01-01T00:00:00.000Z' }, gatewayKey: { id: 'fixture-key', api_key: 'fixture-gateway-secret', key_prefix: 'fixture', scopes: ['model:invoke', 'mcp:invoke'], expires_at: null } };
  child.stdin.write(JSON.stringify({ type: 'init', serverUrl: options.serverUrl, userId: 'fixture', deviceName: 'Desktop smoke', dataKey: Buffer.alloc(32).toString('base64'), token, credentials, webOrigin: 'app://monkeyai' }) + '\\n');
});
`)
const child = spawn(electronBinary(), electronSmokeArguments(join(directory, 'main.cjs')), { env: electronEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
let stdout = '', stderr = ''
child.stdout.on('data', chunk => { stdout += chunk })
child.stderr.on('data', chunk => { stderr += chunk })
const timer = setTimeout(() => child.kill('SIGKILL'), 50000)
try {
  const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject) })
  assert.equal(code, 0, stderr)
  const result = JSON.parse(stdout.trim().split('\n').at(-1))
  assert.equal(result.ok, true)
  assert.ok(requests.some(request => JSON.stringify(request.messages).includes('DESKTOP_EXPERT_MARKER')))
  const rules = request => JSON.stringify(request.messages.filter(message => ['system', 'developer'].includes(message.role)))
  // ---- 本轮请求匹配 ----
  // 引擎会在提问后追加 user 角色的提醒。只查最后一次回复之后的消息，避免历史提问误匹配。
  const requestFor = text => {
    const request = requests.find(request => {
      if (!request.stream || !Array.isArray(request.tools)) return false
      const turn = request.messages.slice(request.messages.findLastIndex(message => message.role === 'assistant') + 1)
      return turn.some(message => message.role === 'user' && JSON.stringify(message.content).includes(text))
    })
    assert.ok(request, `未捕获测试提问对应的本轮模型请求：${JSON.stringify(text)}（共捕获 ${requests.length} 个请求）`)
    return request
  }
  assert.match(rules(requestFor('Verify desktop integration.')), /DESKTOP_TEAM_RULE_MARKER/)
  assert.match(rules(requestFor('Verify enabled personal rule.')), /DESKTOP_PERSONAL_RULE_MARKER/)
  assert.doesNotMatch(rules(requestFor('Verify disabled personal rule.')), /DESKTOP_PERSONAL_RULE_MARKER/)
  assert.ok(requests.every(request => !JSON.stringify(request.messages.filter(message => message.role === 'user')).includes('DESKTOP_TEAM_RULE_MARKER')))
  assert.ok(!stderr.includes('fixture-gateway-secret'))
  // 运行时应只用 init 交给它的 access token；公开端点可以不带
  const publicPaths = ['/api/auth/v1/branding', '/.well-known/oauth-authorization-server']
  const isPublic = call => publicPaths.some(prefix => call.path.startsWith(prefix))
  const authed = controlPlaneCalls.filter(call => !isPublic(call))
  assert.ok(authed.length > 0, '运行时应访问过需要鉴权的控制面接口')
  assert.deepEqual([...new Set(authed.map(call => call.authorization))], ['Bearer fixture-access'], `鉴权请求的令牌不一致：${JSON.stringify(authed.map(call => [call.path, call.authorization]))}`)
  const anonymous = controlPlaneCalls.filter(call => call.authorization === undefined)
  assert.ok(anonymous.every(isPublic), `这些请求没带令牌却没有被列为公开端点：${JSON.stringify(anonymous.map(call => call.path))}`)
  console.log('Electron resource integration verified: ' + JSON.stringify(result))
} finally {
  clearTimeout(timer)
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
}
