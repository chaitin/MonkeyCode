/**
 * [INPUT]: 依赖真实 Electron、共享协议常量、共享 preload、现代文件路径适配、IPC/文件保存源码与临时文件系统。
 * [OUTPUT]: 验证二进制跨隔离世界及 IPC 传输、写入等待、完成后文件可读和保存取消。
 * [POS]: 原生文件保存冒烟；对话框选址替换为临时目录，不接触用户桌面或账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { ErrorCode, UPLOAD_FILE_BYTES_MAX } from '@monkeyai/protocol'
import { electronEnvironment } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const dir = mkdtempSync(join(tmpdir(), 'monkeyai-file-save-'))
// 沙箱 preload 不能从临时目录加载相对模块；将真实桥接与现代适配放进同一份夹具。
writeFileSync(join(dir, 'preload.cjs'), `
const bridge = (() => { const exports = {}; ${compile('../src/preload/bridge.ts').replaceAll('require("@monkeyai/protocol")', JSON.stringify({ ErrorCode, UPLOAD_FILE_BYTES_MAX }))} return exports; })();
const platform = (() => { const exports = {}; ${compile('../src/platform/preload-modern.ts')} return exports; })();
bridge.exposeHostApi(platform.getPathForFile);
`)
writeFileSync(join(dir, 'main.cjs'), `
const assert = require('node:assert/strict');
const electron = require('electron');
const fs = require('node:fs/promises');
const { app, BrowserWindow } = electron;
app.setPath('userData', ${JSON.stringify(join(dir, 'profile'))});
const protocol = { ErrorCode: ${JSON.stringify(ErrorCode)} };
const load = (code, dependencies) => {
  const module = { exports: {} };
  new Function('require', 'exports', 'module', code)(name => dependencies[name] ?? require(name), module.exports, module);
  return module.exports;
};
const ipc = load(${JSON.stringify(compile('../src/main/ipc.ts'))}, { electron, '@monkeyai/protocol': protocol });
let release, started, canceled = false, writes = 0;
const gate = new Promise(resolve => { release = resolve; });
const writing = new Promise(resolve => { started = resolve; });
const path = ${JSON.stringify(join(dir, '视频.mp4'))};
const files = load(${JSON.stringify(compile('../src/main/file-save.ts'))}, {
  electron: { ...electron, dialog: { showSaveDialog: async () => ({ canceled, filePath: path }) } },
  '@monkeyai/protocol': protocol, './ipc': ipc,
  'node:fs/promises': { writeFile: async (...args) => { writes++; started(); await gate; await fs.writeFile(...args); } },
});
ipc.handle('files:save-bytes', args => [args[0], args[1]], (event, data, name) => files.saveFile(event, data, name));
app.whenReady().then(async () => {
  app.dock?.hide();
  const window = new BrowserWindow({ show: false, webPreferences: { preload: ${JSON.stringify(join(dir, 'preload.cjs'))}, contextIsolation: true, sandbox: true } });
  window.webContents.on('preload-error', (_event, _path, error) => { console.error(error); app.exit(1); });
  try {
    await window.loadURL('data:text/html,<title>Native file save smoke</title>');
    await window.webContents.executeJavaScript(
      "globalThis.finished = false; const data = new Uint8Array(16 * 1024 * 1024 + 17).fill(7); data[0] = 1; data[data.length - 1] = 255; globalThis.saving = window.monkeyai.saveFile(data, '视频.mp4').then(result => { globalThis.finished = true; return result; }); true"
    );
    await writing;
    assert.equal(await window.webContents.executeJavaScript('globalThis.finished'), false, '不能在写入完成前返回成功');
    await assert.rejects(fs.access(path), { code: 'ENOENT' });
    release();
    const result = await window.webContents.executeJavaScript('globalThis.saving');
    assert.deepEqual(result, { saved: true, path });
    const expected = Buffer.alloc(16 * 1024 * 1024 + 17, 7); expected[0] = 1; expected[expected.length - 1] = 255;
    assert.deepEqual(await fs.readFile(path), expected, '完成回包到达时目标文件必须完整可读');
    canceled = true;
    assert.deepEqual(await window.webContents.executeJavaScript("window.monkeyai.saveFile(new Uint8Array([1]), 'canceled.mp4')"), { saved: false });
    assert.equal(writes, 1, '取消保存不能触发写入');
    console.log('原生文件保存冒烟通过：16 MiB 二进制传输、写入等待、完成即完整可读、取消不写入');
  } finally { window.destroy(); }
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
`)

try {
  const child = spawn(require('electron'), [join(dir, 'main.cjs')], { env: electronEnvironment(), stdio: 'inherit' })
  const timer = setTimeout(() => child.kill('SIGKILL'), 25_000)
  try {
    process.exitCode = (await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve) })) ?? 1
  } finally { clearTimeout(timer) }
} finally { rmSync(dir, { recursive: true, force: true }) }
