/**
 * [INPUT]: 从 stdin 读取真实终端入口，依赖 Vite、产品连接与显示器及原生浏览器。
 * [OUTPUT]: 验证小帧回放完成并逐事件确认；错误或断线均失败。
 * [POS]: Go 回放门禁的显示端；复用 Chromium 和两版 Electron 宿主，不模拟渲染完成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { terminalBrowserHost } from './terminal-browser-host.mjs'

const reader = createInterface({ input: process.stdin, crlfDelay: Infinity })
const line = await new Promise((resolve, reject) => { reader.once('line', resolve); reader.once('close', () => reject(new Error('missing replay configuration'))) })
reader.close()
const config = JSON.parse(line)
const root = fileURLToPath(new URL('../../', import.meta.url))
const cache = fileURLToPath(new URL('../../../../.cache/', import.meta.url))
mkdirSync(cache, { recursive: true })
const directory = mkdtempSync(join(cache, 'terminal-replay-'))
const pageSource = `<div id="terminal" style="width:800px;height:600px"></div><script type="module">
import '/src/app/legacy.ts';
import {TerminalConnection} from '/src/services/terminal/connection.ts';
import {createTerminalDisplay} from '/src/features/workspace/terminal-display.ts';
const config = ${JSON.stringify(config)};
const result = window.terminalReplay = {frames:0,ready:false,error:null};
const display = await createTerminalDisplay({theme:{},input(){},link(){}});
display.mount(document.getElementById('terminal'));
const connection = new TerminalConnection({endpoint:config.endpoint,getEndpoint:async()=>config.endpoint,identity:config.identity,viewId:crypto.randomUUID(),viewGeneration:1,afterSeq:0,reattach:false,
  output:async frame=>{await display.write(frame);result.frames=frame.seq},
  message:frame=>{if(frame.type==='replay_end')result.ready=true;if(frame.type==='error')result.error=frame.code},
  disconnected:error=>{result.error=error?.message??'disconnected'},unknownInput(){},
});
window.closeTerminalReplay=()=>{connection.close();display.dispose()};
await connection.open();
</script>`
let server, browser
try {
  server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', plugins: [{ name: 'terminal-replay-page', configureServer(server) {
    server.middlewares.use('/terminal-replay.html', (_request, response) => { response.setHeader('Content-Type', 'text/html'); response.end(pageSource) })
  } }], server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  browser = await terminalBrowserHost(directory, process.env.MONKEYAI_TEST_TERMINAL_ELECTRON, process.env.MONKEYAI_TEST_TERMINAL_LEGACY === '1')
  const context = await browser.newContext({ viewport: { width: 1024, height: 720 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/terminal-replay.html`)
  await page.waitForFunction(() => window.terminalReplay?.ready || window.terminalReplay?.error, null, { timeout: 20_000 })
  const result = await page.evaluate(() => window.terminalReplay)
  assert.equal(result.error, null)
  assert.equal(result.ready, true)
  assert.equal(result.frames, config.total)
  assert.deepEqual(errors, [])
  await page.evaluate(() => window.closeTerminalReplay())
  process.stdout.write(JSON.stringify({ ok: true, frames: result.frames }) + '\n')
} finally {
  try { await browser?.close() } finally { await server?.close(); rmSync(directory, { recursive: true, force: true }) }
}
