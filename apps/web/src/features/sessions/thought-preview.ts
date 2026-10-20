/**
 * [INPUT]: 依赖模型流式输出的原始思考文本（Markdown 草稿）。
 * [OUTPUT]: 导出 thoughtTail，取思考流最新的一截作为单行预览。
 * [POS]: 执行过程的思考行在进行中时的预览来源：有些模型一想就是几分钟，只写"正在思考"像是卡住了，
 *        露出正在长出来的最后一截，用户能看到它确实在动、在想什么。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/** 中日韩字符和全角符号按两格算，其余按一格，近似它们在界面上的宽度。 */
const WIDE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/

/**
 * 思考流最新的一截：去掉 Markdown 标记、换行并成空格，按显示宽度留最后 budget 格；前面截掉过就补省略号。
 * 只处理末尾一段，思考再长也不会每个流式片段都把全文过一遍。
 */
export function thoughtTail(text: string, budget = 96): string {
  const recent = text.slice(-budget * 4)
  const plain = recent
    .replace(/```[^\n]*/g, ' ')
    .replace(/^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)/gm, '')
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(plain)
  let width = 0
  let start = chars.length
  while (start > 0) {
    const size = WIDE.test(chars[start - 1]) ? 2 : 1
    if (width + size > budget) break
    width += size
    start--
  }
  const tail = chars.slice(start).join('').trimStart()
  if (!tail) return ''
  return start > 0 || recent.length < text.length ? '…' + tail : tail
}
