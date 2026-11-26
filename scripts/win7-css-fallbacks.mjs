/**
 * [INPUT]: 依赖已知应用选择器、P1 分类器和 PostCSS 样式树。
 * [OUTPUT]: 展开静态混色能力探测，安装继承色、滚动条及布局回退。固定尺寸输入框保留作者高度或恢复原生高度。
 * [POS]: 兼容策略边界；用户气泡代码和文件引用按普通或浮雕主题取前景色，文件引用不要求 data-user-markdown，悬停也走同一回退；placeholder 按百分比换算透明度；其余未审查的 currentColor、subgrid 或 lh 使用直接拒绝。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import postcss from 'postcss'
import valueParser from 'postcss-value-parser'

const userMarkdownSelectors = new Set([
  ...['.user-markdown-inline-code', '.user-markdown-code', '[data-mention]']
    .map(suffix => `.chat-message[data-role=user] [data-user-markdown] ${suffix}`),
  // 关闭 Markdown 排版时气泡没有 data-user-markdown，文件引用仍在气泡里。
  '.chat-message[data-role=user] [data-mention]',
  '.chat-message[data-role=user] button[data-mention]:hover',
])
const isUserMarkdownSelector = selector => Boolean(selector) && postcss.list.comma(selector).every(part => userMarkdownSelectors.has(part.replace(/['"]/g, '')))
const isUserMarkdownMix = decl => ['background', 'border-color'].includes(decl.prop) && /color-mix\([^;]*currentcolor/i.test(decl.value)
const embossedComposerSelectors = new Set(['century-blue', 'textured-gray'].map(theme =>
  `:root[data-theme=${theme}] .conversation-composer:not([data-canvas-layout]) .composer-input`))

export function applyFallbacks(root, legacyCss) {
  const changes = []
  root.walkAtRules('supports', rule => {
    // Tailwind 优化器会为自定义属性生成此探测。混色被完整转为 RGB 后，
    // 原探测也会变成恒真的 (color:rgb(...))；提前就地展开，供主题级联求值。
    // 只识别这一静态探测，不移除外层媒体查询、样式层或其他 supports 条件。
    if (!/^\(\s*color\s*:\s*color-mix\(\s*in\s+lab\s*,\s*red\s*,\s*red\s*\)\s*\)$/i.test(rule.params)) return
    changes.push({ property: '@supports', condition: rule.params, fallback: 'converted-color-probe' })
    rule.replaceWith(rule.nodes)
  })
  root.walkRules(rule => {
    if (!isUserMarkdownSelector(rule.selector)) return
    // 浮雕气泡由 emboss.css 改用 emboss-ink；在原作用域内完整复制声明顺序。
    // :where 只限定主题，不提高优先级，后续覆盖与块内简写/长写仍按原规则生效。
    const themed = rule.clone({ selector: postcss.list.comma(rule.selector).map(part =>
      `:where(:root[data-theme=century-blue],:root[data-theme=textured-gray]) ${part}`).join(',') })
    let changed = false
    themed.walkDecls(decl => {
      if (!isUserMarkdownMix(decl)) return
      decl.value = decl.value.replace(/currentcolor/gi, 'var(--emboss-ink)')
      changed = true
    })
    if (changed) rule.after(themed)
  })
  root.walkDecls(decl => {
    const selector = decl.parent.selector ?? ''
    if (/color-mix\([^;]*currentcolor/i.test(decl.value)) {
      if (selector.startsWith('.attachment-image[') && /^border(?:-color)?$/.test(decl.prop)) {
        const parsed = valueParser(decl.value)
        parsed.walk(node => {
          if (node.type === 'function' && node.value === 'color-mix' && /currentcolor\s+(?:12|15|40|45)%\s*,\s*transparent\s*\)/i.test(valueParser.stringify(node))) {
            node.type = 'word'; node.value = 'transparent'; delete node.nodes; return false
          }
        })
        decl.value = parsed.toString()
      } else if (selector === '.task-list-output' && decl.prop === 'background') {
        decl.value = decl.value.replace(/currentcolor/i, 'var(--popover-foreground)')
      } else if (selector === '.subagent-status' && decl.prop === 'background') {
        decl.value = decl.value.replace(/currentcolor/i, 'var(--muted-foreground)')
      } else if (selector.endsWith('.design-global-compose-menu') && decl.prop === 'border-left') {
        decl.value = decl.value.replace(/currentcolor/i, 'var(--foreground)')
      } else if (isUserMarkdownMix(decl) && isUserMarkdownSelector(selector)) {
        decl.value = decl.value.replace(/currentcolor/gi, 'var(--primary-foreground)')
      } else if (selector.endsWith('::placeholder') && decl.prop === 'color' && /currentcolor\s+(\d{1,3})%/i.test(decl.value)) {
        // placeholder 的 currentColor 就是输入框自身的颜色：改成继承 + 等价透明度即可，
        // 旧内核既不认 color-mix，也不接受把 currentColor 当具体颜色参与计算。
        const percent = Number(/currentcolor\s+(\d{1,3})%/i.exec(decl.value)[1])
        decl.value = 'inherit'
        decl.cloneAfter({ prop: 'opacity', value: String(percent / 100).replace(/^0\./, '.') })
      } else throw new Error(`currentColor needs an explicit fallback: ${selector} { ${decl.prop}: ${decl.value} }`)
      if (/currentcolor/i.test(decl.value)) throw new Error(`Unsupported inherited color: ${decl.value}`)
      changes.push({ selector, property: decl.prop, fallback: 'inherited-color' })
    } else if (selector.includes('::placeholder') && decl.prop === 'color') {
      // 显式 placeholder 颜色覆盖通用颜色时，不能继续套用通用的半透明度。
      decl.cloneAfter({ prop: 'opacity', value: '1' })
    }
    if (decl.prop === 'scrollbar-width') {
      const size = { thin: '6px', none: '0px', auto: 'auto' }[decl.value]
      if (!size) throw new Error(`Unsupported scrollbar width: ${decl.value}`)
      const selectors = postcss.list.comma(selector).map(value => value + '::-webkit-scrollbar').join(',')
      const fallback = postcss.rule({ selector: selectors })
      fallback.append({ prop: 'width', value: size }, { prop: 'height', value: size })
      decl.parent.after(fallback)
      decl.remove()
    } else if (decl.prop === 'scrollbar-color') {
      const parts = valueParser(decl.value).nodes.filter(node => node.type !== 'space' && node.type !== 'comment')
      const auto = decl.value === 'auto'
      if (!auto && parts.length !== 2) throw new Error(`Unsupported scrollbar colors: ${decl.value}`)
      const thumb = auto ? 'initial' : valueParser.stringify(parts[0]), track = auto ? 'initial' : valueParser.stringify(parts[1])
      decl.cloneBefore({ prop: '--w7-scrollbar-thumb', value: thumb })
      decl.cloneBefore({ prop: '--w7-scrollbar-track', value: track })
      decl.remove()
    } else if (decl.prop === 'field-sizing') {
      if (!['fixed', 'content'].includes(decl.value)) throw new Error(`Unsupported field sizing: ${decl.value}`)
      decl.prop = '--w7-field-height'
      decl.value = decl.value === 'fixed' ? 'auto' : 'var(--legacy-field-height, auto)'
    } else if (decl.value === 'subgrid') {
      if (decl.prop !== 'grid-template-columns' || !new Set(['.composer-model-list [data-slot=dropdown-menu-group]', '.composer-menu.composer-model-menu .composer-menu-model-row']).has(selector.replace(/['"]/g, ''))) throw new Error(`subgrid needs a reviewed layout: ${selector}`)
      decl.value = '27px minmax(0,1fr) minmax(40px,56px) minmax(4.5em,max-content)'
    }
    if (/(?:\d|\.)lh\b/.test(decl.value)) {
      const embossedComposer = decl.prop === 'min-height' && postcss.list.comma(selector).every(part => embossedComposerSelectors.has(part.replace(/['"]/g, '')))
      if (!embossedComposer && !['.composer-input', '::-webkit-date-and-time-value'].includes(selector) && !selector.endsWith('>.markstream-pre__line-numbers-text')) throw new Error(`lh needs a reviewed line height: ${selector}`)
      decl.value = decl.value.replace(/(\d*\.?\d+)lh\b/g, (_match, value) => `${Number(value) * 1.5}em`)
    }
  })
  root.walkRules(rule => {
    if (!rule.selector.includes(':popover-open')) return
    if (!rule.selector.includes(':is([open],:popover-open,:open)')) throw new Error(`popover needs a reviewed selector: ${rule.selector}`)
    rule.selector = rule.selector.replaceAll(':is([open],:popover-open,:open)', '[open]')
  })
  root.append(postcss.parse(legacyCss).nodes)
  return changes
}
