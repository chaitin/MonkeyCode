import { keys, themeError, type Role, type Snapshot } from './contract'
import type { ClientThemePalette } from '../../../../packages/protocol/src/client-theme.ts'

// 只由开发服务器注入。独立样式层使清除配置不会删除用户原有的行内强调色。
const aliases: Partial<Record<Role, string>> = {
  highlight: 'accent', highlight_foreground: 'accent-foreground', focus_ring: 'ring',
  input_border: 'input', floating_border: 'border-floating', sidebar_highlight: 'sidebar-accent',
  sidebar_highlight_foreground: 'sidebar-accent-foreground', sidebar_focus_ring: 'sidebar-ring',
}
function variables(p: ClientThemePalette) {
  return keys.map(k => '--' + (aliases[k] ?? k.replaceAll('_', '-')) + ':' + p[k] + '!important;').join('')
}
const layer = document.createElement('style')
layer.dataset.themeLab = ''
function render({ theme }: Snapshot) {
  if (!theme || themeError(theme)) { layer.remove(); return }
  layer.textContent = 'html:root:not(.dark){' + variables(theme.light) + '}html:root.dark{' + variables(theme.dark) + '}' +
    '.chat-message[data-role=user] > .bg-primary{background:var(--user-bubble)!important;color:var(--user-bubble-foreground)!important}' +
    '[data-device-status] .bg-emerald-500{background-color:var(--success)!important}' +
    'p.text-amber-600{color:var(--warning)!important}'
  document.head.append(layer)
}
const hot = import.meta.hot
if (hot) {
  hot.on('skin-lab:state', render)
  hot.send('skin-lab:read', {})
  hot.on('vite:ws:connect', () => hot.send('skin-lab:read', {}))
  hot.dispose(() => layer.remove())
}
