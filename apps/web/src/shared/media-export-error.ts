/**
 * [INPUT]: 接收媒体读取、编码和写入阶段确认的失败原因，以及片段名、格式、上传 HTTP 状态或数值。
 * [OUTPUT]: 提供带词条与原始插值的 MediaExportError，供即时通知和后台任务按当前窗口语言显示。
 * [POS]: 导出器与错误展示共用的契约。任务持有原始值，切换语言无需重新编码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
type Reason = keyof typeof import('./i18n/locales/media-export').mediaExportEn.errors

export class MediaExportError extends Error {
  readonly key: `mediaExport.errors.${Reason}`
  readonly values?: Record<string, string | number>

  constructor(reason: Reason, values?: Record<string, string | number>) {
    super(`mediaExport.errors.${reason}`)
    this.key = `mediaExport.errors.${reason}`
    this.values = values
  }
}
