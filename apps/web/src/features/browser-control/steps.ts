/**
 * [INPUT]: 依赖 protocol/browser 的宿主状态与页面来源。
 * [OUTPUT]: 提供连接步骤及宿主、会话、页面阻塞状态的查询。
 * [POS]: 浏览器界面的连接判断；内置页面不依赖扩展注册，系统页面逐个核对连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BROWSER_BUILTIN_CONNECTION_ID, type BrowserHostStatus, type BrowserTab } from '@monkeyai/protocol/browser'

/**
 * Setup is a chain, and an earlier open link makes the later one pointless. The
 * user only ever needs to know which link is open, so the panel and the settings
 * page both derive that from this one ordered list instead of from separate
 * switches in separate places.
 */
export type BrowserStepId = 'native' | 'extension'
export interface BrowserStep {
  id: BrowserStepId
  /** Its own condition is met and every step before it is done too. */
  done: boolean
  /** The one thing to do now. */
  blocking: boolean
  /** Everything before it is done, so acting on it means something. */
  reachable: boolean
}

const ORDER: BrowserStepId[] = ['native', 'extension']

export function browserSteps(status: BrowserHostStatus): BrowserStep[] {
  const met: Record<BrowserStepId, boolean> = { native: status.registered, extension: status.connections.length > 0 }
  const steps: BrowserStep[] = []
  let reachable: boolean = true
  for (const id of ORDER) {
    // A step cannot be complete while an earlier one is still open.
    const done: boolean = reachable && met[id]
    steps.push({ id, done, reachable, blocking: reachable && !done })
    reachable = done
  }
  return steps
}

/** The one thing left to do, or nothing when the browser is ready to use. */
export function browserBlockingStep(status: BrowserHostStatus): BrowserStepId | null {
  return browserSteps(status).find(step => step.blocking)?.id ?? null
}

/** 会话可只用内置浏览器；扩展安装状态只约束扩展页面。 */
export function browserSessionBlockingStep(status: BrowserHostStatus): BrowserStepId | null {
  return status.builtinAvailable ? null : browserBlockingStep(status)
}

export function browserTabBlockingStep(status: BrowserHostStatus, tab: BrowserTab): BrowserStepId | null {
  return tab.connectionId === BROWSER_BUILTIN_CONNECTION_ID ? status.builtinAvailable ? null : 'native' : browserBlockingStep(status)
}
