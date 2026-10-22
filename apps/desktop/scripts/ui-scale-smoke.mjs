/**
 * [INPUT]: 真实缩放控制器、现代 Electron 与 Electron 22 二进制。
 * [OUTPUT]: 验证六档缩放、三种 DPI、跨工作台/原生预览同步、导航恢复和导出分区隔离。
 * [POS]: 桌面与 Win7 共用的内核烟测；本机运行不代替 Windows 的字体与输入法验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { electronEnvironment } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const controller = compile('../src/main/ui-scale.ts')
const contract = compile('../../../packages/host-bridge/src/ui-scale.ts')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-ui-scale-'))
const server = createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  response.end(`<!doctype html><style>
    body{margin:0;font:16px sans-serif}header{height:calc(32px / var(--ui-scale,1))}
    main{display:flex;height:calc(100vh - 32px / var(--ui-scale,1))}
    aside{width:200px;flex-shrink:0}section{flex:1;min-width:0}#native{width:45%;flex-shrink:0}
    .portal{position:fixed;right:12px;top:48px;padding:12px;font-size:14px}
  </style><header></header><main><aside>侧栏</aside><section>对话<input value="草稿"><pre>code()</pre></section><div id="native"></div></main><div class="portal">菜单</div>`)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}/`
const main = join(directory, 'main.cjs')
writeFileSync(main, `
const assert=require('node:assert/strict'),fs=require('node:fs');
const {app,BrowserWindow,BrowserView,WebContentsView}=require('electron');
const [output,profile,url,flavor]=process.argv.slice(-4);
app.setPath('userData',profile);
const contract={exports:{}};
new Function('exports',${JSON.stringify(contract)})(contract.exports);
let prefs={}; const listeners=new Set();
const moduleScale={exports:{}};
new Function('require','exports',${JSON.stringify(controller)})(id=>id==='@monkeyai/host-bridge'?contract.exports:{readPrefs:()=>prefs,onPrefsChanged:listener=>{listeners.add(listener);return()=>listeners.delete(listener)}},moduleScale.exports);
const {followUiScale}=moduleScale.exports;
const pause=()=>new Promise(resolve=>setTimeout(resolve,90));
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false,useContentSize:true,width:1100,height:720,webPreferences:{sandbox:true}});
  const create=(partition,bounds,visible=true)=>{
    const options={webPreferences:{partition,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}};
    const view=flavor==='legacy'?new BrowserView(options):new WebContentsView(options);
    if(visible){if(flavor==='legacy')win.addBrowserView(view);else win.contentView.addChildView(view);}
    view.setBounds(bounds);return view;
  };
  const full={x:0,y:0,width:1100,height:720};
  const workbench=create('app',full),remote=create('remote-app',full,false),preview=create('preview',full),exporter=create('export',full,false);
  for(const view of [workbench,remote,preview])followUiScale(view.webContents);
  for(const view of [workbench,remote,preview,exporter])await view.webContents.loadURL(url);
  win.showInactive();
  assert.equal(workbench.webContents.getZoomFactor(),1);
  const rows=[];
  for(const scale of contract.exports.UI_SCALES){
    prefs={uiScale:scale};for(const listener of listeners)listener(prefs,prefs);
    await workbench.webContents.executeJavaScript('document.documentElement.style.setProperty("--ui-scale",'+JSON.stringify(String(scale/100))+')');
    await pause();
    for(const view of [workbench,remote,preview])assert.equal(view.webContents.getZoomFactor(),scale/100);
    const metrics=await workbench.webContents.executeJavaScript('(()=>{const r=document.getElementById("native").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,header:document.querySelector("header").getBoundingClientRect().height,font:getComputedStyle(document.body).fontSize,overflow:document.documentElement.scrollWidth>innerWidth}})()');
    assert.equal(metrics.font,'16px');assert.equal(metrics.overflow,false);
    assert.ok(Math.abs(metrics.header*scale/100-32)<.1,'native titlebar stays 32 DIP');
    const bounds=Object.fromEntries(['x','y','width','height'].map(key=>[key,Math.round(metrics[key]*scale/100)]));
    preview.setBounds(bounds);await pause();
    const child=await preview.webContents.executeJavaScript('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})');
    assert.ok(Math.abs(child.width-metrics.width)<2,'preview and host use the same logical width '+JSON.stringify({flavor,electron:process.versions.electron,scale,metrics,bounds,child}));
    assert.ok(Math.abs(child.height-metrics.height)<2,'preview and host use the same logical height');
    assert.equal(exporter.webContents.getZoomFactor(),1,'export at the same origin is isolated by partition');
    rows.push({scale,bounds,child});
  }
  const reopened=create('new-app',full,false);followUiScale(reopened.webContents);await reopened.webContents.loadURL(url+'new');
  assert.equal(reopened.webContents.getZoomFactor(),1.2);
  preview.webContents.setZoomFactor(1);await preview.webContents.loadURL(url+'next');
  assert.equal(preview.webContents.getZoomFactor(),1.2,'navigation restores the display preference');
  assert.equal(exporter.webContents.getZoomFactor(),1);
  fs.writeFileSync(output,JSON.stringify({electron:process.versions.electron,chrome:process.versions.chrome,platform:process.platform,rows}));
  win.destroy();app.exit(0);
}).catch(error=>{console.error(error);app.exit(1)});
`)

try {
  for (const [flavor, loader] of [['legacy', createRequire(new URL('../../desktop-win7/package.json', import.meta.url))], ['modern', require]]) {
    for (const dpi of [1, 1.25, 1.5]) {
      const output = join(directory, `${flavor}-${dpi}.json`)
      const child = spawn(loader('electron'), [`--force-device-scale-factor=${dpi}`, main, output, join(directory, `${flavor}-${dpi}-profile`), url, flavor], { env: electronEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
      let errors = ''
      child.stderr.on('data', value => { errors += value }); child.stdout.resume()
      const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
      try {
        const status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
        assert.equal(status, 0, errors)
        const report = JSON.parse(readFileSync(output, 'utf8'))
        console.log(JSON.stringify({ flavor, dpi, electron: report.electron, chrome: report.chrome, scales: report.rows.map(row => row.scale), passed: true }))
      } finally { clearTimeout(timer) }
    }
  }
} finally {
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
  rmSync(directory, { recursive: true, force: true })
}
