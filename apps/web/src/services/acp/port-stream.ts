import type { Stream } from '@agentclientprotocol/sdk'
import { channelStream } from './channel-stream.ts'

/** 把宿主转交的 MessagePort 变成 ACP 的 Stream。端口不报告对端关闭，运行时退出靠宿主的 ACP_CLOSED_MESSAGE */
export function portStream(port: MessagePort): Stream {
  return channelStream(
    {
      start(events) {
        port.onmessage = (e) => events.message(e.data)
        port.onmessageerror = () => events.error(new Error('acp port message error'))
        port.start()
      },
      send: (message) => port.postMessage(message),
      close() {
        port.onmessage = null
        port.onmessageerror = null
        port.close()
      },
    },
    'acp port closed',
  )
}
