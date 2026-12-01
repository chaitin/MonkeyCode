/**
 * [INPUT]: 依赖真实 Electron、工作台、运行时监督器、设备 IPC 与隔离账号/进程替身。
 * [OUTPUT]: 验证本机及远程端点、设备查询、访问状态、广播和崩溃后的来源失效。
 * [POS]: 登录后宿主 IPC 回归；真实 frame 不做替身，外部进程与账号不使用用户数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { build } from 'esbuild'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const modern = process.argv.includes('--modern')
const require = createRequire(new URL(modern ? '../../desktop/package.json' : '../package.json', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-runtime-ipc-'))
const source = path => JSON.stringify(resolve(import.meta.dirname, path))
const fixture = 'globalThis.__runtimeFixture'
const stubs = new Map([
  [resolve(import.meta.dirname, '../../desktop/src/main/accounts.ts'), `
    export const currentAccount=()=>${fixture}.account, profileDir=()=>${fixture}.directory, getDataKey=()=> 'test-key';
    export const accountMachineId=()=> '20000000-0000-4000-8000-000000000001';
    export const legacyCredentials=()=>null, dropLegacyCredentials=()=>{}, setAccountChangeListener=()=>{}, setBeforeAccountUpdate=()=>{}, setLogoutHook=()=>{}, setReloadCredentialsHook=()=>{};`],
  [resolve(import.meta.dirname, '../../desktop/src/main/prefs.ts'), `export const machineId=()=> '20000000-0000-4000-8000-000000000001',readPrefs=()=>({});`],
  [resolve(import.meta.dirname, '../../desktop/src/main/runtime-bin.ts'), `export const OHOS_BIN_DIR='/fixture/native',runtimeBin=()=> 'fixture-runtime',engineBin=()=> 'fixture-engine';`],
  [resolve(import.meta.dirname, '../../desktop/src/main/browser/setup.ts'), `export const activateBrowserRuntime=async()=>{},closeBrowserRuntime=()=>{},browserService=()=>null,setBrowserCapabilityListener=()=>{};`],
  [resolve(import.meta.dirname, '../../desktop/src/main/browser/capability.ts'), `export const browserCapability=()=>({});`],
  [resolve(import.meta.dirname, '../../desktop/src/main/logging.ts'), `export const writeLog=()=>{},runtimeOutputLogger=()=>({write(){},flush(){}});`],
])
const childSource = `import {EventEmitter} from 'node:events';
export function spawn(){
  const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.exitCode=null;child.signalCode=null;
  const exit=()=>setImmediate(()=>{if(child.exitCode===null){child.exitCode=0;child.emit('exit',0)}});
  child.stdin=Object.assign(new EventEmitter(),{write(text){${fixture}.init=JSON.parse(text);setImmediate(()=>child.stdout.emit('data',Buffer.from(JSON.stringify({event:'ready',version:'test',port:52011})+'\\n')));return true;},end:exit});
  child.kill=()=>{exit();return true};return child;
}`
const capabilitySource = `export class CapabilityHost {
  constructor(options){${fixture}.notify=options.onDeviceRemoteChanged;}
  connect(){} disconnect(){} refresh(){}
  request(method,params){
    if(method==='_monkeyai/devices/list')return Promise.resolve({supported:true,serverId:${fixture}.serverId,devices:[]});
    if(method==='_monkeyai/devices/connect')return Promise.resolve({machineId:params.machineId,connectionId:'40000000-0000-4000-8000-000000000001',version:1,token:'a'.repeat(43),remainingMs:300000,scopes:['session:read','session:control'],httpBase:'http://127.0.0.1/api/v1/endpoints/'+params.machineId+'/proxy/'});
    return Promise.resolve({enabled:false,state:'disabled'});
  }
}`
writeFileSync(join(directory, 'preload.cjs'), `const {contextBridge,ipcRenderer}=require('electron');let changes=0;ipcRenderer.on('device:remote:changed',()=>changes++);contextBridge.exposeInMainWorld('probe',{call:(method)=>ipcRenderer.invoke(method),changes:()=>changes});`)
writeFileSync(join(directory, 'entry.ts'), `
${modern ? `import {installDesktopPlatform} from ${source('../../desktop/src/platform/index.ts')};import {modernPlatform as platform} from ${source('../../desktop/src/platform/modern.ts')};installDesktopPlatform(platform);` : `import ${source('../src/compat/install.ts')};import ${source('../src/adapters/install.ts')};import {platform} from ${source('../src/adapters/platform.ts')};`}
import {app,BrowserWindow,protocol} from 'electron';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {DeviceWorkbench} from ${source('../../desktop/src/main/device-workbench.ts')};
import {handle,none,rendererAlive} from ${source('../../desktop/src/main/ipc.ts')};
import {setupDeviceAccess} from ${source('../../desktop/src/main/device-access.ts')};
import * as runtime from ${source('../../desktop/src/main/runtime.ts')};
app.setPath('userData',${JSON.stringify(join(directory, 'profile'))});
protocol.registerSchemesAsPrivileged([{scheme:'app',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
app.on('window-all-closed',()=>{});
${fixture}={directory:${JSON.stringify(directory)},serverId:'10000000-0000-4000-8000-000000000001',account:{id:'10000000-0000-4000-8000-000000000002',user:{id:'10000000-0000-4000-8000-000000000002'},server:{url:'http://127.0.0.1',kind:'private'}}};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async predicate=>{const end=Date.now()+5000;while(!await predicate()){if(Date.now()>end)throw Error('runtime IPC timeout');await pause(20)}};
app.whenReady().then(async()=>{
  app.dock?.hide();
  platform.registerAppProtocol('app',()=>new Response('<!doctype html><title>Runtime IPC</title><body>Runtime IPC fixture</body>',{headers:{'content-type':'text/html'}}));
  const window=new BrowserWindow({show:false,width:800,height:600,webPreferences:{sandbox:true,contextIsolation:true}});
  const preferences={sandbox:true,contextIsolation:true,nodeIntegration:false,preload:${JSON.stringify(join(directory, 'preload.cjs'))}};
  const local=new DeviceWorkbench(window,preferences,()=>{},'Local',true);
  const remote=new DeviceWorkbench(window,preferences,()=>{},'Remote');
  setupDeviceAccess();runtime.setupRuntime({webOrigin:'app://monkeyai',WebSocket:platform.WebSocket,browserControl:false});
  handle('devices:list',none,event=>runtime.runtimeDevices(event.sender));
  try {
    local.setVisible(true);await local.webContents.loadURL('app://monkeyai/local');
    if(!${modern})assert.equal(local.webContents.mainFrame.isDestroyed,undefined);
    const call=(owner,method)=>owner.webContents.executeJavaScript('probe.call('+JSON.stringify(method)+')');
    const endpoint=await call(local,'runtime:endpoint');assert.equal(endpoint.token,${fixture}.init.token);
    assert.equal((await call(local,'devices:list')).supported,true);
    assert.equal((await call(local,'device:remote:status')).state,'disabled');
    ${fixture}.notify();await until(async()=>await local.webContents.executeJavaScript('probe.changes()')===1);
    const target={serverId:${fixture}.serverId,userId:${fixture}.account.id,machineId:'30000000-0000-4000-8000-000000000001',transport:'relay',name:'Remote'};
    runtime.bindRuntimeTarget(remote.webContents,target);await remote.webContents.loadURL('app://monkeyai/remote');
    const relay=await call(remote,'runtime:endpoint');assert.equal(relay.target.machineId,target.machineId);
    assert.equal((await call(remote,'devices:list')).supported,true);
    const scope=runtime.captureRemoteRuntime(remote.webContents);assert.equal((await scope.endpoint()).token,relay.token);
    const gone=once(remote.webContents,'render-process-gone');remote.webContents.forcefullyCrashRenderer();await gone;
    assert.equal(rendererAlive(remote),false);assert.throws(scope.assertCurrent,/invalid_sender/,'during renderer crash');
    await remote.webContents.loadURL('app://monkeyai/remote');assert.equal(rendererAlive(remote),true);
    assert.throws(scope.assertCurrent,/invalid_sender/,'after renderer reload');assert.equal((await call(remote,'runtime:endpoint')).token,relay.token);
    console.log('RUNTIME_IPC_OK '+JSON.stringify({electron:process.versions.electron,host:process.platform,localEndpoint:true,remoteEndpoint:true,directory:true,remoteStatus:true,broadcast:true,crashRecovery:true}));
  } finally {
    await runtime.stopRuntime();
    const destroyed=[local,remote].filter(value=>!value.webContents.isDestroyed()).map(value=>once(value.webContents,'destroyed'));
    local.dispose();remote.dispose();await Promise.all(destroyed);
  }
}).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1)});
`)

try {
  await build({ entryPoints: [join(directory, 'entry.ts')], outfile: join(directory, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', target: modern ? 'node22' : 'node16.17', external: ['electron'], logLevel: 'warning', plugins: [{ name: 'runtime-boundaries', setup(build) {
    build.onResolve({ filter: /^node:child_process$/ }, args => args.importer.replaceAll('\\', '/').endsWith('/main/runtime.ts') ? { path: 'child', namespace: 'fixture' } : undefined)
    build.onResolve({ filter: /^@monkeyai\/capability-kit$/ }, () => ({ path: 'capability', namespace: 'fixture' }))
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'child' ? childSource : capabilitySource, loader: 'ts' }))
    build.onLoad({ filter: /\.ts$/ }, args => stubs.has(args.path) ? { contents: stubs.get(args.path), loader: 'ts' } : undefined)
  } }] })
  const child = spawn(require('electron'), [join(directory, 'main.cjs')], { env: electronEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', data => { output += data; process.stdout.write(data) })
  child.stderr.on('data', data => { output += data; process.stderr.write(data) })
  const deadline = setTimeout(() => child.kill('SIGKILL'), 30_000)
  try {
    const result = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve({ code, signal })) })
    assert.equal(result.code, 0, JSON.stringify(result) + '\n' + output)
    assert.match(output, /RUNTIME_IPC_OK/)
    assert.doesNotMatch(output, /isDestroyed is not a function/)
  } finally { clearTimeout(deadline) }
} finally { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) }
