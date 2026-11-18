/**
 * [INPUT]: 真实 Electron、生产 BrowserHost/批注模块、React 组件及回环夹具。
 * [OUTPUT]: 验证无副作用点选、标记点击、草稿合并和固定预览，保存实际运行截图。
 * [POS]: 隔离 profile 的批注验收，不访问用户会话，不调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { electronBinary, electronEnvironment } from './electron-environment.mjs'
const root = fileURLToPath(new URL('../../..', import.meta.url))
const webRequire = createRequire(join(root, 'apps/web/package.json'))
const { _electron } = webRequire('playwright')
const { createServer } = await import(pathToFileURL(webRequire.resolve('vite')).href)
const { build } = createRequire(join(root, 'apps/browser-extension/package.json'))('esbuild')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-annotation-'))
const output = process.env.MONKEYAI_ANNOTATION_OUTPUT || join(root, '.cache/browser-annotation-smoke')
mkdirSync(output, { recursive: true })
const server = await createServer({ root: join(root, 'apps/web'), configFile: join(root, 'apps/web/vite.config.ts'), cacheDir: join(directory, 'vite'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 }, plugins: [{ name: 'annotation-fixture', configureServer(s) { s.middlewares.use('/annotation-fixture', (_req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(fixture) }) } }] })
const fixture = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>项目概览</title><style>*{box-sizing:border-box}body{margin:0;background:#f6f8fb;color:#172337;font:15px system-ui;min-height:1400px}header{height:68px;background:white;border-bottom:1px solid #e8edf4;padding:22px 30px;font-weight:650}main{padding:36px}h1{font-size:30px;margin:0 0 8px}.hint{color:#7b8799}section{display:flex;gap:18px;margin:30px 0}article{background:white;border:1px solid #e7ecf3;border-radius:16px;padding:24px;flex:1}strong{font-size:27px;display:block;margin-top:12px}button{background:#ff7651;color:white;border:0;border-radius:10px;padding:14px 26px;font-size:15px;cursor:pointer}.panel{background:white;border:1px solid #e7ecf3;border-radius:16px;padding:26px;height:240px}p{line-height:1.8}</style><header>工作空间　 /　 项目概览</header><main><h1>让每一个想法，有序发生</h1><div class="hint">查看项目进度，和团队一起完成下一件事。</div><section><article>进行中项目<strong>12</strong></article><article>本周已完成<strong>28</strong></article><article>团队协作<strong>96%</strong></article></section><div class="panel"><h2>设计工作台</h2><p>从清晰的页面开始，让重要的信息更容易被看见。</p><button id="action" onclick="window.clicks=(window.clicks||0)+1">创建新项目</button></div></main><script>window.clicks=0</script></html>'
await server.listen()
const origin = server.resolvedUrls.local[0]
writeFileSync(join(directory, 'preload.cjs'), `
const {contextBridge,ipcRenderer}=require('electron');
const subscribe=(channel,listener)=>{const handle=(_event,value)=>listener(value);ipcRenderer.on(channel,handle);return()=>ipcRenderer.removeListener(channel,handle)};
const browser=Object.fromEntries(['restore','show','hide','navigate','action','capture','close','pickAnnotation','captureAnnotation','cancelAnnotation','markAnnotations','saveAnnotation'].map(name=>[name,(...args)=>ipcRenderer.invoke('annotation-test:browser',name,...args)]));
browser.onState=listener=>subscribe('workspace:browser:state',listener);
browser.onFocusAddress=()=>()=>{};
browser.onAnnotationMarker=listener=>subscribe('workspace:browser:annotation-marker',listener);
contextBridge.exposeInMainWorld('annotationTest',{browser,previewAttachment:uri=>ipcRenderer.invoke('annotation-test:preview',uri)});
`)
const entry = `
import { app, BrowserWindow, ipcMain } from 'electron'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, resolve, sep } from 'node:path'
import { BrowserHost } from ${JSON.stringify(join(root, 'apps/desktop/src/main/browser-host.ts'))}
import { BrowserAnnotationFiles } from ${JSON.stringify(join(root, 'apps/desktop/src/main/browser/annotations.ts'))}
import { installDesktopPlatform } from ${JSON.stringify(join(root, 'apps/desktop/src/platform/index.ts'))}
import { modernPlatform } from ${JSON.stringify(join(root, 'apps/desktop/src/platform/modern.ts'))}
app.setName('网页批注隔离验收')
app.setPath('userData',join(${JSON.stringify(directory)},'profile'))
installDesktopPlatform(modernPlatform)
app.whenReady().then(async()=>{
 const win=new BrowserWindow({width:1440,height:960,show:true,webPreferences:{preload:join(${JSON.stringify(directory)},'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}})
 const browser=new BrowserHost({workspace:async()=>${JSON.stringify(directory)},locale:()=> 'zh-CN'})
 const files=new BrowserAnnotationFiles(()=>join(${JSON.stringify(directory)},'assets'))
 const scope={accountId:'annotation-test',sessionId:'annotation-session',tabId:'main'}
 const events=[]
 let reportMarked
 const marked=new Promise(resolve=>{reportMarked=resolve})
 ipcMain.handle('annotation-test:browser',async(event,name,target,...args)=>{
   if(event.sender!==win.webContents||target.accountId!==scope.accountId||target.sessionId!==scope.sessionId)throw new Error('测试归属错误')
   events.push({call:name})
   if(name==='saveAnnotation')return files.save(target,...args)
   const value=await browser[name](win,target,...args)
   if(name.includes('Annotation'))events.push({result:name,id:value?.id,empty:value===null})
   if(name==='markAnnotations')reportMarked(value)
   return (name==='pickAnnotation'||name==='captureAnnotation')&&value?files.capture(target,value):value
 })
 ipcMain.handle('annotation-test:preview',async(event,uri)=>{
   const path=fileURLToPath(uri)
   if(event.sender!==win.webContents||!resolve(path).startsWith(resolve(${JSON.stringify(directory)})+sep))throw new Error('测试路径越界')
   return {kind:'image',dataUrl:'data:image/png;base64,'+(await readFile(path)).toString('base64')}
 })
 globalThis.annotationSmoke={browser,win,scope,files,events,marked}
 await win.loadURL(${JSON.stringify(new URL('/test/browser-annotation-preview.html', origin).href)})
})
`
await build({ stdin: { contents: entry, resolveDir: root, sourcefile: 'annotation-smoke-main.ts', loader: 'ts' }, outfile: join(directory, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] })
let app, page
try {
  app = await _electron.launch({ executablePath: electronBinary(), args: [join(directory, 'main.cjs')], env: electronEnvironment(), timeout: 30000 })
  page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(15000)
  await page.getByRole('button', { name: '批注', exact: true }).waitFor()
  await app.evaluate(async () => { const {browser,win,scope}=globalThis.annotationSmoke; const c=browser.contents(win,scope); if(c.isLoading())await new Promise(resolve=>c.once('did-stop-loading',resolve)) })
  const preparePick = async () => {
    await app.evaluate(() => {
      const state=globalThis.annotationSmoke,c=state.browser.contents(state.win,state.scope)
      const original=c.debugger.sendCommand.bind(c.debugger)
      state.pickReady=new Promise(resolve=>{
        c.debugger.sendCommand=async(...args)=>{
          const value=await original(...args)
          if(args[0]==='Overlay.setInspectMode'&&args[1]?.mode==='searchForNode'){
            c.debugger.sendCommand=original;resolve()
          }
          return value
        }
      })
    })
    await page.getByRole('button',{name:'批注',exact:true}).click()
    await app.evaluate(()=>globalThis.annotationSmoke.pickReady)
  }
  await preparePick()
  const target = await app.evaluate(async () => {
    const {browser,win,scope}=globalThis.annotationSmoke, c=browser.contents(win,scope)
    return c.executeJavaScript('(()=>{const r=document.querySelector("#action").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,viewport:innerHeight}})()')
  })
  await app.evaluate(async (_electron, r) => {
    const {browser,win,scope}=globalThis.annotationSmoke,c=browser.contents(win,scope)
    const events=globalThis.annotationSmoke.events
    c.debugger.on('message',(_e,method,params)=>{if(method.startsWith('Overlay.'))events.push({method,params})})
    c.debugger.on('detach',(_e,reason)=>events.push({detach:reason}))
    c.sendInputEvent({type:'mouseMove',x:Math.round(r.x+r.width/2),y:Math.round(Math.min(r.y+r.height/2,r.viewport-8))})
    c.sendInputEvent({type:'mouseDown',x:Math.round(r.x+r.width/2),y:Math.round(Math.min(r.y+r.height/2,r.viewport-8)),button:'left',clickCount:1})
    c.sendInputEvent({type:'mouseUp',x:Math.round(r.x+r.width/2),y:Math.round(Math.min(r.y+r.height/2,r.viewport-8)),button:'left',clickCount:1})
  }, target)
  await page.getByRole('textbox', { name: '批注内容', exact: true }).fill('按钮改成深蓝色，保留白字。\n左右留白增加一点。')
  await page.screenshot({path:join(output,'01-inline-editor.png')})
  assert.equal(await app.evaluate(async()=>{const{browser,win,scope}=globalThis.annotationSmoke;return browser.contents(win,scope).executeJavaScript('window.clicks')}),0,'点选不得触发网页按钮')
  await page.getByRole('button',{name:'加入聊天',exact:true}).click()
  await page.getByRole('button',{name:'查看截图和 1 条批注',exact:true}).waitFor()
  const chip=await page.locator('.composer-attachments').boundingBox()
  assert.ok(chip.height>=120,'批注缩略图不能被普通附件的两行限高裁掉')
  assert.equal(await app.evaluate(()=>globalThis.annotationSmoke.marked),true,'静止页面应恢复原网页编号标记')
  await page.locator('.native-viewport-snapshot[data-ready]').waitFor({state:'attached'})
  await page.screenshot({path:join(output,'02-chat-attachment.png')})
  await page.getByRole('button',{name:'查看截图和 1 条批注',exact:true}).click()
  await page.getByText('按钮改成深蓝色，保留白字。',{exact:false}).waitFor()
  await page.screenshot({path:join(output,'03-image-and-comments.png')})
  await page.getByRole('button',{name:'关闭预览',exact:true}).click()
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({ok:true,nativeSelection:true,websiteClicks:0,realReactComponents:true,output}))
} catch(error) { if(app)console.error(JSON.stringify(await app.evaluate(async()=>({events:globalThis.annotationSmoke.events,clicks:await globalThis.annotationSmoke.browser.contents(globalThis.annotationSmoke.win,globalThis.annotationSmoke.scope).executeJavaScript('window.clicks')})).catch(()=>({})))); if(page)console.error(JSON.stringify(await page.evaluate(()=>({elements:[...document.querySelectorAll('main,section,.workspace-browser,.workspace-browser-viewport')].map(e=>({tag:e.tagName,class:e.className,rect:e.getBoundingClientRect().toJSON(),height:getComputedStyle(e).height})),text:document.body.innerText.slice(-1200)})).catch(()=>({})))); if(page)await page.screenshot({path:join(output,'failure.png')}).catch(()=>{}); throw error } finally { if(app)await app.close(); await server.close() }
