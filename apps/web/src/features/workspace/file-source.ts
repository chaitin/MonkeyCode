/**
 * [INPUT]: 依赖文件原文；不读取磁盘或修改文件。
 * [OUTPUT]: JSON 展示排版，保留数字、转义及键的原始字面值；无效或过大的输入返回 null。
 * [POS]: FileSource 的纯展示转换，复制与引用定位继续使用原文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function formatFileJson(content: string): string | null {
  if (content.length > 500_000 || !/^[\s]*[\[{]/.test(content)) return null
  try { JSON.parse(content) } catch { return null }
  // 只改字符串外的空白；JSON.parse 的数字结果不能用于重新序列化。
  let result = '', depth = 0, quoted = false, escaped = false
  const newline = () => '\n' + '  '.repeat(depth)
  for (let index = 0; index < content.length; index++) {
    const char = content[index]
    if (quoted) {
      result += char
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (/\s/.test(char)) continue
    if (char === '"') { quoted = true; result += char }
    else if (char === '{' || char === '[') {
      result += char
      if (++depth > 40) return null
      const close = char === '{' ? '}' : ']'
      if (content.slice(index + 1).trimStart()[0] !== close) result += newline()
    } else if (char === '}' || char === ']') {
      depth--
      if (!/[{[]$/.test(result)) result += newline()
      result += char
    } else if (char === ',') result += ',' + newline()
    else if (char === ':') result += ': '
    else result += char
  }
  return result
}
