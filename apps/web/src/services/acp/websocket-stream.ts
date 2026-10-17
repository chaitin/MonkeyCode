/**
 * [INPUT]: 依赖WebSocket、ACP 子协议和消息通道。
 * [OUTPUT]: 提供有期限握手与帧流转换。
 * [POS]: ACP 的浏览器 WebSocket 适配层。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Stream } from '@agentclientprotocol/sdk'
import { RUNTIME_ACP_SUBPROTOCOL } from '@monkeyai/protocol'
import { channelStream } from './channel-stream.ts'

// ACP over WebSocket：连运行时本机 HTTP 面的 /acp，一帧一条 JSON-RPC 文本消息。
// 不用 SDK 的 createWebSocketStream（experimental）：这里要分清"连不上"（再向宿主要一次地址）和"连上后断开"（重连），
// 读取也要分批让出浏览器任务。

export const WEBSOCKET_OPEN_TIMEOUT_MS = 10_000

/** 打开到运行时的 WebSocket；握手失败、超时或取消都 reject，并关掉 socket */
export function openWebSocket(target: { url: string; protocols: string[] }, signal: AbortSignal, timeoutMs = WEBSOCKET_OPEN_TIMEOUT_MS): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(target.url, target.protocols)
    const settle = (failure?: { reason: unknown }) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      socket.onopen = socket.onerror = socket.onclose = null
      if (!failure) return resolve(socket)
      socket.close()
      reject(failure.reason)
    }
    const onAbort = () => settle({ reason: signal.reason })
    const timer = setTimeout(() => settle({ reason: new Error('acp websocket timeout') }), timeoutMs)
    socket.onopen = () => settle(socket.protocol === RUNTIME_ACP_SUBPROTOCOL ? undefined : { reason: new Error('acp websocket protocol mismatch') })
    // 浏览器不给失败原因，error 之后总会跟着 close
    socket.onerror = socket.onclose = () => settle({ reason: new Error('acp websocket failed') })
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
}

/** 把已打开的 WebSocket 变成 ACP 的 Stream。对端关闭时先读完已收到的消息；收到非 JSON 对象的帧视为通道损坏 */
export function webSocketStream(socket: WebSocket): Stream {
  return channelStream(
    {
      start(events) {
        socket.onmessage = (e) => {
          const message = typeof e.data === 'string' ? parseObject(e.data) : undefined
          if (message) events.message(message)
          else events.error(new Error('acp websocket message error'))
        }
        socket.onclose = () => events.end()
        if (socket.readyState !== WebSocket.OPEN) events.end()
      },
      send(message) {
        if (socket.readyState !== WebSocket.OPEN) throw new Error('acp websocket closed')
        socket.send(JSON.stringify(message))
      },
      close() {
        socket.onmessage = socket.onclose = null
        socket.close(1000)
      },
    },
    'acp websocket closed',
  )
}

function parseObject(text: string): object | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null ? value : undefined
  } catch {
    return undefined
  }
}
