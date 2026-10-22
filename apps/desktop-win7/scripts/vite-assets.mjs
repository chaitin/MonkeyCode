/**
 * [INPUT]: 依赖 esbuild 插件接口与文件系统。
 * [OUTPUT]: 提供 viteAssets 插件与 expandGlob；资源值和 glob 结果均为原生绝对路径。
 * [POS]: Win7 平台烟测的构建补丁；主进程代码用 electron-vite 构建，这里用 esbuild 模拟。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'

// 桌面主进程由 electron-vite（Vite）构建，源码里会出现三种 esbuild 原生不认识的写法：
//   import css from './x.css?raw'                 → 内联为字符串
//   import url from './y.woff2?asset'             → 内联为资源路径
//   import.meta.glob('./**/*.ttf', { eager: true, query: '?asset' })
// 平台烟测用 esbuild 直接打包同一份源码，缺了这三样会在 `.woff2` 上报
// 「No loader is configured」，还没跑到平台断言就失败。这里补上最小实现，
// 语义按 Vite 的 eager + query 约定：返回 `{ 源路径: 资源路径 }`。

/** 把 glob 的段展开成正则；只支持 `*`、`**` 与 `?`，够覆盖仓库现有用法 */
function globPattern(pattern) {
  let source = ''
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*'
        index++
        if (pattern[index + 1] === '/') index++
      } else source += '[^/]*'
    } else if (char === '?') source += '[^/]'
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

/** 从第一个通配符段之前的字面目录开始递归，返回匹配文件的绝对路径（已排序） */
export function expandGlob(cwd, pattern) {
  const segments = pattern.split('/')
  let base = cwd
  let index = 0
  while (index < segments.length && !/[*?]/.test(segments[index])) {
    base = resolve(base, segments[index])
    index++
  }
  if (index === segments.length) return [base]
  const matcher = globPattern(segments.slice(index).join('/'))
  const found = []
  const walk = (directory, prefix) => {
    // 通配符前的字面目录可能不存在（仓库里没有这个资源），按 0 个匹配处理
    if (!existsSync(directory)) return
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(directory, entry.name), relative)
      else if (matcher.test(relative)) found.push(join(base, relative))
    }
  }
  walk(base, '')
  return found.sort()
}

const GLOB = /import\.meta\.glob\(\s*(['"])([^'"]+)\1\s*(?:,\s*\{[^}]*\})?\s*\)/g

export function viteAssets() {
  return {
    name: 'vite-assets',
    setup(build) {
      build.onLoad({ filter: /\.(?:ts|tsx|mts|js|mjs)$/ }, args => {
        const text = readFileSync(args.path, 'utf8')
        if (!text.includes('import.meta.glob')) return null
        const contents = text.replace(GLOB, (_match, _quote, pattern) => {
          const entries = expandGlob(dirname(args.path), pattern)
            .map(file => `${JSON.stringify(file)}: ${JSON.stringify(file)}`)
          return `({ ${entries.join(', ')} })`
        })
        const loader = { '.ts': 'ts', '.tsx': 'tsx', '.mts': 'ts', '.js': 'js', '.mjs': 'js' }[extname(args.path)]
        return { contents, loader }
      })

      build.onResolve({ filter: /\?(?:raw|asset)$/ }, args => ({
        path: resolve(args.resolveDir, args.path.replace(/\?(?:raw|asset)$/, '')),
        namespace: args.path.endsWith('?raw') ? 'vite-raw' : 'vite-asset',
      }))

      build.onLoad({ filter: /.*/, namespace: 'vite-raw' }, args => ({
        contents: `export default ${JSON.stringify(readFileSync(args.path, 'utf8'))}`,
        loader: 'js',
      }))

      build.onLoad({ filter: /.*/, namespace: 'vite-asset' }, args => ({
        contents: `export default ${JSON.stringify(args.path)}`,
        loader: 'js',
      }))
    },
  }
}
