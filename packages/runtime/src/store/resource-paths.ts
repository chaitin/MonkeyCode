import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { ResourceCategory, ResourceOrigin } from '@monkeyai/protocol'

export type ResourceKind = 'models' | 'rules' | 'skills' | 'experts' | 'connectors'
export const resourceRoot = (profileDir: string) => join(profileDir, 'runtime', 'ohmyagent')
export const resourceGroup = (category: ResourceCategory) => category === 'mine' ? 'user' : category
export const storageId = (id: string) => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) ? id : createHash('sha256').update(id).digest('hex')
export const resourceFolder = (profileDir: string, kind: ResourceKind, category: ResourceCategory, id: string, origin: ResourceOrigin = 'server') =>
  join(resourceRoot(profileDir), kind, resourceGroup(category), ...(origin === 'local' ? ['local'] : []), storageId(id))
export const expertSkillFolder = (profileDir: string, category: ResourceCategory, expertId: string, skillId: string) =>
  join(resourceFolder(profileDir, 'experts', category, expertId), 'skills', storageId(skillId))
export const localSkillsDir = (profileDir: string) => join(resourceRoot(profileDir), 'skills', 'user', 'local')
export const localExpertsFile = (profileDir: string) => join(resourceRoot(profileDir), 'experts', 'user', 'local.json')
export const localMcpFile = (profileDir: string) => join(resourceRoot(profileDir), 'connectors', 'user', 'local.enc.json')
export const localRulesFile = (profileDir: string) => join(resourceRoot(profileDir), 'rules', 'user', 'local', 'my-rules.md')
