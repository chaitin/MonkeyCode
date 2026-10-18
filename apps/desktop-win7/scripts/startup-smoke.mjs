/**
 * [INPUT]: 依赖真实 Electron 22、构建后的主入口、工作台页面与 Web 产物。
 * [OUTPUT]: 验证实际工作台的登录页、preload、隔离 profile、能力范围与正常退出。
 * [POS]: G0 共享主进程探针；外层启动器屏蔽系统协议注册，所有数据使用临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const require = createRequire(import.meta.url)
const desktop = fileURLToPath(new URL('../', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-win7-startup-'))
const env = Object.fromEntries(Object.entries(electronEnvironment()).filter(([key]) => !['MONKEYAI_WEB_URL', 'MONKEYAI_USER_DATA', 'MONKEYAI_WIN7_USER_DATA'].includes(key.toUpperCase())))
env.MONKEYAI_USER_DATA = join(directory, 'modern-must-not-use')
env.MONKEYAI_WIN7_USER_DATA = directory
const entry = join(directory, 'bootstrap.cjs')
writeFileSync(entry, `const { app } = require('electron'); app.setAsDefaultProtocolClient = () => false; app.isDefaultProtocolClient = () => false; require(${JSON.stringify(join(desktop, 'out/main/index.js'))});`)
const child = spawn(require('electron'), ['--inspect=0', entry], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let stderr = '', socket, sequence = 0, code
child.stderr.on('data', data => { stderr += data })
child.stdout.resume()
const exited = new Promise((resolve, reject) => { child.once('exit', result => { code = result; resolve(result) }); child.once('error', reject) })
const pending = new Map()
const deadline = Date.now() + 25_000
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
try {
  let endpoint
  while (!(endpoint = stderr.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[\w-]+)/)?.[1])) {
    if (code !== undefined || Date.now() > deadline) throw new Error('Main process did not start its inspector: ' + stderr)
    await pause(25)
  }
  socket = new WebSocket(endpoint)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  socket.addEventListener('message', ({ data }) => {
    const response = JSON.parse(data)
    const task = pending.get(response.id)
    if (task) { pending.delete(response.id); response.error ? task.reject(new Error(JSON.stringify(response.error))) : task.resolve(response.result) }
  })
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Inspector request timed out: ' + method)) }, 5000)
    pending.set(id, { resolve: value => { clearTimeout(timer); value.exceptionDetails ? reject(new Error(JSON.stringify(value.exceptionDetails))) : resolve(value) }, reject: error => { clearTimeout(timer); reject(error) } })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => (await request('Runtime.evaluate', { expression, returnByValue: true })).result.value
  await request('Runtime.runIfWaitingForDebugger', {})
  let result
  while (Date.now() < deadline) {
    result = await evaluate(`(()=>{ if(typeof process === 'undefined') return {pending:'bootstrap'}; const load=typeof require==='function'?require:process.mainModule?.require.bind(process.mainModule); if(!load) return {pending:'require',type:process.type}; const {app,webContents}=load('electron'); const page=webContents.getAllWebContents().find(value=>!value.isDestroyed() && value.getURL().startsWith('app://monkeyai/')); if(!app.isReady() || !page || page.isLoading()) return {pending:'page',ready:app.isReady(),pages:webContents.getAllWebContents().map(value=>value.getURL())}; if(!globalThis.__startupProbePending){globalThis.__startupProbePending=true; page.executeJavaScript('({text:document.body.innerText,bridge:typeof window.monkeyai?.getRuntimeEndpoint,features:window.monkeyai?.features})').then(value=>{globalThis.__startupProbe=value;globalThis.__startupProbePending=false},()=>{globalThis.__startupProbePending=false})}; return {name:app.getName(),profile:app.getPath('userData'),url:page.getURL(),versions:process.versions,ui:globalThis.__startupProbe}; })()`)
    if (result?.ui?.text?.length > 20 && result.ui.bridge === 'function') break
    await pause(50)
  }
  assert.equal(result?.name, 'MonkeyAI Legacy Dev', JSON.stringify(result) + '\n' + stderr)
  assert.equal(result.profile, directory)
  assert.equal(result.versions.electron, '22.3.27')
  assert.match(result.url, /^app:\/\/monkeyai\/login/)
  assert.equal(result.ui.bridge, 'function')
  assert.ok(result.ui.text.length > 20)
  assert.deepEqual(result.ui.features,{design:false,browserControl:false,chromeImport:false,officePreview:true})
  await evaluate(`setTimeout(()=>(typeof require==='function'?require:process.mainModule.require.bind(process.mainModule))('electron').app.quit(),100); true`)
  socket.close()
  const timeout = setTimeout(() => child.kill('SIGKILL'), 5000)
  try { assert.equal(await exited, 0, stderr) } finally { clearTimeout(timeout) }
  console.log('WIN7_STARTUP_SMOKE_OK ' + JSON.stringify({ host: process.platform, electron: result.versions.electron, mainEntry: true, isolatedProfile: true, login: true, preload: true, cleanQuit: true }))
} catch (error) {
  console.error(stderr)
  throw error
} finally {
  socket?.close()
  if (code === undefined) { child.kill('SIGKILL'); await exited.catch(() => {}) }
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
