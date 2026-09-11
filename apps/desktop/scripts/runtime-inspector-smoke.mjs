// Real Electron utilityProcess check; no app accounts or remote services are accessed.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { electronEnvironment } from './electron-environment.mjs'
import { runtimeDebugArguments } from '../src/main/runtime-debug.ts'

const require = createRequire(import.meta.url)
const electron = require('electron')
const dir = mkdtempSync(join(tmpdir(), 'monkeyai-inspector-smoke-'))
const execArgv = runtimeDebugArguments(false, '0')
writeFileSync(join(dir, 'main.cjs'), `
const { app, utilityProcess } = require('electron');
const { join } = require('node:path');
app.setName('MonkeyAI Inspector Test');
app.setPath('userData', join(__dirname, 'data'));
app.whenReady().then(() => {
  app.dock?.hide();
  const child = utilityProcess.fork(join(__dirname, 'worker.cjs'), [], { execArgv: ${JSON.stringify(execArgv)}, stdio: 'pipe' });
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  child.on('message', result => { console.log(JSON.stringify(result)); child.kill(); app.quit(); });
  child.on('exit', code => { if (code) app.exit(1); });
  setTimeout(() => { child.kill(); app.exit(2); }, 12000).unref();
});
`)
writeFileSync(join(dir, 'worker.cjs'), `
const inspector = require('node:inspector');
const http = require('node:http');
const session = new inspector.Session();
session.connect();
let events = 0;
let requestId;
session.on('Network.requestWillBeSent', event => { events++; requestId = event.params.requestId; });
session.post('Network.enable', async error => {
  if (error) { process.parentPort.postMessage({ error: error.message }); return; }
  const server = http.createServer((req, res) => res.end('fixture response'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await (await fetch('http://127.0.0.1:' + server.address().port + '/fixture')).text();
  const body = await new Promise(resolve => session.post('Network.getResponseBody', { requestId }, (error, result) => resolve(error ? null : result.base64Encoded ? Buffer.from(result.body, 'base64').toString('utf8') : result.body)));
  process.parentPort.postMessage({ inspector: Boolean(inspector.url()), node: process.versions.node, networkEvents: events, body });
  server.close();
  session.disconnect();
});
`)
const proc = spawn(electron, [join(dir, 'main.cjs')], { env: electronEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
let stdout = ''
let stderr = ''
proc.stdout.on('data', chunk => { stdout += String(chunk) })
proc.stderr.on('data', chunk => { stderr += String(chunk) })
const timeout = setTimeout(() => proc.kill('SIGKILL'), 15000)
try {
  const code = await new Promise(resolve => proc.once('exit', resolve))
  assert.equal(code, 0, stderr)
  const result = JSON.parse(stdout.trim().split('\n').at(-1))
  assert.equal(result.inspector, true)
  assert.ok(result.networkEvents >= 1)
  assert.equal(result.body, 'fixture response')
  console.log(`Runtime inspector verified: Node ${result.node}, fetch Network event and response body available`)
} finally {
  clearTimeout(timeout)
  rmSync(dir, { recursive: true, force: true })
}
