import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as drafts from '../src/features/sessions/drafts.ts'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as errors from '../src/shared/errors.ts'
import * as mentionQuery from '../src/features/sessions/mention-query.ts'
import * as mentionSearch from '../src/features/sessions/mention-search.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const jsx = require('react/jsx-runtime')
const skillModule = { exports: {} }
const skillCode = ts.transpileModule(readFileSync(new URL('../src/features/sessions/skill-commands.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
new Function('require', 'exports', 'module', skillCode)((name: string) => name === './capability-choices' ? require('../src/widgets/capabilities/capability-choices.ts') : require(name), skillModule.exports, skillModule)
const code = ts.transpileModule(readFileSync(new URL('../src/features/sessions/ConversationComposer.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const composerCss = readFileSync(new URL('../src/features/sessions/composer.css', import.meta.url), 'utf8')
const tick = () => new Promise((resolve) => setImmediate(resolve))
// @ 搜索有 100ms 防抖，等它发出请求并拿到结果
const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 150)); await tick() }

// 驱动真实组件的输入/选择/提交回调；提示浮层和原生文件对话框作为宿主边界。
function fixture() {
  // 草稿现在是模块级共享状态，每个夹具从干净状态开始
  drafts.clearDrafts()
  const notifications: string[] = []
  const queuedMessages = new Map<string, protocol.QueuedMessage>()
  let hooks: any[] = []
  let cursor = 0
  let files: unknown[] = []
  const drops: unknown[][] = []
  const pastes: unknown[][] = []
  let resolveDrop = async (_files: unknown[]) => files
  let resolvePaste = async (_files: unknown[]) => files
  const host: { kind: string; platform: string; pickFiles?: () => Promise<unknown[]>; resolveDroppedFiles?: (files: unknown[]) => Promise<unknown[]>; resolvePastedFiles?: (files: unknown[]) => Promise<unknown[]> } = {
    kind: 'electron', platform: 'darwin', pickFiles: async () => files,
    resolveDroppedFiles: async (values) => { drops.push(values); return resolveDrop(values) },
    resolvePastedFiles: async (values) => { pastes.push(values); return resolvePaste(values) },
  }
  const useState = (initial: any) => {
    const index = cursor++
    const values = hooks
    if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial
    return [
      values[index],
      (value: any) => {
        values[index] = typeof value === 'function' ? value(values[index]) : value
      },
    ]
  }
  const dependencies: Record<string, unknown> = {
    react: { useState, useId: () => 'skill-menu', useRef: (value: unknown) => useState({ current: value })[0], useEffect: () => {}, useLayoutEffect: () => {}, useImperativeHandle: (ref: { current: unknown } | undefined, create: () => unknown) => { if (ref) ref.current = create() } },
    'react/jsx-runtime': jsx,
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) },
    '@hugeicons/react': { HugeiconsIcon: 'Icon' },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/input-group': { InputGroup: 'div', InputGroupAddon: 'div', InputGroupTextarea: 'textarea' },
    '@monkeyai/ui/components/tooltip': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/components/dropdown-menu': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/components/spinner': { Spinner: 'Spinner' },
    '@/services/host': { host },
    '@/shared/errors': errors,
    '@/shared/notify-error': { notifyError: (error: unknown) => { if (!errors.isReportedError(error)) notifications.push(errors.errorMessage(error)) } },
    './composer.css': {},
    './ComposerMenu': { ComposerMenu: 'ComposerMenu' },
    './SkillCommandMenu': { SkillCommandMenu: 'SkillCommandMenu' },
    './FileMentionMenu': { FileMentionMenu: 'FileMentionMenu' },
    './mention-query': mentionQuery,
    './mention-search': mentionSearch,
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: 'AttachmentImage' },
    './skill-commands': skillModule.exports,
    './drafts': drafts,
  }
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)(
    (name: string) => {
      if (name === '@monkeyai/protocol') return protocol
      if (!(name in dependencies)) throw new Error('Unexpected dependency: ' + name)
      return dependencies[name]
    },
    module.exports,
    module,
  )
  return {
    notifications,
    drops,
    pastes,
    resolver: (value: typeof resolveDrop) => { resolveDrop = value },
    pasteResolver: (value: typeof resolvePaste) => { resolvePaste = value },
    removePasteResolver: () => { delete host.resolvePastedFiles },
    hostKind: (value: string) => { host.kind = value },
    removeDropResolver: () => { delete host.resolveDroppedFiles },
    removePicker: () => {
      delete host.pickFiles
    },
    files: (value: unknown[]) => {
      files = value
    },
    mount: (draftKey: string, extra: Record<string, unknown> = {}) => {
      const values: unknown[] = []
      const props: Record<string, any> = { ref: { current: null }, draftKey, mode: 'auto', workspace: '/workspace', modelControl: null, onModeChange: () => {}, onSubmit: async () => {}, onBeginQueuedEdit: async (id: string) => queuedMessages.get(id), onCancelQueuedEdit: async () => {}, ...extra }
      const render = () => {
        hooks = values
        cursor = 0
        const wrapper = module.exports.ConversationComposer(props)
        return wrapper.type(wrapper.props)
      }
      const nodes = () => elements(render())
      return {
        props,
        edit: async (message: protocol.QueuedMessage) => { queuedMessages.set(message.id, message); nodes(); await props.ref.current.editQueuedMessage(message) },
        mainButtons: () => nodes().filter(node => node.type === 'button' && node.props.className === 'composer-send'),
        find: (type: string) => nodes().filter(node => node.type === type),
        statusButtons: () => elements(nodes().find(node => node.props.className === 'composer-status')).filter(node => node.type === 'button'),
        inputs: () => nodes().filter(node => node.type === 'textarea'),
        useSkill: () => {
          nodes().find(node => node.type === 'ComposerMenu').props.children(() => {})
        },
        suggestions: () => nodes().find(node => node.type === 'SkillCommandMenu'),
        mentions: () => nodes().find(node => node.type === 'FileMentionMenu'),
        mention: () => nodes().find(node => node.type === 'ComposerMenu').props.onMention?.(() => {}),
        focus: () => nodes().find(node => node.type === 'textarea').props.onFocus(),
        dragging: () => nodes().find((node) => node.props.className === 'conversation-composer').props['data-dragging-files'],
        drag: (kind: string, values: unknown[] = [], types = ['Files']) => {
          const event = { dataTransfer: { types, files: values, dropEffect: '' }, prevented: false, stopped: false,
            preventDefault() { this.prevented = true }, stopPropagation() { this.stopped = true } }
          nodes().find((node) => node.props.className === 'conversation-composer').props[kind](event)
          return event
        },
        activity: () => nodes().find((node) => node.props.role === 'status'),
        child: (name: string) => {
          const component = nodes().find((node) => typeof node.type === 'function' && node.type.name === name)
          hooks = []
          cursor = 0
          return component.type(component.props)
        },
        error: () => notifications.at(-1),
        inlineError: () => nodes().find((node) => node.props.role === 'alert')?.props.children,
        input: () => nodes().find((node) => node.type === 'textarea'),
        paste: (files: unknown[] = []) => {
          const event = { clipboardData: { files }, prevented: false, preventDefault() { this.prevented = true } }
          nodes().find((node) => node.type === 'textarea').props.onPaste(event)
          return event
        },
        text: (text: string) =>
          nodes()
            .find((node) => node.type === 'textarea')
            .props.onChange({ target: { value: text, selectionStart: text.length, selectionEnd: text.length } }),
        button: (label: string) => {
          const rendered = nodes().find((node) => node.type === 'button' && node.props['aria-label'] === label)
          if (rendered || label !== 'composer.addAttachment') return rendered
          const menu = nodes().find(node => node.type === 'ComposerMenu')
          return { props: { onClick: menu.props.onAddFiles, disabled: menu.props.filesDisabled } }
        },
        filenames: () =>
          nodes()
            .filter((node) => node.props.className === 'composer-file-name')
            .map((node) => node.props.children),
        attachmentImages: () => nodes().filter((node) => node.type === 'AttachmentImage'),
        key: (options: Record<string, unknown> = {}) => {
          let prevented = false
          nodes()
            .find((node) => node.type === 'textarea')
            .props.onKeyDown({
              key: 'Enter',
              keyCode: 13,
              shiftKey: false,
              nativeEvent: {},
              preventDefault: () => {
                prevented = true
              },
              ...options,
            })
          return prevented
        },
      }
    },
  }
}

function elements(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node || typeof node !== 'object' || !node.props) return []
  return [node, ...elements(node.props.children), ...elements(node.props.render)]
}

function textContent(node: any): string {
  if (Array.isArray(node)) return node.map(textContent).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return node?.props ? textContent(node.props.children) : ''
}

test('image attachments match the add control without visible metadata', () => {
  assert.match(composerCss, /\.composer-file-image\s*\{[^}]*width:\s*var\(--composer-attachment-size, 36px\)[^}]*height:\s*var\(--composer-attachment-size, 36px\)/s)
  assert.match(composerCss, /\.composer-file-image > \.composer-file-size\s*\{\s*display:\s*none/)
  assert.match(composerCss, /\.composer-file-image > \.composer-file-remove\s*\{[^}]*top:\s*2px[^}]*right:\s*2px[^}]*width:\s*16px[^}]*height:\s*16px/s)
  assert.match(composerCss, /\[data-canvas-layout\] \.composer-attachments\s*\{\s*padding:\s*16px 56px 0 64px/)
})

test('canvas attachment is compact and aligned to the text inset', () => {
  assert.match(composerCss, /--composer-attachment-size:\s*36px/)
  assert.match(composerCss, /left:\s*var\(--composer-canvas-inset\)/)
  assert.match(composerCss, /padding:\s*calc\(var\(--composer-canvas-inset\) \+ var\(--composer-attachment-size\) \+ 12px\) var\(--composer-canvas-inset\)/)
  assert.match(composerCss, /\[data-canvas-layout\]:has\(\.composer-attachments\) \.composer-input\s*\{\s*padding-top:\s*var\(--composer-canvas-inset\)/)
  const homeCss = readFileSync(new URL('../src/pages/home.css', import.meta.url), 'utf8')
  assert.doesNotMatch(homeCss, /\.new-session-entry \.composer-input\s*\{[^}]*padding:/)
})

test('canvas composers do not clip file and skill suggestions', () => {
  assert.match(composerCss, /\[data-canvas-layout\] \.composer-frame\s*\{[^}]*overflow:\s*visible/s)
  assert.match(composerCss, /\[data-expanded\] \.composer-frame\s*\{[^}]*overflow:\s*hidden/s)
})

test('composer actions and hints share the input text inset', () => {
  assert.match(composerCss, /\.composer-options\s*\{[^}]*padding-left:\s*0/)
  assert.match(composerCss, /\.composer-footnote\s*\{[^}]*padding:\s*9px 10px 0/)
  assert.match(composerCss, /\[data-canvas-layout\] \.composer-toolbar\s*\{[^}]*padding:\s*0 var\(--composer-canvas-inset\) 8px/)
})

test('expand control stays in the top-right of every composer', () => {
  const expand = composerCss.match(/\.composer-expand\s*\{[^}]*\}/s)
  assert.ok(expand)
  assert.match(expand[0], /position:\s*absolute/)
  assert.match(expand[0], /top:\s*8px/)
  assert.match(expand[0], /right:\s*8px/)
  assert.doesNotMatch(composerCss, /\[data-canvas-layout\]\s+\.composer-expand\s*\{[^}]*position:\s*absolute/s)
})

test('canvas composers keep the labeled more-actions trigger at every width', () => {
  assert.doesNotMatch(composerCss, /\[data-canvas-layout\]\s+\.composer-options-(?:icon|label|chevron)/)
  assert.match(composerCss, /\.conversation-composer:not\(\[data-canvas-layout\]\) \.composer-options-label/)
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

test('all composer variants preserve actions while new tasks and design promote attachments', () => {
  const f = fixture()
  const searchFiles = async () => ({ entries: [], indexed: 0, truncated: false })
  for (const newSession of [true, false]) {
    for (const appearance of ['default', 'canvas', 'video'] as const) {
      const composer = f.mount(`${appearance}-${newSession}`, { appearance, newSession, searchFiles })
      const menu = composer.find('ComposerMenu')[0]
      const standaloneAttachments = composer.find('button').filter((node: any) => node.props['aria-label'] === 'composer.addAttachment')
      const promotesAttachments = newSession || appearance !== 'default'
      assert.equal(menu.props.side, 'top', `${appearance} menus open above the bottom toolbar`)
      assert.equal(typeof menu.props.onMention, 'function', `${appearance} keeps file references`)
      assert.equal(typeof menu.props.onAddFiles, promotesAttachments ? 'undefined' : 'function', `${appearance} attachment menu placement`)
      assert.equal(standaloneAttachments.length, promotesAttachments ? 1 : 0, `${appearance} standalone attachment placement`)
      const root = composer.find('div').find((node: any) => node.props.className === 'conversation-composer')
      assert.equal(Boolean(root.props['data-canvas-layout']), promotesAttachments)
      assert.equal(composer.inputs().length, 1)
      assert.equal(composer.mainButtons().length, 1)
      assert.ok(composer.button('composer.expandInput'), `${appearance} newSession=${newSession} 也要有展开入口`)
    }
  }

  // 四种变体都能展开成浮层：按钮换成收起、出现遮罩，点遮罩就收回去。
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

test('permission clicks toggle auto and full trust, wait for the current mode, and respect disabled controls', async () => {
  const changes: string[] = []
  const composer = fixture().mount('permission', { mode: 'plan', onModeChange: (mode: string) => changes.push(mode) })
  const button = () => elements(composer.child('PermissionControl')).find((node) => node.type === 'button')
  assert.deepEqual([...changes], [])
  assert.equal(button().props['data-mode'], 'plan')
  button().props.onClick()
  assert.deepEqual([...changes], ['auto'])
  assert.equal(button().props['data-mode'], 'plan', 'the displayed mode waits for acknowledgement')
  composer.props.mode = 'auto'
  assert.match(button().props['aria-label'], /mode.auto/)
  assert.match(textContent(composer.child('PermissionControl')), /composer.modeHelp.bypassPermissions/)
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
  // 新对话创建中还没有会话可切，仍然禁用
  const creating = fixture().mount('permission-creating', { mode: 'auto', newSession: true, onSubmit: () => new Promise<void>(() => {}), onModeChange: (mode: string) => changes.push(mode) })
  creating.text('New task')
  assert.equal(creating.key(), true)
  await tick()
  assert.equal(elements(creating.child('PermissionControl')).find((node) => node.type === 'button').props.disabled, true)
})

test('context uses a ring in the toolbar and retains exact usage in its tooltip', () => {
  const composer = fixture().mount('context', { context: { used: 62000, size: 200000 } })
  const nodes = elements(composer.child('ContextUsage'))
  const trigger = nodes.find((node) => node.type === 'TooltipTrigger')
  assert.equal(textContent(trigger).trim(), '')
  assert.equal(elements(trigger).filter((node) => node.type === 'circle')[1].props.strokeDasharray, '31 100')
  const detail = textContent(nodes.find((node) => node.type === 'TooltipContent'))
  assert.match(detail, /62,000/)
  assert.match(detail, /200,000/)
  assert.match(detail, /31%/)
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
  const permission = elements(composer.child('PermissionControl')).find(node => node.type === 'button')
  permission.props.onClick()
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

test('the stop action remains outside a custom task progress slot and respects disconnection', async () => {
  const f = fixture()
  const progress = jsx.jsx('div', { className: 'custom-progress', children: 'Current step' })
  const composer = f.mount('progress-stop', { running: true, activitySlot: progress, onCancel: async () => {}, disabled: true })
  assert.equal(composer.statusButtons().length, 1)
  assert.equal(composer.button('session.cancel').props.disabled, true)
  assert.equal(elements(progress).some(node => node.props?.['aria-label'] === 'session.cancel'), false)
  assert.equal(composer.mainButtons()[0].props['aria-label'], 'session.queue.add')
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

test('the context ring opens a menu with the compaction action when a session can compact', async () => {
  const calls: string[] = []
  const composer = fixture().mount('context-menu', { context: { used: 10, size: 100 }, onCompact: async () => { calls.push('compact') } })
  const nodes = elements(composer.child('ContextUsage'))
  const item = nodes.find((node) => node.type === 'DropdownMenuItem')
  assert.equal(item.props.disabled, false)
  item.props.onClick()
  await tick()
  assert.deepEqual(calls, ['compact'])
  assert.ok(nodes.find((node) => node.type === 'TooltipContent'), 'usage details stay in the hover tooltip')
  assert.equal(elements(nodes.find((node) => node.type === 'TooltipTrigger')).filter((node) => node.type === 'circle').length, 2, 'the ring is still the trigger')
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
  assert.deepEqual(editing.find('AttachmentImage').map((node) => node.props.source), [{ kind: 'workspace', sessionId: 's1', path: '.monkeyai/uploads/attachment-1/1-a.png' }], 'queued attachments already live in the workspace and are read through the session')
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
