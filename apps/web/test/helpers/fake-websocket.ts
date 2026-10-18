/**
 * [INPUT]: 依赖测试上下文与 EventTarget；事件由用例明确触发。
 * [OUTPUT]: 提供浏览器 WebSocket 属性及监听器的受控替身，记录 JSON 帧。
 * [POS]: ACP 与终端传输回归共用的网络边界，不代替业务协议实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { TestContext } from 'node:test'
import { RUNTIME_ACP_SUBPROTOCOL } from '@monkeyai/protocol'

type Handler = ((event: any) => void) | null

/** 浏览器 WebSocket 的替身：握手、收消息、断开都由测试驱动；send 的内容按 JSON 解析后记下 */
export class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readyState = FakeWebSocket.CONNECTING
  protocol = ''
  bufferedAmount = 0
  sent: any[] = []
  closes: (number | undefined)[] = []
  onopen: Handler = null
  onerror: Handler = null
  onclose: Handler = null
  onmessage: Handler = null
  readonly url: string
  readonly protocols: string[]
  constructor(url: string, protocols: string[]) {
    super()
    this.url = url
    this.protocols = protocols
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close(code?: number) {
    this.closes.push(code)
    this.readyState = FakeWebSocket.CLOSED
  }
  open(protocol = RUNTIME_ACP_SUBPROTOCOL) {
    this.readyState = FakeWebSocket.OPEN
    this.protocol = protocol
    this.onopen?.({})
    this.dispatchEvent(new Event('open'))
  }
  /** 握手失败：浏览器先报 error 再报 close，都不带原因 */
  fail() {
    this.readyState = FakeWebSocket.CLOSED
    this.onerror?.({})
    this.dispatchEvent(new Event('error'))
    this.onclose?.({ code: 1006 })
    this.dispatchEvent(new Event('close'))
  }
  receive(data: unknown) {
    this.onmessage?.({ data })
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
  remoteClose() {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({ code: 1000 })
    this.dispatchEvent(new Event('close'))
  }
}

/** 换上替身，测试结束还原；返回本测试创建的全部 socket */
export function installFakeWebSocket(t: TestContext): FakeWebSocket[] {
  const original = globalThis.WebSocket
  const created: FakeWebSocket[] = []
  globalThis.WebSocket = class extends FakeWebSocket {
    constructor(url: string, protocols: string[]) {
      super(url, protocols)
      created.push(this)
    }
  } as unknown as typeof WebSocket
  t.after(() => {
    globalThis.WebSocket = original
  })
  return created
}
