/**
 * [INPUT]: 依赖设计目录与 MCP 调用抛出的原始错误。
 * [OUTPUT]: 把失败归类成可翻译的原因码，区分凭据失效与设计权限不足，界面据此提示"无法获取设计资源（原因）"。
 * [POS]: 设计资源错误到用户文案的边界；不把 MCP 传输层原文直接摆给用户。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

export type DesignResourceFailure = 'unsupported' | 'unconfigured' | 'unauthorized' | 'unavailable' | 'offline' | 'device' | 'permissions' | 'unknown'

export interface DesignResourceFailureInfo {
  reason: DesignResourceFailure
  /** 仅 unknown 保留截断后的原文，供排查 */
  detail?: string
}

const MAX_DETAIL = 200

/**
 * 原因判定顺序固定：
 * 1. provider 传回的原因码（design_unsupported 等）
 * 2. 能力不在线：运行时 /cap 返回 {"error":"not_found"}
 * 3. 其余按服务端不可用处理，保留截断原文
 */
export function designResourceFailure(error: unknown): DesignResourceFailureInfo {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const envelope = error as { error?: { code?: unknown }; code?: unknown; data?: { reason?: unknown } } | null
  const code = envelope?.error?.code ?? envelope?.code
  const text = [code, envelope?.data?.reason, message].filter(value => typeof value === 'string').join(' ').toLowerCase()
  if (text.includes('remote_host_unsupported')) return { reason: 'device' }
  if (/\b(?:permission_denied|design_forbidden|forbidden)\b/.test(text)) return { reason: 'permissions' }
  if (text.includes('capability_unavailable')) return { reason: 'offline' }
  if (text.includes('design_not_configured')) return { reason: 'unconfigured' }
  if (text.includes('design_unsupported')) return { reason: 'unsupported' }
  if (/\b(?:design_unauthorized|unauthorized)\b/.test(text)) return { reason: 'unauthorized' }
  if (text.includes('design_unavailable')) return { reason: 'unavailable' }
  if (text.includes('not_found') || text.includes('not found') || text.includes('capability_call_failed')) return { reason: 'offline' }
  if (/\b403\b/.test(text)) return { reason: 'permissions' }
  if (/\b401\b/.test(text)) return { reason: 'unauthorized' }
  if (/\b50[234]\b/.test(text) || text.includes('timeout') || text.includes('fetch failed')) return { reason: 'unavailable' }
  return { reason: 'unknown', ...(message ? { detail: message.slice(0, MAX_DETAIL) } : {}) }
}

/** i18n 后缀：design.resourceFailure.<reason> */
export function designResourceFailureKey(info: DesignResourceFailureInfo): string {
  return `design.resourceFailure.${info.reason}`
}
