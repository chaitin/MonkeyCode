/**
 * [INPUT]: 依赖真实 Electron、两套 CSS 与共享 Textarea 组件。
 * [OUTPUT]: 验证三种缩放、十八组主题下的布局与输入行为，保存截图和 JSON。
 * [POS]: 兼容样式烟测；测试窗口后台仍推进动画帧，本机结果不代替 Windows 字体和 DPI 验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const project = resolve(import.meta.dirname, '../../..')
const load = createRequire(new URL('../package.json', import.meta.url))
const { build } = load('esbuild')
const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-layout-'))
const output = join(project, '.cache/win7-layout')
mkdirSync(output, { recursive: true })
const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {Textarea} from './components/textarea'; createRoot(document.querySelector('#react')).render(React.createElement('form',null,React.createElement(Textarea,{defaultValue:'短文本',style:{maxHeight:'220px',width:'280px'}})));`, resolveDir: join(project, 'packages/ui/src'), loader: 'tsx' }, bundle: true, write: false, platform: 'browser', target: 'chrome108', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })

async function measure() {
  const pause = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  await pause()
  const textarea = document.querySelector('textarea')
  if (!textarea) throw new Error('React Textarea did not mount')
  const height = () => textarea.getBoundingClientRect().height
  const initial = height()
  textarea.value = Array(20).fill('中文输入与长文本换行 abc').join('\n')
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  await pause()
  const expanded = height()
  if (!(expanded > initial + 30 && expanded <= 221 && textarea.scrollHeight > textarea.clientHeight)) throw new Error('Textarea grow/max-height failed')
  textarea.value = '短'
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  await pause()
  const shrunk = height()
  if (Math.abs(shrunk - initial) > 2) throw new Error('Textarea did not shrink')
  textarea.value = '很长的内容 '.repeat(50)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  textarea.form.reset()
  await pause(); await pause()
  if (Math.abs(height() - initial) > 2) throw new Error('Textarea form reset did not resize')
  const rows = [...document.querySelectorAll('.composer-menu-model-row')].map(row => {
    const box = row.getBoundingClientRect()
    const cells = [...row.children].map(child => { const rect = child.getBoundingClientRect(); return { x: rect.x, right: rect.right, width: rect.width } })
    if (cells.some(cell => cell.width <= 0 || cell.x < box.x - 1 || cell.right > box.right + 1)) throw new Error('Model row overflow or collapsed column')
    return cells
  })
  for (let i = 0; i < 4; i++) if (Math.abs(rows[0][i].x - rows[1][i].x) > 1) throw new Error('Model columns do not align')
  const image = document.querySelector('.attachment-image'), rect = image.getBoundingClientRect()
  if (Math.abs(rect.width - 122) > 1 || Math.abs(rect.height - 74) > 1) throw new Error('Attachment border changed dimensions')
  return { initial, expanded, shrunk, rows, attachment: { width: rect.width, height: rect.height }, nativeSizing: CSS.supports('field-sizing', 'content') }
}

try {
  const reports = []
  for (const flavor of ['modern', 'legacy']) {
    const assets = join(project, 'apps/web', flavor === 'legacy' ? 'dist-win7' : 'dist', 'assets')
    const css = readdirSync(assets).filter(name => name.endsWith('.css')).map(name => readFileSync(join(assets, name), 'utf8')).join('\n')
    const server = createServer((request, response) => {
      const name = new URL(request.url, 'http://localhost').pathname
      if (name === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><html><body></body></html>'); return }
      if (!/^\/assets\/[^/]+$/.test(name)) { response.writeHead(404); response.end(); return }
      try { response.end(readFileSync(join(assets, name.slice('/assets/'.length)))) }
      catch { response.writeHead(404); response.end() }
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const config = join(temporary, flavor + '.json'), main = join(temporary, flavor + '.cjs'), result = join(output, flavor + '.json')
    writeFileSync(config, JSON.stringify({ css, js: bundle.outputFiles[0].text, output, result, flavor, url: `http://127.0.0.1:${server.address().port}/` }))
    // 测量依赖动画帧；切回编辑器或另一个测试窗口时也必须继续执行。
    writeFileSync(main, `const {app,BrowserWindow}=require('electron');const fs=require('fs');const input=JSON.parse(fs.readFileSync(${JSON.stringify(config)},'utf8'));app.setPath('userData',${JSON.stringify(join(temporary, flavor))});
app.whenReady().then(async()=>{app.dock?.hide();const win=new BrowserWindow({show:true,width:1000,height:800,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});await win.loadURL(input.url);await win.webContents.insertCSS(input.css);const results=[];
for(const zoom of [1,1.25,1.5]) for(const dark of [false,true]) for(const accent of ['','ink','clay','green','teal','blue','indigo','purple','pink']) {
win.webContents.setZoomFactor(zoom);
await win.webContents.executeJavaScript('document.documentElement.className='+JSON.stringify(dark?'dark':'')+';document.documentElement.dataset.accent='+JSON.stringify(accent)+';document.body.innerHTML='+JSON.stringify('<main style="padding:24px;background:var(--background);color:var(--foreground);min-height:100vh"><h2>模型、附件与中文输入</h2><div class="composer-menu composer-model-menu" style="width:360px"><div class="composer-model-list"><div data-slot="dropdown-menu-radio-group"><div data-slot="dropdown-menu-group">'+[1,2].map(i=>'<div class="composer-menu-model-row" data-shared><span>◎</span><span>中文 Model '+i+'</span><span>所有者</span><span>×'+i+'.0</span></div>').join('')+'</div></div></div></div><div style="margin:20px;color:var(--primary)"><button class="attachment-image" data-variant="thumb" data-state="ready"><span style="display:block;width:120px;height:72px;background:#999">图片预览</span></button></div><div id="react"></div></main>'));
await win.webContents.executeJavaScript(input.js);await win.webContents.executeJavaScript('document.fonts.ready.then(()=>true)');const data=await win.webContents.executeJavaScript('('+${JSON.stringify(measure.toString())}+')()');results.push({zoom,dark,accent,...data});const shot=await win.webContents.capturePage();fs.writeFileSync(input.output+'/'+input.flavor+'-'+zoom+'-'+(dark?'dark':'light')+'-'+(accent||'default')+'.png',shot.toPNG());}
fs.writeFileSync(input.result,JSON.stringify({versions:process.versions,results},null,2));win.destroy();app.exit(0)}).catch(e=>{console.error(e);app.exit(1)});`)
    const executable = createRequire(join(project, flavor === 'legacy' ? 'apps/desktop-win7/package.json' : 'apps/desktop/package.json'))('electron')
    const child = spawn(executable, [main], { env: electronEnvironment(), stdio: ['ignore', 'ignore', 'pipe'] })
    let errors = ''
    child.stderr.on('data', data => { errors += data })
    const timeout = setTimeout(() => child.kill('SIGKILL'), 120_000)
    try { assert.equal(await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) }), 0, errors) }
    finally { clearTimeout(timeout); await new Promise(resolve => server.close(resolve)) }
    const report = JSON.parse(readFileSync(result, 'utf8'))
    reports.push({ flavor, scenarios: report.results.length, nativeSizing: report.results[0].nativeSizing })
  }
  console.log(JSON.stringify(reports))
} finally { rmSync(temporary, { recursive: true, force: true }) }
