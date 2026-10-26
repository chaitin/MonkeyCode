/**
 * [INPUT]: 依赖 CSS 转换与运行时颜色适配源码、兼容样式及依赖锁文件。
 * [OUTPUT]: 提供稳定的转换配方指纹。
 * [POS]: Vite 文件名与转换记录共用；转换逻辑变化时不复用旧 JS/CSS 缓存键。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function win7CssRecipe(project = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  const files = ['scripts/win7-css.mjs', 'scripts/win7-css-colors.mjs', 'scripts/win7-css-fallbacks.mjs', 'scripts/win7-css-transform.mjs', 'scripts/win7-css-runtime.mjs', 'scripts/build-win7-css.mjs', 'scripts/win7-css-recipe.mjs', 'packages/ui/src/styles/legacy/fallbacks.css', 'pnpm-lock.yaml']
  const hash = createHash('sha256')
  for (const file of files) hash.update(file + '\0').update(readFileSync(join(project, file), 'utf8').replaceAll('\r\n', '\n')).update('\0')
  return hash.digest('hex').slice(0, 16)
}
