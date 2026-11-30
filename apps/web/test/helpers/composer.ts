/**
 * [INPUT]: 依赖真实输入框、输入历史与设计偏好解析、布局与文件传入 hook、底栏控件和草稿；样式含共用附件卡片并按实际导入顺序读取，React 与宿主可控。
 * [OUTPUT]: 提供可指定宿主、浏览器平台和多格式剪贴板的输入框行为驱动器、样式、元素遍历与异步等待工具。目标栏与文件类型图标在展示边界使用替身。
 * [POS]: composer 行为和布局测试共用的夹具，按测试隔离草稿与宿主回调。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import * as drafts from '../../src/features/sessions/drafts.ts'
import * as composerHistory from '../../src/features/sessions/composer-history.ts'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as errors from '../../src/shared/errors.ts'
import * as browserMentions from '../../src/features/sessions/browser-mentions.ts'
import * as mentionQuery from '../../src/features/sessions/mention-query.ts'
import * as mentionSearch from '../../src/features/sessions/mention-search.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const jsx = require('react/jsx-runtime')
const skillModule = { exports: {} }
const skillCode = ts.transpileModule(readFileSync(new URL('../../src/features/sessions/skill-commands.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
new Function('require', 'exports', 'module', skillCode)((name: string) => name === './capability-choices' ? require('../../src/widgets/capabilities/capability-choices.ts') : require(name), skillModule.exports, skillModule)
const code = ts.transpileModule(readFileSync(new URL('../../src/features/sessions/ConversationComposer.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
export const composerCss = ['composer-layout.css', 'attachment-card.css', 'composer.css'].map(name => readFileSync(new URL('../../src/shared/ui/' + name, import.meta.url), 'utf8')).join('\n')
const controlsCode = ts.transpileModule(readFileSync(new URL('../../src/features/sessions/ComposerControls.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const layoutCode = ts.transpileModule(readFileSync(new URL('../../src/features/sessions/useComposerLayout.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const fileTransferCode = ts.transpileModule(readFileSync(new URL('../../src/features/sessions/useComposerFileTransfer.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const queueActionsCode = ts.transpileModule(readFileSync(new URL('../../src/features/sessions/queue-actions.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
export const tick = () => new Promise((resolve) => setImmediate(resolve))
// @ 搜索有 100ms 防抖，等它发出请求并拿到结果
export const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 150)); await tick() }

// 驱动真实组件的输入/选择/提交回调；提示浮层和原生文件对话框作为宿主边界。
export function fixture({ platform = 'darwin', browserPlatform = '' } = {}) {
  // 草稿现在是模块级共享状态，每个夹具从干净状态开始
  drafts.clearDrafts()
  const notifications: string[] = []
  const queuedMessages = new Map<string, protocol.QueuedMessage>()
  let hooks: any[] = []
  let cursor = 0
  let files: unknown[] = []
  const drops: unknown[][] = []
  const pastes: unknown[][] = []
  let uploadAvailability = { remote: false, available: true }
  let remoteWindow = false
  const discarded: string[] = []
  let resolveDrop = async (_files: unknown[]) => files
  let resolvePaste = async (_files: unknown[]) => files
  const host: { kind: string; platform: string; pickFiles?: () => Promise<unknown[]>; resolveDroppedFiles?: (files: unknown[]) => Promise<unknown[]>; resolvePastedFiles?: (files: unknown[]) => Promise<unknown[]> } = {
    kind: 'electron', platform, pickFiles: async () => files,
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
    react: { useState, useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(), useId: () => 'skill-menu', useRef: (value: unknown) => useState({ current: value })[0], useEffect: () => {}, useLayoutEffect: () => {}, useImperativeHandle: (ref: { current: unknown } | undefined, create: () => unknown) => { if (ref) ref.current = create() } },
    'react/jsx-runtime': jsx,
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) },
    '@hugeicons/react': { HugeiconsIcon: 'Icon' },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/input-group': { InputGroup: 'div', InputGroupAddon: 'div', InputGroupTextarea: 'textarea' },
    '@monkeyai/ui/components/tooltip': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/components/dropdown-menu': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/components/spinner': { Spinner: 'Spinner' },
    '@/services/host': { host, windowTarget: () => remoteWindow ? { transport: 'relay' } : null },
    '@/services/acp/uploads': { clientUploads: { subscribe: () => () => {}, getSnapshot: () => uploadAvailability, discard: async (uri: string) => { discarded.push(uri) } } },
    '@/shared/errors': errors,
    '@/shared/notify-error': { notifyError: (error: unknown) => { if (!errors.isReportedError(error)) notifications.push(errors.errorMessage(error)) } },
    '@/shared/ui/composer.css': {},
    './GoalPanel': { GoalPanel: 'GoalPanel', GoalIcon: 'GoalIcon' },
    './ComposerMenu': { ComposerMenu: 'ComposerMenu' },
    './SkillCommandMenu': { SkillCommandMenu: 'SkillCommandMenu' },
    './FileMentionMenu': { FileMentionMenu: 'FileMentionMenu' },
    '@/services/browser': { browserMentions: async () => [] },
    './browser-mentions': browserMentions,
    './mention-query': mentionQuery,
    './mention-search': mentionSearch,
    './design-preference-history': require('../../src/features/sessions/design-preference-history.ts'),
    '@/entities/image-preview/BrowserAnnotationAttachment': { BrowserAnnotationAttachment: 'BrowserAnnotationAttachment' },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: 'AttachmentImage' },
    '@/shared/FileTypeIcon': { FileTypeIcon: 'FileTypeIcon' },
    './skill-commands': skillModule.exports,
    './drafts': drafts,
    './composer-history': composerHistory,
  }
  const load = (source: string) => {
    const module = { exports: {} as any }
    new Function('require', 'exports', 'module', 'navigator', source)((name: string) => {
      if (name === '@monkeyai/protocol') return protocol
      if (!(name in dependencies)) throw new Error('Unexpected dependency: ' + name)
      return dependencies[name]
    }, module.exports, module, { platform: browserPlatform })
    return module.exports
  }
  dependencies['./ComposerControls'] = load(controlsCode)
  dependencies['./useComposerLayout'] = load(layoutCode)
  dependencies['./useComposerFileTransfer'] = load(fileTransferCode)
  dependencies['./queue-actions'] = load(queueActionsCode)
  const module = { exports: load(code) }
  return {
    notifications,
    drops,
    pastes,
    discarded,
    uploads: (available: boolean) => { remoteWindow = true; uploadAvailability = { remote: true, available } },
    uploadsUnknown: () => { remoteWindow = true; uploadAvailability = { remote: false, available: true } },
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
        paste: (files: unknown[] = [], data: Record<string, string> = {}) => {
          const event = { clipboardData: { files, getData: (type: string) => data[type] ?? '' }, prevented: false, preventDefault() { this.prevented = true } }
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
            .filter((node) => node.props.className?.split(' ').includes('composer-file-name'))
            .map((node) => node.props.children),
        attachmentImages: () => nodes().filter((node) => node.type === 'AttachmentImage'),
        key: (options: Record<string, unknown> = {}) => {
          let prevented = false
          const field = nodes().find((node) => node.type === 'textarea')
          field.props.onKeyDown({
            key: 'Enter',
            keyCode: 13,
            shiftKey: false,
            ctrlKey: false,
            altKey: false,
            metaKey: false,
            currentTarget: { value: field.props.value, selectionStart: field.props.value.length, selectionEnd: field.props.value.length, ownerDocument: {} },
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

export function elements(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node || typeof node !== 'object' || !node.props) return []
  return [node, ...elements(node.props.children), ...elements(node.props.render)]
}

export function textContent(node: any): string {
  if (Array.isArray(node)) return node.map(textContent).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return node?.props ? textContent(node.props.children) : ''
}
