/**
 * [INPUT]: 依赖真实输入框与草稿逻辑，以及共享的 React 和宿主替身。
 * [OUTPUT]: 验证实时画布选区提示、叉掉单个容器且不改草稿、提交、Windows 换行、附件、补全、权限（会话底栏单击切换，创建任务卡片底边带文字下拉并逐档说明）与队列编辑，以及等待用户选择时的停止行为。
 * [POS]: 会话输入区行为回归；外观与展开布局由 composer-layout.test.ts 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as drafts from '../src/features/sessions/drafts.ts'
import * as errors from '../src/shared/errors.ts'
import * as jsx from 'react/jsx-runtime'
import * as protocol from '@monkeyai/protocol'
import { elements, fixture, settle, textContent, tick } from './helpers/composer.ts'
const require = createRequire(import.meta.url)

test('canvas selection follows the current containers without changing the draft and hides during queue editing', async () => {
  const composer = fixture().mount('canvas-selection', {
    appearance: 'canvas',
    onSaveQueuedMessage: async () => {},
    selectedCanvasNodes: [{ id: 'text-1', title: '文本容器', preview: 'EP001 视频制作方案' }],
  })
  composer.text('修改这个方案')
  const selection = () => composer.find('div').find(node => node.props.className === 'composer-canvas-selection')
  assert.match(textContent(selection()), /EP001 视频制作方案/)
  assert.ok(!composer.find('span').some(node => node.props.children === 'composer.selectedCanvasNodes'), 'the selection heading is not visible')
  assert.equal(composer.find('li').find(node => node.props.className === 'composer-file')?.props.title, '文本容器\nEP001 视频制作方案')
  composer.props.selectedCanvasNodes = [{ id: 'text-2', title: '文本容器', preview: '参考图与人物设定' }, { id: 'text-3', title: '文本容器', preview: '方案二：镜头拆解' }]
  assert.match(textContent(selection()), /参考图/)
  assert.match(textContent(selection()), /方案二/)
  assert.doesNotMatch(textContent(selection()), /EP001/)
  assert.equal(composer.input().props.value, '修改这个方案')
  await composer.edit({ id: 'queued', text: '排队中的消息', attachments: [] })
  assert.equal(selection(), undefined)
  composer.button('session.queue.cancelEdit').props.onClick()
  await tick()
  assert.match(textContent(selection()), /参考图/)
  composer.props.selectedCanvasNodes = []
  assert.equal(selection(), undefined)
  assert.equal(composer.input().props.value, '修改这个方案')
})

test('dismissing a selected canvas container reports only that container and keeps the draft', () => {
  const dismissed: string[] = []
  const composer = fixture().mount('canvas-dismiss', {
    appearance: 'canvas',
    onDismissCanvasNode: (id: string) => dismissed.push(id),
    selectedCanvasNodes: [
      { id: 'text-2', title: '视觉设定', preview: '参考图与人物设定' },
      { id: 'text-3', title: '分镜', preview: '方案二：镜头拆解' },
    ],
  })
  composer.text('改这一条')
  const buttons = () => composer.find('button').filter(node => node.props['aria-label'] === 'composer.removeSelectedCanvasNode')
  assert.equal(buttons().length, 2)
  buttons()[0]!.props.onClick({ stopPropagation() {} })
  assert.deepEqual(dismissed, ['text-2'])
  assert.equal(composer.input().props.value, '改这一条')
  const locked = fixture().mount('canvas-dismiss-disabled', {
    appearance: 'canvas',
    disabled: true,
    onDismissCanvasNode: (id: string) => dismissed.push(id),
    selectedCanvasNodes: [{ id: 'text-2', title: '视觉设定' }],
  })
  const lockedButton = locked.find('button').find(node => node.props['aria-label'] === 'composer.removeSelectedCanvasNode')
  assert.notEqual(lockedButton?.props.disabled, true)
  lockedButton?.props.onClick({ stopPropagation() {} })
  assert.deepEqual(dismissed, ['text-2', 'text-2'])
  const plain = fixture().mount('canvas-dismiss-missing', {
    appearance: 'canvas',
    selectedCanvasNodes: [{ id: 'text-2', title: '视觉设定' }],
  })
  assert.equal(plain.find('button').some(node => node.props['aria-label'] === 'composer.removeSelectedCanvasNode'), false)
})

test('composer activity follows running and approval states while preserving the next draft', () => {
  const composer = fixture().mount('activity', { running: true })
  composer.text('Next message')
  assert.equal(textContent(composer.activity()).trim(), 'composer.activity.running')
  Object.assign(composer.props, { activity: 'awaitingApproval' })
  assert.equal(textContent(composer.activity()).trim(), 'composer.activity.awaitingApproval')
  assert.equal(composer.input().props.value, 'Next message')
  Object.assign(composer.props, { running: false, activity: undefined })
  assert.equal(composer.activity(), undefined)
})

test('permission clicks toggle auto and full trust, wait for acknowledgement, and respect disabled controls', async () => {
  const changes: string[] = []
  const composer = fixture().mount('permission', { mode: 'plan', onModeChange: (mode: string) => changes.push(mode) })
  const button = () => elements(composer.child('PermissionControl')).find((node) => node.type === 'button')
  assert.deepEqual([...changes], [])
  assert.equal(button().props['data-mode'], 'plan')
  assert.equal(elements(composer.child('PermissionControl')).some(node => node.type === 'DropdownMenu'), false, 'permission clicks do not open a menu')
  assert.equal(button().props.size, 'icon-sm', '权限按钮与加号同为 32px 点击区')
  assert.equal(elements(composer.child('PermissionControl')).find((node) => node.type === 'Icon')?.props.size, 16, '权限图标与工具栏其他线条图标同为 16px')
  button().props.onClick()
  assert.deepEqual([...changes], ['auto'])
  assert.equal(button().props['data-mode'], 'plan', 'the displayed mode waits for acknowledgement')
  composer.props.mode = 'auto'
  assert.match(button().props['aria-label'], /mode.auto/)
  button().props.onClick()
  assert.deepEqual([...changes], ['auto', 'bypassPermissions'])
  composer.props.mode = 'bypassPermissions'
  assert.match(button().props['aria-label'], /mode.bypassPermissions/)
  button().props.onClick()
  assert.deepEqual([...changes], ['auto', 'bypassPermissions', 'auto'])
  const locked = fixture().mount('permission-controls-disabled', { controlsDisabled: true, onModeChange: (mode: string) => changes.push(mode) })
  const lockedControl = elements(locked.child('PermissionControl')).find((node) => node.type === 'button')
  assert.equal(lockedControl.props.disabled, true)
  lockedControl.props.onClick()
  assert.deepEqual([...changes], ['auto', 'bypassPermissions', 'auto'])
  // 普通和设计会话在其他配置应用中仍能切，避免等待授权期间被共享的 configuring 状态锁住
  const variantChanges: string[] = []
  for (const variant of ['normal', 'design']) {
    const configuring = fixture().mount('permission-configuring-' + variant, {
      mode: 'auto',
      configuring: true,
      designControls: variant === 'design' ? jsx.jsx('span', { children: 'design controls' }) : undefined,
      onModeChange: (mode: string) => variantChanges.push(variant + ':' + mode),
    })
    const configuringControl = elements(configuring.child('PermissionControl')).find((node) => node.type === 'button')
    assert.equal(configuringControl.props.disabled, false)
    configuringControl.props.onClick()
  }
  assert.deepEqual(variantChanges, ['normal:bypassPermissions', 'design:bypassPermissions'])
  // 运行中也能切换：引擎对后续工具调用立即生效，不用等轮次结束
  const running = fixture().mount('permission-running', { mode: 'auto', running: true, onModeChange: (mode: string) => changes.push(mode) })
  const control = elements(running.child('PermissionControl')).find((node) => node.type === 'button')
  assert.equal(control.props.disabled, false)
  control.props.onClick()
  assert.deepEqual([...changes], ['auto', 'bypassPermissions', 'auto', 'bypassPermissions'])
  // 已有会话发出消息后 prompt 请求到轮次结束才返回，submitting 持续整轮，这期间也要能切
  const sending = fixture().mount('permission-sending', { mode: 'auto', onSubmit: () => new Promise<void>(() => {}), onModeChange: (mode: string) => changes.push(mode) })
  sending.text('Work')
  assert.equal(sending.key(), true)
  await tick()
  const inFlight = elements(sending.child('PermissionControl')).find((node) => node.type === 'button')
  assert.equal(inFlight.props.disabled, false)
  inFlight.props.onClick()
  assert.deepEqual([...changes], ['auto', 'bypassPermissions', 'auto', 'bypassPermissions', 'bypassPermissions'])
  // 新对话创建中还没有会话可切，卡片底边的权限下拉仍然禁用
  const creating = fixture().mount('permission-creating', { mode: 'auto', newSession: true, onSubmit: () => new Promise<void>(() => {}), onModeChange: (mode: string) => changes.push(mode) })
  creating.text('New task')
  assert.equal(creating.key(), true)
  await tick()
  assert.equal(creating.find('PermissionControl').length, 0, '创建任务的工具栏不再放权限图标')
  assert.equal(elements(creating.child('PermissionMenu')).find((node) => node.type === 'DropdownMenuTrigger').props.disabled, true)
})

test('new tasks show the permission mode by name in the card footer and switch it from a described menu', async () => {
  const changes: string[] = []
  const composer = fixture().mount('permission-menu', { mode: 'auto', newSession: true, workspaceControl: 'Project selector', onModeChange: (mode: string) => { changes.push(mode) } })
  const footnote = composer.find('div').find((node) => node.props.className === 'composer-footnote')
  assert.ok(elements(footnote).some(node => typeof node.type === 'function' && node.type.name === 'PermissionMenu'), '权限和项目同在卡片底边')
  assert.equal(composer.find('PermissionControl').length, 0)
  const menu = () => elements(composer.child('PermissionMenu'))
  const trigger = menu().find((node) => node.type === 'DropdownMenuTrigger')
  assert.equal(trigger.props.disabled, false)
  assert.match(trigger.props.render.props['aria-label'], /composer\.permissions: mode\.auto/)
  assert.ok(elements(trigger).some(node => node.type === 'span' && node.props.children === 'mode.auto'), '触发按钮直接写出当前模式名')
  const group = menu().find((node) => node.type === 'DropdownMenuRadioGroup')
  assert.equal(group.props.value, 'auto')
  const items = menu().filter((node) => node.type === 'DropdownMenuRadioItem')
  assert.deepEqual(items.map(item => item.props.value), ['auto', 'bypassPermissions'])
  assert.ok(menu().some(node => node.props?.className === 'composer-permission-option-help' && node.props.children === 'composer.modeHelp.bypassPermissions'), '每档都写明会发生什么')
  group.props.onValueChange('auto')
  assert.deepEqual(changes, [], '选回当前档不重复提交')
  group.props.onValueChange('bypassPermissions')
  await tick()
  assert.deepEqual(changes, ['bypassPermissions'])
  composer.props.mode = 'plan'
  assert.deepEqual(menu().filter((node) => node.type === 'DropdownMenuRadioItem').map(item => item.props.value), ['plan', 'auto', 'bypassPermissions'], '已有的特殊模式保留在最前')
  const locked = fixture().mount('permission-menu-locked', { mode: 'auto', newSession: true, controlsDisabled: true })
  assert.equal(elements(locked.child('PermissionMenu')).find((node) => node.type === 'DropdownMenuTrigger').props.disabled, true)
})

test('context draws a pie in the toolbar, not a spinner-like arc, and retains exact usage in its tooltip', () => {
  const composer = fixture().mount('context', { context: { used: 62000, size: 200000 } })
  const nodes = elements(composer.child('ContextUsage'))
  const trigger = nodes.find((node) => node.type === 'TooltipTrigger')
  assert.equal(textContent(trigger).trim(), '')
  const shapes = elements(trigger).filter((node) => node.type === 'circle' || node.type === 'path')
  assert.equal(shapes.length, 2, '浅色圆盘加一块扇形')
  assert.equal(shapes[0].props.fill, 'currentColor', '底盘是实心浅色圆盘，不是细环')
  assert.equal(shapes[0].props.stroke, undefined)
  // 31% 的扇形从 12 点钟顺时针画到约 4 点钟，没有超过半圈
  assert.equal(shapes[1].props.d, 'M10 10V3.5A6.5 6.5 0 0 1 16.04 12.39Z')
  assert.equal(shapes[1].props.fill, 'currentColor')
  const half = elements(elements(fixture().mount('context-large', { context: { used: 150000, size: 200000 } }).child('ContextUsage')).find((node) => node.type === 'TooltipTrigger'))
  assert.match(half.find((node) => node.type === 'path').props.d, /A6\.5 6\.5 0 1 1 /, '超过半圈用大弧')
  const full = elements(elements(fixture().mount('context-full', { context: { used: 220000, size: 200000 } }).child('ContextUsage')).find((node) => node.type === 'TooltipTrigger'))
  assert.equal(full.filter((node) => node.type === 'circle').length, 2, '用满时画成整圆')
  assert.equal(full.find((node) => node.type === 'path'), undefined)
  const detail = textContent(nodes.find((node) => node.type === 'TooltipContent'))
  assert.match(detail, /62,000/)
  assert.match(detail, /200,000/)
  assert.match(detail, /31%/)
})

test('context draws nothing until there is usage to show or compact', () => {
  // 空圆盘没有信息，也没有可压缩的内容：没有用量（未知或为 0）时整个入口不画
  for (const context of [undefined, { size: 200000 }, { used: 0, size: 200000 }]) {
    const composer = fixture().mount('context-empty', { context, onCompact: async () => {} })
    assert.equal(composer.child('ContextUsage'), null, JSON.stringify(context))
  }
  const used = fixture().mount('context-used', { context: { used: 1, size: 200000 }, onCompact: async () => {} })
  assert.notEqual(used.child('ContextUsage'), null)
})

test('file-only drafts deduplicate selections, remain separate by session, and submit real attachments', async () => {
  const f = fixture()
  const file = { name: 'notes.md', uri: 'file:///workspace/notes.md', size: 20 }
  f.files([file])
  const first = f.mount('a')
  first.button('composer.addAttachment').props.onClick()
  await tick()
  first.button('composer.addAttachment').props.onClick()
  await tick()
  assert.deepEqual(first.filenames(), ['notes.md'])
  assert.equal(first.button('session.send').props.disabled, false)
  assert.deepEqual(f.mount('b').filenames(), [])
  const sent: unknown[][] = []
  const reopened = f.mount('a', {
    onSubmit: async (...args: unknown[]) => {
      sent.push(args)
    },
  })
  assert.deepEqual(reopened.filenames(), ['notes.md'])
  reopened.key()
  await tick()
  assert.deepEqual(sent, [['', [file]]])
  assert.deepEqual(reopened.filenames(), [])
  assert.equal(reopened.button('session.send').props.disabled, true)
})

test('inserting a sent message appends its text after the draft and merges attachments by URI', () => {
  const f = fixture()
  const composer = f.mount('a')
  const image = { name: 'shot.png', uri: 'file:///workspace/.monkeyai/uploads/attachment-1/1-shot.png' }
  // 句柄在渲染时装上，先渲染一次
  composer.inputs()
  composer.props.ref.current.insertMessage('Use react', [image])
  assert.equal(drafts.peekDraft('a')!.text, 'Use react')
  assert.deepEqual(composer.filenames(), ['shot.png'])
  composer.text('Actually vue  ')
  composer.inputs()
  composer.props.ref.current.insertMessage('Use react', [image, { name: 'notes.md', uri: 'file:///workspace/notes.md' }])
  assert.equal(drafts.peekDraft('a')!.text, 'Actually vue\nUse react')
  assert.deepEqual(composer.filenames(), ['shot.png', 'notes.md'])
  const disabled = f.mount('b', { disabled: true })
  disabled.inputs()
  disabled.props.ref.current.insertMessage('Ignored', [])
  assert.equal(drafts.peekDraft('b')?.text ?? '', '', 'a disabled composer does not take content')
  assert.deepEqual(disabled.filenames(), [])
})

test('an outdated desktop bridge shows an actionable attachment error and keeps the draft', async () => {
  const f = fixture()
  f.removePicker()
  const composer = f.mount('a')
  composer.text('Keep this draft')
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  assert.equal(composer.error(), 'composer.attachmentRestart')
  assert.equal(composer.input().props.value, 'Keep this draft')
})

test('failed sends restore text and attachments without replacing a newer draft', async () => {
  const f = fixture()
  const file = { name: 'notes.md', uri: 'file:///workspace/notes.md' }
  f.files([file])
  let reject!: (error: Error) => void
  const composer = f.mount('a', {
    onSubmit: () =>
      new Promise((_, fail) => {
        reject = fail
      }),
  })
  composer.text('Original draft')
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  composer.key()
  assert.equal(composer.input().props.value, '')
  reject(new Error('failed'))
  await tick()
  assert.equal(composer.input().props.value, 'Original draft')
  assert.deepEqual(composer.filenames(), ['notes.md'])
  composer.key()
  composer.text('Next message')
  reject(new Error('failed again'))
  await tick()
  assert.equal(composer.input().props.value, 'Next message')
  assert.deepEqual(composer.filenames(), [])
})

test('Enter submits new tasks and existing conversations while respecting composition, multiline input and running state', async () => {
  const f = fixture()
  const sent: string[] = []
  for (const newSession of [true, false]) {
    const text = newSession ? 'New task' : 'Follow-up'
    const composer = f.mount(text, {
      newSession,
      onSubmit: async (message: string) => {
        sent.push(message)
      },
    })
    composer.text(text)
    assert.equal(composer.key({ shiftKey: true }), false)
    assert.equal(composer.key({ nativeEvent: { isComposing: true } }), false)
    assert.equal(composer.key({ keyCode: 229 }), false)
    assert.equal(sent.includes(text), false)
    assert.equal(composer.input().props.value, text)
    assert.equal(composer.button(newSession ? 'home.start' : 'session.send').props.title, 'session.send · Enter')
    assert.equal(composer.key(), true)
    await tick()
    assert.equal(sent.at(-1), text)
    assert.equal(composer.input().props.value, '')
  }
  assert.deepEqual(sent, ['New task', 'Follow-up'])
  const running = f.mount('b', {
    running: true,
    onSubmit: async (text: string) => {
      sent.push(text)
    },
  })
  running.text('Next message')
  assert.equal(running.key({ shiftKey: true }), false)
  running.key()
  await tick()
  assert.equal(running.input().props.value, '')
  assert.equal(sent.length, 3)
  assert.ok(running.button('session.queue.add'))
  assert.equal(running.button('session.queue.add').props.disabled, true)
  assert.equal(running.mainButtons().length, 1)
})

test('Windows Ctrl+Enter inserts a newline at the caret or replaces the selection without submitting', async () => {
  for (const platform of ['win32', 'web']) for (const newSession of [true, false]) {
    const f = fixture({ platform, browserPlatform: 'Win32' })
    const sent: string[] = []
    const composer = f.mount('windows-newline', { newSession, onSubmit: async (text: string) => { sent.push(text) } })
    for (const [text, start, end, expected] of [
      ['', 0, 0, '\n'],
      ['你好世界', 0, 0, '\n你好世界'],
      ['你好世界', 2, 2, '你好\n世界'],
      ['你好世界', 1, 3, '你\n界'],
      ['你好世界', 4, 4, '你好世界\n'],
    ] as const) {
      composer.text(text)
      const field = { value: text, selectionStart: start as number, selectionEnd: end as number, ownerDocument: {}, focus() {},
        setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end } }
      composer.input().props.ref.current = field
      assert.equal(composer.key({ ctrlKey: true, currentTarget: field }), true)
      await tick()
      assert.equal(composer.input().props.value, expected)
      assert.equal(drafts.peekDraft('windows-newline')?.text, expected)
      assert.deepEqual([field.selectionStart, field.selectionEnd], [start + 1, start + 1])
      assert.deepEqual(sent, [])
    }
    assert.equal(composer.key({ shiftKey: true }), false, 'Shift+Enter still uses native newline input')
    composer.key()
    await tick()
    assert.deepEqual(sent, ['你好世界'], 'Enter still submits')
  }
})

test('Windows Ctrl+Enter respects IME and inserts a newline before skill or file completion', async () => {
  for (const completion of ['skill', 'file']) {
    const sent: string[] = [], prepared: string[] = []
    const composer = fixture({ platform: 'win32' }).mount('windows-completion-' + completion, {
      skillCommands: [{ name: 'review', description: '', enableId: 'skill/review' }],
      onPrepareSkill: async () => { prepared.push('review') },
      searchFiles: async () => ({ entries: [{ path: 'src/main.ts', kind: 'file' }], indexed: 1, truncated: false }),
      onSubmit: async (text: string) => { sent.push(text) },
    })
    const text = completion === 'skill' ? '/rev' : '@src'
    composer.focus()
    composer.text(text)
    await settle()
    assert.ok(completion === 'skill' ? composer.suggestions() : composer.mentions())
    for (const options of [{ nativeEvent: { isComposing: true } }, { keyCode: 229 }, { defaultPrevented: true }]) {
      assert.equal(composer.key({ ctrlKey: true, ...options }), false)
      assert.equal(composer.input().props.value, text)
    }
    assert.equal(composer.key({ ctrlKey: true }), true)
    await tick()
    assert.equal(composer.input().props.value, text + '\n')
    assert.equal(completion === 'skill' ? composer.suggestions() : composer.mentions(), undefined)
    assert.deepEqual(sent, [])
    assert.deepEqual(prepared, [])
  }
})

test('Ctrl+Enter keeps submitting on macOS and Linux, including browsers', async () => {
  for (const platform of ['darwin', 'linux', 'web']) for (const browserPlatform of ['MacIntel', 'Linux x86_64']) {
    const sent: string[] = []
    const composer = fixture({ platform, browserPlatform }).mount('other-platform', { onSubmit: async (text: string) => { sent.push(text) } })
    composer.text('Send this message')
    assert.equal(composer.key({ ctrlKey: true }), true)
    await tick()
    assert.deepEqual(sent, ['Send this message'])
  }
})

test('file drops merge path metadata with existing attachments, preserve text, and do not submit', async () => {
  const f = fixture()
  const sent: unknown[] = []
  const composer = f.mount('drop-files', { onSubmit: async (...args: unknown[]) => { sent.push(args) } })
  const first = { name: 'photo.jpg', uri: 'file:///fixture/photo.jpg', size: 200000 }
  const second = { name: '文档 #2.pdf', uri: 'file:///fixture/document.pdf', size: 300000 }
  f.files([first])
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  composer.text('Existing draft')
  f.files([first, second])
  assert.equal(composer.drag('onDragEnter').prevented, true)
  composer.drag('onDragEnter')
  composer.drag('onDragLeave')
  assert.equal(composer.dragging(), true, 'moving between children keeps the drop hint visible')
  assert.equal(composer.drag('onDragOver').dataTransfer.dropEffect, 'copy')
  const nativeFiles = [{ name: first.name }, { name: second.name }]
  const drop = composer.drag('onDrop', nativeFiles)
  assert.ok(drop.prevented && drop.stopped)
  await tick()
  assert.equal(composer.dragging(), undefined)
  assert.deepEqual(f.drops, [nativeFiles])
  assert.deepEqual(composer.filenames(), [first.name, second.name])
  assert.deepEqual(composer.attachmentImages().map(image => image.props), [{
    variant: 'thumb',
    source: { kind: 'host', uri: first.uri },
    name: first.name,
  }], 'images render as thumbnails before the message is sent')
  assert.equal(composer.input().props.value, 'Existing draft')
  assert.deepEqual(sent, [])
  composer.button('session.send').props.onClick()
  await tick()
  assert.deepEqual(sent, [['Existing draft', [first, second]]])
})

test('text dragging is left to the textarea; leaving the composer clears a file hint', () => {
  const f = fixture()
  const composer = f.mount('drop-text')
  composer.text('Keep this text')
  for (const kind of ['onDragEnter', 'onDragOver', 'onDrop']) assert.equal(composer.drag(kind, [], ['text/plain']).prevented, false)
  assert.equal(composer.dragging(), undefined)
  assert.equal(composer.input().props.value, 'Keep this text')
  assert.deepEqual(f.drops, [])
  composer.drag('onDragEnter')
  composer.drag('onDragLeave', [], [])
  assert.equal(composer.dragging(), undefined, 'drag-leave works even after protected data has been cleared')
})

test('pending drops retain subsequent typing and block send or duplicate resolution until complete', async () => {
  const f = fixture()
  let finish!: (files: unknown[]) => void
  f.resolver(() => new Promise((resolve) => { finish = resolve }))
  const sent: unknown[] = []
  const composer = f.mount('drop-pending', { onSubmit: async (...args: unknown[]) => { sent.push(args) } })
  composer.text('Before drop')
  composer.drag('onDrop', [{ name: 'file.txt' }])
  composer.text('Written while resolving')
  assert.equal(composer.drag('onDragOver').dataTransfer.dropEffect, 'none')
  composer.drag('onDrop', [{ name: 'duplicate.txt' }])
  composer.key()
  assert.deepEqual(sent, [])
  assert.equal(f.drops.length, 1)
  finish([{ name: 'file.txt', uri: 'file:///fixture/file.txt' }])
  await tick()
  assert.equal(composer.input().props.value, 'Written while resolving')
  assert.deepEqual(composer.filenames(), ['file.txt'])
  assert.equal(composer.button('session.send').props.disabled, false)
})

test('failed drops preserve the draft and expose local-file or restart guidance', async () => {
  const f = fixture()
  const composer = f.mount('drop-failed')
  composer.text('Keep this draft')
  f.resolver(async () => { throw new Error('attachment_not_file: folder') })
  composer.drag('onDragEnter')
  composer.drag('onDrop', [{ name: 'folder' }])
  await tick()
  assert.equal(composer.error(), 'composer.attachmentError.not_file')
  assert.equal(composer.dragging(), undefined)
  assert.equal(composer.input().props.value, 'Keep this draft')
  f.removeDropResolver()
  composer.drag('onDrop', [{ name: 'file.txt' }])
  await tick()
  assert.equal(composer.error(), 'composer.attachmentRestart')
  f.hostKind('browser')
  assert.equal(composer.drag('onDragOver').dataTransfer.dropEffect, 'none')
  assert.equal(composer.drag('onDrop', [{ name: 'file.txt' }]).prevented, true)
  assert.equal(composer.error(), 'composer.attachmentDesktop')
  assert.equal(composer.input().props.value, 'Keep this draft')
})

test('pasted screenshots and copied files become deduplicated attachments without replacing or submitting the draft', async () => {
  const f = fixture()
  const sent: unknown[] = []
  const composer = f.mount('paste-files', {onSubmit: async (...args: unknown[]) => {sent.push(args)}})
  const image = { name:'image.png', uri:'file:///temp/screenshot.png', size:300000 }
  const file = { name:'文档.pdf', uri:'file:///fixture/document.pdf', size:200000 }
  const nativeFiles = [{name:'image.png'}, {name:'文档.pdf'}]
  f.files([image, file])
  composer.text('Keep my draft')
  assert.equal(composer.paste(nativeFiles).prevented, true)
  await tick()
  assert.deepEqual(f.pastes, [nativeFiles])
  assert.deepEqual(composer.filenames(), [image.name, file.name])
  composer.paste(nativeFiles)
  await tick()
  assert.deepEqual(composer.filenames(), [image.name, file.name])
  assert.equal(composer.input().props.value, 'Keep my draft')
  assert.deepEqual(sent, [])
  composer.key()
  await tick()
  assert.deepEqual(sent, [['Keep my draft', [image, file]]])
})

test('plain text paste keeps native selection and undo behavior and never calls the attachment host', () => {
  const f = fixture()
  const composer = f.mount('paste-text')
  composer.text('Existing text')
  assert.equal(composer.paste().prevented, false)
  assert.deepEqual(f.pastes, [])
  assert.equal(composer.input().props.value, 'Existing text')
})

test('typing during a pending paste is retained, and send waits until the attachment is ready', async () => {
  const f = fixture()
  let finish!: (files: unknown[]) => void
  f.pasteResolver(() => new Promise((resolve) => {finish = resolve}))
  const sent: unknown[] = []
  const composer = f.mount('paste-pending', {onSubmit: async (...args: unknown[]) => {sent.push(args)}})
  composer.paste([{name:'image.png'}])
  composer.text('Typed while saving')
  composer.paste([{name:'duplicate.png'}])
  composer.key()
  assert.equal(f.pastes.length, 1)
  assert.deepEqual(sent, [])
  finish([{name:'image.png',uri:'file:///temp/screenshot.png'}])
  await tick()
  assert.equal(composer.input().props.value, 'Typed while saving')
  assert.equal(composer.button('session.send').props.disabled, false)
})

test('failed pastes preserve existing attachments and report save, restart, or desktop guidance', async () => {
  const f = fixture()
  const composer = f.mount('paste-error')
  f.files([{name:'existing.pdf',uri:'file:///existing.pdf'}])
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  composer.text('Keep everything')
  f.pasteResolver(async () => {throw new Error("Error invoking remote method 'attachments:paste': Error: attachment_paste_failed")})
  composer.paste([{name:'image.png'}])
  await tick()
  assert.equal(composer.error(), 'composer.attachmentError.paste_failed')
  f.removePasteResolver()
  composer.paste([{name:'image.png'}])
  await tick()
  assert.equal(composer.error(), 'composer.attachmentRestart')
  f.hostKind('browser')
  composer.paste([{name:'image.png'}])
  assert.equal(composer.error(), 'composer.attachmentDesktop')
  assert.equal(composer.input().props.value, 'Keep everything')
  assert.deepEqual(composer.filenames(), ['existing.pdf'])
})

test('operation failures use one notification and leave no error text below the composer', async () => {
  const f = fixture()
  f.removePicker()
  const composer = f.mount('unified-errors', { onModeChange: async () => { throw Object.assign(new Error('Internal error'), { data: { details: 'Permission change rejected' } }) }, onCancel: async () => { throw new Error('Stop failed') } })
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  assert.equal(composer.error(), 'composer.attachmentRestart')
  elements(composer.child('PermissionControl')).find(node => node.type === 'button').props.onClick()
  await tick()
  assert.equal(composer.error(), 'Permission change rejected')
  composer.props.running = true
  composer.button('session.cancel').props.onClick()
  await tick()
  assert.deepEqual(f.notifications, ['composer.attachmentRestart', 'Permission change rejected', 'Stop failed'])
  assert.equal(composer.inlineError(), undefined)
})

test('reported turn failures restore the draft without another toast; unsent request failures notify once', async () => {
  for (const reported of [true, false]) {
    const f = fixture()
    const composer = f.mount('reported-' + reported, { onSubmit: async () => { throw reported ? new errors.ReportedError('Run failed') : Object.assign(new Error('Internal error'), { data: { details: 'Connection failed' } }) } })
    composer.text('Keep my draft')
    composer.key()
    await tick()
    assert.equal(composer.input().props.value, 'Keep my draft')
    assert.equal(composer.inlineError(), undefined)
    assert.deepEqual(f.notifications, reported ? [] : ['Connection failed'])
  }
})

test('slash suggestions select a skill before Enter can send, preserving task text and attachments', async () => {
  const sent: unknown[] = []
  const composer = fixture().mount('slash', {
    skillCommands: [{ name: 'review', description: 'Review code' }, { name: 'report', description: 'Write reports' }],
    onSubmit: async (...args: unknown[]) => { sent.push(args) },
  })
  composer.focus()
  composer.text('/rev')
  assert.deepEqual(composer.suggestions().props.commands.map((s: any) => s.name), ['review'])
  assert.equal(composer.key(), true)
  assert.equal(composer.input().props.value, '/review ')
  assert.equal(sent.length, 0, 'the first Enter completes the command')
  composer.text('/review Check the login page')
  assert.equal(composer.suggestions(), undefined)
  composer.key()
  await tick()
  assert.deepEqual(sent, [['/review Check the login page', []]])
})

test('choosing a skill that is not enabled enables it for the conversation, and sending waits for that', async () => {
  const sent: unknown[] = [], enabled: string[] = []
  let finish!: () => void
  const composer = fixture().mount('slash-enable', {
    skillCommands: [{ name: 'review', description: 'Review code' }, { name: 'report', description: 'Write reports', enableId: 'skill/report' }],
    onPrepareSkill: (command: { enableId: string }) => { enabled.push(command.enableId); return new Promise<void>(resolve => { finish = resolve }) },
    onSubmit: async (...args: unknown[]) => { sent.push(args) },
  })
  composer.focus()
  composer.text('/re')
  assert.deepEqual(composer.suggestions().props.commands.map((s: any) => s.name), ['report', 'review'], 'enabled or not, candidates sort the same way')
  composer.key({ key: 'ArrowDown' })
  composer.key()
  assert.deepEqual(enabled, [], 'an enabled skill needs no change')
  composer.text('/rep')
  composer.key()
  assert.equal(composer.input().props.value, '/report ')
  await tick()
  assert.deepEqual(enabled, ['skill/report'])
  composer.text('/report Weekly summary')
  composer.key()
  await tick()
  assert.equal(sent.length, 0, 'the message waits until the skill is enabled')
  finish()
  await tick()
  composer.key()
  await tick()
  assert.deepEqual(sent, [['/report Weekly summary', []]])
})

test('a failed skill enable is reported and keeps the draft instead of sending', async () => {
  const f = fixture()
  const sent: unknown[] = []
  const composer = f.mount('slash-enable-failed', {
    skillCommands: [{ name: 'report', description: '', enableId: 'skill/report' }],
    onPrepareSkill: async () => { throw new Error('Skill unavailable') },
    onSubmit: async (...args: unknown[]) => { sent.push(args) },
  })
  composer.focus()
  composer.text('/rep')
  composer.key()
  composer.text('/report now')
  composer.key()
  await tick()
  assert.deepEqual(sent, [])
  assert.equal(composer.input().props.value, '/report now')
  assert.equal(f.notifications.at(-1), 'Skill unavailable')
  composer.key()
  await tick()
  assert.deepEqual(sent, [['/report now', []]], 'the next send is not blocked by the earlier failure; the runtime explains if the skill is still unavailable')
})

test('choosing a skill that is not downloaded waits for the package, then completes its real command name', async () => {
  const f = fixture()
  const prepared: string[] = []
  let finish!: (name: string) => void
  const composer = f.mount('slash-download', {
    skillCommands: [{ name: 'Meeting notes', description: 'Summarise meetings', resolveId: 'skill/server/notes', enableId: 'skill/server/notes' }],
    onPrepareSkill: (command: { resolveId: string }) => { prepared.push(command.resolveId); return new Promise<string>(resolve => { finish = resolve }) },
  })
  composer.focus()
  composer.text('/meet')
  assert.deepEqual(composer.suggestions().props.commands.map((s: any) => s.name), ['Meeting notes'], 'the catalog name is searchable even with spaces')
  composer.key()
  assert.deepEqual(prepared, ['skill/server/notes'])
  assert.equal(composer.input().props.value, '/meet', 'nothing is inserted before the command name is known')
  assert.equal(composer.suggestions().props.resolving, 'skill/server/notes', 'the menu stays open and shows the download')
  composer.key()
  assert.deepEqual(prepared, ['skill/server/notes'], 'choosing again while downloading does nothing')
  finish('notes')
  await tick()
  assert.equal(composer.input().props.value, '/notes ')
  assert.equal(composer.suggestions(), undefined)

  const failed = f.mount('slash-download-failed', {
    skillCommands: [{ name: 'Meeting notes', description: '', resolveId: 'skill/server/notes' }],
    onPrepareSkill: async () => { throw new Error('Skill unavailable') },
  })
  failed.focus()
  failed.text('/meet')
  failed.key()
  await tick()
  assert.equal(failed.input().props.value, '/meet')
  assert.equal(f.notifications.at(-1), 'Skill unavailable')
  assert.equal(failed.suggestions().props.resolving, null, 'a failed download can be chosen again')
})

test('skill suggestions respect keyboard selection, Escape and IME composition', () => {
  const composer = fixture().mount('slash-keys', { skillCommands: [{ name: 'alpha', description: '' }, { name: 'beta', description: '' }] })
  composer.focus()
  composer.text('/')
  composer.key({ key: 'ArrowDown' })
  assert.equal(composer.suggestions().props.activeIndex, 1)
  assert.equal(composer.key({ nativeEvent: { isComposing: true } }), false)
  assert.equal(composer.input().props.value, '/')
  composer.key({ key: 'Tab' })
  assert.equal(composer.input().props.value, '/beta ')
  composer.text('/a')
  composer.key({ key: 'Escape' })
  assert.equal(composer.suggestions(), undefined)
  assert.equal(composer.input().props.value, '/a')
})

test('the skills menu can open slash selection without losing the existing draft', () => {
  let useSkill!: () => void
  const composer = fixture().mount('slash-from-menu', { skillCommands: [{ name: 'review', description: '' }], capabilityControl: (_close: unknown, use: () => void) => { useSkill = use; return null } })
  composer.text('Keep my existing request')
  composer.useSkill()
  useSkill()
  assert.equal(composer.input().props.value, '/ Keep my existing request')
  assert.ok(composer.suggestions())
  composer.key()
  assert.equal(composer.input().props.value, '/review Keep my existing request')
})

test('editing a queued message reuses the main input and restores the original draft and files after save', async () => {
  const f = fixture()
  const saved: unknown[][] = []
  const sent: unknown[] = []
  const composer = f.mount('queue-edit', { running: true, onSubmit: async (text: string) => { sent.push(text) }, onSaveQueuedMessage: async (...args: unknown[]) => { saved.push(args) } })
  const originalFile = { name: 'original.md', uri: 'file:///original.md' }
  composer.text('My next message')
  f.files([originalFile])
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  const queuedFile = { name: 'queued.md', path: '.monkeyai/uploads/attachment-a/queued.md', isImage: false }
  await composer.edit({ id: 'queued', text: 'Queued text', attachments: [queuedFile] })
  assert.equal(composer.inputs().length, 1)
  assert.equal(composer.input().props.value, 'Queued text')
  assert.deepEqual(composer.filenames(), ['queued.md'])
  assert.equal(composer.mainButtons().length, 1)
  assert.ok(composer.button('common.save'))
  assert.equal(composer.button('session.cancel'), undefined)
  composer.text('Edited text')
  const addedFile = { name: 'new.md', uri: 'file:///new.md' }
  f.files([addedFile])
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  composer.key()
  await tick()
  assert.deepEqual(saved.map(args => args.slice(0, 4)), [['queued', 'Edited text', [addedFile], [queuedFile.path]]])
  assert.equal(typeof saved[0][4], 'string')
  assert.deepEqual(sent, [])
  assert.equal(composer.input().props.value, 'My next message')
  assert.deepEqual(composer.filenames(), ['original.md'])
  assert.equal(drafts.peekDraft('queue-edit')?.editing, undefined)
})

test('failed edits survive switching conversations and Escape restores the original draft without stopping the turn', async () => {
  const f = fixture()
  let stopped = 0
  const props = { running: true, onCancel: async () => { stopped++ }, onSaveQueuedMessage: async () => { throw new Error('Message already sent') } }
  const composer = f.mount('queue-edit-reopen', props)
  composer.text('Original draft')
  await composer.edit({ id: 'queued', text: 'Queued text', attachments: [] })
  composer.text('Keep my edits')
  composer.key()
  await tick()
  assert.equal(composer.input().props.value, 'Keep my edits')
  assert.equal(composer.error(), 'Message already sent')
  const reopened = f.mount('queue-edit-reopen', props)
  assert.equal(reopened.input().props.value, 'Keep my edits')
  assert.ok(reopened.button('common.save'))
  reopened.key({ key: 'Escape' })
  await tick()
  assert.equal(reopened.input().props.value, 'Original draft')
  assert.equal(stopped, 0)
  reopened.key({ key: 'Escape' })
  await tick()
  assert.equal(stopped, 1)
  assert.equal(reopened.input().props.value, 'Original draft')
})

test('an empty attachment-only edit stays in save mode and cancellation restores the main draft', async () => {
  const f = fixture()
  const composer = f.mount('queue-edit-empty', { running: true, onSaveQueuedMessage: async () => {} })
  composer.text('Original')
  await composer.edit({ id: 'file', text: '', attachments: [{ path: '.monkeyai/uploads/attachment-a/file.md', name: 'file.md', isImage: false }] })
  assert.equal(composer.button('common.save').props.disabled, false)
  composer.button('composer.removeAttachment').props.onClick()
  assert.equal(composer.button('common.save').props.disabled, true)
  assert.equal(composer.button('session.cancel'), undefined)
  composer.button('session.queue.cancelEdit').props.onClick()
  await tick()
  assert.equal(composer.input().props.value, 'Original')
})

test('stop stays in the task status row while the primary button only sends or saves', async () => {
  const f = fixture()
  let stopped = 0
  const composer = f.mount('single-action', { running: true, onCancel: async () => { stopped++ }, onSaveQueuedMessage: async () => {} })
  assert.equal(composer.mainButtons().length, 1)
  assert.ok(composer.button('session.cancel'))
  assert.equal(composer.statusButtons()[0].props['aria-label'], 'session.cancel')
  assert.equal(composer.mainButtons()[0].props['aria-label'], 'session.queue.add')
  assert.equal(composer.mainButtons()[0].props.disabled, true)
  composer.text('Next task')
  assert.equal(composer.mainButtons().length, 1)
  assert.ok(composer.button('session.queue.add'))
  assert.equal(composer.statusButtons()[0].props['aria-label'], 'session.cancel')
  composer.key({ key: 'Escape' })
  await tick()
  assert.equal(stopped, 1)
  assert.equal(composer.input().props.value, 'Next task')
  await composer.edit({ id: 'q', text: 'Queued', attachments: [] })
  assert.equal(composer.mainButtons().length, 1)
  assert.ok(composer.button('common.save'))
  composer.button('session.cancel').props.onClick()
  await tick()
  assert.equal(stopped, 2)
  assert.equal(composer.input().props.value, 'Queued')
  composer.props.running = false
  assert.equal(composer.button('session.cancel'), undefined)
})

test('pending approvals and questions allow stopping by button or Escape while message submission stays blocked', async () => {
  for (const appearance of ['default', 'canvas']) for (const activity of ['awaitingApproval', 'awaitingInput']) {
    let stopped = 0
    const sent: string[] = []
    const composer = fixture().mount(`${appearance}-${activity}`, {
      appearance, activity, running: true, disabled: true, controlsDisabled: false,
      onCancel: async () => { stopped++ },
      onSubmit: async (text: string) => { sent.push(text) },
    })
    composer.text('Keep my next message')
    assert.equal(composer.button('session.queue.add').props.disabled, true)
    composer.key()
    await tick()
    assert.deepEqual(sent, [])
    assert.equal(composer.button('session.cancel').props.disabled, false)
    composer.button('session.cancel').props.onClick()
    await tick()
    assert.equal(stopped, 1)
    assert.equal(composer.key({ key: 'Escape' }), true)
    await tick()
    assert.equal(stopped, 2)
    assert.equal(composer.input().props.value, 'Keep my next message')
  }
})

test('the stop action remains outside a custom task progress slot and respects disconnection', async () => {
  const f = fixture()
  let stopped = 0
  const progress = jsx.jsx('div', { className: 'custom-progress', children: 'Current step' })
  const composer = f.mount('progress-stop', { running: true, activitySlot: progress, onCancel: async () => { stopped++ }, disabled: true })
  assert.equal(composer.statusButtons().length, 1)
  assert.equal(composer.button('session.cancel').props.disabled, true)
  assert.equal(elements(progress).some(node => node.props?.['aria-label'] === 'session.cancel'), false)
  assert.equal(composer.mainButtons()[0].props['aria-label'], 'session.queue.add')
  for (const activity of ['running', 'awaitingApproval', 'awaitingInput']) {
    Object.assign(composer.props, { activity, controlsDisabled: true })
    assert.equal(composer.button('session.cancel').props.disabled, true)
    assert.equal(composer.key({ key: 'Escape' }), false)
    await tick()
    assert.equal(stopped, 0)
  }
})

test('a late edit save cannot restore a cleared account draft', async () => {
  const f = fixture()
  let finish!: () => void
  const composer = f.mount('old-account:s', { onSaveQueuedMessage: () => new Promise<void>(resolve => { finish = resolve }) })
  composer.text('Private draft')
  await composer.edit({ id: 'q', text: 'Queued', attachments: [] })
  composer.key()
  assert.equal(composer.input().props.disabled, true)
  drafts.clearDrafts()
  finish()
  await tick()
  assert.equal(drafts.peekDraft('old-account:s'), undefined)
})

test('editing only opens after runtime confirmation and a rejected begin leaves the original draft intact', async () => {
  const f = fixture()
  let accept!: (message: protocol.QueuedMessage) => void
  const releases: unknown[][] = []
  const composer = f.mount('confirmed-edit', {
    onBeginQueuedEdit: () => new Promise<protocol.QueuedMessage>(resolve => { accept = resolve }),
    onCancelQueuedEdit: async (...args: unknown[]) => { releases.push(args) },
    onSaveQueuedMessage: async () => {},
  })
  composer.text('Original draft')
  const opening = composer.edit({ id: 'q', text: 'Stale queued content', attachments: [] })
  assert.equal(composer.input().props.value, 'Original draft')
  assert.equal(composer.input().props.disabled, true)
  assert.equal(drafts.peekDraft('confirmed-edit')?.editing, undefined)
  accept({ id: 'q', text: 'Latest queued content', attachments: [] })
  await opening
  assert.equal(composer.input().props.value, 'Latest queued content')
  assert.equal(typeof drafts.peekDraft('confirmed-edit')?.editing?.editId, 'string')
  composer.button('session.queue.cancelEdit').props.onClick()
  await tick()
  assert.equal(releases.length, 1)
  assert.equal(releases[0][0], 'q')
  assert.equal(composer.input().props.value, 'Original draft')
  composer.props.onBeginQueuedEdit = async () => { throw new Error('Message already submitting') }
  await composer.edit({ id: 'q', text: 'Old content', attachments: [] })
  assert.equal(composer.error(), 'Message already submitting')
  assert.equal(composer.input().props.value, 'Original draft')
  assert.equal(drafts.peekDraft('confirmed-edit')?.editing, undefined)
})

test('/compact runs the compaction callback instead of sending, and is refused while a turn runs', async () => {
  const calls: string[] = []
  const f = fixture()
  const commands = [{ name: 'compact', description: 'built in', builtin: true as const }, { name: 'review', description: 'skill' }]
  const composer = f.mount('compact', { skillCommands: commands, onSubmit: async (text: string) => { calls.push('send:' + text) }, onCompact: async () => { calls.push('compact') } })
  composer.text('/compact')
  assert.equal(composer.key(), true)
  await tick()
  assert.deepEqual(calls, ['compact'])
  assert.equal(composer.input().props.value, '', 'the command is consumed like a sent message')
  composer.text('/compact please')
  composer.key()
  await tick()
  assert.deepEqual(calls, ['compact', 'send:/compact please'], 'arguments make it an ordinary message for the engine')
  Object.assign(composer.props, { running: true })
  composer.text('/compact')
  composer.key()
  await tick()
  assert.deepEqual(calls, ['compact', 'send:/compact please'], 'compaction never enters the queue')
  assert.equal(composer.input().props.value, '/compact', 'the draft stays for after the stop')
  assert.equal(composer.error(), 'composer.compactBusy')
  // 没有压缩入口的输入框（新对话）照常把文本交给引擎
  const fresh = f.mount('fresh', { skillCommands: commands, onSubmit: async (text: string) => { calls.push('send:' + text) } })
  fresh.text('/compact')
  fresh.key()
  await tick()
  assert.equal(calls.at(-1), 'send:/compact')
})

test('the context pie opens a menu with the compaction action when a session can compact', async () => {
  const calls: string[] = []
  const composer = fixture().mount('context-menu', { context: { used: 10, size: 100 }, onCompact: async () => { calls.push('compact') } })
  const nodes = elements(composer.child('ContextUsage'))
  const item = nodes.find((node) => node.type === 'DropdownMenuItem')
  assert.equal(item.props.disabled, false)
  item.props.onClick()
  await tick()
  assert.deepEqual(calls, ['compact'])
  assert.ok(nodes.find((node) => node.type === 'TooltipContent'), 'usage details stay in the hover tooltip')
  assert.ok(elements(nodes.find((node) => node.type === 'TooltipTrigger')).some((node) => node.type === 'path'), 'the pie is still the trigger')
  const busy = fixture().mount('context-busy', { context: { used: 10, size: 100 }, running: true, onCompact: async () => {} })
  assert.equal(elements(busy.child('ContextUsage')).find((node) => node.type === 'DropdownMenuItem').props.disabled, true)
  const plain = fixture().mount('context-plain', { context: { used: 10, size: 100 } })
  assert.equal(elements(plain.child('ContextUsage')).find((node) => node.type === 'DropdownMenuItem'), undefined, 'new conversations have no compaction menu')
})

test('image attachments show thumbnails before sending: new files are read through the host and queued ones through the session', async () => {
  const f = fixture()
  f.files([{ name: 'shot.png', uri: 'file:///tmp/shot.png', size: 10 }, { name: 'notes.md', uri: 'file:///tmp/notes.md', size: 5 }])
  const composer = f.mount('images', { sessionId: 's1' })
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  assert.deepEqual(composer.filenames(), ['shot.png', 'notes.md'])
  assert.equal(composer.find('li').find((node) => node.props.title === 'shot.png').props.className, 'composer-file composer-file-image')
  assert.equal(composer.find('li').find((node) => node.props.title === 'notes.md').props.className, 'composer-file')
  assert.deepEqual(composer.find('AttachmentImage').map((node) => [node.props.name, node.props.variant, node.props.source]), [['shot.png', 'thumb', { kind: 'host', uri: 'file:///tmp/shot.png' }]], 'only images become thumbnails, read by the host when visible')
  const editing = f.mount('editing', { sessionId: 's1', running: true, onSaveQueuedMessage: async () => {} })
  await editing.edit({ id: 'q', text: 'Edit me', attachments: [{ name: 'a.png', path: '.monkeyai/uploads/attachment-1/1-a.png', isImage: true }, { name: 'b.txt', path: '.monkeyai/uploads/attachment-1/2-b.txt', isImage: false }] })
  assert.deepEqual(editing.filenames(), ['a.png', 'b.txt'])
  assert.deepEqual(editing.find('AttachmentImage').map((node) => node.props.source), [{ kind: 'workspace', sessionId: 's1', path: '.monkeyai/uploads/attachment-1/1-a.png', fileRef: undefined }], 'queued attachments already live in the workspace and are read through the session')
  // 新对话没有会话；排队附件不可能出现，本地文件仍走宿主
  const fresh = f.mount('fresh')
  fresh.button('composer.addAttachment').props.onClick()
  await tick()
  assert.deepEqual(fresh.find('AttachmentImage').map((node) => node.props.source), [{ kind: 'host', uri: 'file:///tmp/shot.png' }])
})

// 运行时返回的目录不带末尾斜杠；这里用斜杠标记目录只是为了写起来短
const files = (paths: string[]) => ({ entries: paths.map(path => path.endsWith('/') ? { path: path.slice(0, -1), kind: 'directory' as const } : { path, kind: 'file' as const }), indexed: paths.length, truncated: false })
const searchFor = (queries: string[], answer: (query: string) => ReturnType<typeof files>) => async (query: string) => { queries.push(query); return answer(query) }

test('typing @ opens file suggestions, Enter completes the chosen file without sending, and the next Enter sends the text as-is', async () => {
  const sent: unknown[] = []
  const queries: string[] = []
  const composer = fixture().mount('mention', {
    searchFiles: searchFor(queries, () => files(['src/app.ts', 'src/'])),
    onSubmit: async (...args: unknown[]) => { sent.push(args) },
  })
  composer.focus()
  composer.text('look at @')
  assert.ok(composer.mentions(), 'the menu opens before the search answers')
  await settle()
  assert.deepEqual(queries, [''])
  assert.deepEqual(composer.mentions().props.result.entries.map((entry: any) => [entry.path, entry.kind]), [['src/app.ts', 'file'], ['src', 'directory']])
  assert.equal(composer.input().props['aria-activedescendant'], 'skill-menu-0')
  composer.text('look at @ap')
  await settle()
  assert.deepEqual(queries, ['', 'ap'])
  assert.equal(composer.key(), true)
  assert.equal(composer.input().props.value, 'look at @src/app.ts ')
  assert.equal(sent.length, 0, 'the first Enter completes the mention')
  assert.equal(composer.mentions(), undefined)
  composer.key()
  await tick()
  assert.deepEqual(sent, [['look at @src/app.ts', []]])
})

test('choosing a directory keeps suggestions open inside it; Escape dismisses until the text changes; IME keys are ignored', async () => {
  const queries: string[] = []
  const composer = fixture().mount('mention-dir', { searchFiles: searchFor(queries, query => files(query === 'src/' ? ['src/app.ts'] : ['src/'])) })
  composer.focus()
  composer.text('@s')
  await settle()
  composer.key({ key: 'Tab' })
  assert.equal(composer.input().props.value, '@src/')
  await settle()
  assert.deepEqual(queries, ['s', 'src/'])
  assert.deepEqual(composer.mentions().props.result.entries.map((entry: any) => entry.path), ['src/app.ts'])
  assert.equal(composer.key({ key: 'Enter', nativeEvent: { isComposing: true } }), false)
  assert.equal(composer.input().props.value, '@src/')
  composer.key({ key: 'Escape' })
  assert.equal(composer.mentions(), undefined)
  assert.equal(composer.input().props.value, '@src/', 'Escape keeps the text')
  composer.text('@src/a')
  assert.ok(composer.mentions(), 'editing the text reopens the menu')
})

test('@ inside a word, an empty answer, or a composer without workspace search never blocks sending', async () => {
  const sent: unknown[] = []
  const plain = fixture().mount('mention-off', { onSubmit: async (...args: unknown[]) => { sent.push(args) } })
  plain.focus()
  plain.text('mail me@example.com @')
  assert.equal(plain.mentions(), undefined, 'no search, no menu')
  plain.key()
  await tick()
  // 复制一份再断言，免得 deepEqual 的类型收窄挡住后面的 push
  assert.deepEqual(sent.slice(), [['mail me@example.com @', []]])
  const searching = fixture().mount('mention-email', { searchFiles: searchFor([], () => files([])), onSubmit: async (...args: unknown[]) => { sent.push(args) } })
  searching.focus()
  searching.text('mail me@example')
  assert.equal(searching.mentions(), undefined, 'e-mail addresses do not open the menu')
  searching.text('see @nothing')
  await settle()
  assert.deepEqual(searching.mentions().props.result.entries, [])
  searching.key()
  await tick()
  assert.deepEqual(sent.at(-1), ['see @nothing', []], 'Enter with no matching file sends the message')
})

test('while the search is loading Enter waits instead of sending, and the actions menu starts a mention at the caret', async () => {
  const sent: unknown[] = []
  let answer!: (value: ReturnType<typeof files>) => void
  const composer = fixture().mount('mention-loading', { searchFiles: () => new Promise<ReturnType<typeof files>>(resolve => { answer = resolve }), onSubmit: async (...args: unknown[]) => { sent.push(args) } })
  composer.focus()
  composer.text('@ap')
  await settle()
  assert.equal(composer.mentions().props.loading, true)
  assert.equal(composer.key(), true)
  assert.equal(sent.length, 0, 'Enter is swallowed while loading')
  answer(files(['src/app.ts']))
  await tick()
  composer.key()
  assert.equal(composer.input().props.value, '@src/app.ts ')
  const other = fixture().mount('mention-menu', { searchFiles: searchFor([], () => files([])) })
  other.text('Check this')
  other.mention()
  assert.equal(other.input().props.value, 'Check this @')
  assert.ok(other.mentions())
  const withoutSearch = fixture().mount('mention-menu-off', {})
  assert.equal(withoutSearch.find('ComposerMenu')[0].props.onMention, undefined, 'no workspace search, no menu item')
})
