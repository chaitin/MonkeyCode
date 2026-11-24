/**
 * [INPUT]: 依赖真实 Electron、原生窗口工厂和 preload、知识库页面、隔离账号夹具及 Vite。
 * [OUTPUT]: 验证卡片创建独立系统窗口、重复打开保留页面、关闭及账号切换隔离，并保存窗口截图。
 * [POS]: 知识库原生窗口冒烟；只使用临时 profile 和内存资料，不启动真实账号运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { DEVICE_UUID_PATTERN, ErrorCode, UPLOAD_FILE_BYTES_MAX } from '@monkeyai/protocol'
import { DESKTOP_TITLEBAR_HEIGHT } from '@monkeyai/host-bridge'
import { listenViteServer } from '../../web/test/helpers/vite-server.mjs'
import { writeModernPlatform } from './modern-platform-fixture.mjs'
import { electronBinary, electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'

const require = createRequire(import.meta.url), ts = require('typescript')
const root = fileURLToPath(new URL('../../../', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'monkeyai-knowledge-windows-'))
const output = join(root, '.cache/knowledge-design')
mkdirSync(output, { recursive: true }); mkdirSync(join(dir, 'preload'))
writeModernPlatform(dir)
const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const sources = Object.fromEntries(['ipc', 'device-workbench', 'app-window', 'window-visibility', 'knowledge-windows', 'titlebar-colors'].map(name => [name, compile(readFileSync(new URL(`../src/main/${name}.ts`, import.meta.url), 'utf8'))]))
const index = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
const factory = index.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createKnowledgeWorkbench')
if (!factory) throw new Error('Knowledge window factory missing')
// 夹具自行注入内存账号；真实桥接换名暴露，避免覆盖 contextBridge 的只读宿主对象。
const preload = compile(readFileSync(new URL('../src/preload/bridge.ts', import.meta.url), 'utf8'))
  .replaceAll('require("@monkeyai/protocol")', JSON.stringify({ ErrorCode, UPLOAD_FILE_BYTES_MAX }))
  .replace("exposeInMainWorld('monkeyai',", "exposeInMainWorld('knowledgeSmokeHost',")
writeFileSync(join(dir, 'preload/index.js'), `(function(){const exports = {};\n${preload}\nexports.exposeHostApi(() => '');})()`)
const server = await listenViteServer({
  root: join(root, 'apps/web'), configFile: join(root, 'apps/web/vite.config.ts'), cacheDir: join(dir, 'vite'), logLevel: 'error',
  plugins: [{ name: 'knowledge-smoke-route', configureServer(vite) {
    vite.middlewares.use((req, _res, next) => {
      const match = /^\/knowledge-bases\/([0-9a-f-]+)$/.exec(req.url ?? '')
      if (match) req.url = `/test/knowledge-bases-preview.html?kb=${match[1]}`
      next()
    })
  } }],
})
const origin = `http://127.0.0.1:${server.port}`
writeFileSync(join(dir, 'main.cjs'), `
const assert = require('node:assert/strict'), fs = require('node:fs'), {join} = require('node:path');
const electron = require('electron'), {app,BrowserWindow} = electron;
app.on('web-contents-created', (_event, contents) => contents.on('console-message', details => {if(details.level==='error')process.stderr.write(details.message+'\\n')}));
app.setPath('userData', ${JSON.stringify(join(dir, 'profile'))});
const platform = require('./platform.cjs'); platform.installDesktopPlatform(require('./platform-modern.cjs').modernPlatform);
const sources = ${JSON.stringify(sources)}, modules = new Map(), observers = new Set();
let account = {id:'preview',user:{id:'10000000-0000-4000-8000-000000000001'},server:{url:'https://knowledge-preview.invalid'}};
const prefs = {readPrefs:()=>({theme:'light'}),onPrefsChanged:()=>()=>{}};
function load(name) {
  if(modules.has(name))return modules.get(name);
  const m={exports:{}};
  const dependencies={electron,'../platform':platform,'@monkeyai/protocol':${JSON.stringify({ErrorCode, DEVICE_UUID_PATTERN})},'@monkeyai/host-bridge':${JSON.stringify({DESKTOP_TITLEBAR_HEIGHT})},
    './prefs':prefs,'./paths':{resourcesDir:${JSON.stringify(join(root, 'apps/desktop/resources'))}},'./updater':{sessionEnding(){}},'./logging':{writeLog(){}},
    './accounts':{currentAccount:()=>account,addAccountChangeListener:fn=>{observers.add(fn);return()=>observers.delete(fn)}}};
  new Function('require','exports','module',sources[name])(id=>dependencies[id]??(id.startsWith('./')?load(id.slice(2)):require(id)),m.exports,m);
  modules.set(name,m.exports);return m.exports;
}
async function waitFor(check) {const until=Date.now()+25000;while(Date.now()<until){if(await check())return;await new Promise(r=>setTimeout(r,50))}throw Error('Knowledge window assertion timed out')}
app.whenReady().then(async()=>{
  const {createAppWindow}=load('app-window'), {DeviceWorkbench}=load('device-workbench');
  const mainWindow=createAppWindow({title:'Knowledge catalog smoke',quitting:()=>false});
  const main=new DeviceWorkbench(mainWindow,{preload:${JSON.stringify(join(dir,'preload/index.js'))},sandbox:true,contextIsolation:true,nodeIntegration:false},owner=>{mainWindow.show();owner.focus()},undefined,true);
  main.setVisible(true);main.show();
  const deps={createAppWindow,DeviceWorkbench,BrowserWindow,mainWindow,webDevUrl:${JSON.stringify(origin)},WEB_URL:'app://monkeyai/',URL,join,__dirname:${JSON.stringify(join(dir,'main'))},
    productName:()=> 'MonkeyAI',resolveLocale:()=> 'en',readPrefs:prefs.readPrefs,app,quitting:false,configureWorkbench:owner=>owner.webContents.setWindowOpenHandler(()=>({action:'deny'})),writeLog(){}};
  const create=new Function(...Object.keys(deps),${JSON.stringify(compile(factory.getText(index))+'\nreturn createKnowledgeWorkbench;')})(...Object.values(deps));
  const owners=[];load('knowledge-windows').setupKnowledgeWindows(id=>{const owner=create(id);owners.push(owner);return owner});
  try {
    await main.webContents.loadURL(${JSON.stringify(origin+'/test/knowledge-bases-preview.html')});
    await waitFor(()=>main.webContents.executeJavaScript("!!document.querySelector('[data-knowledge-id]')"));
    const clickCard="document.querySelector('[data-knowledge-id=\\\"10000000-0000-4000-8000-000000000010\\\"]').click()";
    await main.webContents.executeJavaScript(clickCard);
    await waitFor(()=>owners.length===1);
    const owner=owners[0], window=owner.nativeWindow(), frame=owner.webContents;
    await waitFor(()=>frame.executeJavaScript("!!document.querySelector('[role=treeitem]')").catch(()=>false));
    assert.notEqual(window.id,mainWindow.id);assert.equal(window.getParentWindow(),null);assert.equal(window.isModal(),false);
    assert.notDeepEqual(window.getNativeWindowHandle(),mainWindow.getNativeWindowHandle());
    assert.equal(await frame.executeJavaScript("!!document.querySelector('[role=dialog]')"),false);
    assert.equal(await main.webContents.executeJavaScript("!!document.querySelector('[role=tree]')"),false);
    await frame.executeJavaScript("document.querySelector('[data-node-id=\\\"10000000-0000-4000-8000-000000001000\\\"]').click()");
    await waitFor(()=>frame.executeJavaScript("!!document.querySelector('.knowledge-reader-content')"));
    await main.webContents.executeJavaScript(clickCard);
    assert.equal(owners.length,1);assert.equal(owner.webContents,frame);
    assert.equal(await frame.executeJavaScript("document.querySelector('[role=treeitem][aria-selected=true]')?.getAttribute('data-node-id')"),'10000000-0000-4000-8000-000000001000');
    await frame.executeJavaScript('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
    const screenshot=await frame.capturePage();assert.equal(screenshot.isEmpty(),false);
    fs.writeFileSync(${JSON.stringify(join(output,'native-window.png'))},screenshot.toPNG());
    const closed=new Promise(r=>window.once('closed',r));window.close();await closed;
    assert.equal(mainWindow.isDestroyed(),false);assert.equal(main.isDestroyed(),false);
    assert.equal(await main.webContents.executeJavaScript("!!document.querySelector('[data-knowledge-id]')"),true);
    await main.webContents.executeJavaScript(clickCard);await waitFor(()=>owners.length===2);
    assert.notEqual(owners[1].nativeWindow().id,window.id);
    account=null;for(const observer of observers)observer();
    assert.equal(owners[1].nativeWindow().isDestroyed(),true);assert.equal(mainWindow.isDestroyed(),false);
    process.stdout.write('知识库原生窗口冒烟通过：独立系统窗口、完整目录页、重复打开保留选择、关闭不影响主窗口、重开及切账号清理。\\n');
  } finally {for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.destroy()}
}).then(()=>app.exit(0)).catch(error=>{process.stderr.write(String(error.stack||error)+'\\n');app.exit(1)});
`)
try {
  const child = spawn(electronBinary(), electronSmokeArguments(join(dir, 'main.cjs')), { env: electronEnvironment(), stdio: 'inherit' })
  const timer = setTimeout(() => child.kill(), 90000)
  try {
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
    if (code !== 0) throw new Error(`Knowledge window smoke exited with ${code}`)
  } finally { clearTimeout(timer) }
} finally { await server.close(); rmSync(dir, { recursive: true, force: true }) }
