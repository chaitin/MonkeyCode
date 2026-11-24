// [INPUT]: 依赖设计 HTTP 响应与 ACP 原因链。
// [OUTPUT]: 区分签发拒绝、hub 拒收与暂时故障，生成设计资源 HTTP 错误。
// [POS]: 目录探测、传输缓存与界面目录共用的错误判定。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { errorDetail } from '../errors.ts'

export type DesignResourceErrorCode =
  | 'invalid_argument' | 'unauthorized' | 'forbidden' | 'snapshot_not_found' | 'resource_not_found'
  | 'resource_version_mismatch' | 'unavailable' | 'invalid_response'

export class DesignResourceError extends Error {
  readonly code: DesignResourceErrorCode
  readonly status: number

  constructor(code: DesignResourceErrorCode, status: number, message?: string) {
    super(message ?? code)
    this.name = 'DesignResourceError'
    this.code = code
    this.status = status
  }
}

/** 旧 runtime 返回普通文本，新版 ACP 将原因放在 data.reason。 */
export function isDesignAccessDenied(error: unknown): boolean {
  if (error instanceof DesignResourceError) return error.code === 'unauthorized' || error.code === 'forbidden'
  return /\b(?:design_)?(?:unauthorized|forbidden)\b/i.test(errorDetail(error))
}

/** 标记失败发生在签发阶段。目录和任务入口都能继续展示原始原因。 */
export class TokenUnavailable extends Error {
  readonly original: unknown

  constructor(original: unknown) {
    super(errorDetail(original))
    this.name = 'TokenUnavailable'
    this.original = original
  }
}

export async function responseError(response: Response): Promise<DesignResourceError | null> {
  if (response.ok) return null
  const status = response.status
  response.body?.cancel().catch(() => undefined)
  switch (status) {
    case 400: return new DesignResourceError('invalid_argument', status)
    case 401: return new DesignResourceError('unauthorized', status)
    case 403: return new DesignResourceError('forbidden', status)
    case 404: return new DesignResourceError('resource_not_found', status)
    case 409: return new DesignResourceError('resource_version_mismatch', status)
    case 416: return new DesignResourceError('invalid_argument', status)
    default: return new DesignResourceError('unavailable', status)
  }
}
