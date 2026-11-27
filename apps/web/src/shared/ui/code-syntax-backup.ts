/** 仅主语法资源不可用时加载。遍历惰性模板里的文本，不将返回的 HTML 挂到页面上。 */
import hljs from 'highlight.js/lib/common'
import type { FileToken } from './code-highlight'

const palette = {
  keyword: ['#d73a49', '#f97583'], string: ['#032f62', '#9ecbff'],
  number: ['#005cc5', '#79b8ff'], title: ['#6f42c1', '#b392f0'],
  name: ['#22863a', '#85e89d'], comment: ['#586069', '#959da5'],
}
const roles: Record<string, keyof typeof palette> = { keyword: 'keyword', type: 'keyword', meta: 'keyword', string: 'string', regexp: 'string', literal: 'number', number: 'number', attr: 'title', attribute: 'title', title: 'title', built_in: 'title', name: 'name', 'selector-tag': 'name', comment: 'comment' }

export function backupTokens(content: string, language: string, dark: boolean): FileToken[][] | null {
  const id = language === 'shellscript' ? 'bash' : language
  if (!hljs.getLanguage(id)) return null
  const template = document.createElement('template')
  template.innerHTML = hljs.highlight(content, { language: id, ignoreIllegals: true }).value
  if (template.content.textContent !== content) return null
  const rows: FileToken[][] = [[]]
  function visit(node: Node, color?: string) {
    if (node.nodeType === Node.TEXT_NODE) {
      const lines = (node.nodeValue ?? '').split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (i) rows.push([])
        if (lines[i]) rows[rows.length - 1].push({ content: lines[i], color })
      }
    } else {
      if (node instanceof Element) {
        const role = roles[node.classList[0]?.replace(/^hljs-/, '')]
        if (role) color = palette[role][dark ? 1 : 0]
      }
      node.childNodes.forEach(child => visit(child, color))
    }
  }
  visit(template.content)
  return rows
}
