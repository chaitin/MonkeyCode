/**
 * [INPUT]: 依赖浏览器 URL 构造器。
 * [OUTPUT]: 在 Chromium 108 补齐 URL.canParse。
 * [POS]: Win7 前端首个副作用依赖；现代构建不引入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
if (!URL.canParse) {
  Object.defineProperty(URL, 'canParse', { configurable: true, writable: true, value: function (value: string, base?: string): boolean {
    if (arguments.length === 0) throw new TypeError('URL.canParse requires an argument')
    try { new URL(value, base); return true } catch { return false }
  } })
}
