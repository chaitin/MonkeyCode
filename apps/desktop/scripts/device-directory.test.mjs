/**
 * [INPUT]: 依赖设备窗口协调器、真实 preload、IPC 与窗口替身。
 * [OUTPUT]: 验证设备改名及移除的身份透传与校验、窗口复用、文件 IPC 及视口和读取诊断准入；远程目标不能另存本机工作区。
 * [POS]: Desktop 设备窗口的身份及生命周期回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/device-directory.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const target = { serverId:'10000000-0000-4000-8000-000000000001', userId:'10000000-0000-4000-8000-000000000002', machineId:'10000000-0000-4000-8000-000000000003', transport:'relay', name:'Win' }

function fixture() {
  const handlers=new Map(),bindings=new Map(),created=[],released=[]
  let check,scopeChanged
  const directory={supported:true,serverId:target.serverId,devices:[{target,status:'online',accessState:'enabled',executionSupported:true,compatible:true}]}
  class Window extends EventEmitter {
    webContents={};dead=false;shown=0
    isDestroyed(){return this.dead} isMinimized(){return false} show(){this.shown++} focus(){} destroy(){this.dead=true;this.emit('closed')}
  }
  const ipc={none:()=>[],flag:value=>{if(typeof value!=='boolean')throw Error('invalid');return value},text:(value)=>{if(typeof value!=='string')throw Error('invalid');return value},trustedWindow:()=>({}),setTargetAccessCheck:fn=>{check=fn},handle:(name,validate,fn)=>handlers.set(name,(event,...args)=>fn(event,...validate(args)))}
  const runtime={runtimeDevices:async()=>directory,runtimeTarget:sender=>bindings.get(sender)??null,bindRuntimeTarget:(sender,t)=>bindings.set(sender,t),releaseRuntimeTarget:sender=>released.push(sender),setDeviceScopeChangedListener:fn=>{scopeChanged=fn}}
  const module={exports:{}}
  new Function('require','exports','module',code)(name=>name==='./ipc'?ipc:name==='./runtime'?runtime:require(name),module.exports,module)
  module.exports.setupDeviceDirectory({
    open:(t,newWindow)=>{let win=created.find(value=>bindings.get(value.webContents)?.machineId===t.machineId);if(win){win.show();return}win=new Window();bindings.set(win.webContents,t);win.newWindow=newWindow;created.push(win)},
    has:t=>created.some(value=>!value.dead&&bindings.get(value.webContents)?.machineId===t.machineId),
    local:()=>{},close:()=>{},openSettings:()=>{},closeSettings:()=>{},
    clear:()=>{for(const win of created){released.push(win.webContents);win.destroy()}},
  })
  return {runtime,handlers,bindings,created,released,directory,check:(...args)=>check(...args),changeScope:()=>scopeChanged()}
}

test('a device opens one bound window, which closes when the account scope changes',async()=>{
  const f=fixture(),event={sender:{}}
  await f.handlers.get('devices:open')(event,target.machineId)
  await f.handlers.get('devices:open')(event,target.machineId)
  assert.equal(f.created.length,1);assert.equal(f.created[0].shown,1)
  assert.deepEqual(f.bindings.get(f.created[0].webContents),target)
  const sender=f.created[0].webContents
  f.changeScope()
  assert.equal(f.created[0].dead,true);assert.deepEqual(f.released,[sender])
})
test('unknown or offline targets cannot create a window and remote native calls cannot fall back locally',async()=>{
  const f=fixture(),event={sender:{}}
  await assert.rejects(f.handlers.get('devices:open')(event,target.userId),/invalid_device_target/)
  f.directory.devices[0].status='offline'
  await assert.rejects(f.handlers.get('devices:open')(event,target.machineId),/device_offline/)
  assert.equal(f.created.length,0)
  f.bindings.set(event.sender,target)
  assert.doesNotThrow(()=>f.check('runtime:endpoint',event))
  for(const channel of ['workspace:browser:show','dialog:pickFolder','workspace:export-pptx','workspace:save-pptx','device:remote:status','device:remote:set','diagnostics:get','diagnostics:openLogs','auth:logout'])assert.throws(()=>f.check(channel,event),/remote_host_unsupported/)
  for(const channel of ['files:preview','files:choose-save','workspace:html-preview:create','diagnostics:native-viewport','diagnostics:session-read','session-notification:show','session-notification:dismiss'])assert.doesNotThrow(()=>f.check(channel,event))
})

test('PPTX download uses a separate save IPC and carries only scope and suggested name', async () => {
  const calls = []
  let host
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { host = value } },
    ipcRenderer: { invoke: async (channel, ...args) => { calls.push({ channel, args }); return { saved: true } }, on() {} },
  }
  const preload = ts.transpileModule(readFileSync(new URL('../src/preload/bridge.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exposed = {}
  new Function('require', 'exports', preload)(name => name === 'electron' ? electron : require(name), exposed)
  exposed.exposeHostApi(() => '')
  const scope = { accountId: 'account', sessionId: 'session' }
  assert.deepEqual(await host.saveSlideDeck(scope, 'deck.pptx'), { saved: true })
  assert.deepEqual(calls, [{ channel: 'workspace:save-pptx', args: [scope, 'deck.pptx'] }])
})

test('remote image actions reach the native handlers through the real preload', async () => {
  const f = fixture(), event = { sender: {} }, calls = []
  f.bindings.set(event.sender, target)
  let host
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { host = value } },
    ipcRenderer: { invoke: async (channel, ...args) => { f.check(channel, event); calls.push({ channel, args }) }, on() {} },
  }
  const preload = ts.transpileModule(readFileSync(new URL('../src/preload/bridge.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exposed = {}
  new Function('require', 'exports', preload)(name => name === 'electron' ? electron : require(name), exposed)
  exposed.exposeHostApi(() => '')
  await host.saveImage('data:image/png;base64,YQ==', 'result.png')
  await host.fetchRemoteImage('https://images.example.test/result.png')
  await host.edit.copyImage(100, 200)
  assert.deepEqual(calls, [
    { channel: 'images:save', args: ['data:image/png;base64,YQ==', 'result.png'] },
    { channel: 'images:fetch', args: ['https://images.example.test/result.png'] },
    { channel: 'edit:copyImage', args: [100, 200] },
  ])
  await assert.rejects(host.revealInFolder('C:\\remote\\result.png'), /remote_host_unsupported/)
  await assert.rejects(host.openDirectory('C:\\remote'), /remote_host_unsupported/)
  await assert.rejects(host.remoteAccess.setEnabled(false), /remote_host_unsupported/)
  await assert.rejects(host.openFileInDefaultApp('/work/report.pdf'), /remote_host_unsupported/)
  assert.equal(calls.length, 3, 'image actions do not enable unrelated host operations')
})

test('binary exports and remote downloads keep separate IPC contracts in the real preload', async () => {
  const f = fixture(), event = { sender: {} }, calls = []
  f.bindings.set(event.sender, target)
  let host
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { host = value } },
    ipcRenderer: { invoke: async (channel, ...args) => { f.check(channel, event); calls.push({ channel, args }) }, on() {} },
  }
  const preload = ts.transpileModule(readFileSync(new URL('../src/preload/bridge.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exposed = {}
  new Function('require', 'exports', preload)(name => name === 'electron' ? electron : require(name), exposed)
  exposed.exposeHostApi(() => '')
  const data = new Uint8Array([0, 1, 255])
  const link = { fileRef: { ...target, sessionId: 'session', path: '/result.txt' }, url: 'https://files.example.test/result.txt' }
  await host.saveFile(data, 'export.mp4')
  await host.files.save('download-id', link)
  assert.deepEqual(calls, [
    { channel: 'files:save-bytes', args: [data, 'export.mp4'] },
    { channel: 'files:save', args: ['download-id', link] },
  ])
})

test('an explicit local selection supersedes a delayed remote directory response', async () => {
  const f = fixture(), event = { sender: {} }
  let resolve
  f.runtime.runtimeDevices = () => new Promise(done => { resolve = done })
  const opening = f.handlers.get('devices:open')(event, target.machineId)
  await f.handlers.get('devices:local')(event)
  resolve(f.directory)
  await opening
  assert.equal(f.created.length, 0)
})

test('directory writes use the controller account and complete identity, including offline targets', async () => {
  const f = fixture(), event = { sender: {} }, calls = []
  const identity = { serverId: target.serverId, userId: target.userId, machineId: target.machineId }
  f.directory.devices[0].status = 'offline'
  f.runtime.accountRuntimeRequest = async (...args) => { calls.push(args); return {} }
  await f.handlers.get('devices:rename')(event, identity, '工作电脑')
  assert.deepEqual(calls, [[event.sender, '_monkeyai/devices/rename', { ...identity, alias: '工作电脑' }]])
  for (const alias of ['', '中'.repeat(43), 'a\u0085']) assert.throws(() => f.handlers.get('devices:rename')(event, identity, alias), /invalid_device_alias/)
  assert.throws(() => f.handlers.get('devices:rename')(event, { ...identity, machineId: '../other' }, '工作电脑'), /invalid_device_target/)
  assert.equal(calls.length, 1)
  await f.handlers.get('devices:remove')(event, identity)
  assert.deepEqual(calls[1], [event.sender, '_monkeyai/devices/remove', identity])
  assert.throws(() => f.handlers.get('devices:remove')(event, { ...identity, machineId: '../other' }), /invalid_device_target/)
  assert.equal(calls.length, 2)
  f.bindings.set(event.sender, target)
  assert.throws(() => f.check('devices:rename', event), /remote_host_unsupported/)
  assert.throws(() => f.check('devices:remove', event), /remote_host_unsupported/)
})

test('rename errors preserve the runtime reason through IPC', async () => {
  const f = fixture(), identity = { serverId: target.serverId, userId: target.userId, machineId: target.machineId }
  f.runtime.accountRuntimeRequest = async () => { throw { data: { reason: 'device_target_changed' } } }
  f.runtime.runtimeReasonError = error => new Error(error.data.reason)
  await assert.rejects(f.handlers.get('devices:rename')({ sender: {} }, identity, '新名字'), /device_target_changed/)
})

test('default selection uses the main workbench while separate windows require the explicit option', async () => {
  const current = fixture(), separate = fixture(), event = { sender: {} }
  await current.handlers.get('devices:open')(event, target.machineId)
  await separate.handlers.get('devices:open')(event, target.machineId, true)
  assert.equal(current.created[0].newWindow, false)
  assert.equal(separate.created[0].newWindow, true)
  current.bindings.set(event.sender, target)
  for (const method of ['devices:list', 'settings:open', 'account:request', 'feedback:capture', 'update:download', 'update:install']) assert.doesNotThrow(() => current.check(method, event))
  assert.throws(() => current.check('workspace:browser:show', event), /remote_host_unsupported/)
})
