/**
 * [INPUT]: 依赖真实 Electron 22、源码构建或最终安装目录、工作台页面与 Web 产物。
 * [OUTPUT]: 提供启动验证、资源复制与环境隔离；回环更新替身返回当前版本，退出等待记录代码、信号和超时。
 * [POS]: 两种启动验证共用的探针；实包模式复制最终资源后加载 app.asar，不回退工作区依赖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { spawn } from 'node:child_process'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'
import { isMain } from '../../../scripts/is-main.mjs'

const require = createRequire(import.meta.url)
const desktop = fileURLToPath(new URL('../', import.meta.url))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
// 宿主停止 runtime 的预算为 10 秒优雅退出加 3 秒强杀收尾；探针还需留出窗口关闭时间。
const QUIT_TIMEOUT_MS = 20_000

/** 按实际运行宿主提供通道文件；版本保持不变，任何安装包下载都拒绝。 */
export function createStartupUpdateServer(version) {
  const body = JSON.stringify({ version, files: [{ url: 'startup-probe-only.zip', size: 0, sha512: createHash('sha512').update('').digest('base64') }] })
  return createServer((request, response) => {
    request.resume()
    const path = new URL(request.url, 'http://127.0.0.1').pathname
    if (request.method !== 'GET' || !/^\/latest(?:-mac|-linux(?:-[a-z0-9_]+)?)?\.yml$/.test(path)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(body)
  })
}

/** 退出码和信号都必须正常；超时强杀只用于清理，不能当作验证通过。 */
export async function waitForCleanQuit(child, exited, timeoutMs = QUIT_TIMEOUT_MS) {
  const started = Date.now()
  let timedOut = false
  const timeout = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return
    timedOut = true
    child.kill('SIGKILL')
  }, timeoutMs)
  try {
    const exit = await exited
    const shutdown = { code: exit.code, signal: exit.signal, timedOut, durationMs: Date.now() - started }
    if (timedOut || exit.code !== 0 || exit.signal !== null) {
      const reason = timedOut ? `Application did not quit within ${timeoutMs}ms` : 'Application quit abnormally'
      const error = new Error(`${reason} (code=${exit.code}, signal=${exit.signal ?? 'none'})`)
      error.shutdown = shutdown
      throw error
    }
    return shutdown
  } finally { clearTimeout(timeout) }
}

export function startupEnvironment(profile, source = process.env) {
  const blocked = new Set(['NODE_PATH', 'NODE_OPTIONS', 'ELECTRON_NO_ASAR', 'LOCALAPPDATA', 'MONKEYAI_WEB_URL', 'MONKEYAI_DEBUG_PORT', 'MONKEYAI_USER_DATA', 'MONKEYAI_WIN7_USER_DATA', 'MONKEYAI_WIN7_UPDATE_URL'])
  return {
    ...Object.fromEntries(Object.entries(electronEnvironment(source)).filter(([key]) => !blocked.has(key.toUpperCase()))),
    MONKEYAI_USER_DATA: join(profile, 'modern-must-not-use'),
    MONKEYAI_WIN7_USER_DATA: profile,
    LOCALAPPDATA: join(profile, 'localAppData'),
  }
}

/** 保留最终归档的字节；副本位于临时目录，模块解析不会沿父目录找到工作区。 */
export function copyPackagedResources(appDirectory, directory) {
  const source = join(resolve(appDirectory), 'resources')
  const archive = join(source, 'app.asar')
  assert.ok(lstatSync(archive).isFile(), 'Expected a packaged app.asar file')
  const asar = require('@electron/asar')
  asar.uncache(archive)
  const pkg = JSON.parse(asar.extractFile(archive, 'package.json').toString())
  assert.equal(pkg.name, '@monkeyai/desktop-win7')
  assert.equal(pkg.productName, 'MonkeyAI Legacy')
  assert.equal(pkg.main, './out/main/index.js')
  assert.ok(typeof pkg.version === 'string' && pkg.version)
  const sha256 = digest(archive)
  const resources = join(directory, 'resources')
  cpSync(source, resources, { recursive: true })
  assert.equal(digest(join(resources, 'app.asar')), sha256, 'Packaged archive changed while copying')
  assert.equal(digest(archive), sha256, 'Source archive changed while copying')
  return { pkg, resources, archive: join(resources, 'app.asar'), sha256 }
}

export async function verifyStartup({ appDirectory, reportFile, timeoutMs = 25_000, quitTimeoutMs = QUIT_TIMEOUT_MS } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-win7-startup-'))
  const profile = join(directory, 'profile')
  mkdirSync(profile)
  const env = startupEnvironment(profile)
  const entry = join(directory, 'bootstrap.cjs')
  const pending = new Map()
  let child, exited, socket, code, exitSignal, spawnError, snapshot, updates, stderr = '', stdout = '', sequence = 0
  // 打包后的更新器会自动检查；探针只访问本机替身，避免下载或安装真实更新。
  const saveReport = report => {
    if (!reportFile) return
    mkdirSync(dirname(resolve(reportFile)), { recursive: true })
    writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
  }
  try {
    if (appDirectory) {
      snapshot = copyPackagedResources(appDirectory, directory)
      copyFileSync(new URL('./package-bootstrap.cjs', import.meta.url), entry)
      writeFileSync(join(directory, 'probe.json'), JSON.stringify({ archive: snapshot.archive, profile }))
    } else {
      writeFileSync(entry, `const { app } = require('electron'); app.setAsDefaultProtocolClient = () => false; app.isDefaultProtocolClient = () => false; require(${JSON.stringify(join(desktop, 'out/main/index.js'))});`)
    }
    updates = createStartupUpdateServer(snapshot?.pkg.version ?? JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version)
    await new Promise((resolve, reject) => { updates.once('error', reject); updates.listen(0, '127.0.0.1', resolve) })
    env.MONKEYAI_WIN7_UPDATE_URL = `http://127.0.0.1:${updates.address().port}/`
    child = spawn(require('electron'), ['--inspect=0', entry, ...(snapshot ? [join(directory, 'probe.json')] : [])], { cwd: directory, env, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-65_536) })
    child.stdout.on('data', data => { stdout = (stdout + data).slice(-65_536) })
    exited = new Promise(resolve => {
      child.once('exit', (result, signal) => { code = result; exitSignal = signal; resolve({ code: result, signal }) })
      child.once('error', error => { spawnError = error; code = null; exitSignal = null; resolve({ code, signal: exitSignal }) })
    })
    const deadline = Date.now() + timeoutMs
    const running = () => {
      if (spawnError) throw spawnError
      if (code !== undefined) throw new Error(`Main process exited before startup verification (code=${code}, signal=${exitSignal ?? 'none'})`)
    }
    let endpoint
    while (!(endpoint = stderr.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[\w-]+)/)?.[1])) {
      running()
      if (Date.now() > deadline) throw new Error('Main process did not start its inspector')
      await pause(25)
    }
    socket = new WebSocket(endpoint)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Inspector connection timed out')), 5000)
      socket.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      socket.addEventListener('error', error => { clearTimeout(timer); reject(error) }, { once: true })
    })
    socket.addEventListener('message', ({ data }) => {
      const response = JSON.parse(data), task = pending.get(response.id)
      if (task) { pending.delete(response.id); response.error ? task.reject(new Error(JSON.stringify(response.error))) : task.resolve(response.result) }
    })
    const request = (method, params) => new Promise((resolve, reject) => {
      const id = ++sequence
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Inspector request timed out: ' + method)) }, 5000)
      pending.set(id, {
        resolve: value => { clearTimeout(timer); value.exceptionDetails ? reject(new Error(JSON.stringify(value.exceptionDetails))) : resolve(value) },
        reject: error => { clearTimeout(timer); reject(error) },
      })
      socket.send(JSON.stringify({ id, method, params }))
    })
    const evaluate = async expression => (await request('Runtime.evaluate', { expression, returnByValue: true })).result.value
    await request('Runtime.runIfWaitingForDebugger', {})
    let result
    while (Date.now() < deadline) {
      running()
      result = await evaluate(`(()=>{
        if(typeof process==='undefined') return {pending:'bootstrap'};
        const load=typeof require==='function'?require:process.mainModule?.require.bind(process.mainModule);
        if(!load) return {pending:'require'};
        const {app,webContents}=load('electron');
        const page=webContents.getAllWebContents().find(value=>!value.isDestroyed()&&value.getURL().startsWith('app://monkeyai/'));
        if(!app.isReady()||!page||page.isLoading()) return {pending:'page',ready:app.isReady()};
        if(!globalThis.__startupProbePending){
          globalThis.__startupProbePending=true;
          page.executeJavaScript('(async()=>({text:document.body.innerText,bridge:typeof window.monkeyai?.getRuntimeEndpoint,features:window.monkeyai?.features,info:await window.monkeyai?.getAppInfo()}))()')
            .then(value=>{globalThis.__startupProbe=value;globalThis.__startupProbePending=false},()=>{globalThis.__startupProbePending=false});
        }
        return {name:app.getName(),profile:app.getPath('userData'),appPath:app.getAppPath(),resources:process.resourcesPath,packaged:app.isPackaged,url:page.getURL(),versions:process.versions,ui:globalThis.__startupProbe,modules:globalThis.__packagedStartup?.modules.size};
      })()`)
      if (result?.ui?.text?.length > 20 && result.ui.bridge === 'function' && result.ui.info) break
      await pause(50)
    }
    assert.equal(result?.name, snapshot ? snapshot.pkg.productName : 'MonkeyAI Legacy Dev', JSON.stringify(result))
    assert.equal(result.profile, profile)
    assert.equal(result.versions.electron, '22.3.27')
    assert.match(result.versions.node, /^16\.17\./)
    assert.match(result.url, /^app:\/\/monkeyai\/login/)
    assert.equal(result.ui?.bridge, 'function')
    assert.ok(result.ui.text.length > 20)
    assert.deepEqual(result.ui.features, { design: false, browserControl: false, chromeImport: false, officePreview: true })
    assert.equal(result.packaged, Boolean(snapshot))
    assert.equal(result.ui.info.packaged, Boolean(snapshot))
    assert.equal(result.ui.info.userDataDir, profile)
    if (snapshot) {
      assert.equal(result.appPath, snapshot.archive)
      assert.equal(result.resources, realpathSync(snapshot.resources))
      assert.equal(result.ui.info.version, snapshot.pkg.version)
      assert.ok(result.modules > 0, 'Packaged module boundary was not installed')
    }
    // 记录真实退出事件；不要用 app.exit() 绕过窗口关闭和 runtime 清理。
    await evaluate(`(()=>{
      const {app,BrowserWindow}=(typeof require==='function'?require:process.mainModule.require.bind(process.mainModule))('electron');
      const started=Date.now();
      const trace=(stage,extra={})=>console.error('[startup-quit] '+JSON.stringify({stage,ms:Date.now()-started,...extra}));
      for(const stage of ['before-quit','will-quit','quit']) app.on(stage,event=>trace(stage,{prevented:event.defaultPrevented}));
      for(const win of BrowserWindow.getAllWindows()) {
        const id=win.id;
        win.on('close',event=>trace('window-close',{id,prevented:event.defaultPrevented}));
        win.once('closed',()=>trace('window-closed',{id}));
      }
      setTimeout(()=>{trace('quit-request');app.quit()},100);
      return true;
    })()`)
    socket.close()
    const shutdown = await waitForCleanQuit(child, exited, quitTimeoutMs)
    const report = {
      ok: true, scope: snapshot ? 'packaged-startup' : 'source-startup', host: process.platform,
      electron: result.versions.electron, node: result.versions.node, mainEntry: true, isolatedProfile: true,
      login: true, preload: true, appInfo: true, cleanQuit: true, shutdown,
      ...(snapshot ? { version: snapshot.pkg.version, appAsarSha256: snapshot.sha256, packaged: true, isolatedModules: true, modules: result.modules, win7Acceptance: 'pending' } : {}),
    }
    saveReport(report)
    return report
  } catch (error) {
    const detail = new Error(`${error.message || error}\n${stderr}\n${stdout}`, { cause: error })
    saveReport({ ok: false, scope: appDirectory ? 'packaged-startup' : 'source-startup', host: process.platform, ...(snapshot ? { appAsarSha256: snapshot.sha256 } : {}), ...(error.shutdown ? { shutdown: error.shutdown } : {}), ...(code !== undefined ? { exitCode: code, exitSignal } : {}), error: detail.message })
    throw detail
  } finally {
    for (const task of pending.values()) task.reject(new Error('Startup probe closed'))
    socket?.close()
    if (child && code === undefined) { child.kill('SIGKILL'); await exited }
    updates?.closeAllConnections()
    if (updates?.listening) await new Promise(resolve => updates.close(resolve))
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { packaged: { type: 'string' }, report: { type: 'string' } } })
  const report = await verifyStartup({ appDirectory: values.packaged, reportFile: values.report })
  console.log((values.packaged ? 'WIN7_PACKAGED_STARTUP_OK ' : 'WIN7_STARTUP_SMOKE_OK ') + JSON.stringify(report))
}
