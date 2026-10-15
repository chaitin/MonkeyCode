/**
 * [INPUT]: 依赖已安装应用的 Go/Office/WinPTY 与构建记录；由独立官方 Electron 探针执行。
 * [OUTPUT]: 验证中文搜索、PCRE2、PTY 输入/取消/退出与服务启动、鉴权、回收。
 * [POS]: 目标机自动验收子集；不绕过发行主程序 fuse，不代表 GUI 或 Office 文档验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir, release } = require('node:os')
const { join, resolve } = require('node:path')
const { spawn, execFileSync } = require('node:child_process')
const { gunzipSync } = require('node:zlib')
const { createHash } = require('node:crypto')

async function checkServices(resources, directory, { office: includeOffice = true, WebSocket = require(join(resources, 'app.asar/node_modules/ws')) } = {}) {
  const http = require('node:http')
  const request = (url, token) => new Promise((resolve, reject) => {
    const req = http.get(url, { headers: token ? { Authorization: 'Bearer ' + token } : {}, timeout: 5000 }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)) })
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('HTTP probe timed out')))
  })
  const token = require('node:crypto').randomBytes(32).toString('base64url')
  const runtime = join(resources, 'bin/monkeyai-runtime.exe')
  const version = execFileSync(runtime, ['--version'], { encoding:'utf8', timeout:10000, windowsHide:true }).trim()
  assert.equal(version, JSON.parse(readFileSync(join(resources, 'build/runtime-build.json'), 'utf8')).version)
  async function start(file, args, env, init) {
    const proc = spawn(file, args, { env, stdio:['pipe','pipe','pipe'], windowsHide:true })
    let text = '', errors = ''
    proc.stderr.on('data', chunk => { errors += chunk })
    const exited = new Promise(resolve => proc.once('exit', (code, signal) => resolve({code,signal})))
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { proc.kill(); reject(new Error('Service readiness timeout: ' + errors)) },15000)
      proc.once('error', error => {clearTimeout(timer);reject(error)})
      proc.once('exit', () => {clearTimeout(timer);reject(new Error('Service exited before readiness: ' + errors))})
      proc.stdout.on('data', chunk => {
        text += chunk
        let at
        while ((at=text.indexOf('\n')) >= 0) {
          const line=text.slice(0,at);text=text.slice(at+1)
          let data;try{data=JSON.parse(line)}catch{continue}
          if(data.event==='ready'&&Number.isInteger(data.port)){clearTimeout(timer);resolve(data.port)}
        }
      })
    })
    if(init)proc.stdin.write(JSON.stringify(init)+'\n')
    return {proc,exited,port:await ready}
  }
  const child=await start(runtime,['serve','--profile-dir',join(directory,'中文 runtime'),'--engine-bin',join(resources,'bin/ohmyagent.exe')],process.env,{type:'init',serverUrl:null,userId:'',deviceName:'win7-acceptance',dataKey:Buffer.alloc(32,7).toString('base64'),token,clientVersion:version,platform:'desktop',webOrigin:'app://monkeyai'})
  let force
  try {
    assert.equal(await request('http://127.0.0.1:'+child.port+'/health',token),200)
    assert.equal(await request('http://127.0.0.1:'+child.port+'/health'),401)
    const socket = new WebSocket('ws://127.0.0.1:'+child.port+'/acp', ['monkeyai.v1', 'monkeyai.token.'+token])
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ACP initialization timed out')), 10000)
        const fail = error => { clearTimeout(timer); reject(error) }
        socket.once('error', fail)
        socket.once('close', () => fail(new Error('ACP closed before initialization')))
        socket.once('open', () => socket.send(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}})))
        socket.on('message', data => {
          const response=JSON.parse(String(data))
          if(response.id!==1)return
          clearTimeout(timer)
          if(response.error || response.result?.protocolVersion!==1) reject(new Error('ACP initialization failed'))
          else resolve()
        })
      })
    } finally { socket.terminate() }
    child.proc.stdin.end()
    force=setTimeout(()=>child.proc.kill(),12000)
    assert.equal((await child.exited).code,0)
  } finally {clearTimeout(force);child.proc.kill()}
  if (includeOffice) {
    const office=await start(join(resources,'bin/office-preview-server.exe'),[],{...process.env,PREVIEW_TOKEN:token,PREVIEW_PORT:'0',FONT_SUBSTITUTION_FILE:join(resources,'bin/font_subtitution.yaml')})
    try {
      assert.equal(await request('http://127.0.0.1:'+office.port+'/healthz?t='+token),200)
      assert.equal(await request('http://127.0.0.1:'+office.port+'/healthz'),403)
    } finally {office.proc.kill();await office.exited}
  }
  return {runtimeVersion:version,runtimeReady:true,runtimeAuthentication:true,acpInitialization:true,runtimeCleanExit:true,officeReady:includeOffice,officeAuthentication:includeOffice,officeDocuments:'pending manual verification'}
}

async function main() {
  const appDirectory = resolve(process.argv[2])
  const output = resolve(process.argv[3])
  const win7 = process.platform === 'win32' && process.arch === 'x64' && release().startsWith('6.1.7601')
  assert.ok(win7 || process.argv.includes('--allow-modern'), 'Run on Win7 SP1 x64; --allow-modern only validates the fixture')
  assert.equal(process.platform, 'win32')
  assert.equal(process.arch, 'x64')
  assert.equal(process.versions.electron, '22.3.27')
  assert.equal(process.versions.napi, '8')
  assert.match(process.versions.node, /^16\.17\./)
  const resources = join(appDirectory, 'resources')
  const record = JSON.parse(readFileSync(join(resources, 'build/engine-build.json'), 'utf8'))
  const engineVersion = execFileSync(join(resources, 'bin/ohmyagent.exe'), ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true }).trim()
  assert.ok(engineVersion.includes(record.engineVersion))
  const pty = require(join(resources, 'app.asar/node_modules/node-pty'))
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-win7-installed-'))
  const workspace = join(directory, '中文 workspace')
  mkdirSync(workspace)
  let terminal, killTimer
  try {
    const binary = readFileSync(join(resources, 'bin/ohmyagent.exe'))
    const { embeddedOffset, compressedBytes, sha256 } = record.ripgrep
    const search = gunzipSync(binary.subarray(embeddedOffset, embeddedOffset + compressedBytes), { maxOutputLength: 32 * 1024 * 1024 })
    assert.equal(createHash('sha256').update(search).digest('hex'), sha256)
    const rg = join(directory, 'rg.exe')
    writeFileSync(rg, search)
    assert.match(execFileSync(rg, ['--version'], { encoding: 'utf8', timeout: 10_000, windowsHide: true }), /ripgrep 14\.1\.1/)
    writeFileSync(join(workspace, '搜索.txt'), 'e-x\n中文搜索\n', 'utf8')
    const query = args => execFileSync(rg, args, { cwd: workspace, encoding: 'utf8', timeout: 10_000, windowsHide: true })
    assert.match(query(['--no-config', '(?i:e.x|ex)', '搜索.txt']), /e-x/)
    assert.match(query(['--no-config', '-P', '(?<=中文)搜索', '搜索.txt']), /中文搜索/)
    assert.match(query(['--no-config', '--files', '-g', '*.txt']), /搜索.txt/)
    terminal = pty.spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32/cmd.exe'), ['/D', '/Q'], { name: 'xterm', cols: 80, rows: 24, cwd: workspace, env: { ...process.env }, useConpty: false, useConptyDll: false })
    let text = '', exit
    const listeners = new Set()
    terminal.onData(data => { text += data; for (const notify of listeners) notify() })
    const exited = new Promise(resolve => terminal.onExit(result => { exit = result; resolve(result); for (const notify of listeners) notify() }))
    killTimer = setTimeout(() => terminal.kill(), 30_000)
    const waitForLine = marker => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { listeners.delete(check); reject(new Error(`Terminal output missing: ${marker}\n${text}`)) }, 10_000)
      const check = () => {
        const plain = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')
        if (plain.split('\n').some(line => line.trim() === marker)) { clearTimeout(timer); listeners.delete(check); resolve() }
        else if (exit) { clearTimeout(timer); listeners.delete(check); reject(new Error('Terminal exited early')) }
      }
      listeners.add(check)
      check()
    })
    terminal.write('@echo off\rchcp 65001 >nul\recho 本地功能验证>验证.txt\recho WIN7_PTY_READY\r')
    await waitForLine('WIN7_PTY_READY')
    assert.match(readFileSync(join(workspace, '验证.txt'), 'utf8'), /本地功能验证/)
    terminal.resize(100, 35)
    assert.equal(terminal.cols, 100)
    assert.equal(terminal.rows, 35)
    terminal.write('echo WIN7_PTY_RUNNING\rping -t 127.0.0.1 >nul\r')
    await waitForLine('WIN7_PTY_RUNNING')
    await new Promise(resolve => setTimeout(resolve, 300))
    terminal.write('\x03')
    terminal.write('echo WIN7_PTY_CANCELLED\r')
    await waitForLine('WIN7_PTY_CANCELLED')
    terminal.write('exit /b 0\r')
    assert.equal((await exited).exitCode, 0)
    const services = await checkServices(resources, directory)
    const result = { services, ok: true, win7, os: release(), arch: process.arch, probeVersions: process.versions, engine: engineVersion, ripgrep: { version: '14.1.1', pcre2: true, unicode: true, glob: true, matchingRegression: true }, terminal: { backend: 'winpty', unicodePath: true, unicodeOutputFile: true, input: true, resize: true, interrupt: true, exit: true } }
    writeFileSync(output, JSON.stringify(result, null, 2) + '\n')
    console.log(JSON.stringify(result))
  } finally {
    clearTimeout(killTimer)
    try { terminal?.kill() } catch {}
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
module.exports = { checkServices }
if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1 })
