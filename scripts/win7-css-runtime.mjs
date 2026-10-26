/**
 * [INPUT]: 依赖转换器输出的混色规则、根元素自定义主题色与共享颜色求值器。
 * [OUTPUT]: 渲染兼容混色并随根主题变化更新；切回预设色时移除覆盖。
 * [POS]: 仅由 Win7 构建打包并注入的浏览器适配器，现代产物不加载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { evaluateColor } from './win7-css-colors.mjs'

// 与 customAccentVars 的写入契约对应；新颜色变量须先补齐转换与回归。
export const CUSTOM_ACCENT_VARIABLES = [
  '--primary', '--primary-foreground', '--primary-hover', '--primary-text',
  '--ring', '--sidebar-primary', '--sidebar-primary-foreground', '--sidebar-ring',
]

export function assertRuntimeColorAssignments(sources, referenced) {
  for (const { file, source } of sources) {
    for (const match of source.matchAll(/(?:['"](--[\w-]+)['"]\s*:|\.setProperty\(\s*['"](--[\w-]+)['"])/g)) {
      const name = match[1] ?? match[2]
      if (!referenced.has(name)) continue
      if (file === 'apps/web/src/shared/theme/custom-accent.ts' && CUSTOM_ACCENT_VARIABLES.includes(name)) continue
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
    if (root.dataset.accent !== 'custom') {
      previous = ''
      if (style.textContent) style.textContent = ''
      return
    }
    const computed = document.defaultView.getComputedStyle(root)
    const values = Object.fromEntries(Object.values(plan.variables).map(name => [name, computed.getPropertyValue(name).trim()]))
    // 首帧设置与清理在同一布局阶段完成；未就绪时等待下一次根属性更新。
    if (Object.values(values).some(value => !value)) return
    const signature = JSON.stringify(values)
    if (signature === previous) return
    style.textContent = renderRuntimeColors(plan, values)
    previous = signature
  }
  const observer = new document.defaultView.MutationObserver(update)
  observer.observe(root, { attributes: true, attributeFilter: ['class', 'style', 'data-accent', 'data-theme'] })
  update()
  return () => { observer.disconnect(); style.remove() }
}
