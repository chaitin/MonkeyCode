// 本地交互验收夹具：桌面端右键菜单的真实组件，宿主命令只记录不执行。
// 在 Vite 开发服务下打开 test/edit-menu-preview.html，在输入框、正文选区、链接和图片上右键即可比对样式。
// 查询参数：lang=en 切英文，theme=dark 切暗色。
import { createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { InputGroup, InputGroupTextarea } from '@monkeyai/ui/components/input-group'
import '../src/app/styles.css'

const preview = new URLSearchParams(location.search)
const log = (entry: string) => {
  const line = document.getElementById('log')
  if (line) line.textContent = entry
}
window.monkeyai = {
  ...createBrowserHost(),
  kind: 'electron',
  platform: 'darwin',
  openExternal: async (url) => log('openExternal ' + url),
  edit: {
    command: async (command) => log('edit.command ' + command),
    copyImage: async (x, y) => log(`edit.copyImage ${x},${y}`),
  },
}
const { initI18n } = await import('../src/shared/i18n')
await initI18n(preview.get('lang') === 'en' ? 'en-US' : 'zh-CN')
if (preview.get('theme') === 'dark') document.documentElement.classList.add('dark')
const { EditContextMenu } = await import('../src/shared/edit-menu/EditContextMenu')

// 1x1 红点，够右键菜单认出这里有张图
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

createRoot(document.getElementById('root')!).render(
  createElement(
    Fragment,
    null,
    createElement(EditContextMenu),
    createElement(
      'main',
      { className: 'mx-auto grid max-w-2xl gap-5 p-10 text-foreground' },
      createElement('h1', { className: 'text-base font-medium' }, '右键菜单 · 界面测试'),
      createElement('p', { id: 'answer', className: 'text-sm leading-relaxed' }, '模型回答里的一段文字。选中之后右键，应该只出现「复制」。'),
      createElement('p', { className: 'text-sm' }, createElement('a', { id: 'link', href: 'https://example.com/doc', className: 'underline' }, 'https://example.com/doc')),
      createElement('img', { id: 'picture', src: DOT, width: 96, height: 96, alt: '', className: 'rounded-md bg-destructive/70' }),
      createElement(
        InputGroup,
        { className: 'composer-surface' },
        createElement(InputGroupTextarea, { id: 'editor', rows: 3, defaultValue: '帮我把这段代码重构一下', 'aria-label': 'composer' }),
      ),
      createElement('output', { id: 'log', className: 'text-xs text-muted-foreground' }, '等待右键…'),
    ),
  ),
)
