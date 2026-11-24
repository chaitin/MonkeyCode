/**
 * [INPUT]: 依赖模型解析和媒体后端返回的失败原因。
 * [OUTPUT]: 区分上游 HTTP 错误和图片模型缺失，保留已知的提交状态。
 * [POS]: 媒体业务错误，供调用层决定如何返回生成结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export class MediaProviderError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'MediaProviderError'
    this.status = status
  }
}

export class ImageModelNotConfiguredError extends Error {
  readonly submitted?: boolean

  constructor(submitted?: boolean) {
    super('media_model_not_configured')
    this.submitted = submitted
  }
}
