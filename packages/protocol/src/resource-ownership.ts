/**
 * [INPUT]: 依赖资源协议的来源、所有者、分类与当前用户 ID。
 * [OUTPUT]: 导出资源分类、展示归属与分组函数，以及分类顺序。
 * [POS]: 共享资源归属规则；本机资源归个人，服务端资源按所有者区分团队、本人和他人分享。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ResourceCategory, ResourceOrigin, ResourceOwnership } from './resources'

export const RESOURCE_CATEGORIES = ['team', 'mine', 'shared'] as const

export function resourceCategory(resource: ResourceOwnership, userId?: string): ResourceCategory {
  if (resource.origin === 'local') return 'mine'
  if (resource.origin === 'builtin' || resource.ownership_type === 'system') return 'team'
  if (resource.ownership_type === 'user') return userId && resource.user?.id === userId ? 'mine' : 'shared'
  return resource.scope ?? 'team'
}

export function resourcePresentation(resource: ResourceOwnership, userId: string | undefined, origin: ResourceOrigin = 'server') {
  return { scope: resourceCategory({ ...resource, origin }, userId), origin }
}

export function groupResources<T extends ResourceOwnership>(resources: readonly T[], userId?: string): Record<ResourceCategory, T[]> {
  const groups: Record<ResourceCategory, T[]> = { team: [], mine: [], shared: [] }
  for (const resource of resources) groups[resourceCategory(resource, userId)].push(resource)
  return groups
}
