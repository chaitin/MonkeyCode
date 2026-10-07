// 让 fork 出来的 Node 子进程扮演 Electron utilityProcess：process.parentPort 的消息走 fork 的 IPC 通道。
// 用法：fork(入口, 参数, { execArgv: ['--import', <本文件>] })。MessagePort 过不了 IPC，收到的消息都不带 ports。
import { EventEmitter } from 'node:events'

if (process.send && !('parentPort' in process)) {
  const port = Object.assign(new EventEmitter(), {
    postMessage: (message: unknown) => process.send!(message),
    start: () => {},
  })
  process.on('message', (data) => port.emit('message', { data, ports: [] }))
  process.on('disconnect', () => port.emit('close'))
  Object.defineProperty(process, 'parentPort', { value: port })
}
