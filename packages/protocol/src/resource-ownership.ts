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
