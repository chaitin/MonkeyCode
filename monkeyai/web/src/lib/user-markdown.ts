/**
 * [INPUT]: 用户消息原文。
 * [OUTPUT]: 只含标题、加粗、行内代码和围栏代码块的结构；其余记号保持原文。
 * [POS]: 用户气泡的受限 Markdown。不执行 HTML，不排列表、链接、公式和图片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

// 下划线不当格式：`file_name` 是提示词里的原文。一个或两个星号都加粗，中文斜体几乎看不出来。
// 列表和链接也不排：`- 条目` 发出去后仍要能看清自己打了什么。行首 `# 标题` 会排成标题。

export type UserMarkdownInline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; children: UserMarkdownInline[] }

export type UserMarkdownBlock =
  | { type: "text"; lines: UserMarkdownInline[][] }
  | {
      type: "heading"
      level: 1 | 2 | 3 | 4 | 5 | 6
      children: UserMarkdownInline[]
    }
  | { type: "code"; text: string; language?: string }

const LANGUAGE = /^[\w.+#-]{1,32}$/

/** 把原文拆成文本行和代码块。单个换行留在文本行里，不按标准 Markdown 合并成空格。 */
export function parseUserMarkdown(source: string): UserMarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n")
  const blocks: UserMarkdownBlock[] = []
  let text: UserMarkdownInline[][] | null = null
  const flush = () => {
    if (!text) return
    blocks.push({ type: "text", lines: text })
    text = null
  }
  for (let i = 0; i < lines.length; i++) {
    const heading = openingHeading(lines[i]!)
    if (heading) {
      flush()
      blocks.push({
        type: "heading",
        level: heading.level,
        children: parseInlines(heading.content),
      })
      continue
    }
    const open = openingFence(lines[i]!)
    if (!open) {
      text ??= []
      text.push(parseInlines(lines[i]!))
      continue
    }
    flush()
    const body: string[] = []
    i++
    while (i < lines.length && !closingFence(lines[i]!, open.marker))
      body.push(lines[i++]!)
    blocks.push({
      type: "code",
      text: body.join("\n"),
      ...(open.language ? { language: open.language } : {}),
    })
  }
  flush()
  return blocks
}

/** 只认行首的 `# 标题`。井号后必须有空格，行中间的 `#` 和代码块里的 `#` 保持原文。 */
function openingHeading(
  line: string
): { level: 1 | 2 | 3 | 4 | 5 | 6; content: string } | null {
  const match = /^( {0,3})(#{1,6})[ \t]+(.*)$/.exec(line)
  if (!match) return null
  const content = match[3]!.replace(/[ \t]+#{1,6}[ \t]*$/, "").trim()
  if (!content) return null
  return { level: match[2]!.length as 1 | 2 | 3 | 4 | 5 | 6, content }
}

function openingFence(
  line: string
): { marker: string; language?: string } | null {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line)
  if (!match || (match[2]![0] === "`" && match[3]!.includes("`"))) return null
  const token = match[3]!.trim().split(/[ \t]/)[0] ?? ""
  return {
    marker: match[2]!,
    ...(LANGUAGE.test(token) ? { language: token } : {}),
  }
}

function closingFence(line: string, marker: string): boolean {
  const match = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(line)
  return Boolean(
    match && match[2]![0] === marker[0] && match[2]!.length >= marker.length
  )
}

function parseInlines(line: string): UserMarkdownInline[] {
  return scan(line, 0, line.length, true)
}

function scan(
  line: string,
  start: number,
  end: number,
  allowStrong: boolean
): UserMarkdownInline[] {
  const out: UserMarkdownInline[] = []
  const pushText = (value: string) => {
    if (!value) return
    const last = out.at(-1)
    if (last?.type === "text") last.text += value
    else out.push({ type: "text", text: value })
  }
  let i = start
  while (i < end) {
    if (line[i] === "\\" && i + 1 < end && "\\*`".includes(line[i + 1]!)) {
      pushText(line[i + 1]!)
      i += 2
      continue
    }
    if (line[i] === "`") {
      const close = line.indexOf("`", i + 1)
      if (close > i + 1 && close < end) {
        out.push({ type: "code", text: line.slice(i + 1, close) })
        i = close + 1
        continue
      }
    }
    if (allowStrong && line.startsWith("**", i)) {
      const close = findStrongClose(line, i + 2, end)
      if (close > i + 2) {
        out.push({ type: "strong", children: scan(line, i + 2, close, false) })
        i = close + 2
        continue
      }
    }
    if (allowStrong && line[i] === "*" && line[i + 1] !== "*") {
      const close = findEmClose(line, i + 1, end)
      if (close > i + 1) {
        out.push({ type: "strong", children: scan(line, i + 1, close, false) })
        i = close + 1
        continue
      }
    }
    pushText(line[i]!)
    i++
  }
  return out
}

/** 结束符不能落在行内代码里，否则 `**a `b**` c**` 会在代码中间截断。 */
function findStrongClose(line: string, start: number, end: number): number {
  let i = start
  while (i < end) {
    if (line[i] === "\\" && i + 1 < end) {
      i += 2
      continue
    }
    if (line[i] === "`") {
      const close = line.indexOf("`", i + 1)
      if (close !== -1 && close < end) {
        i = close + 1
        continue
      }
    }
    if (line.startsWith("**", i)) return i
    i++
  }
  return -1
}

/** 单个星号的结束符不能贴着另一个星号，否则会把 `**加粗**` 从中间拆开。 */
function findEmClose(line: string, start: number, end: number): number {
  let i = start
  while (i < end) {
    if (line[i] === "\\" && i + 1 < end) {
      i += 2
      continue
    }
    if (line[i] === "`") {
      const close = line.indexOf("`", i + 1)
      if (close !== -1 && close < end) {
        i = close + 1
        continue
      }
    }
    if (line[i] === "*" && line[i - 1] !== "*" && line[i + 1] !== "*") return i
    i++
  }
  return -1
}
