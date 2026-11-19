/**
 * [INPUT]: 真实 Electron、生产 BrowserHost/原生批注视图、React 组件与动态 Canvas。
 * [OUTPUT]: 记录实际视口遮挡来源，验证工具条截图写入真实剪贴板、不遮挡网页的剪贴板复制成功提示及未发送编号和输入持续可见、统一点选/拖选、空格与编号放行、属性草稿恢复、失效目标重选及明确发送门禁。
 * [POS]: --space 单独验证工具栏返回选取区接回键盘、空格点击及松开恢复，编辑中不抢焦点；--edit 单独验证编号重开、附件返回原标签编辑、弹窗退场门禁、窄窗输入和删除同步，使用不可聚焦验收窗口避免真实键盘干扰，不依赖系统前台焦点。隔离 profile 与回环网页；不访问用户会话，不调用模型；--legacy 使用正式兼容构建与 CSS 转换验证 Electron 22；--display 单独验证就绪、提示关闭、顶层弹窗及独立编号；附加 --capture 直接开启批注，只聚焦截图路径，不检查入口悬浮提示，不冒充系统焦点验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { electronBinary, electronEnvironment } from './electron-environment.mjs'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
const root = fileURLToPath(new URL('../../..',import.meta.url))
const legacy = process.argv.includes('--legacy')
const editOnly = process.argv.includes('--edit')
const spaceOnly = process.argv.includes('--space')
const display = process.argv.includes('--display') || editOnly
const captureOnly = process.argv.includes('--capture')
const pendingImages = new Set()
const webRequire = createRequire(join(root,'apps/web/package.json'))
const { _electron } = webRequire('playwright')
const sharp = createRequire(new URL('../package.json',import.meta.url))('sharp')
const { createServer, build: buildWeb, preview } = await import(pathToFileURL(webRequire.resolve('vite')).href)
const { build } = createRequire(join(root,'apps/browser-extension/package.json'))('esbuild')
const directory = mkdtempSync(join(tmpdir(),'monkeyai-annotation-'))
const output = process.env.MONKEYAI_ANNOTATION_OUTPUT || join(root,'.cache/browser-annotation-smoke'+(legacy ? '-legacy' : ''))
mkdirSync(output,{recursive:true})
const fixture = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>项目概览</title><style>*{box-sizing:border-box}body{margin:0;background:#f6f8fb;color:#172337;font:15px system-ui;min-height:1600px}header{height:68px;background:white;border-bottom:1px solid #e8edf4;padding:22px 30px;font-weight:650}main{padding:30px}h1{font-size:26px;margin:0 0 8px}.hint{color:#7b8799}section{display:flex;gap:18px;margin:24px 0}article{background:white;border:1px solid #e7ecf3;border-radius:16px;padding:20px;flex:1}strong{font-size:27px;display:block;margin-top:12px}button{background:#ff7651;color:white;border:0;border-radius:10px;padding:14px 26px;font-size:15px;cursor:pointer}.panel{background:white;border:1px solid #e7ecf3;border-radius:16px;padding:22px}canvas{display:block;width:100%;height:190px;margin:20px 0;border-radius:12px}input{padding:9px;border:1px solid #ddd;border-radius:6px}</style><header>工作空间　 /　 项目概览<button id="space-action" style="float:right;padding:3px 8px;font-size:12px" onclick="window.spaceClicks++">网页交互</button></header><main><h1>让每一个想法，有序发生</h1><div class="hint">连续批注不会重载网页，也不会暂停动画。</div><section><article>进行中项目<strong id="counter">12</strong></article><article>本周已完成<strong id="property-target" style="font-family:Arial Narrow;color:rgb(25,95,75);font-size:24.8px">000</strong></article></section><div class="panel"><input id="draft" value="网站里的未保存内容"><canvas id="canvas" width="700" height="190"></canvas><button id="action" onclick="window.clicks++">创建新项目</button></div></main><script>window.clicks=0;window.spaceClicks=0;window.documentIdentity=crypto.randomUUID();window.framesDrawn=0;function draw(){const c=document.querySelector("canvas"),x=c.getContext("2d");window.framesDrawn++;x.fillStyle="#253e64";x.fillRect(0,0,c.width,c.height);x.fillStyle="#ff9b71";x.beginPath();x.arc(50+(window.framesDrawn*3)%600,95,27,0,7);x.fill();x.fillStyle="white";x.font="18px sans-serif";x.fillText("Canvas animation "+window.framesDrawn,24,35);document.querySelector("#counter").textContent=String(window.framesDrawn);requestAnimationFrame(draw)}draw()</script></html>'
const fixtureServer=s=>{
  s.middlewares.use('/annotation-slow-image',(_req,res)=>{pendingImages.add(res);res.on('close',()=>pendingImages.delete(res))})
  s.middlewares.use('/annotation-fixture',(_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(display?fixture.replace('<main>','<img src="/annotation-slow-image" width="1" height="1"><main>'):fixture)})
}
const config={root:join(root,'apps/web'),configFile:join(root,'apps/web/vite.config.ts'),cacheDir:join(directory,'vite'),logLevel:'error',plugins:[{name:'annotation-fixture',configureServer:fixtureServer,configurePreviewServer:fixtureServer}]}
let server
if(legacy){
  const outDir=join(directory,'dist-win7')
  await buildWeb({...config,mode:'win7',build:{outDir,cssCodeSplit:false,reportCompressedSize:false,rollupOptions:{input:join(root,'apps/web/test/browser-annotation-preview.html')}}})
  await buildWin7Css(outDir,{reportFile:join(directory,'win7-css.json'),pages:['test/browser-annotation-preview.html']})
  server=await preview({...config,build:{outDir},preview:{host:'127.0.0.1',port:0}})
}else{
  server=await createServer({...config,server:{host:'127.0.0.1',port:0}})
  await server.listen()
}
const origin = server.resolvedUrls.local[0]
writeFileSync(join(directory,'preload.cjs'),`
const {contextBridge,ipcRenderer}=require('electron');
const subscribe=(channel,listener)=>{const handle=(_event,value)=>listener(value);ipcRenderer.on(channel,handle);return()=>ipcRenderer.removeListener(channel,handle)};
const browser=Object.fromEntries(['restore','show','hide','navigate','action','capture','close','annotate','syncAnnotations','pickAnnotation','captureAnnotation','cancelAnnotation','markAnnotations','saveAnnotation'].map(name=>[name,(...args)=>ipcRenderer.invoke('annotation-test:browser',name,...args)]));
browser.onState=listener=>subscribe('workspace:browser:state',listener);browser.onFocusAddress=()=>()=>{};
browser.onAnnotationMarker=listener=>subscribe('workspace:browser:annotation-marker',listener);
browser.onAnnotationEvent=listener=>subscribe('workspace:browser:annotation-event',listener);
contextBridge.exposeInMainWorld('annotationTest',{browser,reportNativeViewport:report=>ipcRenderer.invoke('annotation-test:viewport-report',report),submit:files=>ipcRenderer.invoke('annotation-test:submit',files),previewAttachment:uri=>ipcRenderer.invoke('annotation-test:preview',uri)});
`)
const entry = `
import {app,BrowserWindow,ipcMain} from 'electron'
import {readFile,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join,resolve,sep} from 'node:path'
import {BrowserHost} from ${JSON.stringify(join(root,'apps/desktop/src/main/browser-host.ts'))}
import {browserDebugger} from ${JSON.stringify(join(root,'apps/desktop/src/main/browser/debugger-session.ts'))}
import {BrowserAnnotationFiles} from ${JSON.stringify(join(root,'apps/desktop/src/main/browser/annotations.ts'))}
import {installDesktopPlatform} from ${JSON.stringify(join(root,'apps/desktop/src/platform/index.ts'))}
import {${legacy ? 'platform' : 'modernPlatform'} as platform} from ${JSON.stringify(join(root,legacy ? 'apps/desktop-win7/src/adapters/platform.ts' : 'apps/desktop/src/platform/modern.ts'))}
app.setName('网页批注隔离验收');app.setPath('userData',join(${JSON.stringify(directory)},'profile'))
installDesktopPlatform({...platform,createView(...args){
 const view=platform.createView(...args),setVisible=view.setVisible.bind(view)
 view.annotationSmokeVisible=false
 view.setVisible=visible=>{setVisible(visible);view.annotationSmokeVisible=visible}
 return view
}})
app.whenReady().then(async()=>{
 const win=new BrowserWindow({width:1440,height:960,show:true,focusable:${!editOnly},webPreferences:{preload:join(${JSON.stringify(directory)},'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}})
 const files=new BrowserAnnotationFiles(()=>join(${JSON.stringify(directory)},'assets'))
 const browser=new BrowserHost({workspace:async()=>${JSON.stringify(directory)},locale:()=> 'zh-CN',storeAnnotationCapture:async(scope,capture)=>{if(state.holdCapture)await new Promise(resolve=>{state.resumeCapture=resolve});return files.capture(scope,capture)}})
 const scope={accountId:'annotation-test',sessionId:'annotation-session',tabId:'main'}
 const state={browser,win,scope,files,events:[],viewportReports:[],keys:[],navigations:0,saved:[],submits:[],failSave:false,failSubmit:false,capture:async path=>writeFile(path,(await win.capturePage()).toPNG())}
 const send=win.webContents.send.bind(win.webContents)
 win.webContents.send=(channel,value)=>{if(channel==='workspace:browser:annotation-event')state.events.push({event:value.type,active:value.active,ids:value.ids});return send(channel,value)}
 ipcMain.handle('annotation-test:browser',async(event,name,target,...args)=>{
   if(event.sender!==win.webContents||target.accountId!==scope.accountId||target.sessionId!==scope.sessionId)throw new Error('测试归属错误')
   if(!['show','capture','syncAnnotations'].includes(name))state.events.push({call:name,command:args[0]?.type,region:args[0]?.region})
   if(name==='saveAnnotation'){
     if(state.failSave){state.failSave=false;throw new Error('烟测注入：磁盘保存失败')}
     const file=await files.save(target,...args);state.saved.push(file);return file
   }
   return browser[name](win,target,...args)
 })
 ipcMain.handle('annotation-test:viewport-report',(event,report)=>{if(event.sender!==win.webContents)throw new Error('测试归属错误');state.viewportReports.push(report)})
 ipcMain.handle('annotation-test:submit',(event,files)=>{
   if(event.sender!==win.webContents)throw new Error('测试归属错误')
   if(state.failSubmit){state.failSubmit=false;throw new Error('烟测注入：消息发送失败')}
   state.submits.push(files)
 })
 ipcMain.handle('annotation-test:preview',async(event,uri)=>{
   const path=fileURLToPath(uri)
   if(event.sender!==win.webContents||!resolve(path).startsWith(resolve(${JSON.stringify(directory)})+sep))throw new Error('测试路径越界')
   return {kind:'image',dataUrl:'data:image/png;base64,'+(await readFile(path)).toString('base64')}
 })
 globalThis.annotationSmoke=state
 await win.loadURL(${JSON.stringify(new URL('/test/browser-annotation-preview.html',origin).href)})
 const c=browser.contents(win,scope)
 ${display ? 'state.releaseObserve=browserDebugger(c)' : ''}
 c.on('did-start-navigation',(...args)=>{if(args[0].isMainFrame??args[3])state.navigations++})
 c.on('before-input-event',(_event,input)=>state.keys.push({type:input.type,key:input.key,code:input.code}))
})
`
await build({stdin:{contents:entry,resolveDir:root,sourcefile:'annotation-smoke-main.ts',loader:'ts'},outfile:join(directory,'main.cjs'),bundle:true,platform:'node',format:'cjs',target:legacy?'node16':'node22',external:['electron']})
async function waitFor(read,accept=value=>Boolean(value),label='状态变化') {
  let value
  for(let start=Date.now();Date.now()-start<15000;){
    value=await read()
    if(accept(value))return value
    await new Promise(resolve=>setTimeout(resolve,30))
  }
  throw new Error(label+'等待超时：'+JSON.stringify(value))
}
let app,page
try {
  const executablePath=legacy?createRequire(join(root,'apps/desktop-win7/package.json'))('electron'):electronBinary()
  app=await _electron.launch({executablePath,args:[join(directory,'main.cjs')],env:electronEnvironment(),timeout:30000})
  page=await app.firstWindow()
  const errors=[];page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(15000)
  const website=expression=>app.evaluate(async(_electron,{code,display})=>{
    const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
    if(!display)return c.executeJavaScript(code)
    const result=await c.debugger.sendCommand('Runtime.evaluate',{expression:code,returnByValue:true,awaitPromise:true})
    if(result.exceptionDetails)throw new Error(result.exceptionDetails.text)
    return result.result.value
  },{code:expression,display})
  const state=()=>app.evaluate(()=>{
    const s=globalThis.annotationSmoke,p=[...s.browser.pages.values()][0],a=p?.annotations
    return {documentReady:p?.state.documentReady,loading:p?.state.loading,active:a?.active,paused:a?.runtime.paused,pending:Boolean(a?.pending),editing:Boolean(a?.current),picking:Boolean(a?.runtime.pending),count:a?.count(),nativeVisible:p?.nativeVisible,editorVisible:a?.editor?.view.annotationSmokeVisible,pinVisible:a?.pin?.view.annotationSmokeVisible,toolbarVisible:a?.toolbar?.view.annotationSmokeVisible,navigations:s.navigations,submits:s.submits.length,saved:s.saved.map(file=>({uri:file.uri,annotation:file.browserAnnotation})),point:a?.current?.capture.point,rect:a?.current?.capture.rect,number:a?.current?.number,editorBounds:a?.editorBounds(),bounds:p?.annotationBounds}
  })
  // 原生视图不在主页面截图中；组合实际 WebContents 的捕获，仅供界面验收，不冒充系统屏幕截图。
  const screenshot=async name=>{
    const snapshot=await app.evaluate(async(_electron,{legacy,details})=>{
      const s=globalThis.annotationSmoke,p=[...s.browser.pages.values()][0],a=p?.annotations
      const image=await s.win.webContents.capturePage(),layers=[]
      const add=async(view,bounds,trusted=false)=>{
        const image=await view.withFrameCapture(async()=>{
          // 旧内核在首次改尺寸后可能仍返回旧帧；只等待可信浮层，不等待网页资源加载。
          if(legacy&&trusted)await view.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
          return view.webContents.capturePage()
        })
        const geometry=details&&trusted?await view.webContents.executeJavaScript('(()=>{const r=document.querySelector(".shell").getBoundingClientRect();return{width:innerWidth,height:innerHeight,dpr:devicePixelRatio,rect:{x:r.x,y:r.y,width:r.width,height:r.height}}})()'):undefined
        layers.push({bounds,size:image.getSize(),geometry,png:image.toPNG().toString('base64')})
      }
      if(p?.nativeVisible){
        await add(p.view,p.annotationBounds)
        if(a?.active&&a.visible){
          await add(a.toolbar.view,a.toolbarBounds(),true)
          if(a.current&&a.pin&&!a.hidden&&!a.comparing&&!a.runtime.isPaused)await add(a.pin.view,a.pinBounds(),true)
          if(a.current)await add(a.editor.view,a.editorBounds(),true)
        }
      }
      return {base:image.toPNG().toString('base64'),layers}
    },{legacy,details:process.env.MONKEYAI_ANNOTATION_CAPTURE_DETAILS==='1'})
    if(process.env.MONKEYAI_ANNOTATION_CAPTURE_DETAILS==='1'){
      const details=[]
      for(let i=0;i<snapshot.layers.length;i++){
        const {png,...layer}=snapshot.layers[i],bytes=Buffer.from(png,'base64')
        writeFileSync(join(output,name+'.layer-'+i+'.png'),bytes)
        details.push({...layer,png:await sharp(bytes).metadata()})
      }
      writeFileSync(join(output,name+'.json'),JSON.stringify(details,null,2))
    }
    const layers=await Promise.all(snapshot.layers.map(async layer=>({input:await sharp(Buffer.from(layer.png,'base64')).resize(layer.bounds.width,layer.bounds.height).png().toBuffer(),left:layer.bounds.x,top:layer.bounds.y})))
    await sharp(Buffer.from(snapshot.base,'base64')).composite(layers).png().toFile(join(output,name))
  }
  const surface=(kind,expression)=>app.evaluate(async(_electron,{kind,expression})=>{
    const s=globalThis.annotationSmoke,c=[...s.browser.pages.values()][0]?.annotations?.[kind]?.view.webContents
    return c&&!c.isDestroyed()?c.executeJavaScript(expression):null
  },{kind,expression})
  const clickSurface=async(kind,action)=>{
    const point=await waitFor(()=>app.evaluate(async(_electron,{kind,action})=>{
      const s=globalThis.annotationSmoke,c=[...s.browser.pages.values()][0].annotations[kind].view.webContents
      const selector=JSON.stringify('[data-action="'+action+'"]')
      return c.executeJavaScript('(()=>{const e=document.querySelector('+selector+');if(!e||e.disabled||e.hidden)return null;const r=e.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),ready:r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth}})()')
    },{kind,action}),p=>p?.ready,'原生按钮 '+action+' 完整显示')
    await app.evaluate(async(_electron,{kind,point,display})=>{
      const s=globalThis.annotationSmoke,c=[...s.browser.pages.values()][0].annotations[kind].view.webContents,r={x:point.x,y:point.y}
      if(display){
        await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',...r,button:'left',buttons:1,clickCount:1})
        await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',...r,button:'left',buttons:0,clickCount:1})
      }else{
        c.sendInputEvent({type:'mouseDown',...r,button:'left',clickCount:1});c.sendInputEvent({type:'mouseUp',...r,button:'left',clickCount:1})
      }
    },{kind,point,display})
  }
  const typeText=async text=>{await app.evaluate(async(_electron,text)=>{
    const s=globalThis.annotationSmoke,c=[...s.browser.pages.values()][0].annotations.editor.view.webContents
    await c.executeJavaScript('document.querySelector("textarea").focus()');c.focus()
    await c.executeJavaScript('document.querySelector("textarea").select()')
    await c.insertText(text)
  },text);await waitFor(()=>surface('editor','document.querySelector("textarea").value'),value=>value===text,'原生输入完成')}
  const typeProperty=async(key,value)=>{
    await app.evaluate(async(_electron,{key,value})=>{
      const s=globalThis.annotationSmoke,c=[...s.browser.pages.values()][0].annotations.editor.view.webContents
      const selector=JSON.stringify('[data-property="'+key+'"]')
      await c.executeJavaScript('(()=>{const e=document.querySelector('+selector+');e.scrollIntoView({block:"nearest"});e.focus();e.select()})()')
      c.focus();await c.insertText(value)
      c.sendInputEvent({type:'keyDown',keyCode:'Tab'});c.sendInputEvent({type:'keyUp',keyCode:'Tab'})
    },{key,value})
  }
  const selectProperty=async(key,value)=>{
    await app.evaluate(async(_electron,{key,value})=>{
      const s=globalThis.annotationSmoke,c=[...s.browser.pages.values()][0].annotations.editor.view.webContents
      const index=await c.executeJavaScript('(()=>{const e=document.querySelector('+JSON.stringify('[data-property="'+key+'"]')+');e.scrollIntoView({block:"nearest"});e.focus();return [...e.options].findIndex(o=>o.value==='+JSON.stringify(value)+')})()')
      if(index<0)throw new Error('未找到字体选项');c.focus()
      for(const character of value)c.sendInputEvent({type:'char',keyCode:character})
      c.sendInputEvent({type:'keyDown',keyCode:'Tab'});c.sendInputEvent({type:'keyUp',keyCode:'Tab'})
    },{key,value})
    await waitFor(()=>surface('editor','document.querySelector('+JSON.stringify('[data-property="'+key+'"]')+').value'),v=>v===value,'原生下拉选择 '+key)
  }
  const holdCompare=async down=>app.evaluate(async(_electron,down)=>{
    const s=globalThis.annotationSmoke,c=[...s.browser.pages.values()][0].annotations.toolbar.view.webContents
    const point=await c.executeJavaScript('(()=>{const r=document.querySelector("[data-action=compare]").getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()')
    c.sendInputEvent({type:down?'mouseDown':'mouseUp',...point,button:'left',clickCount:1})
  },down)
  const ready=()=>waitFor(state,s=>s.active&&s.picking&&!s.pending&&!s.editing,'持续选择')
  const clickWebsite=async(selector,rx=.5,ry=.5,waitEditor=true)=>{
    await ready()
    const point=await website('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:r.x+r.width*'+rx+',y:r.y+r.height*'+ry+'}})()')
    await app.evaluate(async(_electron,{point,display})=>{
      const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope),r={x:Math.round(point.x),y:Math.round(point.y)}
      if(display){
        await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...r})
        await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',...r,button:'left',buttons:1,clickCount:1})
        await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',...r,button:'left',buttons:0,clickCount:1})
      }else{
        c.sendInputEvent({type:'mouseMove',...r});c.sendInputEvent({type:'mouseDown',...r,button:'left',clickCount:1});c.sendInputEvent({type:'mouseUp',...r,button:'left',clickCount:1})
      }
    },{point,display})
    if(waitEditor){
      await waitFor(state,s=>s.editing,'点击后打开输入条')
      const number=(await state()).number
      await waitFor(()=>surface('editor','document.querySelector("textarea")?.dataset.number'),value=>value===String(number),'当前编号输入条就绪')
      await waitFor(()=>surface('editor','document.activeElement===document.querySelector("textarea")'),undefined,'输入条获得输入焦点')
    }
    return point
  }
  const dragWebsite=async(r,preview=false)=>{
    await ready()
    await app.evaluate(async(_electron,r)=>{
      const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
      c.focus()
      await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:r.x,y:r.y})
      await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',x:r.x,y:r.y,button:'left',buttons:1,clickCount:1})
      await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:r.x+r.width,y:r.y+r.height,button:'left',buttons:1})
    },r)
    assert.equal((await state()).editing,false,'松手前不能创建批注')
    if(preview)await screenshot('08-region-drag.png')
    await app.evaluate(async(_electron,r)=>{
      const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
      await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',x:r.x+r.width,y:r.y+r.height,button:'left',buttons:0,clickCount:1})
    },r)
    await waitFor(state,s=>s.editing,'同一模式下按手势选择')
    const number=(await state()).number
    await waitFor(()=>surface('editor','document.querySelector("textarea")?.dataset.number'),v=>v===String(number),'手势对应输入条就绪')
  }
  const markerGeometry=(pending=false)=>app.evaluate(async(_electron,pending)=>{
    const s=globalThis.annotationSmoke,a=[...s.browser.pages.values()][0].annotations,c=a.runtime.contents
    const doc=await c.debugger.sendCommand('DOM.getDocument',{depth:-1,pierce:true})
    const nodes=[];const visit=n=>{if(n.nodeName===(pending?'DIV':'BUTTON')&&n.attributes?.includes(pending?'marker pin':'marker'))nodes.push(n);for(const child of [...(n.children??[]),...(n.shadowRoots??[])])visit(child)};visit(doc.root)
    return (await Promise.all(nodes.map(async n=>{
      const i=n.attributes.indexOf('aria-label'),{model}=await c.debugger.sendCommand('DOM.getBoxModel',{nodeId:n.nodeId}).catch(error=>{if(/Could not compute box model|Could not find node with given id/.test(error.message))return {};throw error})
      if(!model)return null
      const {object}=await c.debugger.sendCommand('DOM.resolveNode',{nodeId:n.nodeId})
      let visible
      try {
        const result=await c.debugger.sendCommand('Runtime.callFunctionOn',{objectId:object.objectId,functionDeclaration:'function(){const style=getComputedStyle(this);return !this.hidden&&style.display!=="none"&&style.visibility!=="hidden"}',returnByValue:true})
        visible=result.result.value
      } finally {await c.debugger.sendCommand('Runtime.releaseObject',{objectId:object.objectId})}
      if(!visible)return null
      const q=model.border
      return {label:n.attributes[i+1],x:(q[0]+q[2]+q[4]+q[6])/4,y:(q[1]+q[3]+q[5]+q[7])/4}
    }))).filter(Boolean).sort((a,b)=>a.label.localeCompare(b.label))
  },pending)
  const markerState=async()=>(await markerGeometry()).map(mark=>mark.label)
  const clickMarker=async number=>{
    const marks=await waitFor(markerGeometry,marks=>marks.some(mark=>mark.label==='编辑批注 '+number&&mark.x>0&&mark.y>0),'编号布局稳定')
    const mark=marks.find(mark=>mark.label==='编辑批注 '+number)
    assert.ok(mark,'已保存编号必须存在')
    await app.evaluate(async(_electron,{mark,display})=>{
      const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope),r={x:Math.round(mark.x),y:Math.round(mark.y)}
      if(display){
        await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...r})
        await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',...r,button:'left',buttons:1,clickCount:1})
        await c.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',...r,button:'left',buttons:0,clickCount:1})
      }else{
        c.sendInputEvent({type:'mouseMove',...r});c.sendInputEvent({type:'mouseDown',...r,button:'left',clickCount:1});c.sendInputEvent({type:'mouseUp',...r,button:'left',clickCount:1})
      }
    },{mark,display})
    await waitFor(state,s=>s.editing,'真实编号点击回编辑')
    await waitFor(()=>surface('editor','document.querySelector("textarea").dataset.number==='+JSON.stringify(String(number))+'&&!document.querySelector("#delete").hidden'),undefined,'编号编辑界面就绪')
  }
  await page.getByRole('button',{name:'批注',exact:true}).waitFor()
  if(spaceOnly){
    await waitFor(state,s=>s.documentReady&&s.nativeVisible,'网页可见')
    await app.evaluate(({app})=>{app.focus({steal:true});globalThis.annotationSmoke.win.focus()})
    await waitFor(()=>app.evaluate(()=>globalThis.annotationSmoke.win.isFocused()),undefined,'隔离验收窗口位于前台')
    await page.getByRole('button',{name:'批注',exact:true}).click();await ready()
    await page.mouse.move(10,10)
    const point=await website('(()=>{const r=document.querySelector("#space-action").getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()')
    await app.evaluate(({app})=>{app.focus({steal:true});globalThis.annotationSmoke.win.focus()})
    await app.evaluate((_electron,point)=>{
      const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
      c.sendInputEvent({type:'mouseMove',x:-10,y:point.y})
      s.win.webContents.focus()
    },point)
    await waitFor(()=>app.evaluate(()=>globalThis.annotationSmoke.win.webContents.isFocused()),undefined,'工具栏持有键盘焦点')
    await app.evaluate((_electron,point)=>{const s=globalThis.annotationSmoke;s.browser.contents(s.win,s.scope).sendInputEvent({type:'mouseMove',...point})},point)
    await waitFor(()=>app.evaluate(()=>{const s=globalThis.annotationSmoke;return {focused:s.browser.contents(s.win,s.scope).isFocused(),ownerFocused:s.win.isFocused()}}),s=>s.focused,'从工具栏返回选取区后接回键盘')
    await app.evaluate(()=>{const s=globalThis.annotationSmoke;s.browser.contents(s.win,s.scope).sendInputEvent({type:'keyDown',keyCode:'Space'})})
    await waitFor(state,s=>s.paused,'返回网页后按住空格临时操作')
    await app.evaluate((_electron,point)=>{
      const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
      c.sendInputEvent({type:'mouseDown',...point,button:'left',clickCount:1})
      c.sendInputEvent({type:'mouseUp',...point,button:'left',clickCount:1})
    },point)
    await waitFor(()=>website('spaceClicks'),n=>n===1,'空格期间实际点击网页按钮')
    assert.equal((await state()).editing,false,'临时操作不能新建批注')
    await app.evaluate(()=>{const s=globalThis.annotationSmoke;s.browser.contents(s.win,s.scope).sendInputEvent({type:'keyUp',keyCode:'Space'})})
    await waitFor(state,s=>s.picking&&!s.paused,'松开空格恢复批注')
    assert.notEqual(await website('document.elementFromPoint('+point.x+','+point.y+')?.id'),'space-action')
    await clickWebsite('h1')
    await typeText('保留输入焦点')
    await app.evaluate((_electron,point)=>{
      const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
      c.sendInputEvent({type:'mouseMove',x:-10,y:point.y})
      c.sendInputEvent({type:'mouseMove',...point})
    },point)
    assert.equal(await app.evaluate(()=>[...globalThis.annotationSmoke.browser.pages.values()][0].annotations.editor.view.webContents.isFocused()),true,'编辑中移动鼠标不能抢走输入焦点')
    assert.equal(await surface('editor','document.querySelector("textarea").value'),'保留输入焦点')
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({ok:true,electron:await app.evaluate(()=>process.versions.electron),toolbarFocusReturn:true,spaceClick:true,releaseRestoresSelection:true,editorFocusPreserved:true}))
  }else if(editOnly){
    await waitFor(state,s=>s.documentReady&&s.nativeVisible,'网页可见')
    await app.evaluate(async()=>{const s=globalThis.annotationSmoke;await s.browser.annotate(s.win,s.scope,{type:'start'})})
    await ready()
    await clickWebsite('h1')
    await typeText('标记点原文')
    await clickSurface('editor','save');await ready()
    const original=(await state()).saved.at(-1).annotation
    for(let i=0;i<2;i++){
      await clickMarker(1)
      assert.equal(await surface('editor','document.querySelector("textarea").value'),'标记点原文')
      await clickSurface('editor','options');await clickSurface('editor','cancel');await ready()
    }
    await clickSurface('toolbar','close');await waitFor(state,s=>!s.active)
    const identity=await website('documentIdentity'), navigations=(await state()).navigations
    await page.getByRole('button',{name:'新建标签页',exact:true}).click()
    const address=page.locator('.design-browser-address')
    await address.fill(new URL('/annotation-fixture?second-tab',origin).href);await address.press('Enter')
    await waitFor(()=>page.locator('[data-browser-tab="main"] [aria-selected="true"]').count(),count=>count===0,'切换到其他网页标签')
    const attachment=page.getByRole('button',{name:'查看截图和 1 条批注',exact:true})
    await attachment.click()
    assert.equal(await page.getByRole('button',{name:'编辑批注',exact:true}).count(),0)
    assert.equal(await page.getByRole('button',{name:'删除附件',exact:true}).count(),0)
    await page.getByRole('button',{name:'修改批注 1',exact:true}).click()
    await waitFor(state,s=>s.nativeVisible&&s.editing&&s.editorVisible,'预览退场后原网页打开原生编辑框')
    assert.equal(await page.locator('.browser-annotation-dialog').count(),0)
    assert.equal(await page.locator('.browser-annotation-editor').count(),0)
    assert.equal(await page.locator('[data-browser-tab="main"] [aria-selected="true"]').count(),1)
    assert.equal(await surface('editor','document.querySelector("textarea").value'),'标记点原文')
    await typeText('返回网页修改后的内容')
    await clickSurface('editor','save');await ready()
    assert.equal((await state()).saved.at(-1).annotation.items[0].text,'返回网页修改后的内容')
    await clickSurface('toolbar','close');await waitFor(state,s=>!s.active)
    await attachment.click()
    await page.getByRole('button',{name:'编辑截图标记 1',exact:true}).click()
    await waitFor(state,s=>s.editing&&s.editorVisible,'截图编号返回原网页')
    await typeText('取消的内容')
    await clickSurface('editor','options');await clickSurface('editor','cancel');await ready()
    await clickSurface('toolbar','close');await waitFor(state,s=>!s.active)
    await app.evaluate(()=>globalThis.annotationSmoke.win.setSize(900,620))
    await waitFor(()=>page.evaluate(()=>innerWidth),width=>width<1000,'窄窗口')
    await attachment.click()
    await page.getByRole('button',{name:'修改批注 1',exact:true}).click()
    await waitFor(state,s=>s.editing&&s.editorVisible,'窄窗原网页编辑')
    assert.equal(await surface('editor','document.querySelector("textarea").value'),'返回网页修改后的内容')
    await typeText('窄窗口仍可输入')
    await screenshot('13-annotation-edit-webpage.png')
    await clickSurface('editor','save');await ready()
    assert.equal((await state()).saved.at(-1).annotation.id,original.id)
    assert.equal((await state()).count,1,'修改不能新增批注')
    assert.equal(await website('documentIdentity'),identity,'回到原标签修改不能重新加载原网页')
    assert.equal((await state()).navigations,navigations,'编辑不导航或重新截图')
    await clickSurface('toolbar','close');await waitFor(state,s=>!s.active)
    await attachment.click()
    await page.locator('.browser-annotation-comment-text').filter({hasText:'窄窗口仍可输入'}).waitFor()
    await page.screenshot({path:join(output,'13-annotation-edit-preview.png')})
    const ownership=await app.evaluate(async()=>{
      const s=globalThis.annotationSmoke,note=s.saved.at(-1).browserAnnotation
      const locate={type:'locate',id:note.id,itemId:note.items[0].id}
      const target=await s.browser.annotate(s.win,{...s.scope,sessionId:'different-chat'},locate)
      let denied=false;try{await s.browser.annotate(s.win,{...s.scope,accountId:'other-account'},locate)}catch{denied=true}
      return {target,denied}
    })
    assert.deepEqual(ownership,{target:{accountId:'annotation-test',sessionId:'annotation-session',tabId:'main'},denied:true},'定位来源网页不跨工作台或账号')
    await page.getByRole('button',{name:'删除批注 1',exact:true}).click()
    await waitFor(()=>attachment.count(),count=>count===0,'删除最后一条移除附件')
    await waitFor(state,s=>s.count===0,'删除同步到网页')
    assert.deepEqual(await markerState(),[],'删除同时移除网页标记')
    assert.equal((await state()).submits,0,'修改和删除不发送聊天')
    await waitFor(state,s=>s.nativeVisible,'删除后恢复原网页')
    await app.evaluate(async()=>{const s=globalThis.annotationSmoke;await s.browser.annotate(s.win,s.scope,{type:'start'})})
    await ready();await clickWebsite('h1');await typeText('页面失效仍保留草稿')
    await clickSurface('editor','save');await ready()
    const stale=(await state()).saved.at(-1).annotation
    await clickSurface('toolbar','close');await waitFor(state,s=>!s.active)
    await app.evaluate(async(_electron,url)=>{const s=globalThis.annotationSmoke;await s.browser.navigate(s.win,s.scope,url)},new URL('/annotation-fixture?navigated',origin).href)
    await waitFor(state,s=>s.documentReady,'显式导航后的文档')
    await attachment.click()
    await page.getByRole('button',{name:'修改批注 '+stale.items[0].number,exact:true}).click()
    await page.locator('.browser-annotation-error').filter({hasText:'原网页已关闭或内容已变化'}).waitFor()
    assert.equal(await page.locator('.browser-annotation-dialog').count(),1,'失效时保留预览和草稿')
    assert.equal(await page.locator('.browser-annotation-editor').count(),0)
    assert.equal((await state()).saved.at(-1).annotation.items[0].text,'页面失效仍保留草稿')
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({ok:true,electron:await app.evaluate(()=>process.versions.electron),markerReopen:true,attachmentEdit:true,originalTab:true,modalExit:true,noReload:true,cancel:true,previewMarkerEdit:true,lastItemDelete:true,markerSync:true,narrowLayout:true,invalidPage:true,accountIsolation:true,systemFocusVerified:false,output}))
  }else if(display){
    await waitFor(state,s=>s.documentReady&&s.loading,'主文档已就绪但图片仍在加载')
    assert.equal(await website('document.readyState'),'interactive')
    const start=page.getByRole('button',{name:'批注',exact:true})
    await waitFor(()=>start.isEnabled(),undefined,'主文档就绪后批注入口可用，不能等待挂起图片')
    if(captureOnly) await app.evaluate(async()=>{
      const s=globalThis.annotationSmoke
      await s.browser.annotate(s.win,s.scope,{type:'start'})
    })
    else {
      await start.hover()
      await page.locator('[data-slot="tooltip-content"]').waitFor({state:'visible'})
      await waitFor(state,s=>!s.nativeVisible,'真实提示覆盖原生网页')
      await start.click()
    }
    await ready()
    assert.equal((await state()).loading,true,'批注开启不能中断资源加载')
    assert.equal(await page.locator('[data-slot="tooltip-content"]').count(),0,'开启前提示必须完全退场')
    await clickWebsite('#canvas')
    assert.equal(await surface('pin','document.querySelector("#marker-number").textContent'),'1')
    // PNG 色彩转换可能产生一两级通道偏差，仍需实际不透明的蓝色像素。
    const isBlue=(pixels,i)=>Math.abs(pixels[i]-47)<=2&&Math.abs(pixels[i+1]-147)<=2&&pixels[i+2]>=253&&pixels[i+3]>240
    const painted=await waitFor(async()=>{
      const pin=await app.evaluate(async()=>{
        const a=[...globalThis.annotationSmoke.browser.pages.values()][0].annotations
        return (await a.pin.view.webContents.capturePage()).toPNG().toString('base64')
      })
      const bytes=Buffer.from(pin,'base64')
      const {data:pixels,info}=await sharp(bytes).ensureAlpha().raw().toBuffer({resolveWithObject:true})
      let blue=0
      const colors=new Map()
      for(let i=0;i<pixels.length;i+=4){
        if(isBlue(pixels,i))blue++
        const color=[...pixels.subarray(i,i+4)].join(',');colors.set(color,(colors.get(color)||0)+1)
      }
      await sharp(bytes).png().toFile(join(output,'09-native-marker-view.png'))
      return {blue,width:info.width,height:info.height,colors:[...colors].sort((a,b)=>b[1]-a[1]).slice(0,4)}
    },value=>value.blue>100,'编号首帧实际绘制蓝色像素')
    const blue=painted.blue
    const fixed=await app.evaluate(()=>[...globalThis.annotationSmoke.browser.pages.values()][0].annotations.current.capture)
    const fixedImage=sharp(Buffer.from(fixed.dataUrl.split(',')[1],'base64'))
    const {width:fixedWidth,height:fixedHeight}=await fixedImage.metadata()
    const fixedPixels=await fixedImage.extract({left:Math.max(0,Math.round(fixed.point.x*fixedWidth)-15),top:Math.max(0,Math.round(fixed.point.y*fixedHeight)-15),width:30,height:30}).ensureAlpha().raw().toBuffer()
    let capturedBlue=0
    for(let i=0;i<fixedPixels.length;i+=4)if(isBlue(fixedPixels,i))capturedBlue++
    assert.equal(capturedBlue,0,'固定截图不得混入网页编号或独立原生编号')
    await screenshot('09-loading-and-native-marker.png')
    await typeText('动画不必停止，固定当前截图')
    assert.equal(await website('document.body.innerText.includes("动画不必停止，固定当前截图")'),false,'批注正文不得进入网页')
    assert.equal((await state()).submits,0,'保存前不得发消息')
    await clickSurface('editor','save');await ready()
    assert.equal((await state()).count,1)
    assert.deepEqual(await markerState(),['编辑批注 1'],'保存后未发送的编号必须实际可见')
    await website(`(()=>{const d=document.createElement('dialog');d.id='annotation-modal';d.style.cssText='width:360px;height:220px;transform:translate(20px,12px) scale(.95);overflow:visible;background:#172337;color:white';d.innerHTML='<h2 id="modal-target">弹窗里的批注</h2>';document.body.append(d);d.showModal()})()`)
    const mounted=()=>website(`Boolean(document.querySelector('#annotation-modal > div[style*="2147483647"]'))`)
    await waitFor(mounted,undefined,'标记层进入网页模态顶层')
    const origin=await website(`(()=>{const r=document.querySelector('#annotation-modal > div[style*="2147483647"]').getBoundingClientRect();return{x:r.x,y:r.y}})()`)
    assert.ok(Math.abs(origin.x)<1&&Math.abs(origin.y)<1,'模态弹窗平移与缩放不能偏移网页编号：'+JSON.stringify(origin))
    await clickWebsite('#modal-target')
    assert.equal(await surface('pin','document.querySelector("#marker-number").textContent'),'2')
    assert.deepEqual(await markerState(),['编辑批注 1'],'新批注底图捕获完成必须立即恢复已有编号')
    await website(`document.querySelector('#annotation-modal > div[style*="2147483647"]').remove()`)
    await waitFor(mounted,undefined,'网页移除装饰层后自动恢复')
    assert.equal((await state()).editing,true)
    assert.equal(await surface('pin','document.querySelector("#marker-number").textContent'),'2')
    await screenshot('10-modal-native-marker.png')
    await typeText('截图前的未保存文字')
    // 原生捕获不能让验收机当前鼠标位置意外打开聊天栏的无关提示。
    await page.mouse.move(10,10)
    await waitFor(()=>page.locator('[data-slot="tooltip-content"]').count(),count=>count===0,'关闭无关悬浮提示')
    const reportsBeforeCapture=await app.evaluate(()=>globalThis.annotationSmoke.viewportReports.length)
    const beforeCapture=await app.evaluate(()=>[...globalThis.annotationSmoke.browser.pages.values()][0].annotations.current.capture.id)
    await clickSurface('toolbar','capture')
    await waitFor(()=>surface('toolbar','!document.querySelector("#notice").hidden&&document.querySelector("#notice").textContent==="截图已复制到剪贴板"'),undefined,'原生工具条截图成功提示')
    const copied=await app.evaluate(async({clipboard,nativeImage},legacy)=>{
      let image
      if(legacy) image=clipboard.readImage()
      else {
        const item=(await clipboard.read()).find(item=>item.types.includes('image/png'))
        if(!item)throw new Error('剪贴板缺少 PNG 图片')
        const blob=await item.getType('image/png')
        image=nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()))
      }
      const a=[...globalThis.annotationSmoke.browser.pages.values()][0].annotations
      return {empty:image.isEmpty(),size:image.getSize(),png:image.toPNG().subarray(0,8).toString('hex'),expected:{width:a.current.capture.width,height:a.current.capture.height}}
    },legacy)
    assert.equal(copied.empty,false,'成功提示出现时剪贴板必须含有实际图片')
    assert.equal(copied.png,'89504e470d0a1a0a','剪贴板截图必须是可读 PNG')
    assert.deepEqual(copied.size,copied.expected,'截图只包含当前网页画面，不包含工具条或整个工作台')
    assert.equal((await state()).submits,0,'截图不得自动发送')
    assert.equal((await state()).count,1,'截图不得新增批注附件')
    assert.equal(await app.evaluate(()=>[...globalThis.annotationSmoke.browser.pages.values()][0].annotations.current.capture.id),beforeCapture,'截图操作不得覆盖未保存批注')
    assert.equal(await surface('editor','document.querySelector("textarea").value'),'截图前的未保存文字')
    const assertDraftVisible=async()=>{
      const s=await state()
      assert.equal(s.nativeVisible,true,'截图成功提示不能隐藏网页')
      assert.equal(s.editorVisible,true,'截图前后正在编辑的输入条必须实际可见')
      assert.equal(s.pinVisible,true,'当前编号必须实际可见')
      assert.equal(s.toolbarVisible,true)
      assert.equal(s.submits,0,'提示消失也不能自动发送')
      assert.deepEqual(await markerState(),['编辑批注 1'],'已保存但未发送的编号必须实际可见')
      assert.equal(await surface('editor','document.querySelector("textarea").value'),'截图前的未保存文字')
    }
    await assertDraftVisible()
    assert.equal(await page.locator('[data-sonner-toast]').count(),0,'不得用遮挡原生网页的全局 Toast 报截图成功')
    await screenshot('11-toolbar-capture-notice.png')
    await waitFor(async()=>{
      await assertDraftVisible()
      return surface('toolbar','document.querySelector("#notice").hidden')
    },undefined,'成功提示自动消失且批注持续可见')
    await assertDraftVisible()
    const captureReports=await app.evaluate((_electron,start)=>globalThis.annotationSmoke.viewportReports.slice(start),reportsBeforeCapture)
    assert.ok(captureReports.every(report=>report.state==='visible'),'整个复制和提示过程不得切换为隐藏或缓存画面：'+JSON.stringify(captureReports))
    await screenshot('12-unsent-annotations-visible.png')
    await website('document.querySelector("#annotation-modal").close()')
    await app.evaluate(()=>{const s=globalThis.annotationSmoke;s.browser.contents(s.win,s.scope).stop()})
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({ok:true,electron:await app.evaluate(()=>process.versions.electron),documentReadyBeforeResources:true,tooltipStart:!captureOnly,nativeMarkerPixels:blue,captureClean:true,bodyIsolated:true,toolbarCapture:true,clipboardImage:true,unsavedCapturePreserved:true,unsentAnnotationsVisible:true,nativeCaptureNotice:true,modalMarker:true,decorationRemount:true,systemFocusVerified:false,output}))
  }else{
  await waitFor(()=>website('document.readyState'),value=>value==='complete')
  assert.equal(await page.getByRole('button',{name:'框选',exact:true}).count(),0,'框选只能作为批注手势，不能保留独立入口')
  const hint=page.locator('[data-slot="tooltip-content"]')
  await page.getByRole('button',{name:'批注',exact:true}).hover()
  await hint.waitFor({state:'visible'})
  const hintText=await hint.innerText()
  assert.ok(hintText.includes('点击任意位置即可添加批注，也可拖动选取区域。'))
  assert.ok(hintText.includes('按住 空格键 时可暂时操作网页。'))
  await waitFor(()=>hint.evaluate(e=>getComputedStyle(e).opacity),v=>v==='1','提示动画结束')
  const hintPalette=await hint.evaluate(e=>{
    const c=document.createElement('canvas').getContext('2d'),style=getComputedStyle(e)
    const pixel=color=>{c.clearRect(0,0,1,1);c.fillStyle=color;c.fillRect(0,0,1,1);return [...c.getImageData(0,0,1,1).data]}
    const luminance=p=>p.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0)
    const background=pixel(style.backgroundColor),foreground=pixel(style.color),a=luminance(background),b=luminance(foreground)
    return{background,foreground,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)}
  })
  assert.equal(hintPalette.background[3],255,'提示必须有不透明的可见底色')
  assert.ok(hintPalette.contrast>=4.5,'提示文字对比度必须可读：'+JSON.stringify(hintPalette))
  await screenshot('07-annotation-hint.png')
  await page.mouse.move(10,10);await hint.waitFor({state:'hidden'})
  await waitFor(state,s=>s.nativeVisible,'提示退出后网页可见')
  const initial=await website('({identity:documentIdentity,frames:framesDrawn,value:document.querySelector("#draft").value})')
  const navigationBaseline=(await state()).navigations
  // 可见键盘烟测先明确激活隔离窗口；生产代码仍不得激活后台窗口。
  await app.evaluate(({app})=>{app.focus({steal:true});globalThis.annotationSmoke.win.focus()})
  await waitFor(()=>app.evaluate(()=>globalThis.annotationSmoke.win.isFocused()),undefined,'隔离验收窗口位于前台')
  await page.getByRole('button',{name:'批注',exact:true}).click();await ready()
  const spacePoint=await website('(()=>{const r=document.querySelector("#space-action").getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()')
  await waitFor(()=>app.evaluate(()=>{const s=globalThis.annotationSmoke;return s.browser.contents(s.win,s.scope).isFocused()}),undefined,'开启批注后网页接管键盘')
  await app.evaluate(()=>{
    const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
    c.sendInputEvent({type:'keyDown',keyCode:'Space'})
  })
  await waitFor(()=>website('document.elementFromPoint('+spacePoint.x+','+spacePoint.y+')?.id'),id=>id==='space-action','按住空格允许网页命中')
  await app.evaluate((_electron,r)=>{
    const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
    c.sendInputEvent({type:'mouseMove',...r});c.sendInputEvent({type:'mouseDown',...r,button:'left',clickCount:1});c.sendInputEvent({type:'mouseUp',...r,button:'left',clickCount:1})
  },spacePoint)
  await waitFor(()=>website('spaceClicks'),n=>n===1,'按住空格可以操作网页按钮')
  assert.equal((await state()).editing,false,'空格操作不能创建批注')
  await app.evaluate(()=>{
    const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
    c.sendInputEvent({type:'keyUp',keyCode:'Space'})
  })
  await waitFor(state,s=>s.picking&&!s.paused,'松开空格恢复批注')
  assert.equal(await website('spaceClicks'),1,'空格松开不能触发网页按钮默认动作')
  assert.ok(await app.evaluate(()=>globalThis.annotationSmoke.keys.some(k=>k.code==='Space'&&k.type==='keyUp')),'原生空格必须保留完整按键周期')
  await waitFor(()=>website('document.elementFromPoint('+spacePoint.x+','+spacePoint.y+')?.id'),id=>id!=='space-action','恢复批注拦截')
  await app.evaluate(()=>{
    const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
    c.sendInputEvent({type:'keyDown',keyCode:'Space',modifiers:['shift']})
  })
  assert.equal((await state()).paused,false,'Shift+Space 不能启动临时网页操作')
  assert.notEqual(await website('document.elementFromPoint('+spacePoint.x+','+spacePoint.y+')?.id'),'space-action','组合键不能解除批注拦截')
  await app.evaluate(()=>{const s=globalThis.annotationSmoke;s.browser.contents(s.win,s.scope).sendInputEvent({type:'keyUp',keyCode:'Space',modifiers:['shift']})})
  await app.evaluate(()=>{globalThis.annotationSmoke.holdCapture=true})
  const click=await clickWebsite('#canvas',.72,.63,false)
  await waitFor(()=>markerGeometry(true),marks=>marks.length===1&&marks[0].label==='正在批注 1','点选后立即出现编号')
  await waitFor(()=>app.evaluate(()=>Boolean(globalThis.annotationSmoke.resumeCapture)),undefined,'截图保存等待')
  assert.equal((await state()).editing,false,'截图尚未准备好时，编号也必须可见')
  assert.equal((await state()).saved.length,0,'未输入文字时不能自动保存')
  assert.equal((await state()).submits,0,'显示编号不能自动发送')
  await screenshot('00-click-marker.png')
  await app.evaluate(()=>{const s=globalThis.annotationSmoke;s.holdCapture=false;s.resumeCapture();s.resumeCapture=undefined})
  await waitFor(state,s=>s.editing,'完成截图后打开输入条')
  await waitFor(()=>surface('editor','document.activeElement===document.querySelector("textarea")'),undefined,'输入条获得输入焦点')
  await waitFor(()=>markerGeometry(true),marks=>marks.length===1&&marks[0].label==='正在批注 1','输入文字前保留编号')
  const viewport=await website('({width:innerWidth,height:innerHeight})'),firstPoint=(await state()).point
  assert.ok(Math.abs(firstPoint.x-click.x/viewport.width)<.003&&Math.abs(firstPoint.y-click.y/viewport.height)<.003,'编号必须落在 Canvas 实际点击点')
  const baseImage=await app.evaluate(()=>[...globalThis.annotationSmoke.browser.pages.values()][0].annotations.current.capture.dataUrl)
  const basePixels=await sharp(Buffer.from(baseImage.split(',')[1],'base64')).raw().toBuffer({resolveWithObject:true})
  let includesMarker=false
  for(let y=Math.round(firstPoint.y*basePixels.info.height)-10;y<=Math.round(firstPoint.y*basePixels.info.height)+10;y++)for(let x=Math.round(firstPoint.x*basePixels.info.width)-10;x<=Math.round(firstPoint.x*basePixels.info.width)+10;x++){
    const i=(y*basePixels.info.width+x)*basePixels.info.channels
    if(basePixels.data[i]===47&&basePixels.data[i+1]===147&&basePixels.data[i+2]===255)includesMarker=true
  }
  assert.equal(includesMarker,false,'固定底图不能录入临时编号，避免最终截图出现重复标记')
  await typeText('把这个位置的圆点改成深蓝色。\n保留当前运动。')
  const frameBefore=await website('framesDrawn')
  await screenshot('01-inline-editor.png')
  assert.ok(await website('framesDrawn')>frameBefore,'输入条显示时 Canvas 必须继续运行')
  assert.equal((await state()).nativeVisible,true,'输入条不能隐藏原生网页')
  await app.evaluate(async()=>{
    const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
    const r=await c.executeJavaScript('(()=>{const r=document.querySelector("#action").getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()')
    c.sendInputEvent({type:'mouseDown',...r,button:'left',clickCount:1});c.sendInputEvent({type:'mouseUp',...r,button:'left',clickCount:1})
  })
  assert.equal(await website('clicks'),0,'输入批注时点击网页也不能穿透业务按钮')
  assert.equal(await website('document.querySelector("textarea")===null&&!document.body.innerText.includes("改成深蓝色")'),true,'第三方 DOM 不得含批注正文')
  await clickSurface('editor','save');await ready()
  assert.equal((await state()).count,1)
  assert.equal((await state()).submits,0,'保存只加草稿，不能发送')
  await waitFor(markerState,numbers=>numbers.length===1,'恢复第一条编号')
  await clickWebsite('#action')
  await waitFor(()=>markerGeometry(true),marks=>marks.length===1&&marks[0].label==='正在批注 2','第二次点选立即出现编号 2')
  await typeText('按钮改为深蓝底白字。')
  await app.evaluate(()=>{globalThis.annotationSmoke.failSave=true})
  await clickSurface('editor','save')
  await waitFor(()=>surface('editor','document.querySelector("#error").textContent'),value=>value?.includes('磁盘保存失败'),'保存失败提示')
  assert.equal(await surface('editor','document.querySelector("textarea").value'),'按钮改为深蓝底白字。')
  assert.equal((await state()).count,1)
  assert.equal((await markerGeometry(true))[0]?.label,'正在批注 2','保存失败也必须保留当前编号')
  await clickSurface('editor','save');await ready()
  assert.equal((await state()).count,2)
  await waitFor(markerState,numbers=>numbers.length===2,'保留两条编号')
  assert.deepEqual(await markerState(),['编辑批注 1','编辑批注 2'])
  assert.equal(await website('clicks'),0,'批注按钮不得触发网站业务动作')
  const actionMark=(await markerGeometry()).find(mark=>mark.label==='编辑批注 2')
  await app.evaluate(()=>{
    const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope);c.focus()
    c.sendInputEvent({type:'keyDown',keyCode:'Space'})
  })
  await waitFor(state,s=>s.paused,'编号存在时进入临时操作')
  await app.evaluate((_electron,mark)=>{
    const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope),r={x:Math.round(mark.x),y:Math.round(mark.y)}
    c.sendInputEvent({type:'mouseMove',...r});c.sendInputEvent({type:'mouseDown',...r,button:'left',clickCount:1});c.sendInputEvent({type:'mouseUp',...r,button:'left',clickCount:1})
  },actionMark)
  await waitFor(()=>website('clicks'),v=>v===1,'按住空格时点击编号位置必须操作下方网页')
  assert.equal((await state()).editing,false,'临时操作不能打开编号编辑')
  await app.evaluate(()=>{const s=globalThis.annotationSmoke;s.browser.contents(s.win,s.scope).sendInputEvent({type:'keyUp',keyCode:'Space'})})
  await waitFor(state,s=>!s.paused&&s.picking,'松开空格恢复编号交互')
  const after=await website('({identity:documentIdentity,frames:framesDrawn,value:document.querySelector("#draft").value})')
  assert.equal(after.identity,initial.identity,'必须是同一 document')
  assert.equal(after.value,initial.value,'未保存表单必须保留')
  assert.equal((await state()).navigations,navigationBaseline,'保存批注不得增加主 frame 导航')
  assert.ok(after.frames>initial.frames)
  await screenshot('02-continuous-markers.png')
  await clickSurface('toolbar','visibility')
  await waitFor(()=>surface('toolbar','document.querySelector("#visibility").getAttribute("aria-pressed")'),value=>value==='true')
  await clickSurface('toolbar','visibility')
  await waitFor(()=>surface('toolbar','document.querySelector("#visibility").getAttribute("aria-pressed")'),value=>value==='false')
  const beforeScroll=await waitFor(markerGeometry,marks=>marks.length===2,'重新显示编号')
  await website('scrollBy(0,70)')
  await waitFor(markerGeometry,marks=>marks.length===2&&marks.every((mark,i)=>Math.abs(mark.y-beforeScroll[i].y+70)<2),'滚动后的编号位置跟随')
  const stored=(await state()).saved
  assert.equal(stored.length,2)
  assert.deepEqual(stored.map(f=>f.annotation.items[0].number),[1,2])
  assert.notEqual(stored[0].annotation.id,stored[1].annotation.id,'不同动态画面必须保留各自固定截图')
  await clickMarker(2)
  await waitFor(()=>surface('editor','document.querySelector("textarea").value'),value=>value==='按钮改为深蓝底白字。')
  await typeText('按钮改为深蓝底白字，保留圆角。')
  await clickSurface('editor','save');await ready()
  assert.equal((await state()).count,2,'编辑编号不能新增一条批注')
  assert.equal((await state()).saved.at(-1).annotation.items[0].text,'按钮改为深蓝底白字，保留圆角。')
  assert.equal((await state()).saved.at(-1).annotation.id,stored[1].annotation.id,'编辑必须沿用固定底图')
  await clickSurface('toolbar','close')
  await waitFor(state,s=>!s.active)
  const attachments=page.getByRole('button',{name:'查看截图和 1 条批注',exact:true})
  assert.equal(await attachments.count(),2)
  await attachments.first().click()
  await page.getByText('把这个位置的圆点改成深蓝色。',{exact:false}).waitFor()
  await screenshot('03-fixed-preview.png')
  await page.getByRole('button',{name:'关闭预览',exact:true}).click()
  await page.getByRole('button',{name:'批注',exact:true}).click();await ready()
  await clickSurface('toolbar','discard')
  await waitFor(()=>surface('toolbar','!document.querySelector("#confirm").hidden'))
  await clickSurface('toolbar','cancel-discard')
  await waitFor(()=>surface('toolbar','document.querySelector("#confirm").hidden'))
  assert.equal((await state()).count,2,'取消丢弃必须保留批注')
  await app.evaluate(()=>{globalThis.annotationSmoke.failSubmit=true})
  await clickSurface('toolbar','send')
  await waitFor(()=>surface('toolbar','document.querySelector("#error").textContent'),value=>value?.includes('草稿已保留'),'发送失败提示')
  assert.equal((await state()).count,2,'发送失败必须保留编号')
  await clickSurface('toolbar','send')
  await waitFor(state,s=>s.submits===1&&!s.active,'明确发送')
  assert.equal(await attachments.count(),0)
  await waitFor(()=>page.locator('[data-sonner-toast]').count(),count=>count===0,'发送失败提示退出')
  await waitFor(state,s=>s.nativeVisible&&!s.active,'原生网页重新可见')
  await page.getByRole('button',{name:'批注',exact:true}).click();await ready()
  const area={x:100,y:180,width:220,height:110}
  await dragWebsite(area,true)
  await waitFor(()=>markerGeometry(true),marks=>marks.length===1&&marks[0].label==='正在批注 3','框选结束立即出现编号')
  await typeText('调整这块区域的间距。')
  await clickSurface('editor','save');await ready()
  assert.equal((await state()).count,1)
  const region=(await state()).saved.at(-1).annotation.items[0]
  for(const [key,expected] of Object.entries({x:area.x/viewport.width,y:area.y/viewport.height,width:area.width/viewport.width,height:area.height/viewport.height}))assert.ok(Math.abs(region.rect[key]-expected)<.003,'框选必须保留实际拖动范围 '+key)
  assert.ok(Math.abs(region.point.x-(area.x+area.width/2)/viewport.width)<.003&&Math.abs(region.point.y-(area.y+area.height/2)/viewport.height)<.003,'区域编号位于拖选中心')
  await clickMarker(region.number)
  await clickSurface('editor','options')
  await waitFor(()=>surface('editor','!document.querySelector("#editor-menu").hidden'))
  assert.equal(await surface('editor','!document.querySelector("#properties-unavailable").hidden'),true,'框选不能冒充已选中可编辑元素')
  await clickSurface('editor','delete');await ready()
  assert.equal((await state()).count,0,'删除最后一条时必须移除附件和编号')
  assert.equal(await attachments.count(),0)
  await dragWebsite({x:area.x+area.width,y:area.y+area.height,width:-area.width,height:-area.height})
  for(const [key,value] of Object.entries((await state()).rect))assert.ok(Math.abs(value-region.rect[key])<.003,'反向拖动选择相同范围 '+key)
  await clickSurface('editor','options');await clickSurface('editor','cancel');await ready()
  assert.equal((await state()).count,0,'取消框选不生成附件')
  await clickWebsite('h1')
  await clickSurface('editor','options')
  await waitFor(()=>surface('editor','document.querySelector("#element-tag").textContent'),v=>v==='<h1>','框选后可直接点选元素，无须切换模式')
  await clickSurface('editor','cancel');await ready()
  await clickSurface('toolbar','close');await waitFor(state,s=>!s.active)
  await app.evaluate(()=>globalThis.annotationSmoke.win.setSize(760,620))
  await waitFor(()=>website('innerWidth'),width=>width<340,'窄视口')
  await page.getByRole('button',{name:'批注',exact:true}).click();await ready()
  await clickWebsite('h1')
  await typeText('这是一段用于检查窄窗口换行和输入高度的较长批注。'.repeat(12))
  const fits=kind=>surface(kind,'(()=>{const e=document.querySelector(".shell"),r=e.getBoundingClientRect();return {width:innerWidth,height:innerHeight,right:r.right,bottom:r.bottom,overflow:e.scrollWidth>e.clientWidth}})()')
  for(const kind of ['editor','toolbar']){
    const layout=await waitFor(()=>fits(kind),layout=>!layout.overflow&&layout.right<=layout.width&&layout.bottom<=layout.height,'窄视口'+kind+'布局完成')
    assert.ok(!layout.overflow&&layout.right<=layout.width&&layout.bottom<=layout.height,'窄视口不能裁掉'+kind+JSON.stringify(layout))
  }
  await screenshot('04-narrow-editor.png')
  await clickSurface('editor','options');await waitFor(()=>surface('editor','!document.querySelector("#editor-menu").hidden'))
  await clickSurface('editor','cancel');await ready()
  await clickSurface('toolbar','close');await waitFor(state,s=>!s.active)
  await page.getByRole('button',{name:'批注',exact:true}).click()
  await waitFor(state,s=>s.editing,'重进批注恢复未提交文字')
  assert.equal(await surface('editor','document.querySelector("textarea").value'),'这是一段用于检查窄窗口换行和输入高度的较长批注。'.repeat(12))
  await waitFor(()=>markerGeometry(true),marks=>marks.length===1&&marks[0].label==='正在批注 4','恢复草稿时恢复相同编号')
  await clickSurface('editor','save');await ready()
  assert.equal((await state()).count,1)
  await website('document.querySelector("#property-target").scrollIntoView({block:"center"})')
  const propertyPoint=await website('(()=>{const r=document.querySelector("#property-target").getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()')
  await dragWebsite({...propertyPoint,width:2,height:1})
  const propertyNumber=(await state()).number,propertyCapture=await app.evaluate(()=>[...globalThis.annotationSmoke.browser.pages.values()][0].annotations.current.capture.id)
  const beforeProperties=await state()
  const propertyState=()=>website('(()=>{const e=document.querySelector("#property-target"),s=getComputedStyle(e);return{text:e.textContent,color:s.color,background:s.backgroundColor,size:s.fontSize,font:s.fontFamily,weight:s.fontWeight,opacity:s.opacity,radius:s.borderRadius,border:s.borderTopWidth,padding:s.paddingTop,margin:s.marginLeft,width:s.width,height:s.height}})()')
  const originalProperties=await propertyState()
  await clickSurface('editor','options')
  await waitFor(()=>surface('editor','document.querySelector("#element-tag").textContent'),value=>value==='<strong>','属性回显')
  assert.equal(await surface('editor','document.querySelector("[data-property=text]").value'),'000')
  assert.equal(await surface('editor','document.querySelector("[data-property=font-size]").value'),'24.8')
  assert.equal(await surface('editor','document.querySelectorAll("[data-property]").length'),20)
  const rejected=await app.evaluate(async()=>{
    const a=[...globalThis.annotationSmoke.browser.pages.values()][0].annotations,result=[]
    for(const updates of [{'color':'red','background-image':'url(https://example.invalid/blocked)'},{position:'fixed'},{opacity:'NaN'}]){
      try{await a.runtime.properties(a.current.anchor,updates);result.push(false)}catch{result.push(true)}
    }
    return result
  })
  assert.deepEqual(rejected,[true,true,true],'任意资源地址、非白名单字段和非法数字都必须被拒绝')
  assert.equal((await propertyState()).color,originalProperties.color,'多字段请求被拒绝时不能部分写入')
  await typeProperty('text','<b>只是文本</b>')
  await waitFor(propertyState,p=>p.text==='<b>只是文本</b>','文本按字面显示')
  assert.equal(await website('document.querySelector("#property-target").childElementCount'),0,'文本编辑不能执行 HTML')
  await typeProperty('opacity','2')
  await waitFor(()=>surface('editor','document.querySelector("#error").textContent'),Boolean,'非法属性提示')
  assert.equal((await propertyState()).opacity,'1','非法属性不能写入网页')
  await typeProperty('opacity','0.8')
  await waitFor(propertyState,p=>p.opacity==='0.8','透明度预览')
  await typeProperty('text','123')
  await waitFor(propertyState,p=>p.text==='123','文本预览')
  await typeProperty('color','#234567')
  await waitFor(propertyState,p=>p.color==='rgb(35, 69, 103)','文本颜色预览')
  await typeProperty('background-color','#edfff5')
  await waitFor(propertyState,p=>p.background==='rgb(237, 255, 245)','背景预览')
  await selectProperty('font-family','Arial')
  await waitFor(propertyState,p=>p.font==='Arial','字体预览')
  await selectProperty('font-weight','600')
  await waitFor(propertyState,p=>p.weight==='600','字重预览')
  await typeProperty('font-size','32')
  await waitFor(propertyState,p=>p.size==='32px','字号预览')
  await typeProperty('border-radius','8')
  await typeProperty('border-color','#234567')
  await typeProperty('border-width','1')
  await waitFor(propertyState,p=>p.border==='1px'&&p.radius==='8px','边框预览')
  await surface('editor','document.querySelector("#property-fields").scrollTop=0')
  await screenshot('05-properties-top.png')
  await surface('editor','document.querySelector("#aspect").scrollIntoView({block:"nearest"})')
  const dimensions=await propertyState(),aspect=parseFloat(dimensions.width)/parseFloat(dimensions.height)
  await clickSurface('editor','aspect')
  await typeProperty('width','96')
  await waitFor(propertyState,p=>Math.abs(parseFloat(p.width)/parseFloat(p.height)-aspect)<.03,'宽高锁定联动')
  await typeProperty('padding-top','6')
  await typeProperty('margin-left','4')
  await waitFor(propertyState,p=>p.padding==='6px'&&p.margin==='4px','四边间距预览')
  await surface('editor','document.querySelector("[data-spacing=padding]").scrollIntoView({block:"nearest"})')
  await clickSurface('editor','spacing-padding')
  const propertyLayout=await waitFor(()=>fits('editor'),p=>!p.overflow&&p.right<=p.width&&p.bottom<=p.height,'窄视口属性面板完整可见')
  assert.ok(propertyLayout)
  assert.equal(await surface('editor','(()=>{const e=document.querySelector("#property-fields");return e.scrollHeight>e.clientHeight&&e.scrollTop>0})()'),true,'属性区域必须能滚动')
  await screenshot('06-properties-spacing.png')
  assert.equal((await state()).saved.length,beforeProperties.saved.length,'预览属性不能保存附件')
  assert.equal((await state()).submits,beforeProperties.submits,'预览属性不能发送')
  await holdCompare(true)
  await waitFor(propertyState,p=>p.text==='000'&&p.size===originalProperties.size,'按住比较恢复原属性')
  await holdCompare(false)
  await waitFor(propertyState,p=>p.text==='123'&&p.size==='32px','松开比较恢复预览')
  assert.equal(await surface('editor','document.querySelector("textarea").value'),'','本条仅调整属性，没有批注正文')
  await clickSurface('toolbar','close');await waitFor(state,s=>!s.active)
  await waitFor(propertyState,p=>p.text===originalProperties.text&&p.size===originalProperties.size,'退出撤回未保存的属性预览')
  assert.equal((await state()).saved.length,beforeProperties.saved.length,'退出不能把预览自动保存')
  await page.getByRole('button',{name:'批注',exact:true}).click()
  await waitFor(state,s=>s.editing&&s.number===propertyNumber,'恢复同一纯属性草稿编号')
  await waitFor(propertyState,p=>p.text==='123'&&p.size==='32px','重进恢复属性预览')
  assert.equal(await app.evaluate(()=>[...globalThis.annotationSmoke.browser.pages.values()][0].annotations.current.capture.id),propertyCapture,'恢复草稿不能重新截图')
  await clickSurface('editor','options')
  await waitFor(()=>surface('editor','document.querySelector("[data-property=font-size]").value'),v=>v==='32','恢复属性面板值')
  await clickSurface('editor','save');await ready()
  const propertyFile=(await state()).saved.at(-1)
  assert.equal(propertyFile.annotation.id,propertyCapture,'属性变更仍使用点选时的固定截图')
  assert.equal(propertyFile.annotation.items[0].number,propertyNumber)
  for(const label of ['文本：','文本颜色：','背景：','不透明度：','字体：','字号：','字重：','边框圆角半径：','边框颜色：','边框宽度：','宽度：','高度：','内边距上：','外边距左：'])assert.ok(propertyFile.annotation.items[0].text.includes(label),label+'必须进入普通批注说明')
  assert.equal((await state()).submits,beforeProperties.submits,'保存属性只加入草稿')
  await clickMarker(propertyNumber)
  await clickSurface('editor','options')
  await waitFor(()=>surface('editor','document.querySelector("[data-property=font-size]").value'),v=>v==='32','再次编辑回显已保存属性')
  await typeProperty('font-size','40')
  await waitFor(propertyState,p=>p.size==='40px')
  await clickSurface('toolbar','close');await waitFor(state,s=>!s.active)
  await waitFor(propertyState,p=>p.size==='32px','退出已有批注只撤回未保存部分')
  await page.getByRole('button',{name:'批注',exact:true}).click()
  await waitFor(state,s=>s.editing&&s.number===propertyNumber,'恢复正在编辑的已有批注')
  await waitFor(propertyState,p=>p.size==='40px','恢复已有批注的未保存修改')
  await clickSurface('editor','options')
  await clickSurface('editor','cancel');await ready()
  assert.equal((await propertyState()).size,'32px','取消编辑恢复已保存预览，而不是覆盖为最初样式')
  await clickWebsite('#property-target')
  await clickSurface('editor','options')
  await waitFor(()=>surface('editor','document.querySelector("#element-tag").textContent'),v=>v==='<strong>')
  await typeProperty('font-size','44')
  await typeProperty('text','456')
  await waitFor(propertyState,p=>p.size==='44px'&&p.text==='456')
  await typeText('这段说明只属于批注，不进入网页。')
  assert.equal(await website('document.body.innerText.includes("这段说明只属于批注")'),false)
  await clickSurface('editor','cancel');await ready()
  await waitFor(propertyState,p=>p.size==='32px'&&p.text==='123','取消新属性回滚到此前保存值')
  await website('scrollTo(0,0)')
  await clickWebsite('h1')
  const missingNumber=(await state()).number,missingCapture=await app.evaluate(()=>[...globalThis.annotationSmoke.browser.pages.values()][0].annotations.current.capture.id)
  await typeText('目标消失后也要保留这段说明。')
  await clickSurface('editor','options');await typeProperty('font-size','38')
  await waitFor(()=>website('getComputedStyle(document.querySelector("h1")).fontSize'),v=>v==='38px','目标删除前的未保存属性')
  await website('document.querySelector("h1").remove()')
  await ready()
  await waitFor(()=>surface('toolbar','document.querySelector("#error").textContent'),v=>v?.includes('重新选择目标'),'目标消失后提示重新选择')
  await clickSurface('toolbar','send')
  assert.equal((await state()).submits,1,'重选中的草稿不能被发送按钮跳过')
  await clickSurface('toolbar','close');await waitFor(state,s=>!s.active)
  await page.getByRole('button',{name:'批注',exact:true}).click();await ready()
  const replacementSize=await website('getComputedStyle(document.querySelector("#action")).fontSize')
  await clickWebsite('#action')
  assert.equal((await state()).number,missingNumber,'重选目标沿用未保存编号')
  const recoveredText=await surface('editor','document.querySelector("textarea").value')
  assert.ok(recoveredText.includes('目标消失后也要保留这段说明。'))
  assert.ok(recoveredText.includes('字号：')&&recoveredText.includes('38px'),'旧目标属性转为说明，不能丢失')
  assert.equal(await website('getComputedStyle(document.querySelector("#action")).fontSize'),replacementSize,'旧目标属性不能自动修改新目标')
  assert.notEqual(await app.evaluate(()=>[...globalThis.annotationSmoke.browser.pages.values()][0].annotations.current.capture.id),missingCapture,'重选必须使用新目标的截图')
  assert.equal(await website('document.body.innerText.includes("目标消失后也要保留这段说明")'),false,'恢复文字仍不得进入网页 DOM')
  await clickSurface('editor','save');await ready()
  const attachmentCountBeforeNavigation=await attachments.count()
  const oldIdentity=await website('documentIdentity')
  await app.evaluate(async()=>{
    const s=globalThis.annotationSmoke,c=s.browser.contents(s.win,s.scope)
    await c.loadURL(c.getURL()+'?navigation=1')
  })
  await waitFor(()=>website('document.readyState'),value=>value==='complete')
  assert.notEqual(await website('documentIdentity'),oldIdentity,'确实发生了新文档导航')
  assert.equal((await state()).active,false,'真实导航必须退出旧文档批注')
  assert.equal(await attachments.count(),attachmentCountBeforeNavigation,'导航只清网页标记，保留聊天草稿')
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({ok:true,electron:await app.evaluate(()=>process.versions.electron),continuousAnnotations:2,singleEntry:true,codexHint:true,unifiedGestures:true,reverseRegion:true,clickTolerance:true,spaceInteraction:true,spaceMarkerPassthrough:true,spaceModifierGuard:true,propertyDraftResume:true,propertyEditResume:true,missingTargetReselect:true,immediateMarker:true,markerWhilePreparing:true,propertyEditor:true,propertyPreview:true,propertyCancel:true,propertyOnlySave:true,propertyCompare:true,propertyScroll:true,markerEdit:true,regionSelect:true,lastItemDelete:true,scrollGeometry:true,narrowLayout:true,navigationInvalidation:true,clickPoint:true,realTimeCanvas:true,saveFailureRetry:true,sendFailureRetry:true,websiteClicks:await website('clicks'),navigationCountUnchanged:true,explicitSendOnly:true,output}))
  }
} catch(error) {
  if(app)console.error(JSON.stringify(await app.evaluate(()=>{const s=globalThis.annotationSmoke,a=s&&[...s.browser.pages.values()][0]?.annotations;return {ownerFocused:s?.win.isFocused(),websiteFocused:s&&s.browser.contents(s.win,s.scope).isFocused(),events:s?.events,viewportReports:s?.viewportReports,keys:s?.keys.slice(-8),count:a?.count(),active:a?.active,visible:a?.visible,region:a?.region,runtimeActive:a?.runtime.active,toolbarError:a?.toolbarError,pending:a?.pending?.requestId,editor:a?.current&&{point:a.current.capture.point,text:a.current.text}}}).catch(()=>({}))))
  if(page)await page.screenshot({path:join(output,'failure.png'),timeout:5000}).catch(()=>{})
  throw error
} finally {
  for(const response of pendingImages)response.end()
  if(app){
    // 隔离夹具没有生产窗口的回收钩子，先释放其原生视图再退出。
    await app.evaluate(()=>{
      const s=globalThis.annotationSmoke
      if(!s)return
      s.releaseObserve?.()
      s.browser.close(s.win,s.scope)
      s.win.destroy()
    }).catch(()=>{})
    await app.close()
  }
  if(legacy)await new Promise(resolve=>server.httpServer.close(resolve));else await server.close()
}
