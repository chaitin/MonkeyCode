/**
 * [INPUT]: 依赖正文解析器与现有链接、原始 HTML 和公式规则。
 * [OUTPUT]: 为实际正文与后台文字搜索提供同一份 Markdown 配置。
 * [POS]: 不创建 DOM 的共享解析配置；搜索不能另写一套 Markdown 规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MarkdownIt } from 'stream-markdown-parser'

interface InlineState {
  src: string
  pos: number
  push(type: string, tag: string, nesting: number): { content: string; markup: string; raw?: string; loading?: boolean }
}
type InlineRule = (state: InlineState, silent: boolean) => boolean

function isEscaped(src: string, index: number): boolean {
  let backslashes = 0
  while (index > 0 && src[--index] === '\\') backslashes++
  return backslashes % 2 === 1
}

/** 中日文字、假名、全角标点：公式里出现这些字符只可能是被 $ 夹住的正文 */
const CJK = /[　-ヿ㐀-䶿一-鿿＀-￯]/
/** TeX 记号：命令、上下标、花括号、等号。带中文的公式（\text{速度}）靠它保住 */
const TEX_MARK = /[\\^_{}=]/

// 支持 $...$、\(...\) 和行内 $$...$$；块级公式仍交给原来的块规则。
// 单 $ 的内容不能以空白起止，结束符后不能紧接变量名或数字，避免吃掉 $HOME/$PATH、$5 到 $10。
// 独立实现以保证成功匹配后一定推进位置，绕开内置行内规则的状态问题。
const inlineMath: InlineRule = (state, silent) => {
  const { src, pos } = state
  const ch = src.charCodeAt(pos)
  let open: string
  let close: string
  if (ch === 0x5c && src.charCodeAt(pos + 1) === 0x28 && src.charCodeAt(pos - 1) !== 0x5c) {
    open = '\\('
    close = '\\)'
  } else if (ch === 0x24 && !isEscaped(src, pos)) {
    open = src.charCodeAt(pos + 1) === 0x24 ? '$$' : '$'
    close = open
  } else {
    return false
  }
  const startPos = pos + open.length
  if (open === '$' && (!src[startPos] || /\s/.test(src[startPos]))) return false
  let endPos = src.indexOf(close, startPos)
  while (endPos >= 0 && isEscaped(src, endPos)) endPos = src.indexOf(close, endPos + 1)
  if (endPos < 0) return false
  if (open === '$' && (/\s/.test(src[endPos - 1]) || /[a-zA-Z0-9_]/.test(src[endPos + 1] ?? ''))) return false
  const content = src.slice(startPos, endPos)
  if (!content.trim()) return false
  // 夹着中文又没有任何 TeX 记号的内容不是公式。"~$7T ｜ 银行 ~$6T" 这种相邻金额，正文流到 "~$"
  // 时结束符后的字符还没到，上面按金额排除的判断暂时落空，中文就会被送进 KaTeX：它既排不出来
  // （刷一串 unicodeTextInMathMode 警告，内容里的 % 还会把后半段当注释吃掉），也没有渲染的意义。
  if (CJK.test(content) && !TEX_MARK.test(content)) return false
  if (!silent) {
    const token = state.push('math_inline', 'math', 0)
    token.content = content
    token.markup = open === '\\(' ? '\\(\\)' : open
    token.raw = open + content + close
    token.loading = false
  }
  state.pos = endPos + close.length
  return true
}

export function configureParser(md: MarkdownIt): MarkdownIt {
  // file: is rendered by our controlled file component, never emitted as a browser URL.
  const parser = md as unknown as { validateLink(url: string): boolean }
  const validateLink = parser.validateLink.bind(parser)
  parser.validateLink = url => /^file:/i.test(url) || validateLink(url)
  // 关掉 markdown-it 自己的 html 规则：块级 HTML 不再作为 html_block token 进入解析结果；
  // 行内标签由 markstream 另行识别，靠正文注册的自定义组件按原文显示。
  ;(md as unknown as { set(options: { html: boolean }): unknown }).set({ html: false })
  const ruler = md.inline.ruler as unknown as { at(name: string, fn: InlineRule): void }
  ruler.at('math', inlineMath)
  return md
}
