/**
 * [INPUT]: 依赖 Web 预览夹具、Vite 与桌面浏览器烟测入口。
 * [OUTPUT]: 启动预览服务，执行真实浏览器验收并转发退出状态。
 * [POS]: 根目录浏览器烟测入口；结束时关闭临时预览服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(join(root, 'apps/web/package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const server = await createServer({ root: join(root, 'apps/web'), configFile: join(root, 'apps/web/vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
try {
  await server.listen()
  const address = server.httpServer.address()
  if (!address || typeof address === 'string') throw new Error('Preview server did not bind a port')
  const child = spawn(process.execPath, [join(root, 'apps/desktop/scripts/browser-smoke.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, MONKEYAI_BROWSER_PREVIEW_URL: `http://127.0.0.1:${address.port}/test/browser-control-preview.html` } })
  process.exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code ?? 1)) })
} finally { await server.close() }
