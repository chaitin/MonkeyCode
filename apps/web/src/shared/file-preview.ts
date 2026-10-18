/**
 * [INPUT]: 依赖 HTML 字符串与浏览器预览策略。
 * [OUTPUT]: 提供预览文档封装和开发服务器入口判断。
 * [POS]: 浏览器降级预览的纯文本边界，桌面原生预览由宿主另行提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { WORKSPACE_IMAGE_CSP_SOURCES } from '@monkeyai/protocol/html-artifact'

/** 浏览器宿主的降级预览使用无同源权限的 iframe；桌面预览由独立原生视图承载。 */
export function htmlPreviewDocument(content: string): string {
  const policy =
    `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https: ${WORKSPACE_IMAGE_CSP_SOURCES}; font-src data:; media-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`
  return `<meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">${content}`
}

/** 项目入口需要开发服务，不把缺少脚本的空白页面当成预览结果。 */
export function htmlRequiresServer(content: string): boolean {
  return (
    /<script\b[^>]*\bsrc\s*=/i.test(content) ||
    (content.match(/<link\b[^>]*>/gi) ?? []).some((tag) => /\brel\s*=\s*(?:"[^"]*\bstylesheet\b|'[^']*\bstylesheet\b|stylesheet\b)/i.test(tag) && /\bhref\s*=/i.test(tag))
  )
}
