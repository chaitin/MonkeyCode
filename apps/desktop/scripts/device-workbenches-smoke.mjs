/**
 * [INPUT]: 依赖真实 Electron、现代平台、工作台协调器、IPC 与隔离的临时 profile。
 * [OUTPUT]: 验证设置打开与返回、页面移动、存储和 IPC 隔离；可选 macOS 原生鼠标点击。
 * [POS]: 原生工作台冒烟；不读取用户账号，不连接正式 runtime 或服务端。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { writeModernPlatform } from './modern-platform-fixture.mjs'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { ErrorCode } from '@monkeyai/protocol'
import { electronBinary, electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'

const require = createRequire(import.meta.url), ts = require('typescript')
const sources = Object.fromEntries(['ipc', 'device-workbench', 'device-workbenches', 'window-visibility'].map(name => [name, ts.transpileModule(readFileSync(new URL(`../src/main/${name}.ts`, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText]))
const dir = mkdtempSync(join(tmpdir(), 'monkeyai-device-workbenches-'))
writeModernPlatform(dir)
const nativeMouse = process.env.MONKEYAI_TEST_NATIVE_MOUSE === '1'
if (nativeMouse) {
  if (process.platform !== 'darwin') throw new Error('Native mouse smoke currently requires macOS')
  writeFileSync(join(dir, 'click.swift'), `import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
let pid = pid_t(CommandLine.arguments[1])!
guard AXIsProcessTrusted(), CGPreflightPostEventAccess(), NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { exit(2) }
let point = CGPoint(x: Double(CommandLine.arguments[2])!, y: Double(CommandLine.arguments[3])!)
let previous = CGEvent(source: nil)?.location
for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
  let event = CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: point, mouseButton: .left)!
  event.setIntegerValueField(.mouseEventClickState, value: 1)
  event.post(tap: .cghidEventTap)
  Thread.sleep(forTimeInterval: 0.04)
}
if let previous { CGWarpMouseCursorPosition(previous) }
`)
  const compiled = spawnSync('swiftc', [join(dir, 'click.swift'), '-o', join(dir, 'click')], { encoding: 'utf8', timeout: 30_000 })
  if (compiled.status !== 0) throw new Error(compiled.stderr || 'Native mouse helper compilation failed')
}
writeFileSync(join(dir, 'preload.cjs'), `const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('probe',()=>ipcRenderer.invoke('workbench:probe'));
contextBridge.exposeInMainWorld('appSettings',{open:()=>ipcRenderer.invoke('settings:open'),closed:()=>ipcRenderer.invoke('settings:closed'),onOpen:callback=>ipcRenderer.on('settings:open',()=>callback())});
`)
const html = `<!doctype html><html><body>
<input id="draft"><div id="page">workbench</div>
<button id="settings" style="position:absolute;left:40px;top:80px;width:160px;height:50px" onclick="if(new URLSearchParams(location.search).has('remote'))appSettings.open();else document.getElementById('settings-dialog').showModal()">Settings</button>
<dialog id="settings-dialog"><p>Application settings</p><button id="settings-close" onclick="document.getElementById('settings-dialog').close();appSettings.closed()">Close settings</button></dialog>
<script>appSettings.onOpen(()=>document.getElementById('settings-dialog').showModal())</script>
</body></html>`
writeFileSync(join(dir, 'main.cjs'), `
const assert = require('node:assert/strict');
const electron = require('electron');
const {app,BrowserWindow,WebContentsView,session} = electron;
const platform = require('./platform.cjs');platform.installDesktopPlatform(require('./platform-modern.cjs').modernPlatform);
const {createServer} = require('node:http');
app.setPath('userData', ${JSON.stringify(join(dir, 'profile'))});
const sources = ${JSON.stringify(sources)}, modules = new Map();
function load(name) {
  if(modules.has(name))return modules.get(name);
  const m={exports:{}};
  new Function('require','exports','module',sources[name])(id=>id==='electron'?electron:id==='../platform'?platform:id==='@monkeyai/protocol'?{ErrorCode:${JSON.stringify(ErrorCode)},deviceKey:v=>JSON.stringify([v.serverId,v.userId,v.machineId])}:id.startsWith('./')?load(id.slice(2)):require(id),m.exports,m);
  modules.set(name,m.exports);return m.exports;
}
app.whenReady().then(async()=>{
  if(!${nativeMouse})app.dock?.hide();
  const server=createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end(${JSON.stringify(html)});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port;
  const windows=[], pages=[], loads=[];
  const makeWindow=()=>{const win=new BrowserWindow({show:false,x:110,y:110,width:700,height:450,title:'MonkeyAI workbench test',titleBarStyle:'hidden',titleBarOverlay:true,webPreferences:{sandbox:true,contextIsolation:true}});windows.push(win);return win;};
  const {DeviceWorkbench}=load('device-workbench'),{DeviceWorkbenches}=load('device-workbenches'),ipc=load('ipc');
  const main=makeWindow();let manager;
  const applicationPreferences={sandbox:true,contextIsolation:true,preload:${JSON.stringify(join(dir, 'preload.cjs'))}};
  const local=new DeviceWorkbench(main,applicationPreferences,value=>manager.activate(value),undefined,true);
  const target={serverId:'server',userId:'user',machineId:'win',transport:'relay',name:'Windows'};
  manager=new DeviceWorkbenches({local:()=>local,window:makeWindow,page:(window,target)=>{
    const preferences={session:session.fromPartition('persist:workbench-'+target.machineId),sandbox:true,contextIsolation:true,preload:${JSON.stringify(join(dir, 'preload.cjs'))}};
    const page=new DeviceWorkbench(window,preferences,value=>manager.activate(value),target.name);
    pages.push(page);loads.push(page.webContents.loadURL(url+'?remote=1'));return page;
  }});
  ipc.handle('workbench:probe',ipc.none,event=>({owner:ipc.trustedWorkspace(event).id,window:ipc.trustedWindow(event).id}));
  ipc.handle('settings:open',ipc.none,event=>manager.openSettings(event.sender,'appearance'));
  ipc.handle('settings:closed',ipc.none,event=>manager.closeSettings(event.sender));
  const tick=()=>new Promise(resolve=>setTimeout(resolve,180));
  async function click(owner,selector){
    if(${nativeMouse}){
      const window=owner.nativeWindow();window.setAlwaysOnTop(true);manager.activate(owner);app.focus({steal:true});await tick();
      const point=await owner.webContents.executeJavaScript('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()');
      const bounds=window.getContentBounds();
      const {spawn}=require('node:child_process');
      await new Promise((resolve,reject)=>{const child=spawn(${JSON.stringify(join(dir, 'click'))},[String(process.pid),String(bounds.x+point.x),String(bounds.y+point.y)]);child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('Native mouse unavailable: '+code)))});
      window.setAlwaysOnTop(false);
    }else await owner.webContents.executeJavaScript('document.querySelector('+JSON.stringify(selector)+').click()');
    await tick();
  }
  try {
    await local.webContents.loadURL(url);manager.activate(local);
    assert.equal(main.contentView.children[0].children[0].webContents,local.webContents,'the application renderer must be inside the hit-tested container');
    await click(local,'#settings');
    assert.equal(await local.webContents.executeJavaScript('document.querySelector("dialog").open'),true,'local settings must open from a click');
    await click(local,'#settings-close');
    await local.webContents.executeJavaScript("localStorage.setItem('device','mac');document.querySelector('#draft').value='mac draft'");
    manager.open(target,false);await Promise.all(loads);
    const win=pages[0], frame=win.webContents.mainFrame.routingId;
    await win.webContents.executeJavaScript("localStorage.setItem('device','win');document.querySelector('#draft').value='win draft'");
    await win.webContents.executeJavaScript("new Promise((resolve,reject)=>{const r=indexedDB.open('monkeyai-operations',1);r.onupgradeneeded=()=>r.result.createObjectStore('pending');r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result,t=db.transaction('pending','readwrite');t.objectStore('pending').put({operationId:'pending-win'},'operation');t.oncomplete=()=>{db.close();resolve(true)}}})");
    manager.open({...target,machineId:'linux',name:'Linux'},false);await Promise.all(loads);
    assert.equal(await pages[1].webContents.executeJavaScript("localStorage.getItem('device')"),null);
    manager.open(target,false);
    assert.equal(pages.length,2);assert.equal(windows.length,1);
    assert.equal(win.webContents.mainFrame.routingId,frame);
    assert.equal(await win.webContents.executeJavaScript("document.querySelector('#draft').value"),'win draft');
    assert.equal(await local.webContents.executeJavaScript("localStorage.getItem('device')"),'mac');
    manager.open(target,true);
    assert.equal(win.webContents.mainFrame.routingId,frame);
    assert.deepEqual(await win.webContents.executeJavaScript('probe()'),{owner:win.id,window:windows[1].id});
    manager.open(target,false);
    assert.equal(windows[1].isDestroyed(),true);
    assert.deepEqual(await win.webContents.executeJavaScript('probe()'),{owner:win.id,window:main.id});
    await click(win,'#settings');assert.equal(local.isVisible(),true);
    assert.equal(await local.webContents.executeJavaScript('document.querySelector("dialog").open'),true,'remote settings must open on the application page');
    await click(local,'#settings-close');assert.equal(win.isVisible(),true);
    const unknown=new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true,preload:${JSON.stringify(join(dir, 'preload.cjs'))}}});
    main.contentView.addChildView(unknown);await unknown.webContents.loadURL(url);
    await assert.rejects(unknown.webContents.executeJavaScript('probe()'),/invalid_sender/);
    unknown.webContents.close();main.contentView.removeChildView(unknown);
    const closed = new Promise(resolve=>win.webContents.once('destroyed',resolve));
    manager.clear();await closed;assert.equal(win.webContents.isDestroyed(),true);
    manager.open(target,false);await Promise.all(loads);
    const reopened=pages.at(-1);
    assert.equal(await reopened.webContents.executeJavaScript("localStorage.getItem('device')"),'win');
    const operation=await reopened.webContents.executeJavaScript("new Promise((resolve,reject)=>{const r=indexedDB.open('monkeyai-operations',1);r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result,q=db.transaction('pending').objectStore('pending').get('operation');q.onsuccess=()=>{db.close();resolve(q.result)}}})");
    assert.equal(operation.operationId,'pending-win');
    process.stdout.write('工作台原生冒烟通过：${nativeMouse ? '真实鼠标点击、' : ''}本机设置、远程设置往返、页面移动、存储恢复和 IPC 隔离\\n');
  } finally {manager.clear();for(const win of windows)if(!win.isDestroyed())win.destroy();server.closeAllConnections();server.close();}
}).then(()=>app.exit(0)).catch(error=>{process.stderr.write(String(error.stack||error)+'\\n');app.exit(1);});
`)

try {
  const child = spawn(electronBinary(), electronSmokeArguments(join(dir, 'main.cjs')), { env: electronEnvironment(), stdio: 'inherit' })
  const timer = setTimeout(() => child.kill(), 45_000)
  try {
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve) })
    if (code !== 0) throw new Error(`Workbench smoke exited with ${code}`)
  } finally { clearTimeout(timer) }
} finally { rmSync(dir, { recursive: true, force: true }) }
