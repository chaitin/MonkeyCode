/**
 * [INPUT]: 依赖真实专家标识组件、共享 Tooltip、JSDOM、设置仓库与翻译替身。
 * [OUTPUT]: 验证名称溢出时只留头像、空间恢复及切换角色后重新测量；验证 20px 设计头像与 24px 其他图片及固定配色默认头像、图片完整适配、当前专家头像、通用助理与设计专家内置头像、专家列表共用小图及居中留白、共用小图与默认图隔离及失败回退、加载与解码失败回退、旧头像隔离、缺失资源不清空已确认专家，以及可切换角色常驻、旧资源不能覆盖新身份和禁用门禁；验证只读通用助理不显示标识，选中专家后名称与说明在悬停浮层里且键盘可达，新对话可改回通用助理，已有会话以资源状态为准且只读。
 * [POS]: composer 专家标识的回归；核对无关重渲染不测量、尺寸通知合帧与卸载取消测量。专家选择面板本身由能力菜单测试覆盖。
 * 删除提示核对完整目录；刷新、失败及重连保留确认结果，换账号或会话隔离旧结果，成功目录可撤销删除结论；菜单接受用户改选，确认新角色后移除提示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const writer = { id: 'writer', name: 'Writer', description: 'Drafts long-form copy', skills: [] }
const analyst = { id: 'analyst', name: 'Analyst', description: '', skills: [] }

test('已选专家删除后只提示事实，仍能通过原菜单选择专家或通用助理', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const sync = { state: 'ok', error: null }
  const config = {
    experts: [writer], server: { experts: [] as typeof writer[] }, expertSummaries: [writer, analyst],
    expertIssues: {} as Record<string, string>, resourceSyncStatus: { experts: sync } as { experts?: typeof sync },
  }
  const state = {
    config: config as typeof config | null,
    sessionResources: { s: { configurationRevision: 1, expert: writer } },
  }
  const chosen: string[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/features/settings/store': { useSettings: (select: (s: typeof state) => unknown) => select(state) },
  })
  const { ExpertChip, ExpertDeletedNotice } = loader.load(loader.source('widgets/capabilities/ExpertChip.tsx'))
  const { TooltipProvider } = loader.load(createRequire(import.meta.url).resolve('@monkeyai/ui/components/tooltip'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (expertId = 'writer', disabled = false, configurationRevision = 1, scope = 'account:s') => act(async () => {
    root.render(createElement(TooltipProvider, null,
      createElement(ExpertDeletedNotice, { key: scope, expertId }),
      createElement(ExpertChip, { sessionId: 's', expertId, configurationRevision, disabled, onSelect: (id: string) => chosen.push(id) })))
  })
  const notice = () => container.querySelector('[role=status]')
  const chip = () => container.querySelector<HTMLButtonElement>('.composer-expert')!
  await render()
  assert.equal(notice(), null)
  config.expertSummaries = [analyst]
  await render()
  assert.equal(notice(), null, '本机专家仍在完整目录中，不可选不等于删除')
  config.experts = []
  config.server.experts = [writer]
  await render()
  assert.equal(notice(), null, '服务端专家仍在完整目录中，不可选不等于删除')
  config.server.experts = []
  config.expertIssues.writer = 'expert_skill_unavailable'
  await render()
  assert.equal(notice(), null, '专家依赖失败不报专家被删除')
  delete config.expertIssues.writer
  state.config = null
  await render()
  assert.equal(notice(), null, '配置尚未加载不推断删除')
  state.config = config
  delete config.resourceSyncStatus.experts
  await render()
  assert.equal(notice(), null, '未提供目录同步状态时不推断删除')
  config.resourceSyncStatus.experts = sync
  for (const status of ['idle', 'syncing', 'error']) {
    sync.state = status
    await render()
    assert.equal(notice(), null, '目录尚未成功同步不推断删除')
  }
  sync.state = 'ok'
  await render('monkeyai-design')
  assert.equal(notice(), null, '内置设计专家能力不可用不报删除')
  await render('writer', true)
  assert.equal(notice()?.textContent, 'capabilities.experts.deleted')
  assert.equal(chip().disabled, true, '运行期间仍遵守切换门禁')
  assert.deepEqual(chosen, [], '删除不会自动触发角色切换')
  for (const status of ['syncing', 'error', 'idle']) {
    sync.state = status
    await render()
    assert.ok(notice(), '刷新和失败不撤销已确认的删除提示')
  }
  state.config = null
  await render()
  assert.ok(notice(), '同一会话重连时保留已确认提示')
  await render('writer', false, 1, 'another-account:s')
  assert.equal(notice(), null, '换账号不沿用旧账号的删除判断')
  state.config = config
  sync.state = 'ok'
  await render()
  assert.ok(notice())
  sync.state = 'syncing'
  await render('writer', false, 1, 'account:another-session')
  assert.equal(notice(), null, '换会话不沿用旧会话的删除判断')
  sync.state = 'ok'
  await render()
  config.experts = [writer]
  await render()
  assert.equal(notice(), null, '成功目录重新列出专家后清除删除提示')
  config.experts = []
  for (const target of ['analyst', '']) {
    await render()
    assert.equal(notice()?.textContent, 'capabilities.experts.deleted')
    assert.equal(notice()?.querySelector('button'), null, '提示没有指定切换目的地的按钮')
    assert.equal(chip().disabled, false, '回到安全边界后已删除专家不阻塞菜单')
    assert.equal(chip().querySelector('.composer-expert-name')?.textContent, 'Writer', '保留已确认专家的快照名称')
    await act(async () => chip().click())
    await dom.settle()
    const label = target ? 'Analyst' : 'home.generalExpert'
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role=menuitemradio]')).find(item => item.textContent?.includes(label))
    assert.ok(option)
    await act(async () => option.click())
    assert.equal(chosen.at(-1), target)
    assert.ok(notice(), '等待切换确认期间保留删除提示')
    await render(target, false, 2)
    assert.equal(notice(), null, '新角色确认后移除删除提示')
    assert.equal(chip().querySelector('.composer-expert-name')?.textContent, label, '迟到旧快照不能覆盖新角色')
  }
  assert.deepEqual(chosen, ['analyst', ''])
})

test('专家入口展示内置助理头像，无图专家固定配色，失败及切换不残留旧头像', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loads: string[] = []
  const image = 'data:image/png;base64,AAAA'
  let resolveSlow!: (value: string) => void
  const slow = new Promise<string>(resolve => { resolveSlow = resolve })
  const state = {
    config: { expertSummaries: [
      { ...writer, avatar_path: '/writer.png' },
      analyst,
      { id: 'monkeyai-design', name: 'MonkeyAI Design Expert', description: '', skills: [], avatar_path: '/old-design.png' },
      { id: 'broken', name: 'Broken', description: '', skills: [], avatar_path: '/broken.png' },
      { id: 'slow', name: 'Slow', description: '', skills: [], avatar_path: '/slow.png' },
    ] },
    sessionResources: {} as Record<string, any>,
    getResourceImage: async (_kind: string, id: string) => {
      loads.push(id)
      if (id === 'broken') throw new Error('resource_image_unavailable')
      if (id === 'slow') return { dataUrl: await slow }
      return { dataUrl: image }
    },
  }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({
      t: (key: string, values?: Record<string, unknown>) => key === 'home.generalExpert' ? '通用助理' : key + (values?.name ? ' ' + values.name : ''),
      i18n: { language: 'zh-CN' },
    }) },
    '@hugeicons/react': { HugeiconsIcon: () => createElement('span', { 'data-generic-icon': true }) },
    '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth: (select: any) => select({ account: { user: { id: 'avatar-test' }, server: { url: 'test-server' } } }) },
    '@/features/settings/store': { useSettings: (select: any) => select(state) },
  })
  const { ExpertChip } = loader.load(loader.source('widgets/capabilities/ExpertChip.tsx'))
  const { TooltipProvider } = loader.load(createRequire(import.meta.url).resolve('@monkeyai/ui/components/tooltip'))
  const container = document.createElement('div')
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (expertId: string, props: Record<string, unknown> = {}) => act(async () => {
    root.render(createElement(TooltipProvider, null, createElement(ExpertChip, { expertId, onSelect() {}, ...props })))
  })
  const avatar = () => container.querySelector<HTMLImageElement>('img.composer-expert-avatar')
  const color = () => container.querySelector<HTMLElement>('.expert-avatar-fallback')?.style.getPropertyValue('--expert-avatar-light')
  await render('')
  assert.equal(avatar()?.getAttribute('src'), '/general-assistant.png')
  assert.equal(container.querySelector('[data-generic-icon]'), null, '不再统一显示星形图标')
  assert.deepEqual(loads, [], '内置头像不发取图请求')
  await render('monkeyai-design')
  assert.equal(avatar()?.getAttribute('src'), '/monkeyai-design-small.png')
  assert.ok(avatar()?.classList.contains('composer-expert-avatar-design'), '输入框设计头像单独缩为 20px')
  assert.deepEqual(loads, [], '设计专家的内置头像不被目录旧图覆盖')
  const { ResourceAvatar } = loader.load(loader.source('features/settings/ResourceAvatar.tsx'))
  const renderDesignAvatar = (variant?: 'compact') => act(async () => {
    root.render(createElement(ResourceAvatar, { kind: 'expert', id: 'monkeyai-design', variant, className: 'composer-expert-avatar', fallback: 'D' }))
  })
  await renderDesignAvatar('compact')
  assert.equal(avatar()?.getAttribute('src'), '/monkeyai-design-small.png', '侧栏设计专家使用独立小图')
  assert.deepEqual(loads, [], '侧栏小图也不请求远端')
  await act(async () => avatar()!.dispatchEvent(new window.Event('error')))
  assert.equal(container.textContent, 'D', '侧栏小图解码失败时仍显示占位')
  await renderDesignAvatar()
  assert.equal(avatar()?.getAttribute('src'), '/monkeyai-design.png', '侧栏失败状态不会影响默认头像')
  await render('monkeyai-design')
  assert.equal(avatar()?.getAttribute('src'), '/monkeyai-design-small.png', '输入框与侧栏共用设计专家小图')
  await render('monkeyai-design', { onSelect: undefined })
  assert.equal(avatar()?.getAttribute('src'), '/monkeyai-design-small.png', '只读输入框也使用设计专家小图')
  assert.ok(avatar()?.classList.contains('composer-expert-avatar-design'), '只读设计头像也为 20px')
  await render('writer')
  assert.equal(avatar()?.src, image)
  assert.equal(avatar()?.classList.contains('composer-expert-avatar-design'), false, '其他专家保持原尺寸')
  assert.equal(avatar()?.alt, '')
  assert.equal(avatar()?.draggable, false)
  assert.deepEqual(loads, ['writer'])
  await render('analyst')
  assert.equal(avatar(), null)
  assert.equal(color(), '#b12fa7', '没有图片时使用按专家 ID 固定的配色')
  assert.ok(container.querySelector('.expert-avatar-fallback')?.hasAttribute('data-plain'), '输入框里的默认头像不铺底色，只留同色图形')
  state.config.expertSummaries = state.config.expertSummaries.map(expert => expert.id === 'analyst' ? { ...expert, name: '分析专家' } : expert).reverse()
  await render('analyst', { onSelect: undefined })
  assert.equal(color(), '#b12fa7', '改名、目录重排与只读入口都不改变配色')
  state.config.expertSummaries.reverse()
  await render('broken')
  assert.ok(color(), '请求失败时使用同一套默认专家头像')
  await render('writer')
  await act(async () => avatar()!.dispatchEvent(new window.Event('error')))
  assert.equal(color(), '#85641e', '图片解码失败时恢复当前专家的固定配色')
  await render('slow')
  assert.ok(color(), '加载期间使用当前专家的默认头像')
  await render('')
  await act(async () => resolveSlow(image))
  assert.equal(avatar()?.getAttribute('src'), '/general-assistant.png', '切回通用助理后丢弃迟到的头像')
  await render('writer', { onSelect: undefined })
  assert.equal(avatar()?.src, image, '只读标识复用同一头像')
  state.sessionResources.s = { configurationRevision: 1, expert: state.config.expertSummaries[0] }
  await render('', { sessionId: 's', configurationRevision: 2 })
  assert.equal(avatar()?.getAttribute('src'), '/general-assistant.png', '旧资源快照不能把已切回通用助理的头像换回去')
  state.sessionResources.s = { configurationRevision: 3, expert: state.config.expertSummaries[0] }
  await render('', { sessionId: 's', configurationRevision: 2 })
  assert.equal(avatar()?.src, image, '较新的已确认专家使用资源头像')
  state.sessionResources.s = { configurationRevision: 3 }
  await render('monkeyai-design', { sessionId: 's', configurationRevision: 3 })
  assert.equal(avatar()?.getAttribute('src'), '/monkeyai-design-small.png', '资源详情缺失不等于已切回通用助理')
  state.sessionResources.s = { configurationRevision: 4, error: 'expert_unavailable' }
  await render('writer', { sessionId: 's', configurationRevision: 3 })
  assert.equal(avatar()?.src, image, '较新的资源错误也不能清空已确认专家')
  await render('', { sessionId: 's', configurationRevision: 4 })
  assert.equal(avatar()?.getAttribute('src'), '/general-assistant.png', '明确切回通用助理仍然生效')
})

test('专家名称放不下时只留头像，空间恢复及切换名称后重新测量', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const callbacks = new Set<() => void>()
  globalThis.ResizeObserver = class {
    callback: () => void
    constructor(callback: () => void) { this.callback = callback; callbacks.add(callback) }
    observe() {}
    unobserve() {}
    disconnect() { callbacks.delete(this.callback) }
  } as unknown as typeof ResizeObserver
  let available = 40
  let measurements = 0
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', {
    configurable: true, get() {
      if (!this.classList.contains('composer-expert-name')) return 0
      measurements++
      return available
    },
  })
  Object.defineProperty(window.HTMLElement.prototype, 'scrollWidth', {
    configurable: true, get() { return this.classList.contains('composer-expert-name') ? this.textContent.length * 10 : 0 },
  })
  const state = { config: { expertSummaries: [writer, analyst] }, sessionResources: {} }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/features/settings/store': { useSettings: (select: any) => select(state) },
  })
  const { ExpertChip } = loader.load(loader.source('widgets/capabilities/ExpertChip.tsx'))
  const { TooltipProvider } = loader.load(createRequire(import.meta.url).resolve('@monkeyai/ui/components/tooltip'))
  const container = document.createElement('div')
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (expertId: string, editable = true) => act(async () => {
    root.render(createElement(TooltipProvider, null,
      createElement('div', { className: 'composer-toolbar' },
        createElement(ExpertChip, { expertId, onSelect: editable ? () => {} : undefined }))))
  })
  const chip = () => container.querySelector('.composer-expert')!
  const resize = async () => {
    await act(async () => { callbacks.forEach(callback => callback()) })
    await dom.settle()
  }
  await render('writer')
  assert.ok(chip().hasAttribute('data-avatar-only'))
  assert.ok(chip().querySelector('.composer-expert-avatar'))
  assert.match(chip().getAttribute('aria-label')!, /Writer/)
  const initialMeasurements = measurements
  for (let i = 0; i < 5; i++) await render('writer')
  assert.equal(measurements, initialMeasurements, '父页面换回调但名称和入口不变时，不强制测量整页布局')
  available = 60
  await act(async () => { for (let i = 0; i < 5; i++) callbacks.forEach(callback => callback()) })
  assert.equal(measurements, initialMeasurements, '尺寸通知不在观察器里同步读写布局')
  await dom.settle()
  assert.equal(measurements, initialMeasurements + 1, '同一帧的重复尺寸通知只测量一次')
  assert.equal(chip().hasAttribute('data-avatar-only'), false, '刚好放得下时保留完整名称')
  await render('analyst')
  assert.ok(chip().hasAttribute('data-avatar-only'), '切换到长名称后立即重测')
  available = 100
  await resize()
  assert.equal(chip().hasAttribute('data-avatar-only'), false)
  available = 30
  await render('writer', false)
  assert.ok(chip().hasAttribute('data-avatar-only'), '只读入口同样收起名称')
  assert.match(chip().textContent!, /Writer/, '完整角色仍保留在读屏文本中')
  await act(async () => { callbacks.forEach(callback => callback()) })
  const beforeRemoval = measurements
  await act(async () => root.render(null))
  await dom.settle()
  assert.equal(measurements, beforeRemoval, '卸载取消尚未执行的测量')
})

test('输入框设计头像为 20px，其余图片和默认头像为 24px，按钮内对齐且不裁轮廓', () => {
  const css = readFileSync(new URL('../src/shared/ui/composer.css', import.meta.url), 'utf8')
  const fallbackCss = readFileSync(new URL('../src/features/settings/expert-avatar-fallback.css', import.meta.url), 'utf8')
  const rules = css.match(/(?:button\.composer-expert > \.composer-expert-avatar|\.composer-expert-avatar(?:-design)?)\s*\{[^}]*\}/g)
  assert.equal(rules?.length, 3)
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(`<style>${rules!.join('\n')}\n${fallbackCss}</style><button class="composer-expert"><span class="composer-expert-avatar expert-avatar-fallback"></span><img class="composer-expert-avatar" alt=""><img class="composer-expert-avatar composer-expert-avatar-design" alt=""><span class="composer-expert-avatar composer-expert-avatar-design expert-avatar-fallback"></span></button>`)
  try {
    for (const avatar of dom.window.document.querySelectorAll('.composer-expert-avatar')) {
      const style = dom.window.getComputedStyle(avatar)
      const size = avatar.classList.contains('composer-expert-avatar-design') ? '20px' : '24px'
      assert.equal(style.width, size)
      assert.equal(style.height, size)
      assert.equal(style.marginLeft, '0px')
      assert.equal(style.flexShrink, '0')
      assert.equal(style.objectFit, 'contain')
      assert.equal(style.borderRadius, avatar.tagName === 'IMG' ? '4px' : '25%')
    }
    assert.equal(dom.window.getComputedStyle(dom.window.document.querySelector('span')).display, 'inline-grid')
  } finally { dom.window.close() }
})

test('专家列表设计小图和用户头像在 24px 槽位内留白，实际图案为 20px', () => {
  const css = readFileSync(new URL('../src/shared/ui/composer.css', import.meta.url), 'utf8')
  const rules = css.match(/\.capability-(?:initial|avatar|avatar-design|avatar-inset)\s*\{[^}]*\}/g)
  assert.equal(rules?.length, 4)
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(`<style>${rules!.join('\n')}</style><img class="capability-initial capability-avatar capability-avatar-design" alt=""><img class="capability-initial capability-avatar" alt=""><img class="capability-initial capability-avatar capability-avatar-inset" alt="">`)
  try {
    const images = dom.window.document.querySelectorAll('img')
    const design = dom.window.getComputedStyle(images[0])
    const other = dom.window.getComputedStyle(images[1])
    assert.equal(design.width, '24px')
    assert.equal(design.height, '24px')
    assert.equal(design.boxSizing, 'border-box')
    for (const padding of [design.paddingLeft, design.paddingRight, design.paddingTop, design.paddingBottom]) assert.equal(padding, '2px')
    assert.equal(parseFloat(design.width) - parseFloat(design.paddingLeft) - parseFloat(design.paddingRight), 20)
    assert.equal(design.objectFit, 'contain')
    assert.equal(other.width, '24px')
    assert.equal(other.objectFit, 'cover')
    const inset = dom.window.getComputedStyle(images[2])
    assert.equal(inset.boxSizing, 'border-box')
    assert.equal(parseFloat(inset.width) - parseFloat(inset.paddingLeft) - parseFloat(inset.paddingRight), 20, '上传头像与设计小图同为 20px 图案')
    assert.equal(inset.objectFit, 'cover', '照片仍铺满自己的 20px，不留白边')
  } finally { dom.window.close() }
})

test('the composer marks the chosen expert, clears back to the general assistant, and stays read-only in a session', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const state = { config: { expertSummaries: [writer, analyst, { id: 'monkeyai-design', name: 'MonkeyAI Design Expert', description: '', skills: [] }] }, sessionResources: {} as Record<string, unknown> }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/features/settings/store': { useSettings: (select: (s: typeof state) => unknown) => select(state) },
  })
  const { ExpertChip } = loader.load(loader.source('widgets/capabilities/ExpertChip.tsx'))
  const { TooltipProvider } = loader.load(createRequire(import.meta.url).resolve('@monkeyai/ui/components/tooltip'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (props: Record<string, unknown>) => act(async () => root.render(createElement(TooltipProvider, null, createElement(ExpertChip, props))))
  const chip = () => container.querySelector<HTMLElement>('.composer-expert')
  const clear = () => container.querySelector<HTMLButtonElement>('.composer-expert-clear')
  // 浮层跟工具栏其它入口一样：键盘聚焦到胶囊（或里面的清除键）就打开
  const tooltipAfterFocus = async (target: HTMLElement) => {
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
      target.focus()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await dom.settle()
    return document.querySelector('[data-slot="tooltip-content"][data-open]')?.textContent ?? ''
  }

  await render({ expertId: '', onClear() {} })
  assert.equal(chip(), null, 'the general assistant needs no marker')
  await render({ expertId: 'missing', onClear() {} })
  assert.equal(chip(), null, 'an expert outside the catalog is not guessed from its id')

  const cleared: string[] = []
  await render({ expertId: 'writer', onClear: () => cleared.push('general') })
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'Writer')
  assert.match(chip()!.textContent!, /capabilities\.experts\.currentRole name=Writer/, 'screen readers hear which role is active')
  assert.equal(chip()!.title, '', 'no native title: the custom tooltip carries the role and description')
  assert.equal(clear()!.getAttribute('aria-label'), 'capabilities.experts.useGeneral')
  const hint = await tooltipAfterFocus(clear()!)
  assert.match(hint, /capabilities\.experts\.currentRole name=Writer/, 'the tooltip names the role')
  assert.match(hint, /Drafts long-form copy/, 'the tooltip carries the description')
  assert.match(hint, /capabilities\.experts\.clearHint/, 'a new conversation is told how to switch back')
  await act(async () => clear()!.click())
  assert.deepEqual(cleared, ['general'])
  await render({ expertId: 'writer', disabled: true, onClear() {} })
  assert.equal(clear()!.disabled, true, 'the marker cannot change roles while the conversation is being created')

  // 新对话和已有会话是两个页面，胶囊会先卸载再重建；直接换 props 会让清除键在聚焦状态下消失，不是真实路径
  await render({ expertId: '' })
  assert.equal(chip(), null)
  await render({ sessionId: 's', expertId: 'analyst' })
  assert.equal(clear(), null, 'an existing conversation keeps its role')
  assert.equal(chip()!.tabIndex, 0, 'without a clear button the chip itself is focusable so the tooltip stays reachable')
  const readOnly = await tooltipAfterFocus(chip()!)
  assert.match(readOnly, /capabilities\.experts\.currentRole name=Analyst/)
  assert.doesNotMatch(readOnly, /clearHint/, 'an existing conversation gets no switch hint')
  state.sessionResources = { s: { expert: { ...writer, name: 'Writer (session copy)' } } }
  await render({ sessionId: 's', expertId: 'analyst' })
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'Writer (session copy)', 'the session resource state wins over the catalog')
  await render({ sessionId: 's', expertId: 'analyst', configurationRevision: 2, onSelect() {} })
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'Analyst', 'older resource identity cannot undo a confirmed switch')
  await render({ sessionId: 's', expertId: '', configurationRevision: 3, onSelect() {} })
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'home.generalExpert', 'returning to general must not retain a stale specialist')
  await render({ sessionId: 's', expertId: '', configurationRevision: 3, disabled: true, onSelect() {} })
  assert.equal(chip()!.matches(':disabled'), true, 'unsafe boundaries disable the role menu')
  const chosen: string[] = []
  // 菜单里给写作专家一张上传头像，核对它和内置头像同样内缩
  Object.assign(state, { getResourceImage: async () => ({ dataUrl: 'data:image/png;base64,AAAA' }) })
  state.config = { ...state.config, expertSummaries: state.config.expertSummaries.map(item => item.id === 'writer' ? { ...item, avatar_path: '/writer.png' } : item) }
  await render({ sessionId: 's', expertId: 'analyst', configurationRevision: 3, onSelect: (id: string) => chosen.push(id) })
  await act(async () => chip()!.click())
  await dom.settle()
  const design = Array.from(document.querySelectorAll<HTMLElement>('[role=menuitemradio]')).find(item => item.textContent?.includes('MonkeyAI Design Expert'))
  assert.equal(design?.querySelector('img')?.getAttribute('src'), '/monkeyai-design-small.png', '专家列表与输入框、侧栏共用设计小图')
  assert.ok(design?.querySelector('img')?.classList.contains('capability-avatar-design'), '设计小图在专家列表里单独留白')
  const general = Array.from(document.querySelectorAll<HTMLElement>('[role=menuitemradio]')).find(item => item.textContent?.includes('home.generalExpert'))
  assert.ok(general, 'the real role menu offers the general assistant')
  assert.equal(general.querySelector('img')?.getAttribute('src'), '/general-assistant.png', '切换菜单也展示通用助理头像')
  assert.equal(general.querySelector('img')?.classList.contains('capability-avatar-design'), false, '通用助理尺寸与留白保持不变')
  assert.equal(general.querySelector('img')?.classList.contains('capability-avatar-inset'), false, '通用助理图自带留白，不再额外内缩')
  const uploaded = Array.from(document.querySelectorAll<HTMLElement>('[role=menuitemradio]')).find(item => item.textContent?.includes('Writer'))
  assert.ok(uploaded?.querySelector('img')?.classList.contains('capability-avatar-inset'), '用户上传的头像在专家列表里同样内缩，不比内置头像大一圈')
  await act(async () => general.click())
  assert.deepEqual(chosen, [''], 'the menu submits one explicit same-task role change')
  assert.equal(chip()!.querySelector('.composer-expert-name')!.textContent, 'Analyst', 'selection is not shown as confirmed before the server reply')
})
