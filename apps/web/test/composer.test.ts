import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const jsx = require('react/jsx-runtime')
const code = ts.transpileModule(readFileSync(new URL('../src/features/sessions/ConversationComposer.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const tick = () => new Promise((resolve) => setImmediate(resolve))

// 驱动真实组件的输入/选择/提交回调；菜单和原生文件对话框作为宿主边界。
function fixture() {
  let hooks: any[] = []
  let cursor = 0
  let files: unknown[] = []
  const host: { kind: string; platform: string; pickFiles?: () => Promise<unknown[]> } = { kind: 'electron', platform: 'darwin', pickFiles: async () => files }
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
    react: { useState, useRef: (value: unknown) => useState({ current: value })[0], useEffect: () => {}, useLayoutEffect: () => {}, useImperativeHandle: () => {} },
    'react/jsx-runtime': jsx,
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) },
    '@hugeicons/react': { HugeiconsIcon: 'Icon' },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/components/tooltip': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/components/spinner': { Spinner: 'Spinner' },
    '@/services/host': { host },
    './composer.css': {},
  }
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)(
    (name: string) => {
      if (!(name in dependencies)) throw new Error('Unexpected dependency: ' + name)
      return dependencies[name]
    },
    module.exports,
    module,
  )
  return {
    removePicker: () => {
      delete host.pickFiles
    },
    files: (value: unknown[]) => {
      files = value
    },
    mount: (draftKey: string, extra: Record<string, unknown> = {}) => {
      const values: unknown[] = []
      const props = { draftKey, mode: 'auto', workspace: '/workspace', modelControl: null, onModeChange: () => {}, onSubmit: async () => {}, ...extra }
      const render = () => {
        hooks = values
        cursor = 0
        const wrapper = module.exports.ConversationComposer(props)
        return wrapper.type(wrapper.props)
      }
      const nodes = () => elements(render())
      return {
        props,
        activity: () => nodes().find((node) => node.props.role === 'status'),
        child: (name: string) => {
          const component = nodes().find((node) => typeof node.type === 'function' && node.type.name === name)
          hooks = []
          cursor = 0
          return component.type(component.props)
        },
        error: () => nodes().find((node) => node.props.role === 'alert')?.props.children,
        input: () => nodes().find((node) => node.type === 'textarea'),
        text: (text: string) =>
          nodes()
            .find((node) => node.type === 'textarea')
            .props.onChange({ target: { value: text } }),
        button: (label: string) => nodes().find((node) => node.type === 'button' && node.props['aria-label'] === label),
        filenames: () =>
          nodes()
            .filter((node) => node.props.className === 'composer-file-name')
            .map((node) => node.props.children),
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

test('composer activity follows running and approval states while preserving the next draft', () => {
  const composer = fixture().mount('activity', { running: true, activityDetail: 'Agent · Verify' })
  composer.text('Next message')
  assert.match(textContent(composer.activity()), /composer.activity.running/)
  assert.match(textContent(composer.activity()), /Agent · Verify/)
  Object.assign(composer.props, { activity: 'awaitingApproval' })
  assert.match(textContent(composer.activity()), /composer.activity.awaitingApproval/)
  assert.doesNotMatch(textContent(composer.activity()), /Agent · Verify/)
  assert.equal(composer.input().props.value, 'Next message')
  Object.assign(composer.props, { running: false, activity: undefined })
  assert.equal(composer.activity(), undefined)
})

test('permission choices are auto and full trust without silently changing an existing plan mode', () => {
  const changes: string[] = []
  const composer = fixture().mount('permission', { mode: 'plan', onModeChange: (mode: string) => changes.push(mode) })
  const nodes = elements(composer.child('PermissionControl'))
  assert.deepEqual(
    nodes.filter((node) => node.type === 'DropdownMenuRadioItem').map((node) => node.props.value),
    ['auto', 'bypassPermissions'],
  )
  assert.deepEqual(changes, [])
  assert.equal(nodes.find((node) => node.type === 'DropdownMenuRadioGroup').props.value, 'plan')
  nodes.find((node) => node.type === 'DropdownMenuRadioGroup').props.onValueChange('bypassPermissions')
  assert.deepEqual(changes, ['bypassPermissions'])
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
  assert.equal(running.input().props.value, 'Next message')
  assert.equal(sent.length, 2)
})
