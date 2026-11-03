/**
 * [INPUT]: 依赖会话图标、会话与专家资源替身和 JSDOM。
 * [OUTPUT]: 验证 20px 头像槽位与居中的完整图片，通用助理 20px、设计小图与用户头像 16px、固定配色兜底不铺底色、设计专家共用小图、内置头像、专家头像与固定配色兜底、悬停本地化名称、确认切换、旧快照隔离、历史打开与刷新一致性，以及资源缺失不清空专家。
 * [POS]: 侧栏专家标识回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('session icons follow confirmed experts and reuse existing avatars', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const state: any = { views: {} }
  const settings: any = { sessionResources: {} }
  const experts = [{ id: 'writer', name: 'Writer', avatar_path: '/writer.png' }, { id: 'analyst', name: 'Analyst' }]
  let language = 'en-US'
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key === 'home.generalExpert' ? (language === 'zh-CN' ? '通用助理' : 'General assistant') : (language === 'zh-CN' ? '设计专家' : 'Design expert') }) },
    '@hugeicons/react': { HugeiconsIcon: ({ icon }: any) => createElement('span', { 'data-icon': icon }) },
    '@hugeicons/core-free-icons': { AiBeautifyIcon: 'design', BubbleChatIcon: 'coding' },
    '@/features/sessions/store': { useSessions: (select: any) => select(state) },
    '@/features/settings/store': { useSettings: (select: any) => select(settings) },
    '@/features/settings/useLocalized': { useLocalizedConfig: () => ({ expertSummaries: experts }), useLocalizedExpert: (expert: any) => expert && language === 'zh-CN' ? { ...expert, name: expert.id === 'writer' ? '写作专家' : '分析专家' } : expert },
    '@/features/settings/ResourceAvatar': { ResourceAvatar: ({ id, path, fallback, className, variant }: any) => path || id === '' || id === 'monkeyai-design' ? createElement('img', { className, 'data-expert': id, src: path || (id === '' ? '/general-assistant.png' : variant === 'compact' ? '/monkeyai-design-small.png' : '/monkeyai-design.png') }) : fallback },
  })
  const { SessionExpertIcon } = loader.load(loader.source('app/shell/SessionExpertIcon.tsx'))
  const container = document.createElement('div')
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (extra: any = {}) => act(async () => root.render(createElement(SessionExpertIcon, { session: { id: 's', ...extra } })))
  const name = () => container.querySelector('[title]')?.getAttribute('title')
  const icon = () => container.querySelector('img')?.getAttribute('data-expert')
  await render()
  assert.equal(icon(), '')
  assert.equal(name(), 'General assistant')
  assert.ok(container.querySelector('[title]')?.classList.contains('size-5'), '头像槽位为 20px，标题与新建会话的文字对齐')
  assert.ok(container.querySelector('[title]')?.classList.contains('shrink-0'), '长标题不能挤小头像')
  assert.ok(container.querySelector('img')?.classList.contains('size-5'), '通用助理图自带透明留白，20px 时与 16px 线条图标看起来一样大')
  assert.ok(container.querySelector('[title]')?.classList.contains('items-center'), '头像垂直居中')
  assert.ok(container.querySelector('[title]')?.classList.contains('justify-center'), '头像水平居中，不移动标题位置')
  assert.ok(container.querySelector('img')?.classList.contains('object-contain'), '保留原始 PNG 的完整轮廓')
  await render({ design: {} })
  assert.equal(icon(), '', 'retained design history is not a confirmed design expert')
  assert.equal(name(), 'General assistant')
  state.views.s = { configurationRevision: 0 }
  await render({ design: {} })
  assert.equal(icon(), '', 'opening history does not change the listed expert')
  settings.sessionResources.s = { configurationRevision: 0 }
  await render({ design: {} })
  assert.equal(icon(), '', 'loading general-expert resources does not change the listed expert')
  delete state.views.s
  delete settings.sessionResources.s
  await render({ design: {} })
  assert.equal(icon(), '', 'refreshing does not restore an inferred design expert')
  state.views.s = { expertId: 'monkeyai-design', configurationRevision: 0 }
  settings.sessionResources.s = { configurationRevision: 0 }
  await render({ expertId: 'monkeyai-design', configurationRevision: 0, design: {} })
  assert.equal(icon(), 'monkeyai-design', 'missing resource details cannot clear the confirmed design expert')
  assert.equal(name(), 'Design expert')
  assert.equal(container.querySelector('img')?.getAttribute('src'), '/monkeyai-design-small.png', '侧栏只使用设计专家共用小图')
  assert.ok(container.querySelector('img')?.classList.contains('size-4'), '铺满的设计小图收到 16px')
  assert.ok(container.querySelector('[title]')?.classList.contains('size-5'), '缩小图片不改变头像槽位与标题位置')
  settings.sessionResources.s = { configurationRevision: 1, error: 'expert_unavailable' }
  await render({ expertId: 'monkeyai-design', configurationRevision: 0 })
  assert.equal(icon(), 'monkeyai-design', 'unavailable expert resources do not confirm a switch to general')
  delete state.views.s
  delete settings.sessionResources.s
  await render({ expertId: '', design: {} })
  assert.equal(icon(), '', 'the retained canvas cannot override a confirmed general expert')
  assert.equal(name(), 'General assistant', 'the tooltip follows the confirmed expert, not retained design history')
  assert.ok(container.querySelector('img')?.classList.contains('size-5'), '通用助理仍保持 20px')
  await render({ expertId: 'monkeyai-design' })
  assert.equal(icon(), 'monkeyai-design')
  await render({ expertId: 'writer' })
  assert.equal(container.querySelector('img')?.getAttribute('data-expert'), 'writer', 'unopened sessions use their listed expert')
  assert.equal(name(), 'Writer')
  assert.ok(container.querySelector('img')?.classList.contains('size-4'), '用户上传的头像铺满，和设计小图一样收到 16px')
  await render({ expertId: 'analyst' })
  assert.equal(container.querySelector<HTMLElement>('.expert-avatar-fallback')?.style.getPropertyValue('--expert-avatar-light'), '#b12fa7', '无图专家按稳定 ID 使用固定配色')
  assert.equal(name(), 'Analyst', '默认头像仍可悬停查看完整专家名称')
  assert.ok(container.querySelector('.expert-avatar-fallback')?.classList.contains('size-5'), '固定配色兜底占 20px 槽位')
  assert.ok(container.querySelector('.expert-avatar-fallback')?.hasAttribute('data-plain'), '侧栏的兜底头像不铺底色，只留同色图形')
  await render({ expertId: 'unlisted-expert' })
  assert.equal(name(), 'unlisted-expert', 'unknown experts retain their identifier instead of showing a different role')
  settings.sessionResources.s = { configurationRevision: 1, expert: experts[0] }
  state.views.s = { expertId: 'monkeyai-design', configurationRevision: 2 }
  await render({ expertId: 'writer', configurationRevision: 1 })
  assert.equal(icon(), 'monkeyai-design', 'a confirmed switch beats the old resource snapshot')
  assert.equal(name(), 'Design expert', 'the stale snapshot cannot supply the tooltip name')
  state.views.s = { expertId: '', configurationRevision: 3 }
  await render({ design: {} })
  assert.equal(icon(), '')
  state.views.s = { configurationRevision: 3 }
  await render({ design: {} })
  assert.equal(icon(), '', 'an authoritative general-expert page may omit the empty expert id')
  state.views.s = { expertId: 'writer', configurationRevision: 1 }
  await render({ expertId: 'analyst', configurationRevision: 4 })
  assert.equal(container.querySelector<HTMLElement>('.expert-avatar-fallback')?.style.getPropertyValue('--expert-avatar-light'), '#b12fa7', '较新的会话身份决定默认头像配色')
  settings.sessionResources.s = { configurationRevision: 5, expert: experts[0] }
  await render({ expertId: 'analyst', configurationRevision: 4 })
  assert.equal(container.querySelector('img')?.getAttribute('data-expert'), 'writer', 'newer confirmed resources update the icon')
  assert.equal(name(), 'Writer')
  language = 'zh-CN'
  await render({ expertId: 'analyst', configurationRevision: 4 })
  assert.equal(name(), '写作专家', 'the confirmed resource name follows the UI language')
  delete settings.sessionResources.s
  delete state.views.s
  await render()
  assert.equal(name(), '通用助理')
  await render({ design: {} })
  assert.equal(name(), '通用助理')
  await render({ expertId: 'monkeyai-design', design: {} })
  assert.equal(name(), '设计专家')
  await render({ expertId: 'analyst' })
  assert.equal(name(), '分析专家')
  assert.equal(container.querySelector<HTMLElement>('.expert-avatar-fallback')?.style.getPropertyValue('--expert-avatar-light'), '#b12fa7', '名称本地化不改变侧栏颜色')
})
