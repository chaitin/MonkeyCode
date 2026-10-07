import { existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { compareCodePoints, type ResourceCategory, type ResourceOrigin, type ResourceOwnership } from '@monkeyai/protocol'
import { readJson, writeJson } from './files.ts'
import { resourceRoot, type ResourceKind } from './resource-paths.ts'

export interface CatalogResource extends ResourceOwnership {
  id: string
  name: string
  description?: string
  scope: ResourceCategory
  origin: ResourceOrigin
  version?: string | null
  path?: string
  available?: boolean
}

/** Human-readable inventory only. It is never used as an offline authority or engine config. */
export function writeResourceCatalog(profileDir: string, kind: ResourceKind, resources: CatalogResource[], serverReady: boolean): void {
  const root = resourceRoot(profileDir), path = join(root, kind, '.catalog.json')
  const previous = readJson<{ resources: CatalogResource[] }>(path)
  const entries = [...(!serverReady && Array.isArray(previous?.resources) ? previous.resources.filter(r => r.origin === 'server') : []), ...resources.filter(r => serverReady || r.origin !== 'server')]
  const person = (user: ResourceOwnership['user']) => user ? { id: user.id, name: user.name, ...(user.email ? { email: user.email } : {}) } : undefined
  const value = { kind, resources: entries.map(resource => {
    const absolutePath = resource.path ? resolve(root, resource.path) : undefined
    const location = absolutePath && existsSync(absolutePath) ? relative(root, absolutePath).split('\\').join('/') : undefined
    return { id: resource.id, name: resource.name, description: resource.description ?? '', scope: resource.scope, origin: resource.origin,
      ...(resource.ownership_type ? { ownership_type: resource.ownership_type } : {}), ...(resource.user ? { user: person(resource.user) } : {}),
      ...(resource.shared_users ? { shared_users: resource.shared_users.map(person) } : {}), ...(resource.revision !== undefined ? { revision: resource.revision } : {}),
      ...(resource.version ? { version: resource.version } : {}), ...(location && !location.startsWith('../') ? { path: location } : {}),
      ...(resource.available !== undefined ? { available: resource.available } : {}) }
  }).sort((a, b) => compareCodePoints(a.scope, b.scope) || compareCodePoints(a.origin, b.origin) || compareCodePoints(a.id, b.id)) }
  if (!previous && !value.resources.length) return
  if (JSON.stringify(previous) !== JSON.stringify(value)) writeJson(path, value)
}
