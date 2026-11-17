/**
 * [INPUT]: 依赖独立 Node 的 IPC、共享 JSON 消息编码与已构建入口。
 * [OUTPUT]: 将 Node IPC 适配为 parentPort；宿主断连后有界回收子进程。
 * [POS]: Linux 图片与设计进程共用的引导入口，不加载 Electron。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { decodeNativeMessage, encodeNativeMessage } from './native-worker-ipc'

if (!process.send || !process.argv[2] || process.versions.electron) process.exit(2)

const DISCONNECT_GRACE_MS = 3_000

// ---- 保留两类 worker 的消息契约，传输不依赖两端 V8 版本 ----
Object.assign(process, {
  parentPort: {
    on(_event: 'message', listener: (event: { data: unknown }) => void) {
      process.on('message', data => listener({ data: decodeNativeMessage(data) }))
    },
    postMessage(message: unknown) {
      process.send!(encodeNativeMessage(message) as Parameters<NonNullable<typeof process.send>>[0], error => {
        if (error) process.exit(1)
      })
    },
  },
})
process.once('disconnect', () => {
  // 宿主已经消失，设计服务的异步清理也不能无限保留孤儿进程。
  setTimeout(() => process.exit(1), DISCONNECT_GRACE_MS).unref()
  process.kill(process.pid, 'SIGTERM')
})
createRequire(__filename)(process.argv[2])
