/**
 * [INPUT]: 依赖真实选择器、宿主能力、共享浮层和源码加载夹具。
 * [OUTPUT]: 验证设计关闭、确认值回显、保存等待、失败重试、任务执行中仍可悬浮查看，以及多端更新。
 * [POS]: 会话输入框媒体模型入口的行为回归；样式由 composer.css 承载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import * as React from 'react'
import { create } from 'zustand'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const models = [
  { id: 'fallback-image', model: 'flux@1', display_name: 'Flux 1.1', kind: 'image', ready: true },
  { id: 'grok-image', model: 'grok-image@1', display_name: 'Grok Image 2.0', kind: 'image', ready: true },
  { id: 'unready-image', model: 'offline@1', display_name: '未就绪生图', kind: 'image', ready: false },
  { id: 'grok-video', model: 'grok-video@1', display_name: 'Grok Video 1.5', kind: 'video', ready: true },
  { id: 'minimax', model: 'minimax@1', display_name: 'MiniMax H3', kind: 'video', ready: true },
  { id: 'chat', model: 'gpt@1', display_name: '对话模型', kind: 'text', ready: true },
]

function fixture(save?: () => Promise<void>, features?: { design: boolean }) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const selections: Array<{ sessionId: string; next: unknown }> = []
  const errors: unknown[] = []
  const useSessions = create<{ views: Record<string, { mediaImageModelId?: string; mediaVideoModelId?: string }>; setMediaModels(sessionId: string, next: { image?: string; video?: string }): Promise<void> }>((set) => ({
    views: {}, setMediaModels: async (sessionId, next) => {
      selections.push({ sessionId, next })
      await save?.()
      set(state => ({ views: { ...state.views, [sessionId]: { ...state.views[sessionId], ...(next.image ? { mediaImageModelId: next.image } : {}), ...(next.video ? { mediaVideoModelId: next.video } : {}) } } }))
    },
  }))
  const loader = createSourceLoader({
    '@/services/host': { host: { features } },
    './store': { useSessions },
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
    // 悬浮提示是宿主边界：真实 Tooltip 需要悬浮事件，这里直接渲染出内容供断言
    '@monkeyai/ui/components/tooltip': {
      Tooltip: ({ children }: any) => React.createElement(React.Fragment, null, children),
      TooltipTrigger: ({ render, children }: any) => React.cloneElement(render, undefined, children),
      TooltipContent: ({ children, className }: any) => React.createElement('div', { className: 'stub-tooltip ' + (className ?? '') }, children),
    },
  })
  const loaded = loader.load(loader.source('features/sessions/MediaModelPicker.tsx'))
  const { MediaModelPicker, composerMediaKind } = loaded
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  return {
    selections,
    state: useSessions, errors,
    render: async (props: Record<string, unknown> = {}) => React.act(async () => root.render(React.createElement(MediaModelPicker, { models, sessionId: 's1', ...props }))),
    container,
    trigger: () => container.querySelector<HTMLButtonElement>('.media-model-trigger'),
    tooltipLines: () => [...container.querySelectorAll('.stub-tooltip div')].map(node => node.textContent),
    panel: () => document.querySelector('.media-model-panel'),
    rows: (index: number) => [...document.querySelectorAll('.media-model-group')][index].querySelectorAll<HTMLButtonElement>('button'),
    labels: () => [...document.querySelectorAll('.media-model-group-label')].map(node => node.textContent),
    open: async () => React.act(async () => container.querySelector<HTMLButtonElement>('.media-model-trigger')!.click()),
    close: async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() },
    composerMediaKind,
  }
}

test('关闭设计能力时，新建和已有任务均不展示无法使用的媒体模型入口', async t => {
  const f = fixture(undefined, { design: false })
  t.after(f.close)
  await f.render({ sessionId: undefined, value: {} })
  assert.equal(f.container.textContent, '')
  await f.render()
  assert.equal(f.container.textContent, '')
  assert.deepEqual(f.selections, [])
})

test('the media model entry keeps a fixed label and the tooltip names the models in use', async (t) => {
  const f = fixture(undefined, { design: true })
  t.after(f.close)
  await f.render()
  assert.equal(f.trigger()!.textContent, '媒体模型', '入口写要配的是什么，不显示当前模型名')
  assert.equal(f.trigger()!.getAttribute('aria-expanded'), 'false')
  assert.match(f.trigger()!.className, /composer-tool/, '入口与相邻工具共用同一套工具栏样式')
  assert.match(f.trigger()!.className, /hover:bg-muted/, '共享 ghost Button，悬浮有和其他工具一样的灰色高亮')
  assert.deepEqual(f.tooltipLines(), ['生图模型Flux 1.1', '生视频模型Grok Video 1.5'], '没选过时按生成时的回落展示目录里第一个可用模型')
  assert.match(f.trigger()!.getAttribute('aria-label')!, /生图模型 Flux 1\.1，生视频模型 Grok Video 1\.5/)
})

test('a running task still names the selected image and video models and does not open the picker', async (t) => {
  const f = fixture()
  t.after(f.close)
  f.state.setState({ views: { s1: { mediaImageModelId: 'grok-image', mediaVideoModelId: 'minimax' } } })
  await f.render({ disabled: true })
  assert.equal(f.trigger()!.disabled, false, '任务执行中不能用 disabled，否则浏览器不派发悬浮，当前模型提示出不来')
  assert.equal(f.trigger()!.getAttribute('aria-disabled'), 'true')
  assert.match(f.trigger()!.className, /is-locked/)
  assert.deepEqual(f.tooltipLines(), ['生图模型Grok Image 2.0', '生视频模型MiniMax H3'])
  assert.match(f.trigger()!.getAttribute('aria-label')!, /生图模型 Grok Image 2\.0，生视频模型 MiniMax H3/)
  await f.open()
  assert.equal(f.panel(), null, '任务执行中点进去也不能改模型')
})

test('a session that already picked a model shows the picked one instead of the fallback', async (t) => {
  const f = fixture()
  t.after(f.close)
  f.state.setState({ views: { s1: { mediaImageModelId: 'grok-image', mediaVideoModelId: 'minimax' } } })
  await f.render()
  assert.deepEqual(f.tooltipLines(), ['生图模型Grok Image 2.0', '生视频模型MiniMax H3'])
})

test('the panel lists one model per row per group and marks the active one', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.render()
  assert.equal(f.panel(), null, '点击前不挂载面板')
  await f.open()
  assert.equal(f.trigger()!.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(f.labels(), ['生图模型', '生视频模型'])
  assert.deepEqual([...f.rows(0)].map(button => button.textContent), ['Flux 1.1', 'Grok Image 2.0'], '一行一个模型，未就绪的生图模型不列出')
  assert.deepEqual([...f.rows(1)].map(button => button.textContent), ['Grok Video 1.5', 'MiniMax H3'])
  assert.equal([...f.panel()!.querySelectorAll('button')].some(button => button.textContent!.includes('跟随默认')), false, '不再有「跟随默认」项')
  assert.deepEqual([...f.rows(0)].map(button => button.getAttribute('aria-pressed')), ['true', 'false'], '回落到目录第一个时，第一个就是选中态')
  assert.ok(f.rows(0)[0].querySelector('svg'), '选中项带对勾')
  assert.equal(f.panel()!.contains(f.trigger()), false, '面板挂在 Portal 上')
})

test('choosing a model closes the panel and writes it to the session', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.render()
  await f.open()
  await React.act(async () => ([...f.rows(1)].find(button => button.textContent === 'MiniMax H3')!).click())
  assert.equal(f.panel(), null, '选中即生效并收起')
  assert.deepEqual(f.selections, [{ sessionId: 's1', next: { video: 'minimax' } }])
  assert.deepEqual(f.state.getState().views.s1, { mediaVideoModelId: 'minimax' }, '以 runtime 确认的会话投影回显')
  await f.render()
  assert.deepEqual(f.tooltipLines(), ['生图模型Flux 1.1', '生视频模型MiniMax H3'], '重开容器后按用户所选回显')
})

test('a pending choice keeps the confirmed model and prevents duplicate submission', async (t) => {
  let finish!: () => void
  const f = fixture(() => new Promise<void>(resolve => { finish = resolve }))
  t.after(f.close)
  await f.render()
  await f.open()
  const choice = [...f.rows(1)].find(button => button.textContent === 'MiniMax H3')!
  await React.act(async () => { choice.click(); choice.click() })
  assert.equal(f.selections.length, 1)
  assert.equal(f.panel()!.getAttribute('aria-busy'), 'true')
  assert.deepEqual(f.state.getState().views, {})
  assert.match(f.trigger()!.getAttribute('aria-label')!, /Grok Video 1\.5/)
  assert.ok([...f.rows(1)].every(button => button.disabled))
  await React.act(async () => finish())
  assert.equal(f.panel(), null)
  assert.deepEqual(f.state.getState().views.s1, { mediaVideoModelId: 'minimax' })
})

test('a rejected choice keeps the old model, reports failure and allows retry', async (t) => {
  let fail = true
  const f = fixture(async () => { if (fail) throw new Error('not saved') })
  t.after(f.close)
  await f.render()
  await f.open()
  const choose = () => [...f.rows(1)].find(button => button.textContent === 'MiniMax H3')!.click()
  await React.act(async () => choose())
  assert.equal(f.errors.length, 1)
  assert.deepEqual(f.state.getState().views, {})
  assert.match(f.trigger()!.getAttribute('aria-label')!, /Grok Video 1\.5/)
  assert.equal(f.panel()!.getAttribute('aria-busy'), 'false')
  fail = false
  await React.act(async () => choose())
  assert.deepEqual(f.state.getState().views.s1, { mediaVideoModelId: 'minimax' })
})

test('a late save from the previous session cannot replace the current selection', async (t) => {
  let finish!: () => void
  const f = fixture(() => new Promise<void>(resolve => { finish = resolve }))
  t.after(f.close)
  await f.render()
  await f.open()
  await React.act(async () => [...f.rows(1)].find(button => button.textContent === 'MiniMax H3')!.click())
  await f.render({ sessionId: 's2' })
  await React.act(async () => finish())
  assert.equal(f.state.getState().views.s2, undefined)
  assert.deepEqual(f.state.getState().views.s1, { mediaVideoModelId: 'minimax' })
  assert.match(f.trigger()!.getAttribute('aria-label')!, /Grok Video 1\.5/)
})

test('a task without a session reports the choice upward instead of touching session state', async (t) => {
  const f = fixture()
  t.after(f.close)
  const changes: unknown[] = []
  await f.render({ sessionId: undefined, value: {}, onChange: (next: unknown) => changes.push(next) })
  await f.open()
  await React.act(async () => ([...f.rows(0)].find(button => button.textContent === 'Grok Image 2.0')!).click())
  assert.deepEqual(changes, [{ image: 'grok-image', video: undefined }])
  assert.deepEqual(f.selections, [], '会话还没建立时不写会话元数据')
  await f.render({ sessionId: undefined, value: { image: 'grok-image', video: 'minimax' }, onChange: () => {} })
  assert.deepEqual(f.tooltipLines(), ['生图模型Grok Image 2.0', '生视频模型MiniMax H3'], '新建任务时按父组件持有的选择回显')
})

test('a design task shows only the media kind that task uses', async (t) => {
  const f = fixture(undefined, { design: true })
  assert.equal(f.composerMediaKind('prototype'), 'image')
  assert.equal(f.composerMediaKind('poster'), 'image')
  assert.equal(f.composerMediaKind('slide_deck'), 'image')
  assert.equal(f.composerMediaKind('video'), 'video')
  assert.equal(f.composerMediaKind(), undefined)
  t.after(f.close)
  await f.render({ kind: 'image' })
  assert.equal(f.trigger()!.textContent, '图片模型')
  assert.deepEqual(f.tooltipLines(), ['生图模型Flux 1.1'])
  await f.open()
  assert.deepEqual(f.labels(), ['生图模型'])
  await f.open()
  await f.render({ kind: 'video' })
  assert.equal(f.trigger()!.textContent, '视频模型')
  await f.open()
  assert.deepEqual(f.labels(), ['生视频模型'])
  assert.deepEqual([...f.rows(0)].map(button => button.textContent), ['Grok Video 1.5', 'MiniMax H3'])
})

test('a catalog with only one kind names only that kind', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.render({ models: models.filter(model => model.kind !== 'video') })
  assert.ok(f.trigger()!, '还有一类可用模型时入口照常显示')
  assert.deepEqual(f.tooltipLines(), ['生图模型Flux 1.1'], '没配生视频模型就不提这一类，也不写「未配置」')
  assert.equal(f.trigger()!.getAttribute('aria-label'), '媒体模型，当前生图模型 Flux 1.1')
  assert.doesNotMatch(f.trigger()!.textContent ?? '', /未配置/)
  await f.open()
  assert.deepEqual(f.labels(), ['生图模型'], '面板只列配了的那一组')
})

test('without a usable media model the entry stays hidden', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.render({ models: models.filter(model => model.kind !== 'image' && model.kind !== 'video') })
  assert.equal(f.trigger(), null)
})


test('a rejected save keeps the confirmed selection, reports the error, and permits retry', async t => {
  let fail = true
  const f = fixture(async () => { if (fail) throw new Error('permission_denied') })
  t.after(f.close)
  await f.render(); await f.open()
  await React.act(async () => [...f.rows(0)].find(button => button.textContent === 'Grok Image 2.0')!.click())
  assert.deepEqual(f.tooltipLines(), ['生图模型Flux 1.1', '生视频模型Grok Video 1.5'])
  assert.deepEqual(f.errors.map(String), ['Error: permission_denied'])
  fail = false
  assert.ok(f.panel(), '保存失败保留面板供原位重试')
  await React.act(async () => [...f.rows(0)].find(button => button.textContent === 'Grok Image 2.0')!.click())
  assert.equal(f.selections.length, 2)
  assert.equal(f.tooltipLines()[0], '生图模型Grok Image 2.0')
})

test('saving retains the confirmed model and another controller updates the visible selection', async t => {
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const f = fixture(() => pending)
  t.after(f.close)
  await f.render(); await f.open()
  await React.act(async () => [...f.rows(0)].find(button => button.textContent === 'Grok Image 2.0')!.click())
  assert.equal(f.trigger()!.disabled, true)
  assert.equal(f.tooltipLines()[0], '生图模型Flux 1.1')
  await React.act(async () => finish())
  assert.equal(f.trigger()!.disabled, false)
  assert.equal(f.tooltipLines()[0], '生图模型Grok Image 2.0')
  await React.act(async () => f.state.setState({ views: { s1: { mediaImageModelId: '' } } }))
  assert.equal(f.tooltipLines()[0], '生图模型Flux 1.1')
})
