// Real Electron regression check for the right-click menu's actions. The menu itself is drawn by the
// page (apps/web 的 EditContextMenu); what has to hold here is that the native commands behind it act
// on the focused field, that pasting still arrives as a real paste event (composer turns clipboard
// images into attachments that way), and that copying an image hits the right spot while zoomed.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { electronBinary, electronEnvironment } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-edit-commands-smoke-'))
const source = readFileSync(new URL('../src/main/edit-commands.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
// 错误码的来源由 error-codes.test.mjs 把关，这里只要一个能 require 的替身
writeFileSync(join(directory, 'edit-commands.cjs'), compiled.replace('require("@monkeyai/protocol")', "{ ErrorCode: { invalidEditCommand: 'invalid_edit_command' } }"))
writeFileSync(join(directory, 'preload.cjs'), String.raw`
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('edit', {
  command: command => ipcRenderer.invoke('edit:command', command),
  copyImage: (x, y) => ipcRenderer.invoke('edit:copyImage', x, y),
});
`)
writeFileSync(join(directory, 'main.cjs'), String.raw`
const assert = require('node:assert/strict');
const { app, BrowserWindow, clipboard, ClipboardItem, ipcMain, nativeImage, protocol } = require('electron');
const { join } = require('node:path');
const { editCommand, imagePoint } = require('./edit-commands.cjs');
app.setName('MonkeyAI Edit Commands Test');
app.setPath('userData', join(__dirname, 'profile'));
app.on('window-all-closed', () => {});
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);
// 1x1 红点，够 copyImageAt 认出这里有张图
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const page = '<!doctype html><meta charset="utf-8"><style>body{margin:0;font:16px system-ui}' +
  'textarea{position:absolute;left:0;top:0;width:280px;height:80px}' +
  'img{position:absolute;left:300px;top:100px;width:150px;height:150px;background:#c00}</style>' +
  '<textarea id="editor">hello draft</textarea><img id="picture" src="' + PNG + '">' +
  '<script>window.pasted = [];' +
  'document.getElementById("editor").addEventListener("paste", event => { window.pasted = [...event.clipboardData.files].map(file => file.type); });' +
  '</script>';
let win, phase = 'initialization';
app.whenReady().then(async () => {
  app.dock?.hide();
  protocol.handle('app', () => new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
  win = new BrowserWindow({ show: false, width: 1000, height: 700, webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const contents = win.webContents;
  // 主进程里的两个通道，和 main/index.ts 接的是同一对实现
  ipcMain.handle('edit:command', (_event, command) => { contents[editCommand(command)](); });
  ipcMain.handle('edit:copyImage', (_event, x, y) => {
    const point = imagePoint(x, y, contents.getZoomFactor());
    contents.copyImageAt(point.x, point.y);
  });
  await contents.loadURL('app://monkeyai/');
  const run = (command) => contents.executeJavaScript('window.edit.command(' + JSON.stringify(command) + ').then(() => "ok", error => String(error))');
  const value = () => contents.executeJavaScript('document.getElementById("editor").value');
  const settle = async (read, expected) => {
    for (let waited = 0; waited < 2000; waited += 25) {
      if (await read() === expected) return true;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return await read();
  };
  // 菜单会把焦点抢走，执行前由页面还回来；这里照它的做法先聚焦再发命令
  const focusEditor = (start, end) => contents.executeJavaScript(
    '(() => { const editor = document.getElementById("editor"); editor.focus();' +
    (start === undefined ? '' : 'editor.setSelectionRange(' + start + ',' + end + ');') + 'return true })()');

  phase = 'paste into the focused field';
  await clipboard.writeText('pasted');
  await contents.executeJavaScript('document.getElementById("editor").blur(); document.body.focus(); true');
  await focusEditor(0, 5);
  assert.equal(await run('paste'), 'ok');
  assert.equal(await settle(value, 'pasted draft'), true, '粘贴落在菜单弹出时的那个输入框和选区上');

  phase = 'undo and redo';
  assert.equal(await run('undo'), 'ok');
  assert.equal(await settle(value, 'hello draft'), true, '撤销退回粘贴前，说明命令共用浏览器自己的撤销栈');
  assert.equal(await run('redo'), 'ok');
  assert.equal(await settle(value, 'pasted draft'), true);

  phase = 'cut and copy';
  await focusEditor(0, 6);
  assert.equal(await run('cut'), 'ok');
  assert.equal(await settle(value, ' draft'), true);
  assert.equal(await clipboard.readText(), 'pasted');
  await focusEditor(1, 6);
  assert.equal(await run('copy'), 'ok');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(await clipboard.readText(), 'draft');
  assert.equal(await run('selectAll'), 'ok');
  assert.equal(await settle(() => contents.executeJavaScript('document.getElementById("editor").selectionEnd'), 6), true);

  phase = 'clipboard images still arrive as a paste event';
  const png = Buffer.from(PNG.slice(PNG.indexOf(',') + 1), 'base64');
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  await focusEditor();
  assert.equal(await run('paste'), 'ok');
  assert.deepEqual(await settle(() => contents.executeJavaScript('JSON.stringify(window.pasted)'), '["image/png"]'), true,
    '粘贴必须走真正的 paste 事件，composer 才能继续把剪贴板里的图片变成附件');

  phase = 'invalid commands are rejected';
  for (const command of ['reload', 'openDevTools', '', 42]) {
    assert.match(await run(command), /invalid_edit_command/, JSON.stringify(command) + ' 不该被执行');
  }

  phase = 'copying an image follows the page zoom';
  const box = JSON.parse(await contents.executeJavaScript('(() => { const r = document.getElementById("picture").getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }) })()'));
  for (const zoom of [1, 2]) {
    contents.setZoomFactor(zoom);
    await new Promise(resolve => setTimeout(resolve, 200));
    const point = JSON.parse(await contents.executeJavaScript('(() => { const r = document.getElementById("picture").getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }) })()'));
    clipboard.clear();
    await contents.executeJavaScript('window.edit.copyImage(' + point.x + ',' + point.y + ')');
    let copied = false;
    for (let waited = 0; !copied && waited < 2000; waited += 25) { copied = await clipboard.has('image/png'); if (!copied) await new Promise(resolve => setTimeout(resolve, 25)); }
    assert.equal(copied, true, '缩放 ' + zoom + ' 下右键图片要复制到剪贴板');
  }
  // 不换算缩放就会打偏：同一张图在 2 倍缩放下，按 CSS 像素给的坐标落在图外
  clipboard.clear();
  contents.copyImageAt(box.x, box.y);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await clipboard.has('image/png'), false, 'CSS 像素直接交给 copyImageAt 会落在图片外，所以 imagePoint 必须乘上缩放');

  console.log(JSON.stringify({ paste: true, undoRedo: true, cutCopy: true, selectAll: true, pasteEvent: true, validation: true, copyImage: true, zoom: true }));
}).catch(error => { console.error(phase + ': ' + (error && error.stack || error)); process.exitCode = 1; }).finally(() => {
  if (win && !win.isDestroyed()) win.destroy();
  app.exit(process.exitCode || 0);
});
setTimeout(() => { console.error('edit command check timed out during ' + phase); app.exit(2); }, 40000).unref();
`)
const proc = spawn(electronBinary(), [join(directory, 'main.cjs')], { env: electronEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
let stdout = '', stderr = ''
proc.stdout.on('data', data => { stdout += data })
proc.stderr.on('data', data => { stderr += data })
const timer = setTimeout(() => proc.kill('SIGKILL'), 45000)
try {
  const code = await new Promise(resolve => proc.once('exit', resolve))
  assert.equal(code, 0, stderr || stdout)
  console.log('Native edit commands verified:', stdout.trim())
} finally {
  clearTimeout(timer)
  rmSync(directory, { recursive: true, force: true })
}
