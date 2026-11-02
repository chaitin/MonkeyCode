/**
 * [INPUT]: 依赖专家稳定 ID、Hugeicons 的 AiUserIcon 和共享主题的 data-accent 色板。
 * [OUTPUT]: 导出 ExpertAvatarFallback；按 ID 固定默认头像色相，调用方只指定尺寸。
 * [POS]: 专家选择、输入框、侧栏和详情共用的无图兜底，不依赖名称、排序或账号状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { HugeiconsIcon } from '@hugeicons/react'
import { AiUserIcon } from '@hugeicons/core-free-icons'
import { cn } from '@monkeyai/ui/lib/utils'
import './expert-avatar-fallback.css'

// 色相映射 v1：固定算法、色板数量与顺序，避免既有专家换色。
const EXPERT_ACCENTS = ['blue', 'purple', 'teal', 'clay', 'green', 'pink'] as const
const ID_HASH_OFFSET = 0x811c9dc5
const ID_HASH_PRIME = 0x01000193

function expertAccent(id: string) {
  let hash = ID_HASH_OFFSET
  for (let index = 0; index < id.length; index++) {
    hash = Math.imul(hash ^ id.charCodeAt(index), ID_HASH_PRIME)
  }
  return EXPERT_ACCENTS[(hash >>> 0) % EXPERT_ACCENTS.length]
}

export function ExpertAvatarFallback({ id, className }: { id: string; className?: string }) {
  return <span className={cn('expert-avatar-fallback size-6', className)} data-accent={expertAccent(id)} aria-hidden="true">
    <HugeiconsIcon icon={AiUserIcon} size={18} strokeWidth={1.5} aria-hidden="true" />
  </span>
}
