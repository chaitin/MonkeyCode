/**
 * [INPUT]: 实际原生文件 IPC、隔离 Electron、完整大视频及可控保存/网络故障。
 * [OUTPUT]: 验证大文件原生流式保存、取消、并发、导航回收和磁盘错误不覆盖原件。
 * [POS]: 原生大视频冒烟夹具；只替换账号作用域、选址和故障注入，不连接用户账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { app, BrowserWindow, dialog, net } from 'electron'
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat, writeFile, readdir, readFile, open } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setupFiles } from '../../src/main/files'

async function main() {
const environment = globalThis as typeof globalThis & { videoRuntime: { assertCurrent(): void; request(): Promise<{ url: string }> }; videoFetch(url: string, options: RequestInit): Promise<Response>; videoOpen: typeof open; accountChanged(): void }
const source = process.env.VIDEO_TEST_SOURCE!, output = process.env.VIDEO_TEST_OUTPUT!
app.setPath('userData', join(process.argv.at(-1)!, 'profile'))
const hash = async (path: string) => { const digest = createHash('sha256'); for await (const chunk of createReadStream(path)) digest.update(chunk); return digest.digest('hex') }
let blocked = false, permission: string | undefined, cancelled = false, entered: (() => void) | undefined
const bytes = (await stat(source)).size
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(bytes) })
  createReadStream(source).pipe(response)
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/video`
environment.videoRuntime = { assertCurrent: () => {}, request: async () => ({ url }) }
environment.videoFetch = async (address, options) => {
  assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error')
  if (blocked) return new Response(new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array([1, 2, 3])); entered?.()
    options.signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true })
  } }), { headers: { 'Content-Length': String(bytes) } })
  return net.fetch(address, options)
}
environment.videoOpen = (async (...args: Parameters<typeof open>) => {
  if (permission) throw Object.assign(new Error(permission), { code: permission })
  return open(...args)
}) as typeof open
let destination = join(output, 'native-bunny.mp4')
dialog.showSaveDialog = (async () => ({ canceled: cancelled, filePath: destination })) as typeof dialog.showSaveDialog
setupFiles()
const checks: string[] = []
let window: BrowserWindow | undefined
const verify = async (name: string, run: () => Promise<void>) => { await run(); checks.push(name); console.log('通过', name) }
try {
  await app.whenReady(); app.dock?.hide()
  window = new BrowserWindow({ show: false, webPreferences: { preload: join(process.argv.at(-1)!, 'preload.cjs'), sandbox: true, contextIsolation: true } })
  await window.loadURL('data:text/html,<title>大视频原生流式保存验收</title>')
  const js = (code: string) => window!.webContents.executeJavaScript(code)
  const begin = async () => {
    const id = randomUUID()
    await js(`globalThis.transfers ??= {}; globalThis.saving = globalThis.transfers['${id}'] = window.monkeyai.saveWorkspaceVideo('session', 'bunny.mp4', '${id}').then(result => ({ result }), error => ({ error: error.message })); true`)
    return id
  }
  await verify('真实725MB视频经实际preload和IPC原子保存，散列一致', async () => {
    await begin(); assert.deepEqual(await js('globalThis.saving'), { result: { saved: true } })
    assert.equal(await hash(destination), await hash(source))
  })
  await verify('取消原生保存对话框不读取文件', async () => { cancelled = true; await begin(); assert.deepEqual(await js('globalThis.saving'), { result: { saved: false } }); cancelled = false })
  destination = join(output, 'preserved-native.mp4'); await writeFile(destination, 'original')
  blocked = true
  await verify('取消卡住的下载会清理半成品并保留旧文件', async () => {
    const waiting = new Promise<void>(resolve => { entered = resolve })
    const id = await begin(); await waiting; await js(`window.monkeyai.cancelWorkspaceVideo('${id}')`)
    assert.ok((await js('globalThis.saving')).error); assert.equal(await readFile(destination, 'utf8'), 'original')
  })
  await verify('原生入口拒绝第三个并发下载', async () => {
    const firstEntered = new Promise<void>(resolve => { entered = resolve }); const first = await begin(); await firstEntered
    const secondEntered = new Promise<void>(resolve => { entered = resolve }); const second = await begin(); await secondEntered
    await begin(); assert.match((await js('globalThis.saving')).error, /file_transfer_busy/)
    await js(`Promise.all([window.monkeyai.cancelWorkspaceVideo('${first}'), window.monkeyai.cancelWorkspaceVideo('${second}')]).then(() => Promise.all([globalThis.transfers['${first}'], globalThis.transfers['${second}']]))`)
  })
  await verify('账号切换中止卡住的下载', async () => {
    const waiting = new Promise<void>(resolve => { entered = resolve }); await begin(); await waiting
    environment.accountChanged(); assert.ok((await js('globalThis.saving')).error)
    assert.equal(await readFile(destination, 'utf8'), 'original')
  })
  await verify('主页面导航中止卡住的下载', async () => {
    const waiting = new Promise<void>(resolve => { entered = resolve }); await begin(); await waiting
    window!.webContents.emit('did-start-navigation', {} as Electron.Event, 'data:text/html,new', false, true)
    assert.ok((await js('globalThis.saving')).error)
    assert.equal(await readFile(destination, 'utf8'), 'original')
  })
  blocked = false
  for (const code of ['EACCES', 'ENOSPC']) await verify(`${code}故障注入不覆盖原件`, async () => {
    permission = code; await begin(); assert.match((await js('globalThis.saving')).error, new RegExp(code)); permission = undefined
    assert.equal(await readFile(destination, 'utf8'), 'original')
  })
  assert.deepEqual((await readdir(output)).filter(name => name.endsWith('.part')), [])
  await writeFile(join(output, 'native-results.json'), JSON.stringify({ source, bytes, checks, platform: process.platform, electron: process.versions.electron }, null, 2))
} finally { window?.destroy(); server.closeAllConnections(); server.close() }
app.exit(0)
}
main().catch(error => { console.error(error); app.exit(1) })
