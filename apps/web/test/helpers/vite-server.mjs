/**
 * [INPUT]: 依赖 Node http 与 Vite 开发服务器。
 * [OUTPUT]: 提供 listenViteServer，在系统分配的空闲端口上提供 Vite 页面与 HMR。
 * [POS]: 浏览器门禁的开发服务器入口；不经过 Vite 自带的端口选择与占用重试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'vite'

// Vite 7 把 server.port: 0 当作未设置，从 5173 起尝试；端口被占用时的重试会对同一 server
// 再次 listen，Node 24 上抛 ERR_SERVER_ALREADY_LISTEN 直接崩溃。先由系统分配端口，
// 再以中间件模式挂载 Vite，HMR 复用同一 server。
export async function listenViteServer(options) {
  const http = createHttpServer()
  await new Promise((resolve, reject) => {
    http.once('error', reject)
    http.listen(0, '127.0.0.1', () => { http.off('error', reject); resolve() })
  })
  let vite
  try {
    vite = await createServer({ ...options, server: { ...options.server, middlewareMode: true, hmr: { server: http } } })
  } catch (error) {
    http.close()
    throw error
  }
  http.on('request', vite.middlewares)
  return {
    vite,
    port: http.address().port,
    async close() {
      try { await vite.close() } finally {
        http.closeAllConnections()
        await new Promise(resolve => http.close(() => resolve()))
      }
    },
  }
}
