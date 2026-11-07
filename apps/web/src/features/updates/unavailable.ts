/**
 * [INPUT]: 依赖宿主 UpdateStatus 与宿主平台。
 * [OUTPUT]: 导出 unavailableMessage，给出更新不可用时的说明文案 key。
 * [POS]: 更新不可用说明的共享规则，设置页与更新弹窗共用，不触发检查或弹窗。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { HostPlatform, UpdateStatus } from '@monkeyai/host-bridge'

/**
 * 鸿蒙的更新只能从应用商店来，没有侧载更新通道：它同样报 unconfigured
 * （包里没有 app-update.yml），但说「尚未配置更新服务」会让人以为换个安装包就能更新。
 */
const STORE_ONLY: Partial<Record<HostPlatform, true>> = { ohos: true }

/** 不可用时返回文案 key；可用时返回 undefined，由调用方决定是否显示。 */
export function unavailableMessage(status: UpdateStatus, platform: HostPlatform): string | undefined {
  if (status.state !== 'unconfigured' && status.state !== 'unsupported') return undefined
  if (status.state === 'unconfigured' && STORE_ONLY[platform]) return 'settings.updates.storeOnly'
  return `settings.updates.${status.state}`
}
