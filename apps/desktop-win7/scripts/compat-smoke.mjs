/**
 * [INPUT]: 依赖真实 Electron 22、兼容层、当前 MCP SDK 与回环 MCP 服务。
 * [OUTPUT]: 验证 Node 16 加载、请求/响应、工具调用、取消信号与流转换。
 * [POS]: G0 原生可行性探针；所有服务和 profile 均为临时夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { build } from 'esbuild'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const require = createRequire(import.meta.url)
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-node16-'))
const entry = join(directory, 'entry.ts')
const compat = resolve(import.meta.dirname, '../src/compat/install.ts')
writeFileSync(entry, `
import ${JSON.stringify(compat)};
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { app } from 'electron';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startLoopbackMcp, statelessMcp, structuredResult } from '@monkeyai/capability-kit';
app.setPath('userData', ${JSON.stringify(join(directory,'profile'))});
app.whenReady().then(async () => {
  app.dock?.hide();
  assert.equal(process.versions.electron, '22.3.27');
  assert.match(process.versions.node, /^16\\./);
  assert.equal(typeof globalThis.WebSocket, 'undefined');
  assert.equal(typeof TextDecoderStream, 'function');
  assert.equal(URL.canParse('https://example.com'), true);
  assert.equal(URL.canParse('not a URL'), false);
  const data = { map: new Map([['x', 1]]) }; assert.deepEqual(structuredClone(data), data);
  const abort = new AbortController(); const combined = AbortSignal.any([abort.signal]); abort.abort('fixture'); assert.equal(combined.reason, 'fixture');
  const bytes = []; for await (const chunk of Readable.fromWeb(Readable.toWeb(Readable.from([Buffer.from('stream')])))) bytes.push(chunk);
  assert.equal(Buffer.concat(bytes).toString(), 'stream');
  const server = await startLoopbackMcp({ name:'fixture', authenticate: token => token === 'fixture', routes: { '/mcp': statelessMcp({ name:'fixture', version:'1', tools:[{name:'echo',description:'fixture',inputSchema:{type:'object'}}], call:async (_name,args)=>structuredResult(args) }) } });
  const client = new Client({name:'fixture',version:'1'});
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url('/mcp')), {requestInit:{headers:{Authorization:'Bearer fixture'}}}));
    assert.equal((await client.listTools()).tools[0].name,'echo');
    assert.deepEqual((await client.callTool({name:'echo',arguments:{value:'中文'}})).structuredContent.result,{value:'中文'});
  } finally { await client.close(); await server.close(); }
  console.log('WIN7_COMPAT_OK ' + JSON.stringify({electron:process.versions.electron,node:process.versions.node,mcp:true,streams:true,abort:true}));
}).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1)});
`)
try {
  await build({ entryPoints: [entry], outfile: join(directory, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node16.17', external: ['electron'], nodePaths: [resolve(import.meta.dirname, '../node_modules')], logLevel: 'warning' })
  const child = spawn(require('electron'), [join(directory, 'main.cjs')], { env: electronEnvironment(), stdio: ['ignore','pipe','pipe'] })
  let output = ''
  child.stdout.on('data', data => { output += data; process.stdout.write(data) })
  child.stderr.on('data', data => { output += data; process.stderr.write(data) })
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  try {
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
    assert.equal(code, 0, output)
    assert.match(output, /WIN7_COMPAT_OK/)
  } finally { clearTimeout(timer) }
} finally { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) }
