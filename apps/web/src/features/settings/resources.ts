import type { ResourceCategory, ResourceOwnership } from '@monkeyai/protocol'

export type { ResourceCategory } from '@monkeyai/protocol'
export const RESOURCE_CATEGORIES = ['team', 'mine', 'shared'] as const

export function resourceCategory(resource: ResourceOwnership & { source?: string }, userId?: string): ResourceCategory {
  if (resource.ownership_type === 'system') return 'team'
  if (resource.ownership_type === 'user') {
    return userId && resource.owner_user_id === userId ? 'mine' : 'shared'
  }
  // source 是现有模型、内置专家和本机资源的来源标记。
  if (resource.source === 'mine' || resource.source === 'user') return 'mine'
  if (resource.source === 'shared') return 'shared'
  return 'team'
}

export function groupResources<T extends ResourceOwnership & { source?: string }>(resources: readonly T[], userId?: string): Record<ResourceCategory, T[]> {
  const groups: Record<ResourceCategory, T[]> = { team: [], mine: [], shared: [] }
  for (const resource of resources) groups[resourceCategory(resource, userId)].push(resource)
  return groups
}
