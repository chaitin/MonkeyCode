/**
 * [INPUT]: 依赖 Node 文件与路径 API、TypeScript 编译器，以及调用方提供的依赖替身。
 * [OUTPUT]: 提供源码加载、真实离线词表及 含阅读方向的翻译替身，PNG 与 WebP 资源保留文件名。
 * [POS]: test/helpers 的源码加载入口；source 将源码相对路径转换为本机文件路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 把 src 下的 TS/TSX 文件按 CommonJS 就地编译加载，`@/`、`@monkeyai/ui/components/*` 和相对路径
// 递归解析到源码；dependencies 按原始导入名优先命中，用来替换 store、i18n、宿主等外部依赖。
export function createSourceLoader(dependencies: Record<string, unknown>) {
  const require = createRequire(import.meta.url)
  const ts = require('typescript')
  const cache = new Map<string, unknown>()
  const root = fileURLToPath(new URL('../../src/', import.meta.url))
  const ui = fileURLToPath(new URL('../../../../packages/ui/src/components/', import.meta.url))
  const uiAssets = fileURLToPath(new URL('../../../../packages/ui/src/assets/', import.meta.url))
  /**
   * `new URL(...).pathname` 在 Windows 上给出 `/C:/…`（盘符前多一个斜杠），
   * 直接交给 fs 会变成 `C:\C:\…`：Linux 上完全正常，只有 Windows job 报 ENOENT。
   * 调用方本该用 fileURLToPath，这里再兜一层，避免新增测试再踩一次。
   */
  const hostPath = (file: string): string => /^\/[A-Za-z]:[/\\]/.test(file) ? file.slice(1) : file
  function load(file: string): any {
    file = hostPath(file)
    if (cache.has(file)) return cache.get(file)
    const module = { exports: {} as Record<string, unknown> }
    cache.set(file, module.exports)
    // 带上文件名：不然开了 jsx 选项后 .ts 也按 tsx 解析，泛型箭头函数 <T>() 会被当成 JSX
    const code = ts.transpileModule(readFileSync(file, 'utf8'), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    new Function('require', 'exports', 'module', code)(
      (name: string) => {
        if (name in dependencies) return dependencies[name]
        if (name.endsWith('.css')) return {}
        if (name.endsWith('.png') || name.endsWith('.webp')) return '/' + name.split('/').at(-1)
        let target = name.startsWith('@/') ? resolve(root, name.slice(2)) : name.startsWith('@monkeyai/ui/components/') ? resolve(ui, name.split('/').at(-1)!) : name.startsWith('@monkeyai/ui/assets/') ? resolve(uiAssets, name.slice('@monkeyai/ui/assets/'.length)) : name.startsWith('.') ? resolve(dirname(file), name) : undefined
        if (target) {
          // 目录导入落到 index 文件（如 @/services/acp）
          if (!extname(target)) target = [target + '.tsx', target + '.ts', resolve(target, 'index.tsx'), resolve(target, 'index.ts')].find(existsSync) ?? target + '.ts'
          if (target.endsWith('.json')) return { default: JSON.parse(readFileSync(target, 'utf8')) }
          return load(target)
        }
        return createRequire(file)(name)
      },
      module.exports,
      module,
    )
    cache.set(file, module.exports)
    return module.exports
  }
  return { load, source: (relative: string) => resolve(root, relative) }
}

/** 需要核对实际文案或切换语言的交互测试，使用与桌面相同的离线词表。 */
export async function initTestI18n(...locales: string[]) {
  const require = createRequire(import.meta.url)
  const instance: typeof import('i18next').default = require('i18next').createInstance()
  const resources = Object.fromEntries(locales.map(locale => {
    const pack = require('../../src/shared/i18n/locales/' + locale + '.ts').default
    if (locale !== 'zh-CN' && locale !== 'en-US') return [locale, { shell: pack }]
    const suffix = locale === 'zh-CN' ? 'Zh' : 'En'
    return [locale, { shell: { ...pack,
      branding: require('../../src/shared/i18n/locales/branding.ts')['branding' + suffix],
      schedule: require('../../src/shared/i18n/locales/schedules.ts')['schedule' + suffix],
    } }]
  }))
  await instance.use(require('react-i18next').initReactI18next).init({
    lng: locales[0], defaultNS: 'shell', resources, interpolation: { escapeValue: false },
  })
  return instance
}

/** react-i18next 替身：返回 key，并把 {{name}} 插值替换成传入的值，便于断言；界面语言默认 zh-CN，服务端资源按它挑选翻译 */
export function fakeTranslation(language = 'zh-CN') {
  const t = (key: string, values: Record<string, unknown> = {}) => {
    const pairs = Object.entries(values).map(([name, value]) => `${name}=${String(value)}`)
    return pairs.length ? `${key} ${pairs.join(' ')}` : key
  }
  return {
    Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
    useTranslation: () => ({ t, i18n: { language, t, dir: () => language === 'ar' ? 'rtl' : 'ltr' } }),
  }
}
