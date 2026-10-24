/**
 * [INPUT]: 依赖协议里的 runtime 端点。
 * [OUTPUT]: 判断宿主交来的 runtime 端点是否换成了另一个进程。
 * [POS]: 设计进程在 runtime 重启（切账号会停掉旧进程再起新的）时丢掉按旧身份拿到的缓存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { RuntimeEndpoint } from '@monkeyai/protocol'

/**
 * 切账号不会在旧 runtime 上广播 `_monkeyai/auth/changed`：旧进程被直接停掉，设计进程还活着并连上新进程。
 * 端点的地址或 token 变了（含停机）就视为换了身份；同一端点的重复投递与首次连接不丢缓存。
 */
export function runtimeIdentityChanged(current: RuntimeEndpoint | null, next: RuntimeEndpoint | null): boolean {
  if (!current) return false
  return current.httpBase !== next?.httpBase || current.token !== next?.token
}
