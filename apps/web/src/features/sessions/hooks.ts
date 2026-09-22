import type { SessionResourceState, SkillPackagesChanged } from '@monkeyai/protocol'

// sessions 与其它 feature 的联动只经这些回调：默认什么都不做，由 app 层的组合根接线。
// 这样 sessions 不需要知道 settings 的存在，单独加载时也能工作。

export interface SessionsHooks {
  /** 工具、轮次或后台任务收尾；供账号级用量等投影失效使用。 */
  onActivitySettled(): void
  /** 连接作废（断线、账号切换）时其它 feature 也要清空自己的运行时视图 */
  onReset(): void
  /** 运行时说配置变了 */
  onConfigChanged(): void
  /** 某个会话的资源状态变了 */
  onResourcesChanged(state: SessionResourceState): void
  onSkillPackagesChanged(state: SkillPackagesChanged): void
}

export const sessionsHooks: SessionsHooks = {
  onActivitySettled() {},
  onReset() {},
  onConfigChanged() {},
  onResourcesChanged() {},
  onSkillPackagesChanged() {},
}

export function setSessionsHooks(hooks: Partial<SessionsHooks>): void {
  Object.assign(sessionsHooks, hooks)
}
