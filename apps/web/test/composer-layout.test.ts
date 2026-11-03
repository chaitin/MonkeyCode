/**
 * [INPUT]: 依赖输入框夹具、真实样式与隔离 DOM，覆盖普通、设计及展开状态。
 * [OUTPUT]: 验证已有对话把展开图标收到右缘、回形针图标左缘与正文第一个字成一列，且不带动创建任务或画布节点输入框；创建任务的展开按钮只在悬停、键盘聚焦或已展开时出现且显示规则优先级不低于隐藏规则；首页自上而下为标题、卡片、分类，案例出现后标题间距不变；输入行数、新建任务项目入口可见性、附件样式隔离；普通会话和画布有与展开按钮同规格的无边框回形针，创建任务改由加号菜单添加附件、没有附件时不占顶部一行；普通会话与展开按钮同一行，缩略图保持原尺寸并另起一行、选中画布容器条单行外框高 28px、展开控制、等待问答时仍可停止与 Escape 按层退出。
 * [POS]: 输入框布局回归入口；首页与会话都是两行，显式画布外观共用顶部附件布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { composerCss, elements, fixture, settle, tick } from './helpers/composer.ts'

test('thumbnail reset wins over file-chip padding in the actual CSS import order', () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const rules = composerCss.match(/\.composer-file(?:-image|:not\(\.composer-file-image\))?\s*\{[^}]*\}/g)
  assert.ok(rules)
  const dom = new JSDOM(`<style>${rules.join('\n')}</style><div class="composer-file composer-file-image"></div><div class="composer-file"></div>`)
  try {
    const image = dom.window.getComputedStyle(dom.window.document.querySelector('.composer-file-image'))
    assert.equal(image.paddingLeft, '0px')
    assert.equal(image.paddingRight, '0px')
    assert.equal(image.paddingTop, '0px')
    assert.equal(image.paddingBottom, '0px')
    assert.equal(image.display, 'inline-flex')
    const file = dom.window.getComputedStyle(dom.window.document.querySelector('.composer-file:not(.composer-file-image)'))
    assert.equal(file.paddingLeft, '8px', 'text attachments retain their chip padding')
  } finally { dom.window.close() }
})

test('selected canvas chips stay flatter than file chips', () => {
  assert.match(composerCss, /\.composer-canvas-selection \.composer-file\s*\{[^}]*min-height:\s*28px[^}]*padding:\s*1px 4px 1px 8px/s)
  assert.match(composerCss, /\.composer-canvas-selection \.composer-file-remove\s*\{[^}]*width:\s*20px[^}]*height:\s*20px/s)
  assert.doesNotMatch(composerCss, /\.composer-file:not\(\.composer-file-image\)\s*\{[^}]*min-height:\s*28px/s)
})

test('image attachments match the add control without visible metadata', () => {
  assert.match(composerCss, /\.composer-file-image\s*\{[^}]*width:\s*var\(--composer-attachment-size, 36px\)[^}]*height:\s*var\(--composer-attachment-size, 36px\)/s)
  assert.match(composerCss, /\.composer-file-image > \.composer-file-size\s*\{\s*display:\s*none/)
  assert.match(composerCss, /\.composer-file-image > \.composer-file-remove\s*\{[^}]*top:\s*2px[^}]*right:\s*2px[^}]*width:\s*16px[^}]*height:\s*16px/s)
  assert.match(composerCss, /\[data-canvas-layout\] \.composer-attachments\s*\{\s*padding:\s*0/)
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

test('canvas attachment and design metadata share the header above the text input', () => {
  const composer = fixture().mount('canvas-header', { appearance: 'canvas', headerSlot: 'Logo 设计' })
  const header = composer.find('div').find((node: any) => node.props.className?.startsWith('composer-header '))
  const tools = composer.find('div').find((node: any) => node.props.className === 'composer-tools')
  assert.ok(elements(header).some(node => node.props['aria-label'] === 'composer.addAttachment'))
  assert.equal(elements(header).find(node => node.props.className === 'composer-header-content').props.children[0], 'Logo 设计')
  assert.ok(!elements(tools).some(node => node.props['aria-label'] === 'composer.addAttachment'))
  assert.match(composerCss, /--composer-attachment-size:\s*36px/)
  assert.match(composerCss, /\[data-canvas-layout\] \.composer-input\s*\{[^}]*padding-top:\s*0/s)
  assert.match(composerCss, /\[data-canvas-layout\] \.composer-header\s*\{[^}]*padding:\s*var\(--composer-canvas-inset\) calc\(var\(--composer-canvas-inset\) \+ 2\.5rem\) 8px var\(--composer-canvas-inset\)/s)
  assert.match(composerCss, /\.conversation-composer \.composer-header \.composer-attachment\s*\{[^}]*width:\s*32px[^}]*height:\s*32px[^}]*border:\s*0[^}]*background:\s*transparent/s)
  assert.match(composerCss, /\.composer-header \.composer-attachment-icon\s*\{[^}]*width:\s*14px[^}]*height:\s*14px/s)
  const attachment = composer.button('composer.addAttachment')
  const expand = composer.button('composer.expandInput')
  assert.equal(attachment.props.size, expand.props.size)
  assert.equal(attachment.props.variant, expand.props.variant)
  const attachmentIcon = elements(attachment).find(node => node.type === 'Icon')
  const expandIcon = elements(expand).find(node => node.type === 'Icon')
  assert.equal(attachmentIcon.props.size, expandIcon.props.size)
  assert.equal(attachmentIcon.props.strokeWidth, expandIcon.props.strokeWidth)
  assert.match(attachmentIcon.props.className, /\bsize-3\.5\b/)
  assert.equal(expandIcon.props.className, 'size-3.5')
  assert.match(composerCss, /\.conversation-composer \.composer-header-content\s*\{[^}]*min-height:\s*32px/s)
  const embossCss = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8')
  assert.doesNotMatch(embossCss, /\.composer-header \.composer-attachment[^{}]*\{[^}]*(?:border:\s*1px|background:\s*color-mix)/s)
  assert.doesNotMatch(composerCss, /\[data-canvas-layout\] \.composer-attachment\s*\{[^}]*position:\s*absolute/s)
  const homeCss = readFileSync(new URL('../src/pages/home.css', import.meta.url), 'utf8')
  assert.doesNotMatch(homeCss, /\.new-session-entry \.composer-input\s*\{[^}]*padding:/)
})

test('创建任务把添加附件放进加号菜单，没有附件时不占顶部一行，展开后仍可添加文件', async () => {
  const source = readFileSync(new URL('../src/features/sessions/ConversationComposer.tsx', import.meta.url), 'utf8')
  assert.match(source, /icon=\{Attachment01Icon\} size=\{14\}[^>]*className="composer-attachment-icon size-3.5"/)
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

test('已有对话把展开图标收到右缘，回形针左缘与正文第一个字成一列，创建任务和画布节点输入框不跟着收', () => {
  const added = composerCss.slice(composerCss.indexOf('/* 已有对话把图标收到边缘'), composerCss.indexOf('/* 顶部工具行正常占位'))
  const rules = [
    composerCss.match(/\.conversation-composer\[data-canvas-layout\] \{[^}]*--composer-canvas-inset:[^}]*\}/)?.[0],
    composerCss.match(/\.conversation-composer\[data-canvas-layout\] \.composer-header \{[^}]*padding:[^}]*\}/)?.[0],
    composerCss.match(/\.composer-expand \{[^}]*top: 8px;[^}]*\}/)?.[0],
    composerCss.match(/\.conversation-composer\[data-canvas-layout\] \.composer-expand \{[^}]*\}/)?.[0],
    added,
  ]
  assert.ok(rules.every(Boolean))
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM('<style>' + rules.join('\n') + '</style><div class="chat-column"><div class="conversation-composer"><div class="composer-header"><span class="composer-attachment"></span></div></div><div class="conversation-composer" data-canvas-layout><div class="composer-header"><span class="composer-attachment"></span></div><button class="composer-expand"></button></div></div><div class="conversation-composer" data-canvas-layout data-node-composer><button class="composer-expand"></button><span class="composer-attachment"></span></div><div class="chat-column"><div class="conversation-composer" data-new-session data-canvas-layout><button class="composer-expand"></button><span class="composer-attachment"></span></div></div>')
  try {
    const ordinary = dom.window.document.querySelector('.chat-column > .conversation-composer:not([data-canvas-layout])')!
    assert.equal(dom.window.getComputedStyle(ordinary.querySelector('.composer-attachment')).left, '-7px', '普通会话 14px 图标左缘对齐 10px 正文')
    const conversation = dom.window.document.querySelector('.chat-column > .conversation-composer[data-canvas-layout]:not([data-new-session])')!
    const expand = conversation.querySelector('.composer-expand')!
    const paperclip = conversation.querySelector('.composer-attachment')!
    const header = conversation.querySelector('.composer-header')!
    assert.equal(dom.window.getComputedStyle(expand).top, '4px')
    assert.equal(dom.window.getComputedStyle(expand).right, '4px')
    assert.equal(dom.window.getComputedStyle(header).paddingTop, '4px', '收掉图标上移后留下的空位，光标跟着上移')
    assert.equal(dom.window.getComputedStyle(header).paddingBottom, '4px')
    assert.equal(dom.window.getComputedStyle(paperclip).top, '', '图标不再单独上移，空位留给光标')
    assert.equal(dom.window.getComputedStyle(paperclip).left, '-9px', '画布 14px 图标左缘对齐共用内边距上的正文')
    const nodeComposer = dom.window.document.querySelector('[data-node-composer] .composer-expand')!
    assert.notEqual(dom.window.getComputedStyle(nodeComposer).top, '4px', '画布节点输入框不跟着收边')
    const created = dom.window.document.querySelector('[data-new-session] .composer-expand')!
    assert.notEqual(dom.window.getComputedStyle(created).top, '4px', '创建任务页不套用对话收边')
    assert.equal(dom.window.getComputedStyle(dom.window.document.querySelector('[data-new-session] .composer-attachment')).top, '')
  } finally { dom.window.close() }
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

test('创建任务的专家显示常规字重的名字，加号与设计参数图标同尺寸，模型名和思考深度不被截断', () => {
  const css = readFileSync(new URL('../src/pages/home.css', import.meta.url), 'utf8')
  assert.doesNotMatch(css, /\.composer-expert-name[^{}]*\{[^}]*display:\s*none/, '专家名不再被首页收掉，只按窄栏规则让位')
  assert.match(css, /\.new-session-entry \.composer-toolbar \.composer-expert \{[^}]*height:\s*32px;[^}]*font-size:\s*var\(--text-sm\);\s*font-weight:\s*var\(--weight-regular\);/s, '专家名常规字重，不压过正文')
  assert.match(css, /\.new-session-entry \.composer-toolbar :is\(\.composer-options-icon, \.design-resource-compact-icon\) \{\s*width:\s*16px;\s*height:\s*16px;/, '加号与设计参数图标同为 16px')
  assert.match(css, /\.new-session-entry \.composer-toolbar \.composer-options \{\s*width:\s*32px;\s*height:\s*32px;/)
  assert.match(css, /\.new-session-entry \.design-resource-picker\[data-compact\] \.design-resource-compact-icon \{\s*display:\s*block;/)
  assert.match(css, /\.new-session-entry \.composer-model \{\s*max-width:\s*none;/)
  assert.match(css, /\.new-session-entry \.composer-model-name \{[^}]*overflow:\s*visible;/s)
  assert.match(css, /\.new-session-entry \.composer-model-depth \{\s*display:\s*inline-flex;/)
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
  assert.match(composerCss, /\.composer-options:is\(\[aria-expanded='true'\], \[data-popup-open\]\) \.composer-options-icon\s*\{[^}]*transform:\s*rotate\(45deg\)/s)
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

test('new-session project controls remain visible in every appearance, including expanded inputs', () => {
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
          assert.equal(hidden, !newSession && appearance !== 'default', `${appearance} newSession=${newSession} expanded=${expanded} footer visibility`)
        }
      }
    }
  } finally { dom.window.close() }
})

test('ordinary sessions keep paperclip in the header above the text, new tasks move it into the plus menu', () => {
  assert.match(composerCss, /:not\(\[data-canvas-layout\]\) \.composer-header\s*\{[^}]*padding:\s*8px 48px 8px 8px/s)
  assert.match(composerCss, /:not\(\[data-canvas-layout\]\) \.composer-input\s*\{[^}]*padding-top:\s*0/s)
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
      if (newSession) {
        assert.equal(typeof menu.props.onAddFiles, 'function', `${appearance} 创建任务由加号菜单添加附件`)
        assert.equal(standaloneAttachments.length, 0, `${appearance} 创建任务不再单独放回形针`)
        assert.equal(header, undefined, `${appearance} 创建任务没有附件时不占顶部一行`)
      } else {
        assert.equal(menu.props.onAddFiles, undefined, `${appearance} plus menu does not repeat the paperclip`)
        assert.equal(standaloneAttachments.length, 1, `${appearance} newSession=${newSession} shows one paperclip`)
        assert.equal(elements(header).filter(node => node.props['aria-label'] === 'composer.addAttachment').length, 1, '回形针必须在正常占位的顶部内容行内')
        assert.ok(!elements(header).some(node => node.type === 'textarea'), '正文不能放进图标行')
        assert.equal(composer.button('composer.addAttachment').props.size, composer.button('composer.expandInput').props.size)
      }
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
