import { Marp } from '@marp-team/marp-core'

/** 由隔离的 HTML 预览承载，主题和 frontmatter CSS 不进入应用的 DOM。 */
export function marpPreviewDocument(text: string): string {
  const { html, css } = new Marp({ html: false, script: true }).render(text.replace(/^\uFEFF/, ''))
  // CSS 可能来自文档的 style 指令，不能让它结束承载样式的 HTML 标签。
  const safeCSS = css.replace(/<\/style/gi, '<\\/style')
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${safeCSS}</style><style>
html,body{margin:0;min-height:100%;background:#e5e7eb}
body{padding:16px;box-sizing:border-box}
.marpit>svg{display:block;width:100%;height:auto;margin:0 auto 16px;box-shadow:0 2px 8px #0002}
.marpit>svg:last-of-type{margin-bottom:0}
</style></head><body>${html}</body></html>`
}
