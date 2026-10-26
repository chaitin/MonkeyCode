/**
 * [INPUT]: 依赖转换器混色规则、根元素自定义主题色与壁纸透明度，以及共享颜色求值器。
 * [OUTPUT]: 随根主题、壁纸和透明度变化重算混色；关闭壁纸且切回预设色时清除覆盖。
 * [POS]: 仅由 Win7 构建打包并注入的浏览器适配器，现代产物不加载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { evaluateColor } from './win7-css-colors.mjs'

// 与 customAccentVars 的写入契约对应；新颜色变量须先补齐转换与回归。
export const CUSTOM_ACCENT_VARIABLES = [
  '--primary', '--primary-foreground', '--primary-hover', '--primary-text',
  '--ring', '--sidebar-primary', '--sidebar-primary-foreground', '--sidebar-ring',
]
export const RUNTIME_COLOR_DEFAULTS = { '--theme-background-opacity': '0' }
export const RUNTIME_COLOR_VARIABLES = [...CUSTOM_ACCENT_VARIABLES, ...Object.keys(RUNTIME_COLOR_DEFAULTS)]

export function assertRuntimeColorAssignments(sources, referenced) {
  for (const { file, source } of sources) {
    for (const match of source.matchAll(/(?:['"](--[\w-]+)['"]\s*:|\.setProperty\(\s*['"](--[\w-]+)['"])/g)) {
      const name = match[1] ?? match[2]
      if (!referenced.has(name)) continue
      if (file === 'apps/web/src/shared/theme/custom-accent.ts' && CUSTOM_ACCENT_VARIABLES.includes(name)) continue
      if (file === 'apps/web/src/shared/theme/ThemeBackground.tsx' && name in RUNTIME_COLOR_DEFAULTS) continue
      throw new Error(`Runtime color assignment must be adapted explicitly: ${file}: ${name}`)
    }
  }
}

export function renderRuntimeColors(plan, values) {
  const colors = new Map()
  const lookup = name => values[plan.variables[name]]
  return plan.rules.map(({ selector, declarations }) => {
    const text = Object.entries(declarations).map(([name, expression]) => {
      if (!colors.has(expression)) colors.set(expression, evaluateColor(expression, lookup))
      return `${name}:${colors.get(expression)}`
    }).join(';')
    return `${selector}{${text}}`
  }).join('\n')
}

export function installRuntimeColors(plan, document = globalThis.document) {
  const root = document.documentElement
  const style = document.createElement('style')
  style.dataset.win7RuntimeColors = ''
  document.head.append(style)
  let previous = ''
  const update = () => {
    if (root.dataset.accent !== 'custom' && !root.hasAttribute('data-custom-background')) {
      previous = ''
      if (style.textContent) style.textContent = ''
      root.removeAttribute('data-win7-colors-active')
      return
    }
    const computed = document.defaultView.getComputedStyle(root)
    const values = Object.fromEntries(Object.values(plan.variables).map(name => [name, computed.getPropertyValue(name).trim() || plan.defaults?.[name] || '']))
    // 首帧设置与清理在同一布局阶段完成；未就绪时等待下一次根属性更新。
    if (Object.values(values).some(value => !value)) return
    const signature = JSON.stringify(values)
    if (signature === previous) return
    style.textContent = renderRuntimeColors(plan, values)
    root.setAttribute('data-win7-colors-active', '')
    previous = signature
  }
  const observer = new document.defaultView.MutationObserver(update)
  observer.observe(root, { attributes: true, attributeFilter: ['class', 'style', 'data-accent', 'data-theme', 'data-custom-background'] })
  update()
  return () => { observer.disconnect(); style.remove(); root.removeAttribute('data-win7-colors-active') }
}
