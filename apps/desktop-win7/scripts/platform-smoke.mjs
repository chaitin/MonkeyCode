/**
 * [INPUT]: 依赖 Electron 22、平台适配、共享 IPC/更新控制器、设备分区和预览宿主。
 * [OUTPUT]: 验证更新广播、崩溃恢复、工作台移动、设备分区、截图及 PTY。
 * [POS]: G0/P2 原生回归；在现代宿主运行不替代 Win7 目标机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { build } from 'esbuild'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'
import { viteAssets } from './vite-assets.mjs'

const require = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), 'monkeyai-legacy-platform-'))
const source = name => JSON.stringify(resolve(import.meta.dirname, name))
writeFileSync(join(dir, 'ipc-preload.cjs'), `
const { contextBridge, ipcRenderer } = require('electron');
const states = [];
ipcRenderer.on('update:state', (_event, value) => states.push(value.state));
contextBridge.exposeInMainWorld('updateProbe', { check: () => ipcRenderer.invoke('update:check'), states: () => states });
`)
writeFileSync(join(dir, 'entry.ts'), `
import ${source('../src/compat/install.ts')};
import ${source('../src/adapters/install.ts')};
import { platform } from ${source('../src/adapters/platform.ts')};
import { HtmlPreviewHost } from ${source('../../desktop/src/main/html-preview-host.ts')};
import { TerminalHost } from ${source('../../desktop/src/main/terminal-host.ts')};
import { handle, liveWindows, none, rendererAlive } from ${source('../../desktop/src/main/ipc.ts')};
import { createUpdateController } from ${source('../../desktop/src/main/update-controller.ts')};
import { deviceSession } from ${source('../../desktop/src/main/device-session.ts')};
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { app, BrowserWindow, ipcMain, protocol, session } from 'electron';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
app.setPath('userData', join(__dirname, 'profile'));
protocol.registerSchemesAsPrivileged([{scheme:'app',privileges:{standard:true,secure:true,supportFetchAPI:true}},{scheme:'monkeyai-preview',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
app.on('window-all-closed',()=>{});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(test) { const end=Date.now()+7000; while(!test()) { if(Date.now()>end) throw new Error('Native fixture timeout'); await delay(15); } }
let owner,server,terminal,previews,phase='startup';
// 各阶段自身有时间上限（HTML render 的内部 settle 截止 20s + 3 次截图重试），
// 外层只做兜底。30s 会在这个预算走完前先杀进程，报出看不出原因的「timeout: render」。
setTimeout(()=>{console.error('Legacy platform timeout: '+phase);app.exit(2)},60000).unref();
app.whenReady().then(async()=>{
  app.dock?.hide();
  let title='first',requests=0,failedClosed=false;
  server=createServer((req,res)=>{
    if(req.url==='/brand'){requests++;res.setHeader('cache-control','public, max-age=3600');res.end(JSON.stringify({title,cookie:req.headers.cookie??''}));return;}
    if(req.url==='/failure'){res.on('close',()=>{failedClosed=true});res.writeHead(503);res.write('error');return;}
    if(req.url==='/slow')return;
    if(req.url==='/echo'){const chunks=[];req.on('data',chunk=>chunks.push(chunk));req.on('end',()=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({body:Buffer.concat(chunks).toString(),cookie:req.headers.cookie??''}))});return;}
    if(req.url==='/redirect'){res.writeHead(302,{Location:'/alpha'});res.end();return;}
    res.setHeader('content-type','text/html');res.end('<!doctype html><title>'+req.url+'</title><body>fixture '+req.url+'</body>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  await session.defaultSession.cookies.set({url:base,name:'private',value:'fixture'});
  phase='fetch/cache';
  const read=async()=>{const response=await platform.fetch(base+'/brand',{credentials:'omit',cache:'no-store'});return response.json();};
  assert.deepEqual(await read(),{title:'first',cookie:''});title='second';assert.deepEqual(await read(),{title:'second',cookie:''});assert.equal(requests,2);
  phase='cancel response';
  const failure=await platform.fetch(base+'/failure');await failure.body.cancel();await until(()=>failedClosed);
  phase='abort';
  const controller=new AbortController();const waiting=platform.fetch(base+'/slow',{signal:controller.signal});controller.abort();await assert.rejects(waiting);
  phase='redirect';
  assert.equal((await platform.fetch(base+'/redirect')).status,200);
  assert.equal((await platform.fetch(base+'/redirect',{redirect:'manual'})).status,302);
  await assert.rejects(platform.fetch(base+'/redirect',{redirect:'error'}));
  phase='file';
  const file=join(__dirname,'中文 #.js');writeFileSync(file,'window.fixture=true');
  const bytes=await platform.fetch(pathToFileURL(file).href);assert.equal(bytes.headers.get('content-type'),'text/javascript');assert.equal(await bytes.text(),'window.fixture=true');
  await assert.rejects(platform.fetch(pathToFileURL(file+'.missing').href));
  phase='protocol';
  platform.registerAppProtocol('app',request=>new Response('<!doctype html><title>Host</title>',{headers:{'content-type':'text/html'}}));
  owner=new BrowserWindow({show:false,width:800,height:600,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload:join(__dirname,'ipc-preload.cjs')}});
  await owner.loadURL('app://monkeyai');
  phase='update IPC';
  const updater=new EventEmitter();
  updater.checkForUpdates=async()=>{const info={version:'26.1017.2'};updater.emit('update-not-available',info);return {updateInfo:info};};
  const updates=createUpdateController(updater,status=>{for(const window of liveWindows())window.webContents.send('update:state',status);});
  handle('update:check',none,()=>updates.check('manual'));
  for(const recovered of [false,true]){
    if(recovered){
      phase='renderer crash';const gone=once(owner.webContents,'render-process-gone');owner.webContents.forcefullyCrashRenderer();await gone;
      assert.equal(rendererAlive(owner),false);assert.equal(liveWindows().includes(owner),false);
      await owner.loadURL('app://monkeyai');
    }
    const result=await owner.webContents.executeJavaScript('window.updateProbe.check()');assert.equal(result.state,'none');
    assert.equal(rendererAlive(owner),true);
    await delay(50);assert.deepEqual(await owner.webContents.executeJavaScript('window.updateProbe.states()'),['checking','none']);
  }
  updates.dispose();ipcMain.removeHandler('update:check');
  owner.show();app.focus({steal:true});await delay(200);
  phase='workbench';
  const workbench=platform.createWorkbench(-2,owner.id,{sandbox:true,contextIsolation:true,nodeIntegration:false});
  const child=platform.createView(-2,'workbench-preview');
  await workbench.webContents.loadURL(base+'/workbench');
  await workbench.webContents.executeJavaScript('window.draft="keep"');
  child.setBounds({x:30,y:50,width:200,height:140});child.setVisible(true);
  assert.equal(owner.getBrowserViews().length,0);
  workbench.setBounds({x:0,y:0,width:800,height:600});workbench.setVisible(true);
  assert.equal(owner.getBrowserViews().length,2);
  workbench.setVisible(false);child.setVisible(true);assert.equal(owner.getBrowserViews().length,0);
  const popup=new BrowserWindow({show:false,width:800,height:600});
  workbench.move(popup.id);workbench.setVisible(true);
  assert.equal(popup.getBrowserViews().length,2);assert.equal(owner.getBrowserViews().length,0);
  assert.equal(await workbench.webContents.executeJavaScript('window.draft'),'keep');
  workbench.dispose();await until(()=>workbench.webContents.isDestroyed()&&child.webContents.isDestroyed());popup.destroy();
  phase='device partition';
  const device={serverId:'10000000-0000-4000-8000-000000000001',userId:'10000000-0000-4000-8000-000000000002',machineId:'10000000-0000-4000-8000-000000000003',transport:'relay',name:'fixture'};
  const partition=deviceSession('fixture',device,base,__dirname,base);
  const deviceWindow=new BrowserWindow({show:false,webPreferences:{session:partition,sandbox:true,contextIsolation:true}});
  await deviceWindow.loadURL(base+'/device');
  const echoed=await deviceWindow.webContents.executeJavaScript('fetch("/echo",{method:"POST",body:"中文 request",headers:{"content-type":"text/plain"}}).then(r=>r.json())');
  assert.deepEqual(echoed,{body:'中文 request',cookie:''});deviceWindow.destroy();
  phase='view';
  const view=platform.createView(owner.id,'account-a');assert.equal(owner.getBrowserViews().length,0);
  view.setBounds({x:10,y:20,width:320,height:240});view.setVisible(true);assert.equal(owner.getBrowserViews().length,1);
  await view.webContents.loadURL(base+'/alpha');await view.webContents.loadURL(base+'/beta');assert.equal(view.canGoBack(),true);
  const back=once(view.webContents,'did-finish-load');view.goBack();await back;assert.equal(view.webContents.getTitle(),'/alpha');assert.equal(view.canGoForward(),true);
  view.setVisible(false);assert.equal(owner.getBrowserViews().length,0);view.setVisible(true);assert.equal(owner.getBrowserViews().length,1);
  const second=platform.createView(owner.id,'account-b');await view.webContents.session.cookies.set({url:base,name:'account',value:'a'});assert.deepEqual(await second.webContents.session.cookies.get({url:base}),[]);
  phase='frames';
  platform.protectFrames(view.webContents.id,url=>new URL(url).origin===base);
  await view.webContents.executeJavaScript('window.framesDone=false;const frame=document.createElement("iframe");frame.onload=()=>window.framesDone=true;frame.src='+JSON.stringify(base+'/frame')+';document.body.append(frame)');
  await delay(250);assert.equal(await view.webContents.executeJavaScript('document.querySelector("iframe").contentWindow.location.href'),base+'/frame');
  phase='html';
  previews=new HtmlPreviewHost();const url=await previews.create(owner,{accountId:'a',sessionId:'s'},'/test.html','<h1>预览</h1><script>localStorage.setItem("fixture","yes")</script>');
  previews.show(owner,url,{x:0,y:0,width:320,height:240});
  const preview=owner.getBrowserViews().find(item=>item.webContents.getURL()===url);assert.ok(preview);
  assert.equal(await preview.webContents.executeJavaScript('localStorage.getItem("fixture")'),'yes');
  assert.equal(await preview.webContents.executeJavaScript('typeof window.monkeyai + ":" + typeof require'),'undefined:undefined');
  owner.show();owner.focus();
  assert.deepEqual(preview.getBounds(),{x:0,y:0,width:320,height:240});
  await delay(200);
  let captured;for(let attempt=0;attempt<20;attempt++){try{captured=await previews.capture(owner,url);break}catch{await delay(100)}}
  assert.match(captured??'',/^data:image\\/jpeg/);
  phase='render';
  const rendered=await previews.render(owner.id,{accountId:'a',sessionId:'s'},'/render.html','<body style="background:red"><h1>Render</h1></body>',240,160);assert.match(rendered,/^data:image\\/(jpeg|png)/);
  phase='pty';
  terminal=new TerminalHost((_shell,_args,options)=>require('node-pty').spawn(process.platform==='win32'?process.env.COMSPEC:'/bin/sh',[],options),platform.terminalOptions);const events=[];const scope={accountId:'a',sessionId:'s'};
  const tty=terminal.open(scope,owner.id,__dirname,80,24,event=>events.push(event),'fixture');
  terminal.write(scope,owner.id,tty.id,process.platform==='win32'?'echo LEGACY_READY\\r':"printf 'LEGACY_''READY\\\\n'\\r");
  await until(()=>events.some(event=>event.data?.includes('LEGACY_READY')));
  terminal.resize(scope,owner.id,tty.id,90,30);terminal.release();
  phase='dispose';
  const gone=once(view.webContents,'destroyed');view.dispose();await gone;phase='release';second.dispose();previews.release();
  console.log('WIN7_PLATFORM_OK '+JSON.stringify({host:process.platform,electron:process.versions.electron,updateIpc:true,rendererRecovery:true,fetch:true,protocol:true,views:true,workbenches:true,devicePartition:true,history:true,frames:true,preview:true,screenshot:true,pty:true}));
}).then(()=>{terminal?.release();previews?.release();server?.closeAllConnections();server?.close();app.exit(0)}).catch(error=>{console.error(phase,error);app.exit(1)});
`)
try {
  await build({ entryPoints:[join(dir,'entry.ts')],outfile:join(dir,'main.cjs'),bundle:true,platform:'node',format:'cjs',target:'node16.17',external:['electron',require.resolve('node-pty')],nodePaths:[resolve(import.meta.dirname,'../node_modules')],plugins:[viteAssets(),{name:'pty',setup(build){build.onResolve({filter:/^node-pty$/},()=>({path:require.resolve('node-pty'),external:true}))}}],logLevel:'warning' })
  const child=spawn(require('electron'),[join(dir,'main.cjs')],{env:electronEnvironment(),stdio:['ignore','pipe','pipe']})
  let output=''
  child.stdout.on('data',data=>{output+=data;process.stdout.write(data)})
  child.stderr.on('data',data=>{output+=data;process.stderr.write(data)})
  // 必须晚于子进程内的 60s 看门狗，否则杀掉时拿不到它自己打印的阶段名
  const timer=setTimeout(()=>child.kill('SIGKILL'),75_000)
  try { const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)});assert.equal(code,0,output);assert.match(output,/WIN7_PLATFORM_OK/) }
  finally { clearTimeout(timer) }
} finally { rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100}) }
