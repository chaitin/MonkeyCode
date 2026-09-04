// MonkeyAI Agent 运行时入口。
// 骨架阶段：向宿主报告 ready，然后常驻等待宿主消息。运行时不 import 任何 Electron 模块（不变量 6）。

export const RUNTIME_VERSION = '0.1.0'

type ParentPort = {
  postMessage(message: unknown): void
  on(event: 'message', listener: (event: { data: unknown }) => void): void
}
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort

if (parentPort) {
  parentPort.on('message', () => {
    // 宿主消息的处理在这里接入（ACP over MessagePort / stdio）。骨架阶段不做任何事。
  })
  parentPort.postMessage({ type: 'ready', version: RUNTIME_VERSION })
} else {
  console.log(`monkeyai runtime ${RUNTIME_VERSION} ready`)
}
