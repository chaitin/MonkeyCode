/**
 * [INPUT]: 依赖输入框夹具、真实样式与隔离 DOM，覆盖普通、设计及展开状态。
 * [OUTPUT]: 验证已有对话（普通与设计会话）和创建任务同一张卡片：没有顶部回形针，宽栏正文离卡片顶部 20px、左缘 24px，有附件时由顶部内容行承担上边距，展开按钮收在右上角 10px，只在悬停、键盘聚焦或已展开时出现且显示规则优先级不低于隐藏规则，卡片圆角、投影、边线与工具栏尺寸和首页一致，命名主题与自定义背景保留自己的卡片；设计风格和设计系统未选只留图标、选好显示缩略图或色板、没有缩略图时仍是图标；窄栏图标收到 28px 且整颗保留，目标模式只留图标，最窄去掉模型箭头，模型名最后截断；不改变画布节点输入框的专用布局；创建任务的展开按钮规则；首页自上而下为标题、卡片、分类，案例出现后标题间距不变；输入行数、新建任务项目入口可见性、附件样式隔离；所有输入框都由加号菜单添加附件、没有附件时不占顶部一行；混合附件共用等宽单行卡片与 18px 缩略图，移除按钮统一在右侧、展开控制、运行时空草稿使用主按钮停止、有补充草稿时保留排队发送，目标运行时停止沿用暂停动作，等待问答时仍可停止与 Escape 按层退出。
 * [POS]: 输入框布局回归入口；加号只在菜单展开时旋转，悬停提示不旋转；首页与会话都是两行，显式画布外观共用顶部附件布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { composerCss, elements, fixture, settle, tick } from './helpers/composer.ts'

test('引用、画布产物和上传文件共用卡片尺寸，缩略图和操作不改变外框', () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const rules = readFileSync(new URL('../src/shared/ui/attachment-card.css', import.meta.url), 'utf8')
  const dom = new JSDOM(`<style>${rules}</style><div class="attachment-grid">${['file', 'image', 'canvas', 'quote'].map(kind => `<div class="attachment-card" data-kind="${kind}"><span class="attachment-card-title">附件</span><button class="attachment-card-action">×</button></div>`).join('')}</div>`)
  try {
    for (const card of dom.window.document.querySelectorAll('.attachment-card')) {
      const style = dom.window.getComputedStyle(card)
      assert.equal(style.height, '28px')
      assert.equal(style.paddingLeft, '6px')
      assert.equal(style.paddingTop, '4px')
      assert.equal(style.borderTopWidth, '0px')
      assert.equal(style.display, 'flex')
      const action = dom.window.getComputedStyle(card.querySelector('button'))
      assert.equal(action.position, 'static')
      assert.equal(action.width, '20px')
    }
  } finally { dom.window.close() }
})

test('运行中空草稿使用主按钮停止，补充草稿仍可排队发送', async () => {
  for (const appearance of ['default', 'canvas', 'video'] as const) {
    let stopped = 0
    const submitted: string[] = []
    const composer = fixture().mount(`running-action-${appearance}`, {
      appearance, running: true, onCancel: async () => { stopped++ },
      onSubmit: async (text: string) => { submitted.push(text) },
    })
    const stop = composer.button('session.cancel')
    assert.equal(stop.props.className, 'composer-send')
    assert.equal(stop.props.disabled, false)
    assert.ok(elements(stop).some(node => node.props.className === 'composer-stop-icon'))
    assert.equal(composer.statusButtons().length, 0, '空草稿不重复展示状态行停止入口')
    await stop.props.onClick()
    assert.equal(stopped, 1)
    composer.text('补充要求')
    const send = composer.button('session.queue.add')
    assert.equal(send.props.className, 'composer-send')
    assert.equal(send.props.disabled, false)
    assert.equal(composer.button('session.cancel').props.className, 'composer-stop', '输入补充内容时仍可单独停止')
    send.props.onClick()
    await tick()
    assert.deepEqual(submitted, ['补充要求'])
    assert.equal(stopped, 1, '排队发送不会误触停止')
    assert.equal(composer.button('session.cancel').props.className, 'composer-send', '草稿清空后恢复主按钮停止态')
  }
})

test('目标运行时主按钮沿用暂停动作', async () => {
  const actions: string[] = []
  const composer = fixture().mount('running-goal-action', {
    running: true, goalControl: { available: true, executing: true, onAction: async (action: string) => { actions.push(action) } },
    onCancel: async () => { throw new Error('不应取消普通会话') },
  })
  const stop = composer.button('goal.pause')
  assert.equal(stop.props.className, 'composer-send')
  await stop.props.onClick()
  assert.deepEqual(actions, ['pause'])
})

test('waiting for a question blocks sending but never disables stopping the running turn', async () => {
  let stopped = 0
  const composer = fixture().mount('stop-awaiting-question', {
    running: true, activity: 'awaitingInput', disabled: true, controlsDisabled: false,
    onCancel: async () => { stopped++ },
  })
  composer.text('保留补充要求')
  assert.equal(composer.button('session.queue.add').props.disabled, true)
  const stop = composer.button('session.cancel')
  assert.equal(stop.props.disabled, false)
  await stop.props.onClick()
  assert.equal(stopped, 1)
  composer.key({ key: 'Escape' })
  assert.equal(stopped, 2)
})

test('disconnected sessions still disable stopping instead of sending cancellation to an unavailable runtime', () => {
  const composer = fixture().mount('stop-unavailable', { running: true, disabled: true, controlsDisabled: true, onCancel: async () => {} })
  assert.equal(composer.button('session.cancel').props.disabled, true)
  assert.equal(composer.key({ key: 'Escape' }), false)
})

test('Escape collapses expanded inputs without stopping a running turn or losing the draft', () => {
  for (const appearance of ['default', 'canvas', 'video'] as const) {
    let stopped = 0
    const composer = fixture().mount(`escape-${appearance}`, { appearance, running: true, onCancel: async () => { stopped++ } })
    composer.text('Keep my next message')
    composer.button('composer.expandInput').props.onClick()
    assert.equal(composer.key({ key: 'Escape', nativeEvent: { isComposing: true } }), false)
    assert.ok(composer.button('composer.collapseInput'), 'IME cancellation must not close the expanded editor')

    assert.equal(composer.key({ key: 'Escape' }), true)
    assert.ok(composer.button('composer.expandInput'), 'Escape must collapse the editor first')
    assert.equal(stopped, 0)
    assert.equal(composer.input().props.value, 'Keep my next message')
    composer.key({ key: 'Escape', repeat: true })
    assert.equal(stopped, 0, 'holding Escape must not continue into stopping the turn')
    composer.key({ key: 'Escape', defaultPrevented: true })
    assert.equal(stopped, 0, 'an already handled key must not stop the turn')
    composer.key({ key: 'Escape' })
    assert.equal(stopped, 1, 'a separate Escape still stops from the compact input')
  }
})

test('Escape dismisses suggestions before collapsing the expanded input', async () => {
  for (const completion of ['skill', 'file'] as const) {
    let stopped = 0
    const composer = fixture().mount(`escape-${completion}`, {
      running: true, onCancel: async () => { stopped++ },
      skillCommands: [{ name: 'review', description: '' }],
      searchFiles: async () => ({ entries: [{ path: 'src/main.ts', kind: 'file' }], indexed: 1, truncated: false }),
    })
    const draft = completion === 'skill' ? '/rev' : '@src'
    composer.focus()
    composer.text(draft)
    composer.button('composer.expandInput').props.onClick()
    await settle()
    assert.ok(completion === 'skill' ? composer.suggestions() : composer.mentions())
    composer.key({ key: 'Escape' })
    assert.equal(completion === 'skill' ? composer.suggestions() : composer.mentions(), undefined)
    assert.ok(composer.button('composer.collapseInput'), 'closing suggestions leaves the expanded editor open')
    assert.equal(composer.input().props.value, draft)
    assert.equal(stopped, 0)
    composer.key({ key: 'Escape' })
    assert.ok(composer.button('composer.expandInput'))
    assert.equal(stopped, 0)
  }
})

test('Escape preserves queued edits when collapsing, then cancels editing before stopping', async () => {
  let stopped = 0, cancelledEdits = 0
  const composer = fixture().mount('escape-queue-edit', {
    running: true, onCancel: async () => { stopped++ },
    onSaveQueuedMessage: async () => {}, onCancelQueuedEdit: async () => { cancelledEdits++ },
  })
  composer.text('Original draft')
  await composer.edit({ id: 'queued', text: 'Queued text', attachments: [] })
  composer.text('Keep my edits')
  composer.button('composer.expandInput').props.onClick()
  composer.key({ key: 'Escape' })
  await tick()
  assert.ok(composer.button('composer.expandInput'))
  assert.ok(composer.button('common.save'))
  assert.equal(composer.input().props.value, 'Keep my edits')
  assert.equal(cancelledEdits, 0)
  assert.equal(stopped, 0)
  composer.key({ key: 'Escape' })
  await tick()
  assert.equal(composer.input().props.value, 'Original draft')
  assert.equal(cancelledEdits, 1)
  assert.equal(stopped, 0)
  composer.key({ key: 'Escape' })
  assert.equal(stopped, 1)
})

test('canvas design metadata stays in the header above the text, adding files lives in the plus menu', () => {
  const composer = fixture().mount('canvas-header', { appearance: 'canvas', headerSlot: 'Logo 设计' })
  const header = composer.find('div').find((node: any) => node.props.className?.startsWith('composer-header '))
  const tools = composer.find('div').find((node: any) => node.props.className === 'composer-tools')
  assert.ok(!elements(header).some(node => node.props['aria-label'] === 'composer.addAttachment'), '顶部内容行不再放回形针')
  assert.equal(elements(header).find(node => node.props.className === 'composer-header-content').props.children[0], 'Logo 设计')
  assert.ok(!elements(tools).some(node => node.props['aria-label'] === 'composer.addAttachment'))
  assert.equal(typeof composer.find('ComposerMenu')[0].props.onAddFiles, 'function', '加号菜单承担添加附件')
  assert.match(composerCss, /--composer-attachment-size:\s*36px/)
  assert.match(composerCss, /\[data-canvas-layout\] \.composer-input\s*\{[^}]*padding-top:\s*0/s)
  assert.match(composerCss, /\[data-canvas-layout\] \.composer-header\s*\{[^}]*padding:\s*var\(--composer-canvas-inset\) calc\(var\(--composer-canvas-inset\) \+ 2\.5rem\) 8px var\(--composer-canvas-inset\)/s)
  assert.doesNotMatch(composerCss, /\.composer-header \.composer-attachment/, '顶部回形针的样式随入口一起删掉')
  assert.match(composerCss, /\.conversation-composer \.composer-header-content\s*\{[^}]*min-height:\s*32px/s)
  const embossCss = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8')
  assert.doesNotMatch(embossCss, /\.composer-header \.composer-attachment/, '命名主题不再为顶部回形针调位置')
  assert.doesNotMatch(composerCss, /\[data-canvas-layout\] \.composer-attachment\s*\{[^}]*position:\s*absolute/s)
  const homeCss = readFileSync(new URL('../src/pages/home.css', import.meta.url), 'utf8')
  assert.doesNotMatch(homeCss, /\.new-session-entry \.composer-input\s*\{[^}]*padding:/)
})

test('创建任务把添加附件放进加号菜单，没有附件时不占顶部一行，展开后仍可添加文件', async () => {
  const source = readFileSync(new URL('../src/features/sessions/ConversationComposer.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /composer-attachment\b/, '任何输入框都不再渲染顶部回形针')
  assert.doesNotMatch(source, /PlusSignIcon/)
  const f = fixture()
  const composer = f.mount('initial-task-attachment', { newSession: true })
  const header = () => composer.find('div').find((node: any) => node.props.className?.startsWith('composer-header '))
  const menu = () => composer.find('ComposerMenu')[0]
  assert.equal(header(), undefined, '没有附件和标签时正文直接从卡片顶部开始')
  assert.equal(composer.find('button').filter((node: any) => node.props['aria-label'] === 'composer.addAttachment').length, 0, '顶部不再单独放回形针')
  assert.equal(typeof menu().props.onAddFiles, 'function', '加号菜单承担添加附件')
  assert.equal(menu().props.filesDisabled, false)
  composer.text('保留任务描述')
  composer.button('composer.expandInput').props.onClick()
  assert.equal(typeof menu().props.onAddFiles, 'function')
  f.files([{ name: 'reference.png', uri: 'file:///reference.png', size: 10 }])
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  assert.deepEqual(composer.filenames(), ['reference.png'])
  assert.ok(header(), '有附件后顶部内容行才出现')
  assert.equal(elements(header()).filter((node: any) => node.props.className === 'composer-header-row').length, 0, '只有缩略图，不渲染空的入口行')
  assert.equal(composer.input().props.value, '保留任务描述')
  f.hostKind('browser')
  assert.equal(menu().props.filesDisabled, true)
  assert.equal(menu().props.filesDisabledHint, undefined, '浏览器里由菜单提示到桌面端添加')
  f.hostKind('electron')
  f.uploads(false)
  assert.equal(composer.button('composer.addAttachment').props.disabled, true)
  assert.equal(menu().props.filesDisabledHint, 'errors.codes.uploads_unavailable')
})

test('已有对话和创建任务同一张卡片：正文从卡片顶部开始，展开按钮收在右上角，创建任务和画布节点输入框不跟着变', () => {
  const section = composerCss.slice(composerCss.indexOf('/* -- 已有对话：和创建任务同一张卡片'), composerCss.indexOf('/* 顶部内容行正常占位'))
  const rules = [
    composerCss.match(/\.conversation-composer\[data-canvas-layout\] \{[^}]*--composer-canvas-inset:[^}]*\}/)?.[0],
    composerCss.match(/\.conversation-composer\[data-canvas-layout\] \.composer-input \{[^}]*\}/)?.[0],
    composerCss.match(/\.conversation-composer\[data-canvas-layout\] \.composer-header \{[^}]*padding:[^}]*\}/)?.[0],
    composerCss.match(/\.composer-expand \{[^}]*top: 8px;[^}]*\}/)?.[0],
    composerCss.match(/\.conversation-composer\[data-canvas-layout\] \.composer-expand \{[^}]*\}/)?.[0],
    section.replaceAll('var(--composer-canvas-inset)', section.match(/--composer-canvas-inset:\s*([^;]+);/)![1]).replace(/@media \(hover: none\)\s*\{[^{}]*\{[^}]*\}\s*\}/, ''),
  ]
  assert.ok(rules.every(Boolean))
  const editor = (header = '') => `<div class="composer-frame"><div class="composer-surface"><div class="composer-editor"><button class="composer-expand"></button><textarea class="composer-input"></textarea>${header}<div class="composer-toolbar"></div></div></div></div>`
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM('<style>' + rules.join('\n') + '</style>'
    + `<div class="chat-column"><div class="conversation-composer" id="ordinary">${editor()}</div></div>`
    + `<div class="chat-column"><div class="conversation-composer" data-canvas-layout id="design">${editor()}</div></div>`
    + `<div class="chat-column"><div class="conversation-composer" id="attached">${editor('<div class="composer-header"></div>')}</div></div>`
    + '<div class="conversation-composer" data-canvas-layout data-node-composer><button class="composer-expand"></button><textarea class="composer-input"></textarea></div>'
    + '<div class="chat-column"><div class="conversation-composer" data-new-session data-canvas-layout><button class="composer-expand"></button></div></div>')
  try {
    const style = (selector: string) => dom.window.getComputedStyle(dom.window.document.querySelector(selector)!)
    for (const id of ['ordinary', 'design']) {
      const input = style(`#${id} .composer-input`)
      assert.equal(input.paddingTop, '20px', `${id} 没有顶部内容行时正文离卡片顶部 20px`)
      assert.equal(input.paddingLeft, '24px', `${id} 正文左缘 24px，与加号图标成一列`)
      assert.equal(input.paddingBottom, '8px')
      assert.equal(style(`#${id} .composer-expand`).top, '10px')
      assert.equal(style(`#${id} .composer-expand`).right, '10px')
      assert.equal(style(`#${id} .composer-expand`).opacity, '0', `${id} 展开按钮平时隐藏`)
      assert.equal(style(`#${id} .composer-toolbar`).paddingBottom, '8px', `${id} 发送按钮离底边 8px`)
    }
    assert.equal(style('#attached .composer-input').paddingTop, '0px', '有附件时顶部内容行承担上边距')
    assert.equal(style('#attached .composer-header').paddingTop, '16px')
    assert.equal(style('#attached .composer-header').paddingLeft, '24px', '附件缩略图与正文左对齐')
    assert.notEqual(style('[data-node-composer] .composer-expand').top, '10px', '画布节点输入框不跟着变')
    assert.notEqual(style('[data-node-composer] .composer-input').paddingTop, '20px')
    assert.notEqual(style('[data-new-session] .composer-expand').opacity, '0', '创建任务的展开规则留在 home.css')
  } finally { dom.window.close() }
})

test('已有对话的展开按钮只在悬停、键盘聚焦或已展开时出现，触屏常显', () => {
  const touch = /@media \(hover: none\)\s*\{\s*\.chat-column > \.conversation-composer:not\(\[data-new-session\]\) \.composer-frame \.composer-editor > \.composer-expand \{ opacity: 1; \}\s*\}/
  assert.match(composerCss, touch, '触屏没有悬停，按钮常显')
  const rules = [...composerCss.replace(touch, '').matchAll(/([^{}]*\.composer-expand[^{}]*)\{([^}]*)\}/g)]
    .map(match => ({ selectors: match[1].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map(item => item.trim()), body: match[2], index: match.index! }))
    .filter(rule => rule.selectors.every(selector => selector.startsWith('.chat-column > .conversation-composer:not([data-new-session])')))
  const hidden = rules.find(rule => /opacity:\s*0;/.test(rule.body))
  const shown = rules.find(rule => /opacity:\s*1;/.test(rule.body))
  assert.ok(hidden && shown)
  assert.ok(shown.index > hidden.index, '显示规则排在隐藏规则之后')
  for (const trigger of [':hover', '[data-expanded]', ':focus-visible']) {
    const selector = shown.selectors.find(item => item.includes(trigger))
    assert.ok(selector, `${trigger} 时出现`)
    assert.ok(atLeast(specificity(selector), specificity(hidden.selectors[0])), `${trigger} 的显示规则优先级不能低于隐藏规则：${selector}`)
  }
})

// 只处理首页样式里用到的类、属性、伪类和元素；按 CSS 规则比较 (id, class, element)。
const specificity = (selector: string) => [
  (selector.match(/#[\w-]+/g) ?? []).length,
  (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? []).length,
  (selector.replace(/\[[^\]]+\]/g, '').match(/(?:^|[\s>+~])[a-z][\w-]*/g) ?? []).length,
]
const atLeast = (a: number[], b: number[]) => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] >= b[2]

test('创建任务的展开按钮只在悬停、键盘聚焦或已展开时出现，且不影响其他输入框', () => {
  const css = readFileSync(new URL('../src/pages/home.css', import.meta.url), 'utf8')
  const touch = /@media \(hover: none\)\s*\{[^{}]*\.composer-expand \{ opacity: 1; \}\s*\}/
  assert.match(css, touch, '触屏没有悬停，按钮常显')
  const rules = [...css.replace(touch, '').matchAll(/([^{}]*\.composer-expand[^{}]*)\{([^}]*)\}/g)]
    .map(match => ({ selectors: match[1].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map(item => item.trim()), body: match[2], index: match.index! }))
  const hidden = rules.find(rule => /opacity:\s*0;/.test(rule.body))
  const shown = rules.find(rule => /opacity:\s*1;/.test(rule.body))
  assert.ok(hidden && shown)
  assert.ok(shown.index > hidden.index, '显示规则排在隐藏规则之后')
  assert.ok([...hidden.selectors, ...shown.selectors].every(selector => selector.startsWith('.new-session-entry ')), '只作用于创建任务页')
  assert.match(hidden.body, /top:\s*10px;[^}]*right:\s*10px;/s)
  for (const trigger of [':hover', '[data-expanded]', ':focus-visible']) {
    const selector = shown.selectors.find(item => item.includes(trigger))
    assert.ok(selector, `${trigger} 时出现`)
    assert.ok(atLeast(specificity(selector), specificity(hidden.selectors[0])), `${trigger} 的显示规则优先级不能低于隐藏规则：${selector}`)
  }
})

test('创建任务与已有对话共用专家和模型入口，首页不再覆盖工具栏尺寸', () => {
  const css = readFileSync(new URL('../src/pages/home.css', import.meta.url), 'utf8')
  assert.doesNotMatch(css, /\.composer-toolbar[^{}]*\{/, '工具栏尺寸集中在共享布局，避免首页和会话漂移')
  assert.doesNotMatch(css, /\.composer-model-name[^{}]*\{/, '模型名称使用共享截断规则，窄窗可以让位')
  assert.doesNotMatch(css, /\.design-resource-picker\[data-compact\]/, '设计入口选中预览也由共享布局控制')
  assert.doesNotMatch(css, /composer-model-depth/, '思考深度在模型弹窗里')
})

test('首页自上而下是标题、任务卡片、分类，出现设计案例时不改标题和输入框的位置', () => {
  const css = readFileSync(new URL('../src/pages/home.css', import.meta.url), 'utf8')
  const page = readFileSync(new URL('../src/pages/HomePage.tsx', import.meta.url), 'utf8')
  assert.ok(page.indexOf('className="new-session-entry"') < page.indexOf('className="new-session-resource"'), '分类快捷入口在卡片下方')
  assert.ok(page.indexOf('className="new-session-resource"') < page.indexOf('<DesignExamples'), '案例跟在分类后面')
  assert.match(css, /\.new-session-intro h1\s*\{[^}]*margin:\s*0;[^}]*font-size:\s*var\(--text-3xl\);/s)
  assert.match(css, /\.new-session-entry\s*\{[^}]*margin-top:\s*32px;/s)
  assert.match(css, /\.new-session-resource\s*\{[^}]*margin:\s*24px 0 0;/s)
  assert.doesNotMatch(css, /\.new-session-page:has\(\.design-examples\)/)
  assert.doesNotMatch(css, /margin-(?:top|bottom):\s*(?:16|18|28|38|52)px/)
})

test('canvas composers do not clip file and skill suggestions', () => {
  assert.match(composerCss, /\[data-canvas-layout\] \.composer-frame\s*\{[^}]*overflow:\s*visible/s)
  assert.match(composerCss, /\[data-expanded\] \.composer-frame\s*\{[^}]*overflow:\s*hidden/s)
})

test('composer action content stays centered across toolbar widths', () => {
  assert.match(composerCss, /\.composer-options\s*\{[^}]*width:\s*26px[^}]*padding-inline:\s*6px/s)
  assert.match(composerCss, /\.composer-options\[aria-expanded='true'\] \.composer-options-icon\s*\{[^}]*transform:\s*rotate\(45deg\)/s)
  assert.doesNotMatch(composerCss, /\.composer-options[^{]*\[data-popup-open\][^{]*\.composer-options-icon\s*\{[^}]*transform:\s*rotate\(45deg\)/s)
  assert.doesNotMatch(composerCss, /\.composer-options-label/)
  assert.match(composerCss, /\.composer-footnote\s*\{[^}]*padding:\s*9px 10px 0/)
  assert.match(composerCss, /\[data-canvas-layout\] \.composer-toolbar\s*\{[^}]*padding:\s*0 var\(--composer-toolbar-inset, var\(--composer-canvas-inset\)\) 8px/)
})

test('expand control stays in the top-right of every composer', () => {
  const expand = composerCss.match(/\.composer-expand\s*\{[^}]*\}/s)
  assert.ok(expand)
  assert.match(expand[0], /position:\s*absolute/)
  assert.match(expand[0], /top:\s*8px/)
  assert.match(expand[0], /right:\s*8px/)
  assert.doesNotMatch(composerCss, /\[data-canvas-layout\]\s+\.composer-expand\s*\{[^}]*position:\s*absolute/s)
})

test('ordinary and canvas composers share a single toolbar row and compact action triggers', () => {
  assert.match(composerCss, /\.composer-toolbar\s*\{[^}]*flex-wrap:\s*nowrap/)
  assert.doesNotMatch(composerCss, /\[data-canvas-layout\] \.composer-toolbar\s*\{[^}]*flex-wrap:\s*wrap/)
  assert.match(composerCss, /\.composer-options\s*\{[^}]*width:\s*26px/)
})

test('model, context, and permission controls stay beside the send button', () => {
  assert.match(composerCss, /\.composer-actions\s*\{[^}]*justify-content:\s*flex-end/s)
  assert.match(composerCss, /\.composer-send\s*\{[^}]*margin-left:\s*4px/s)
  assert.doesNotMatch(composerCss, /\.composer-send\s*\{[^}]*margin-left:\s*auto/s)
})

test('new-session project controls remain visible in every appearance, and design sessions keep the hint below the card', () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const rules = composerCss.match(/[^{}]+\.composer-footnote\s*\{[^}]*\}/g)
  assert.ok(rules)
  const dom = new JSDOM(`<style>${rules.join('\n')}</style>`)
  const f = fixture()
  try {
    for (const newSession of [true, false]) {
      for (const appearance of ['default', 'canvas', 'video'] as const) {
        const composer = f.mount(`project-${appearance}-${newSession}`, { appearance, newSession, workspaceControl: 'Project selector' })
        for (const expanded of [false, true]) {
          if (expanded) composer.button('composer.expandInput').props.onClick()
          const root = composer.find('div').find((node: any) => node.props.className === 'conversation-composer')
          const footnote = composer.find('div').find((node: any) => node.props.className === 'composer-footnote')
          const project = elements(footnote).find(node => node.props.className === 'composer-project')
          assert.equal(project?.props.children, newSession ? 'Project selector' : undefined)
          const element = dom.window.document.createElement('div')
          element.className = root.props.className
          for (const name of ['data-new-session', 'data-canvas-layout', 'data-expanded']) {
            if (root.props[name]) element.setAttribute(name, '')
          }
          element.innerHTML = '<div class="composer-footnote"></div>'
          const footer = element.firstElementChild
          const hidden = Array.from(dom.window.document.styleSheets[0].cssRules).some((rule: any) =>
            rule.style?.display === 'none' && footer.matches(rule.selectorText),
          )
          assert.equal(hidden, false, `${appearance} newSession=${newSession} expanded=${expanded} footer visibility`)
        }
      }
    }
  } finally { dom.window.close() }
  // 设计会话的卡片画在外框上，提示行不占卡片高度，落到下沿之外。
  assert.match(composerCss, /\.conversation-composer\[data-canvas-layout\]:not\(\[data-new-session\]\):not\(\[data-expanded\]\)\s*\{[^}]*padding-bottom:\s*26px/s)
  assert.match(composerCss, /\.conversation-composer\[data-canvas-layout\]:not\(\[data-new-session\]\):not\(\[data-expanded\]\) \.composer-footnote\s*\{[^}]*position:\s*absolute;[^}]*top:\s*100%/s)
})

test('every composer adds files from the plus menu and only shows the header row when it has content', () => {
  assert.match(composerCss, /:not\(\[data-canvas-layout\]\) \.composer-header\s*\{[^}]*flex-direction:\s*column/s)
  assert.doesNotMatch(composerCss, /\.composer-editor > \.composer-attachment/)
  const f = fixture()
  const searchFiles = async () => ({ entries: [], indexed: 0, truncated: false })
  for (const newSession of [true, false]) {
    for (const appearance of ['default', 'canvas', 'video'] as const) {
      const composer = f.mount(`${appearance}-${newSession}`, { appearance, newSession, searchFiles })
      const menu = composer.find('ComposerMenu')[0]
      const standaloneAttachments = composer.find('button').filter((node: any) => node.props['aria-label'] === 'composer.addAttachment')
      assert.equal(menu.props.side, 'top', `${appearance} menus open above the bottom toolbar`)
      assert.equal(typeof menu.props.onMention, 'function', `${appearance} keeps file references`)
      const header = composer.find('div').find((node: any) => node.props.className?.startsWith('composer-header '))
      assert.equal(typeof menu.props.onAddFiles, 'function', `${appearance} newSession=${newSession} 由加号菜单添加附件`)
      assert.equal(menu.props.filesDisabled, false)
      assert.equal(standaloneAttachments.length, 0, `${appearance} newSession=${newSession} 不再单独放回形针`)
      assert.equal(header, undefined, `${appearance} newSession=${newSession} 没有附件时不占顶部一行`)
      const root = composer.find('div').find((node: any) => node.props.className === 'conversation-composer')
      assert.equal(Boolean(root.props['data-canvas-layout']), newSession || appearance !== 'default')
      assert.equal(composer.inputs().length, 1)
      assert.equal(composer.input().props.rows, 2)
      assert.equal(composer.mainButtons().length, 1)
      assert.ok(composer.button('composer.expandInput'), `${appearance} newSession=${newSession} 也要有展开入口`)
    }
  }

  // 各输入变体都能展开成浮层：按钮换成收起、出现遮罩，点遮罩就收回去。
  for (const newSession of [true, false]) {
    for (const appearance of ['default', 'canvas', 'video'] as const) {
      const composer = f.mount(`expanded-${appearance}-${newSession}`, { appearance, newSession, searchFiles })
      composer.button('composer.expandInput').props.onClick()
      assert.ok(composer.button('composer.collapseInput'), `${appearance} newSession=${newSession} 展开后按钮换成收起`)
      const scrim = () => composer.find('div').find((node: any) => node.props.className === 'composer-scrim')
      assert.ok(scrim(), `${appearance} newSession=${newSession} 展开后要有可以点走的遮罩`)
      scrim().props.onClick()
      assert.ok(composer.button('composer.expandInput'))
      assert.equal(scrim(), undefined)
    }
  }
})

test('已有对话的卡片和工具栏与创建任务同一套数值，命名主题和自定义背景保留自己的卡片', () => {
  const section = composerCss.slice(composerCss.indexOf('/* -- 已有对话：和创建任务同一张卡片'), composerCss.indexOf('/* 顶部内容行正常占位'))
  const declarations = (css: string, selector: RegExp) => {
    const rule = css.match(new RegExp(selector.source + '[^{}]*\\{([^}]*)\\}'))
    assert.ok(rule, String(selector))
    return Object.fromEntries(rule[1].split(';').map(item => item.split(':').map(part => part.trim())).filter(([name]) => name).map(([name, ...value]) => [name, value.join(':')]))
  }
  // 卡片：圆角、投影与浅色/暗色边线
  const homeCard = declarations(section, /:root:not\(\[data-theme\]\) \.new-session-entry \.conversation-composer\[data-canvas-layout\]:not\(\[data-expanded\]\) \.composer-frame/)
  assert.equal(declarations(section, /:root:not\(\[data-theme\]\) \.chat-column > [^{]*\.composer-frame/)['border-radius'], homeCard['border-radius'])
  const card = declarations(section, /:root:not\(\[data-theme\]\):not\(\[data-custom-background\]\) \.chat-column > [^{]*\.composer-frame/)
  assert.equal(card['box-shadow'], declarations(section, /:root:not\(\[data-theme\]\):not\(\[data-custom-background\]\) \.new-session-entry/)['box-shadow'])
  assert.equal(card['border-color'], declarations(section, /:root:not\(\[data-theme\]\):not\(\[data-custom-background\]\) \.new-session-entry .+\.composer-frame/)['border-color'])
  assert.equal(declarations(section, /:root:not\(\[data-theme\]\):not\(\[data-custom-background\]\) \.chat-column > [^{]*\.composer-frame:focus-within/)['border-color'],
    declarations(section, /:root:not\(\[data-theme\]\):not\(\[data-custom-background\]\) \.new-session-entry .+\.composer-frame:focus-within/)['border-color'])
  const dark = declarations(section, /:root\.dark:not\(\[data-theme\]\):not\(\[data-custom-background\]\) \.chat-column > [^{]*\.composer-frame/)
  assert.equal(dark['border-color'], declarations(section, /:root\.dark:not\(\[data-theme\]\):not\(\[data-custom-background\]\) \.new-session-entry .+\.composer-frame/)['border-color'])
  assert.equal(dark['box-shadow'], declarations(section, /:root\.dark:not\(\[data-theme\]\):not\(\[data-custom-background\]\) \.new-session-entry/)['box-shadow'])
  assert.match(section, /:root:not\(\[data-theme\]\) \.chat-column > \.conversation-composer:not\(\[data-new-session\]\):not\(\[data-canvas-layout\]\):not\(\[data-expanded\]\) \.composer-surface,/, '普通会话的卡片是输入区本身，快捷键提示留在卡片外')
  assert.doesNotMatch(section, /\[data-theme='/, '命名主题沿用自己的浮雕卡片')
})

test('设计专家的设计风格和设计系统（创建任务与已有对话共用）：未选只留图标，选好显示缩略图或色板，没有缩略图时仍是图标，不在工具栏塞文字', () => {
  const section = composerCss.slice(composerCss.indexOf('/* -- 已有对话：和创建任务同一张卡片'), composerCss.indexOf('/* 顶部内容行正常占位'))
  const scope = ':is(.new-session-entry, .chat-column) > .conversation-composer'
  assert.ok(section.includes(`${scope} .composer-tools .design-resource-picker[data-compact]:not([data-selected]) .design-resource-trigger {\n  width: var(--composer-control-size);`), '未选时和加号共用点击区尺寸')
  assert.ok(section.includes(`${scope} .design-resource-picker[data-compact]:not([data-selected]) .design-resource-summary,`), '未选时任何宽度都不展开成文字')
  assert.ok(section.includes(`${scope} .design-resource-picker[data-compact] :is(.design-resource-chevron, .design-resource-selected-label) {\n  display: none;`), '不显示箭头和文字名称')
  assert.ok(section.includes(`${scope} .design-resource-picker[data-compact][data-selected] .design-resource-trigger:not(:has(.design-resource-selected-preview, .design-resource-selected-colors)) .design-resource-compact-icon {`), '选好但没有缩略图或色板时仍显示图标')
  assert.match(section, /\.design-resource-trigger \{\s*height: var\(--composer-control-size\);\s*min-width: var\(--composer-control-size\);/, '选好后按钮高度仍与加号一致')
})

test('工具栏左侧图标整颗保留，模型名宽栏完整、放不下才截断；窄栏先收到 28px，最窄时去掉模型箭头', () => {
  const block = (width: number) => {
    const start = composerCss.indexOf(`@container composer (max-width: ${width}px) {\n  :is(.new-session-entry, .chat-column) > .conversation-composer`)
    assert.ok(start >= 0, `${width}px 窄栏规则`)
    let depth = 0, index = composerCss.indexOf('{', start)
    for (; index < composerCss.length; index++) {
      if (composerCss[index] === '{') depth++
      if (composerCss[index] === '}' && --depth === 0) break
    }
    return composerCss.slice(start, index + 1)
  }
  const scope = ':is(.new-session-entry, .chat-column) > .conversation-composer'
  const section = composerCss.slice(composerCss.indexOf('/* -- 已有对话：和创建任务同一张卡片'), composerCss.indexOf('/* -- 按卡片宽度收缩：'))
  assert.ok(section.includes(`${scope} .composer-tools {\n  flex: 0 0 auto;`), '任何宽度下左侧图标都不被压缩裁掉')
  assert.ok(section.includes(`${scope} .composer-actions {\n  flex: 0 1 auto;\n  gap: 6px;\n  min-width: 0;\n  margin-left: auto;`), '右侧一组靠右，可以让模型名收缩')
  assert.ok(section.includes(`${scope} .composer-toolbar .composer-model {\n  flex-shrink: 1;\n  min-width: 3em;\n  max-width: none;`), '宽栏完整显示模型名，放不下才截断，至少留几个字')
  const compact = block(420)
  assert.ok(compact.includes(`${scope} .composer-toolbar {\n    --composer-control-size: var(--control-height-compact);`))
  assert.doesNotMatch(composerCss, /composer-context\b/, '上下文用量在模型弹窗里，工具栏没有单独的用量图标')
  assert.ok(block(300).includes(`${scope} .composer-model-chevron {\n    display: none;`), '最窄时去掉模型下拉箭头')
})

test('编辑待发送消息的提示和待发送队列都与正文同一左缘', () => {
  const scope = '.chat-column > .conversation-composer:not([data-new-session])'
  assert.ok(composerCss.includes(`${scope} .composer-editing {\n  padding: 0;`), '顶部内容行已负责内边距，提示不再自带缩进')
  assert.ok(composerCss.includes(`${scope} .pending-list {\n  padding-left: calc(var(--composer-canvas-inset) - 3px);`), '拖动把手的点落在正文那一列')
  const pending = readFileSync(new URL('../src/features/sessions/pending-messages.css', import.meta.url), 'utf8')
  assert.ok(composerCss.includes(`${scope} .pending-header {\n  padding-left: calc(var(--composer-canvas-inset) - 6px);`), '队列标签随正文缩进一起收紧')
  assert.match(pending, /\.pending-grip \{[^}]*width: 15px;/)
})
