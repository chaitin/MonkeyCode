/**
 * [INPUT]: 依赖能力清单中的服务和工具白名单。
 * [OUTPUT]: 定义并校验逐工具远程权限、调用方式与会话字段。
 * [POS]: 能力注册的授权契约；策略由执行端提供方声明。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const CAPABILITY_PERMISSIONS = ['session:read', 'session:control', 'files:read', 'files:write'] as const
export type CapabilityPermission = typeof CAPABILITY_PERMISSIONS[number]
export interface RemoteToolPolicy {
  scope: 'device' | 'session'
  sessionField?: 'sessionId' | 'session_id'
  permissions: CapabilityPermission[]
  mode: 'read' | 'ephemeral' | 'operation'
  revision?: 'canvas' | 'state'
}
export interface RemoteCapabilityPolicy {
  version: 1
  tools: Record<string, RemoteToolPolicy>
  operationServer?: string
}
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const fail = (): never => { throw Object.assign(new Error('invalid_capability_policy'), { reason: 'invalid_capability_policy' }) }

export function parseRemoteCapabilityPolicy(value: unknown, tools: string[]): RemoteCapabilityPolicy {
  if (!object(value) || value.version !== 1 || !object(value.tools) || Object.keys(value.tools).length > 512) return fail()
  const out: RemoteCapabilityPolicy = { version: 1, tools: {} }
  if (value.operationServer !== undefined) {
    if (typeof value.operationServer !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value.operationServer)) return fail()
    out.operationServer = value.operationServer
  }
  for (const [name, entry] of Object.entries(value.tools)) {
    if (!tools.includes(name) || !object(entry) || !['device', 'session'].includes(String(entry.scope)) || !['read', 'ephemeral', 'operation'].includes(String(entry.mode))) return fail()
    if (entry.scope === 'session' ? !['sessionId', 'session_id'].includes(String(entry.sessionField)) : entry.sessionField !== undefined) return fail()
    if (!Array.isArray(entry.permissions) || !entry.permissions.length || entry.permissions.some(p => !CAPABILITY_PERMISSIONS.includes(p as CapabilityPermission)) || new Set(entry.permissions).size !== entry.permissions.length || !entry.permissions.includes('session:read')) return fail()
    if (entry.mode !== 'read' && !entry.permissions.includes('session:control')) return fail()
    if (entry.mode === 'operation' && (!out.operationServer || entry.scope !== 'session' || !entry.permissions.includes('files:write'))) return fail()
    if (entry.revision !== undefined && (entry.mode !== 'operation' || !['canvas', 'state'].includes(String(entry.revision)))) return fail()
    out.tools[name] = { scope: entry.scope as RemoteToolPolicy['scope'], mode: entry.mode as RemoteToolPolicy['mode'], permissions: [...entry.permissions] as CapabilityPermission[], ...(entry.revision === undefined ? {} : { revision: entry.revision as 'canvas' | 'state' }), ...(entry.scope === 'session' ? { sessionField: entry.sessionField as 'sessionId' | 'session_id' } : {}) }
  }
  return out
}

export const REMOTE_CAPABILITY_POLICY_SCHEMA = {
  type: 'object', required: ['version', 'tools'],
  properties: {
    version: { const: 1 }, operationServer: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$' },
    tools: { type: 'object', maxProperties: 512, additionalProperties: { type: 'object', required: ['scope', 'mode', 'permissions'], properties: {
      revision: { enum: ['canvas', 'state'] }, scope: { enum: ['device', 'session'] }, mode: { enum: ['read', 'ephemeral', 'operation'] }, sessionField: { enum: ['sessionId', 'session_id'] },
      permissions: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: CAPABILITY_PERMISSIONS } },
    } } },
  },
} as const
