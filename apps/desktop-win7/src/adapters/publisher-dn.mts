/**
 * [INPUT]: 依赖共享 Windows 发布者配置、证书 Subject 与严格 UTF-8 解码。
 * [OUTPUT]: 校验发布者配置；公司名比对 CN，DN 按配置的属性逐项比对。
 * [POS]: Win7 更新与打包校验共用；显式 ESM 源文件，随宿主构建为 CommonJS。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
/** 只接受无歧义的单值 RDN；不支持的结构拒绝匹配。 */
export function parsePublisherDn(subject: string, requireCommonName = true): Map<string, string> {
  const attributes = new Map<string, string>()
  let at = 0
  const invalid = (): never => { throw new Error('Invalid or unsupported publisher distinguished name') }
  const spaces = () => { while (subject[at] === ' ') at++ }
  if (typeof subject !== 'string' || !subject || /[\x00-\x1f\x7f]/.test(subject)) invalid()
  while (at < subject.length) {
    spaces()
    const key = (/^[A-Za-z][A-Za-z0-9.]*|^\d+(?:\.\d+)+/.exec(subject.slice(at))?.[0] ?? invalid()).toUpperCase()
    if (attributes.has(key)) invalid()
    at += key.length
    spaces()
    if (subject[at++] !== '=') invalid()
    spaces()
    const quoted = subject[at] === '"'
    if (quoted) at++
    const value: { text: string; trim: boolean }[] = []
    let closed = !quoted
    while (at < subject.length) {
      const char = subject[at++]!
      if (char === '\\') {
        const bytes: number[] = []
        while (/^[\da-f]{2}/i.test(subject.slice(at))) {
          bytes.push(parseInt(subject.slice(at, at + 2), 16)); at += 2
          if (subject[at] !== '\\' || !/^[\da-f]{2}/i.test(subject.slice(at + 1))) break
          at++
        }
        if (bytes.length) {
          try { value.push({ text: new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes)), trim: false }) } catch { invalid() }
        } else {
          const escaped = subject[at++]
          if (!escaped || !' ,+"\\<>;=#'.includes(escaped)) invalid()
          value.push({ text: escaped, trim: false })
        }
      } else if (quoted && char === '"') {
        if (subject[at] === '"') { at++; value.push({ text: '"', trim: false }); continue }
        closed = true
        spaces()
        break
      } else if (!quoted && char === ',') { at--; break }
      else {
        if (!quoted && '+;"<>='.includes(char)) invalid()
        value.push({ text: char, trim: !quoted && char === ' ' })
      }
    }
    if (!closed) invalid()
    while (value.at(-1)?.trim) value.pop()
    const text = value.map(part => part.text).join('')
    if (!text || /[\x00-\x1f\x7f]/.test(text)) invalid()
    attributes.set(key, text)
    if (at === subject.length) break
    if (subject[at++] !== ',') invalid() // 不接受多值 RDN（+）。
    spaces()
    if (at === subject.length) invalid()
  }
  if (!attributes.size || requireCommonName && !attributes.has('CN')) invalid()
  return attributes
}

export function validatePublishers(publishers: string[]): void {
  if (!Array.isArray(publishers) || !publishers.length || publishers.some(name => typeof name !== 'string' || !name.trim() || /[\x00-\x1f\x7f]/.test(name))) {
    throw new Error('Updates require a trusted publisher')
  }
  for (const name of publishers) if (name.includes('=')) parsePublisherDn(name, false)
}

export function publisherMatches(publishers: string[], subject: string): boolean {
  const actual = parsePublisherDn(subject)
  return publishers.some(name => {
    if (!name.includes('=')) return name.trim() === actual.get('CN')
    const expected = parsePublisherDn(name, false)
    return [...expected].every(([key, value]) => actual.get(key) === value)
  })
}
