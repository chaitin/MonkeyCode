/**
 * [INPUT]: 依赖现代 CSS、兼容产物与真实 Electron 44/22 的 CSS 计算和 Canvas。
 * [OUTPUT]: 比较全部混色在明暗、强调色、普通深色子树与 Markdown 作用域的实际像素。
 * [POS]: Win7 颜色回归；以现代浏览器为参考，结果写入 worktree 缓存供审查。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const project = resolve(import.meta.dirname, '../../..')
const modern = createRequire(new URL('../../desktop/package.json', import.meta.url))
const legacy = createRequire(new URL('../package.json', import.meta.url))
const assets = flavor => join(project, 'apps/web', flavor === 'modern' ? 'dist' : 'dist-win7', 'assets')
const css = flavor => readdirSync(assets(flavor)).filter(name => name.endsWith('.css')).map(name => readFileSync(join(assets(flavor), name), 'utf8')).join('\n')
const build = JSON.parse(readFileSync(join(project, '.cache/win7-css-build.json'), 'utf8'))
const expressions = Object.assign({}, ...build.files.map(file => file.mixes))
const accents = [null, 'ink', 'clay', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink']
const cases = []
for (const dark of [false, true]) for (const accent of accents) for (const scope of ['plain', 'nested-dark', 'markdown', 'dark-markdown', 'nested-accent']) cases.push({ dark, accent, scope })
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-css-compare-'))

async function sample(flavor, executable) {
  const input = join(directory, flavor + '.json'), output = join(directory, flavor + '-result.json')
  writeFileSync(input, JSON.stringify({ css: css(flavor), expressions, cases, flavor, output }))
  const file = join(directory, flavor + '.cjs')
  writeFileSync(file, `
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs');
const input=JSON.parse(fs.readFileSync(${JSON.stringify(input)},'utf8'));
app.setPath('userData',${JSON.stringify(join(directory,flavor+'-profile'))});
app.whenReady().then(async()=>{
 app.dock?.hide();
 const win=new BrowserWindow({show:false,width:500,height:400,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
 await win.loadURL('about:blank');await win.webContents.insertCSS(input.css);
 const result=await win.webContents.executeJavaScript('('+(${function sampleColors(input) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')
    const rows = []
    for (const entry of input.cases) {
      document.documentElement.className = entry.dark ? 'dark' : ''
      if (entry.accent) document.documentElement.setAttribute('data-accent', entry.accent)
      else document.documentElement.removeAttribute('data-accent')
      document.body.innerHTML = '<section id="scope"><i id="probe"></i></section>'
      const scope = document.getElementById('scope'), probe = document.getElementById('probe')
      if (entry.scope === 'nested-dark') scope.className = 'dark'
      if (entry.scope === 'markdown') scope.className = 'markstream-react'
      if (entry.scope === 'dark-markdown') scope.className = 'markstream-react dark'
      if (entry.scope === 'nested-accent') scope.setAttribute('data-accent', entry.accent === 'blue' ? 'clay' : 'blue')
      for (const [id, value] of Object.entries(input.expressions)) {
        probe.style.backgroundColor = input.flavor === 'modern' ? value : 'var(' + id + ')'
        const color = getComputedStyle(probe).backgroundColor
        ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 1, 1)
        ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1)
        rows.push({ ...entry, id, color, pixel: [...ctx.getImageData(0, 0, 1, 1).data] })
      }
    }
    return rows
  }.toString()}) + ')(' + JSON.stringify(input) + ')');
 fs.writeFileSync(input.output,JSON.stringify({versions:process.versions,rows:result}));win.destroy();app.exit(0);
}).catch(error=>{console.error(error);app.exit(1)});
`)
  const child = spawn(executable, [file], { env: electronEnvironment(), stdio: ['ignore','pipe','pipe'] })
  let errors = ''
  child.stderr.on('data', data => { errors += data })
  child.stdout.resume()
  const timer = setTimeout(() => child.kill('SIGKILL'), 45_000)
  try {
    const status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
    assert.equal(status, 0, errors)
    return JSON.parse(readFileSync(output, 'utf8'))
  } finally { clearTimeout(timer) }
}

try {
  const reference = await sample('modern', modern('electron'))
  const actual = await sample('legacy', legacy('electron'))
  assert.equal(reference.rows.length, actual.rows.length)
  const mismatches = []
  let maximum = 0
  for (let i = 0; i < actual.rows.length; i++) {
    const before = reference.rows[i], after = actual.rows[i]
    assert.deepEqual([before.dark,before.accent,before.scope,before.id],[after.dark,after.accent,after.scope,after.id])
    const difference = Math.max(...before.pixel.map((value,index) => Math.abs(value - after.pixel[index])))
    maximum = Math.max(maximum,difference)
    if (difference > 2) mismatches.push({ ...before, expression: expressions[before.id], actual: after, difference })
  }
  const result = { reference: reference.versions, actual: actual.versions, comparisons: actual.rows.length, maximumChannelDifference: maximum, failures: mismatches.length, examples: mismatches.slice(0,30) }
  mkdirSync(join(project,'.cache'),{recursive:true})
  writeFileSync(join(project,'.cache/win7-css-visual.json'),JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify({comparisons:result.comparisons,maximumChannelDifference:maximum,failures:mismatches.length}))
  assert.equal(mismatches.length,0,JSON.stringify(mismatches.slice(0,3),null,2))
} finally { rmSync(directory,{recursive:true,force:true,maxRetries:3,retryDelay:100}) }
