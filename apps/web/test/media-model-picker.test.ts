/**
 * [INPUT]: 依赖真实统一模型菜单、媒体选择 hook、宿主能力与隔离会话仓库。
 * [OUTPUT]: 验证用途分类、独立选择、保存确认、失败重试、运行锁定和跨会话响应隔离。
 * [POS]: 首页与会话共用模型入口的行为回归；不连接真实 runtime。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import * as React from 'react'
import * as icons from '@hugeicons/core-free-icons'
import * as hugeicons from '@hugeicons/react'
import { create } from 'zustand'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const base = { protocol: 'image_generation', source: 'mine', ownership_type: 'user', user: { id: 'me', name: 'Me' }, ready: true }
const models = [
  { ...base, id: 'fallback-image', model: 'flux@1', display_name: 'Flux 1.1', kind: 'image' },
  { ...base, id: 'grok-image', model: 'grok-image@1', display_name: 'Grok Image 2.0', kind: 'image' },
  { ...base, id: 'unready-image', model: 'offline@1', display_name: '未就绪生图', kind: 'image', ready: false },
  { ...base, id: 'grok-video', model: 'grok-video@1', display_name: 'Grok Video 1.5', kind: 'video', protocol: 'video_generation' },
  { ...base, id: 'minimax', model: 'minimax@1', display_name: 'MiniMax H3', kind: 'video', protocol: 'video_generation' },
  { ...base, id: 'chat', model: 'gpt@1', display_name: 'GPT', kind: 'text', protocol: 'openai_responses' },
]

function fixture(save?: () => Promise<void>, features = { design: true }) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const selections: Array<{ sessionId: string; next: unknown }> = [], chatSelections: unknown[] = [], errors: unknown[] = []
  const useSessions = create<{ views: Record<string, { mediaImageModelId?: string; mediaVideoModelId?: string }>; configuring: Record<string, boolean>; setMediaModels(sessionId: string, next: { image?: string; video?: string }): Promise<void> }>((set) => ({
    views: {}, configuring: {}, setMediaModels: async (sessionId, next) => {
      selections.push({ sessionId, next })
      set(state => ({ configuring: { ...state.configuring, [sessionId]: true } }))
      try {
        await save?.()
        set(state => ({ views: { ...state.views, [sessionId]: { ...state.views[sessionId], ...(next.image ? { mediaImageModelId: next.image } : {}), ...(next.video ? { mediaVideoModelId: next.video } : {}) } } }))
      } finally {
        set(state => ({ configuring: { ...state.configuring, [sessionId]: false } }))
      }
    },
  }))
  const account = { id: 'account', user: { id: 'me' } }
  const loader = createSourceLoader({
    '@hugeicons/core-free-icons': icons, '@hugeicons/react': hugeicons, 'react-i18next': fakeTranslation(),
    '@/services/host': { host: { features } }, './store': { useSessions },
    '@/entities/account/store': { useAuth: Object.assign((select: any) => select({ account }), { getState: () => ({ account }) }) },
    '@/entities/branding/useBranding': { useBranding: () => ({ workspaceName: 'Team' }) },
    '@/features/settings/store': { useSettings: (select: any) => select({ rememberThinking: async () => {} }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
  })
  const { SessionControls } = loader.load(loader.source('widgets/session-controls/SessionControls.tsx'))
  const { composerMediaKind } = loader.load(loader.source('features/sessions/useMediaModels.ts'))
  function Controls(props: any) {
    const configuring = useSessions(state => state.configuring[props.media.sessionId])
    return React.createElement(SessionControls, { ...props, disabled: props.disabled || configuring })
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const click = async (element: HTMLElement | null) => {
    assert.ok(element)
    await React.act(async () => element.click())
    await dom.settle()
  }
  const tab = (kind: string) => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(node => node.textContent === 'settings.models.media.' + kind)!
  const trigger = () => container.querySelector<HTMLButtonElement>('.composer-model')!
  const panel = () => document.querySelector<HTMLElement>('.composer-model-menu[data-open]')
  return {
    selections, chatSelections, state: useSessions, errors, container, click, tab, trigger, panel, composerMediaKind,
    render: async (props: Record<string, unknown> = {}) => {
      const { models: catalog = models, disabled, ...media } = props
      await React.act(async () => root.render(React.createElement(Controls, {
        models: catalog, modelId: 'chat', thinking: { enabled: true, effort: 'medium' }, disabled,
        media: { sessionId: 's1', ...media },
        onModelChange: (...args: unknown[]) => chatSelections.push(args), onThinkingChange() {},
      })))
      await dom.settle()
    },
    rows: () => [...document.querySelectorAll<HTMLElement>('.composer-model-list [role="menuitemradio"]')],
    labels: () => [...document.querySelectorAll('[role="tab"]')].map(node => node.textContent),
    open: async (kind?: string) => { await click(trigger()); if (kind) await click(tab(kind)) },
    choose: async (name: string) => click([...document.querySelectorAll<HTMLElement>('.composer-menu-model-row')].find(node => node.querySelector('.composer-menu-model-name')?.textContent === name)!),
    close: async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() },
  }
}

test('一个入口按对话、图片、视频分类，每类保留自己的选中项和用途', async t => {
  const f = fixture(); t.after(f.close)
  await f.render()
  assert.equal(f.container.querySelectorAll('button').length, 1)
  assert.equal(f.container.querySelector('.media-model-trigger'), null)
  assert.match(f.trigger().title, /Flux 1.1.*Grok Video 1.5/)
  await f.open()
  assert.deepEqual(f.labels(), ['settings.models.media.text', 'settings.models.media.image', 'settings.models.media.video'])
  assert.deepEqual(f.rows().map(row => row.textContent), ['GPT'])
  assert.ok(document.querySelector('.composer-model-thinking'))
  await f.click(f.tab('image'))
  assert.deepEqual(f.rows().map(row => row.textContent), ['Flux 1.1', 'Grok Image 2.0'])
  assert.deepEqual(f.rows().map(row => row.getAttribute('aria-checked')), ['true', 'false'])
  assert.equal(document.querySelector('.composer-model-thinking'), null, '媒体模型没有思考设置')
  assert.ok(document.querySelector('.composer-model-manage'))
  await f.click(f.tab('video'))
  assert.deepEqual(f.rows().map(row => row.textContent), ['Grok Video 1.5', 'MiniMax H3'])
  assert.deepEqual(f.rows().map(row => row.getAttribute('aria-checked')), ['true', 'false'])
  assert.deepEqual(f.chatSelections, [])
})

test('关闭设计能力时仍能选择对话模型，媒体分类和摘要隐藏', async t => {
  const f = fixture(undefined, { design: false }); t.after(f.close)
  await f.render()
  assert.doesNotMatch(f.trigger().title, /Flux|Video/)
  await f.open()
  assert.deepEqual(f.labels(), [])
  assert.deepEqual(f.rows().map(row => row.textContent), ['GPT'])
})

test('设计任务按用途提供分类，未就绪和未配置媒体不出现在菜单', async t => {
  const f = fixture(); t.after(f.close)
  for (const type of ['prototype', 'poster', 'slide_deck']) assert.equal(f.composerMediaKind(type), 'image')
  assert.equal(f.composerMediaKind('video'), 'video')
  assert.equal(f.composerMediaKind(), undefined)
  await f.render({ kind: 'image' }); await f.open('image')
  assert.deepEqual(f.labels(), ['settings.models.media.text', 'settings.models.media.image'])
  await f.render({ kind: 'video' })
  assert.deepEqual(f.labels(), ['settings.models.media.text', 'settings.models.media.video'])
  assert.equal(f.tab('text').getAttribute('aria-selected'), 'true', '原分类不可用时退回对话')
  await f.render({ models: models.filter(model => model.kind !== 'video') })
  assert.deepEqual(f.labels(), ['settings.models.media.text', 'settings.models.media.image'])
  await f.render({ models: models.filter(model => model.kind === 'text' || !model.ready) })
  assert.deepEqual(f.labels(), [])
  assert.deepEqual(f.rows().map(row => row.textContent), ['GPT'])
})

test('选择视频只更新当前会话的视频模型，不修改对话与图片模型', async t => {
  const f = fixture(); t.after(f.close)
  f.state.setState({ views: { s1: { mediaImageModelId: 'grok-image' } } })
  await f.render(); await f.open('video'); await f.choose('MiniMax H3')
  assert.equal(f.panel(), null)
  assert.deepEqual(f.selections, [{ sessionId: 's1', next: { video: 'minimax' } }])
  assert.deepEqual(f.state.getState().views.s1, { mediaImageModelId: 'grok-image', mediaVideoModelId: 'minimax' })
  assert.deepEqual(f.chatSelections, [])
  assert.match(f.trigger().title, /Grok Image 2.0.*MiniMax H3/)
  assert.equal(f.container.querySelector('.composer-model-name')!.textContent, 'GPT')
  await f.open('image')
  assert.deepEqual(f.rows().map(row => row.getAttribute('aria-checked')), ['false', 'true'])
})

test('等待保存时保留确认值并阻止重复提交，成功后才关闭菜单', async t => {
  let finish!: () => void
  const f = fixture(() => new Promise<void>(resolve => { finish = resolve })); t.after(f.close)
  await f.render(); await f.open('video')
  const choice = f.rows()[1]
  await React.act(async () => { choice.click(); choice.click() })
  assert.equal(f.selections.length, 1)
  assert.equal(f.panel()!.getAttribute('aria-busy'), 'true')
  assert.deepEqual(f.rows().map(row => row.getAttribute('aria-checked')), ['true', 'false'])
  assert.ok(f.rows().every(row => row.getAttribute('aria-disabled') === 'true'))
  assert.match(f.trigger().title, /Grok Video 1.5/)
  await React.act(async () => finish())
  assert.equal(f.panel(), null)
  assert.match(f.trigger().title, /MiniMax H3/)
})

test('保存失败保留旧选择与菜单，可原位重试', async t => {
  let fail = true
  const f = fixture(async () => { if (fail) throw new Error('not saved') }); t.after(f.close)
  await f.render(); await f.open('image'); await f.choose('Grok Image 2.0')
  assert.deepEqual(f.errors.map(String), ['Error: not saved'])
  assert.equal(f.panel()!.getAttribute('aria-busy'), 'false')
  assert.deepEqual(f.rows().map(row => row.getAttribute('aria-checked')), ['true', 'false'])
  fail = false
  await f.choose('Grok Image 2.0')
  assert.equal(f.panel(), null)
  assert.equal(f.selections.length, 2)
  assert.match(f.trigger().title, /Grok Image 2.0/)
})

test('跨会话迟到的保存不关闭当前菜单或覆盖当前值', async t => {
  let finish!: () => void
  const f = fixture(() => new Promise<void>(resolve => { finish = resolve })); t.after(f.close)
  await f.render(); await f.open('video'); await f.choose('MiniMax H3')
  await f.render({ sessionId: 's2' })
  assert.equal(f.panel(), null)
  await f.open('image')
  await React.act(async () => finish())
  assert.ok(f.panel())
  assert.equal(f.state.getState().views.s2, undefined)
  assert.match(f.trigger().title, /Grok Video 1.5/)
})

test('新建任务把媒体选择交给页面，保留另一类选择，不调用已有会话保存', async t => {
  const f = fixture(); t.after(f.close)
  const changes: unknown[] = []
  await f.render({ sessionId: undefined, value: { video: 'minimax' }, onChange: (next: unknown) => changes.push(next) })
  await f.open('image'); await f.choose('Grok Image 2.0')
  assert.deepEqual(changes, [{ image: 'grok-image', video: 'minimax' }])
  assert.deepEqual(f.selections, [])
  assert.equal(f.panel(), null)
  await f.render({ sessionId: undefined, value: { image: 'grok-image', video: 'minimax' } })
  assert.match(f.trigger().title, /Grok Image 2.0.*MiniMax H3/)
})

test('运行中关闭菜单，入口仍显示当前三类模型但不能修改', async t => {
  const f = fixture(); t.after(f.close)
  f.state.setState({ views: { s1: { mediaImageModelId: 'grok-image', mediaVideoModelId: 'minimax' } } })
  await f.render(); await f.open('video'); await f.render({ disabled: true })
  assert.equal(f.panel(), null)
  assert.equal(f.trigger().disabled, false)
  assert.equal(f.trigger().getAttribute('aria-disabled'), 'true')
  assert.match(f.trigger().title, /GPT.*Grok Image 2.0.*MiniMax H3/)
  await f.click(f.trigger())
  assert.equal(f.panel(), null)
  assert.deepEqual(f.selections, [])
})

test('另一端更新媒体模型后，打开的菜单同步选中状态', async t => {
  const f = fixture(); t.after(f.close)
  await f.render(); await f.open('image')
  await React.act(async () => f.state.setState({ views: { s1: { mediaImageModelId: 'grok-image' } } }))
  assert.deepEqual(f.rows().map(row => row.getAttribute('aria-checked')), ['false', 'true'])
  assert.match(f.trigger().title, /Grok Image 2.0/)
  await React.act(async () => f.state.setState({ views: { s1: { mediaImageModelId: '' } } }))
  assert.deepEqual(f.rows().map(row => row.getAttribute('aria-checked')), ['true', 'false'])
})
