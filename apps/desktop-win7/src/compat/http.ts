/**
 * [INPUT]: 依赖 Node HTTP Server 的连接、升级与关闭事件。
 * [OUTPUT]: 在 Node 16 补齐 closeAllConnections，并保留已升级连接。
 * [POS]: 回环 MCP 的退出兼容；只在标准库缺少该接口时安装。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Server } from 'node:http'
import type { Socket } from 'node:net'

if (!Server.prototype.closeAllConnections) {
  const connections = new WeakMap<Server, Set<Socket>>()
  const emit = Server.prototype.emit
  Server.prototype.emit = function (event: string | symbol, ...args: unknown[]): boolean {
    if (event === 'connection') {
      const socket = args[0] as Socket
      const sockets = connections.get(this) ?? new Set<Socket>()
      connections.set(this, sockets)
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
    } else if (event === 'upgrade' || event === 'connect') {
      connections.get(this)?.delete(args[1] as Socket)
    }
    return Reflect.apply(emit, this, [event, ...args]) as boolean
  }
  Object.defineProperty(Server.prototype, 'closeAllConnections', {
    configurable: true, writable: true,
    value(this: Server) { for (const socket of connections.get(this) ?? []) socket.destroy() },
  })
}
