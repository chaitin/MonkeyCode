/**
 * [INPUT]: 真实会话页、设计资源选择器、含摘要开关的设置投影和可控的会话与画布边界。
 * [OUTPUT]: 验证未定类型及所有设计类型的选择、清除和发送一致；切出后不附加或写回偏好，重开后恢复选择；旧设计会话沿用身份回退规则。
 * [POS]: 会话页设计配置入口的交互回归，不连接运行时。
 * 排队消息编辑仅借用用户正文，保存时沿用入队时的偏好原文。
 * 资源计数使用只读替身，真实选择汇总由 composer-resource-count 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createInstance } from 'i18next'
import { DESIGN_TYPES } from '@monkeyai/protocol'
import zh from '../src/shared/i18n/locales/zh-CN.ts'
import en from '../src/shared/i18n/locales/en-US.ts'
import { fixture as composerFixture, tick } from './helpers/composer.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

for (const [language, locale] of [['zh-CN', zh], ['en-US', en]] as const) test(`${language} 未定类型和已定类型的设计偏好随消息发送，清除及切出只影响后续消息`, async t => {
  const dom = createMarkdownDom()
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: window.localStorage })
  const { createRoot } = await import('react-dom/client')
  const i18n = createInstance()
  await i18n.init({ lng: language, resources: { [language]: { translation: locale } }, interpolation: { escapeValue: false } })
  const view: Record<string, any> = {
    id: 's', cwd: '/w', expertId: '', status: 'idle', mode: 'auto',
    messages: [], files: [], tasks: [], plan: [], toolCalls: {}, newerCursor: null,
  }
  const calls: unknown[][] = []
  const sent: string[] = []
  const sessions = {
    views: { s: view }, sessions: [{ id: 's' }], ready: true,
    open: async () => {}, acknowledge() {}, queue: async () => {},
    send: async (_id: string, text: string) => { sent.push(text) },
    designCatalog: async () => ({ styles: [], designSystems: [] }),
    setExpert: async (_id: string, expertId: string) => {
      view.expertId = expertId
      if (expertId === 'monkeyai-design') view.design ??= { localDesignPath: '.design/s' }
    },
    designStyleDecision: async (...args: unknown[]) => { calls.push(['style', ...args]) },
    designSystemSet: async (...args: unknown[]) => { calls.push(['system', ...args]) },
  }
  const canvas = { selected: {}, documents: {}, setAgentBusyNodes() {}, syncSelection: async () => {} }
  const useCanvas = Object.assign((select: (state: typeof canvas) => unknown) => select(canvas), { getState: () => canvas })
  const empty = () => null
  let composer: any
  const dependencies: Record<string, unknown> = {
    'markstream-react': await import('markstream-react'),
    'react-i18next': { useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) },
    'react-router': { useLocation: () => ({ search: '' }), useNavigate: () => () => {}, useParams: () => ({ id: 's' }) },
    '@hugeicons/react': { HugeiconsIcon: empty },
    '@hugeicons/core-free-icons': {},
    '@/services/design': { designCall: async () => { throw new Error('preview URL already has a token') } },
    '@/services/host': { host: { kind: 'electron', browser: {} }, windowTarget: () => undefined },
    '@/features/sessions/store': { useSessions: Object.assign((select: (state: typeof sessions) => unknown) => select(sessions), { getState: () => sessions }) },
    '@/entities/design-canvas/store': { useDesignCanvas: useCanvas },
    '@/features/settings/store': { useSettings: (select: (state: any) => unknown) => select({ config: { models: { all: [] }, display: { tool_use_summaries: true } }, load: async () => {} }) },
    '@/features/projects/store': { useProjects: (select: (state: any) => unknown) => select({ projects: [] }) },
    '@/entities/account/store': { useAuth: (select: (state: any) => unknown) => select({ account: { id: 'account' } }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ panels: [], restore() {}, scope: { accountId: '', sessionId: 's' }, view: { navigation: null } }) },
    '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/shared/prefs/store': { usePrefs: (select: (state: any) => unknown) => select({ designChatSide: 'right', designChatWidth: 420, update() {} }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ total: 0 }) },
    '@/widgets/capabilities/usePrepareSkillCommand': { usePrepareSkillCommand: () => async () => {} },
    '@/features/sessions/ConversationComposer': { ConversationComposer: (props: any) => { composer = props; return React.createElement('div', null, props.designControls) } },
    '@/features/workspace/WorkspaceChatDock': { WorkspaceChatDock: ({ children }: any) => React.createElement('div', null, children) },
    '@/pages/SessionTools': { SessionTools: empty },
    './audio-extraction': { extractAudioFromVideo: empty },
  }
  for (const [path, name] of [
    ['shared/layout/PageHeader', 'PageHeader'],
    ['widgets/session-controls/SessionControls', 'SessionControls'],
    ['widgets/capabilities/ConversationCapabilities', 'ConversationCapabilities'],
    ['features/sessions/SessionHeader', 'SessionHeader'],
    ['features/sessions/ConversationOutline', 'ConversationOutline'],
    ['features/sessions/PendingMessages', 'PendingMessages'],
    ['features/sessions/DisconnectedBanner', 'DisconnectedBanner'],
    ['features/sessions/TranscriptView', 'TranscriptView'],
    ['features/sessions/SubagentDialog', 'SubagentDialog'],
  ]) dependencies['@/' + path] = { [name]: empty }
  const loader = createSourceLoader(dependencies)
  const { SessionPage } = loader.load(loader.source('pages/SessionPage.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
    dom.close()
  })
  const render = () => React.act(async () => root.render(React.createElement(SessionPage)))
  const resources = () => Array.from(container.querySelectorAll('button.design-resource-trigger')).map(button => button.getAttribute('aria-label'))
  await render()
  assert.deepEqual(resources(), [])
  await React.act(async () => { composer.expertControl.props.onSelect('monkeyai-design') })
  await render()
  assert.deepEqual(resources(), [i18n.t('design.resource.style'), i18n.t('design.resource.system')])
  const style = { ref: { kind: 'style', id: 'image-poster-neon-cyber' }, name: 'Neon', description: 'Neon poster', previewUrl: 'https://hub.example.com/neon.png?token=test' }
  const system = { ref: { kind: 'design-system', id: 'apple' }, name: 'Apple', description: '', colors: ['#111111', '#eeeeee', '#ffcc00'] }
  for (const designType of [undefined, ...DESIGN_TYPES]) {
    view.design.designType = designType
    await render()
    assert.equal(resources().length, 2, String(designType))
    const [stylePicker] = composer.designControls.props.children
    assert.equal(stylePicker.props.disabled, false)
    await React.act(async () => { stylePicker.props.onSelect(style) })
    assert.deepEqual(calls.at(-1), ['style', 's', 'selected', style.ref])
    await React.act(async () => { composer.designControls.props.children[1].props.onSelect(system) })
    assert.deepEqual(calls.at(-1), ['system', 's', system.ref])
    const [selectedStyle, selectedSystem] = composer.designControls.props.children
    assert.equal(selectedStyle.props.selected.ref.id, style.ref.id)
    assert.equal(selectedSystem.props.selected.ref.id, system.ref.id)
    assert.equal(container.querySelectorAll('.design-resource-picker[data-selected]').length, 2)
    assert.equal(container.querySelector('.design-resource-selected-preview')?.getAttribute('src'), style.previewUrl)
    assert.equal(container.querySelectorAll('.design-resource-selected-colors i').length, 3)
    await React.act(async () => { await composer.onSubmit('好好设计一下', []) })
    const both = sent.at(-1)!
    assert.match(both, /Neon/, String(designType))
    assert.match(both, /Apple/, String(designType))
    assert.ok(both.startsWith('好好设计一下\n\n' + i18n.t('design.preference.header').trimEnd() + '\n'))
    await React.act(async () => { selectedStyle.props.onSelect(null) })
    assert.deepEqual(calls.at(-1), ['style', 's', 'skipped', undefined])
    await React.act(async () => { await composer.onSubmit('只保留设计系统', []) })
    assert.match(sent.at(-1)!, /Apple/)
    assert.doesNotMatch(sent.at(-1)!, /Neon/)
    await React.act(async () => { composer.designControls.props.children[1].props.onSelect(null) })
    assert.deepEqual(calls.at(-1), ['system', 's', undefined])
    assert.equal(container.querySelectorAll('.design-resource-picker[data-selected]').length, 0)
    assert.equal(container.querySelector('.design-resource-selected-preview'), null)
    assert.equal(container.querySelector('.design-resource-selected-colors'), null)
    await React.act(async () => { await composer.onSubmit('清空偏好', []) })
    assert.equal(sent.at(-1), '清空偏好')
    assert.equal(sent.at(-3), both, '清除选择不回填历史消息')
  }
  await React.act(async () => { composer.designControls.props.children[0].props.onSelect(style) })
  await React.act(async () => { composer.designControls.props.children[1].props.onSelect(system) })
  await React.act(async () => { composer.expertControl.props.onSelect('') })
  await render()
  assert.deepEqual(resources(), [])
  assert.ok(view.design, '切回通用助理仍保留任务画布')
  const beforeGeneralSend = calls.length
  await React.act(async () => { await composer.onSubmit('普通消息', []) })
  assert.equal(sent.at(-1), '普通消息', '隐藏的设计偏好不再附加到普通消息')
  assert.equal(calls.length, beforeGeneralSend, '普通消息不隐式写回设计偏好')
  delete view.expertId
  await render()
  assert.equal(resources().length, 2, '缺少专家身份的旧设计会话保留偏好入口')
  await React.act(async () => { await composer.onSubmit('旧设计任务继续', []) })
  assert.match(sent.at(-1)!, /Neon/)
  assert.match(sent.at(-1)!, /Apple/)
  view.configurationRevision = 1
  await render()
  assert.deepEqual(resources(), [], '已确认新配置的普通专家不沿用旧设计标记')
  const beforeConfirmedGeneralSend = calls.length
  await React.act(async () => { await composer.onSubmit('已确认普通专家', []) })
  assert.equal(sent.at(-1), '已确认普通专家')
  assert.equal(calls.length, beforeConfirmedGeneralSend)

  view.expertId = 'monkeyai-design'
  view.design.designType = undefined
  await React.act(async () => root.render(null))
  await render()
  assert.equal(container.querySelectorAll('.design-resource-picker[data-selected]').length, 2, '重开后恢复本会话的选择')
  await React.act(async () => { await composer.onSubmit('重开后继续', []) })
  assert.match(sent.at(-1)!, /Neon/)
  assert.match(sent.at(-1)!, /Apple/)
})


test('重新编辑排队消息可改正文，原偏好和附件仍随同一消息保存', async () => {
  const f = composerFixture()
  const saved: unknown[][] = []
  const composer = f.mount('queued-preference-history', { running: true, onSaveQueuedMessage: async (...args: unknown[]) => { saved.push(args) } })
  const suffix = '\n\nデザイン設定:\nビジュアルスタイル「Sumi」。'
  const file = { name: '原稿.pdf', path: '/uploads/原稿.pdf', isImage: false }
  composer.text('留给下一条的草稿')

  for (const body of ['旧正文', '']) {
    await composer.edit({ id: 'queued', text: body + suffix, attachments: [file] })
    assert.equal(composer.input().props.value, body)
    assert.deepEqual(composer.filenames(), [file.name])
    composer.text('改过的正文')
    composer.key()
    await tick()
    assert.deepEqual(saved.at(-1)?.slice(0, 4), ['queued', '改过的正文' + suffix, [], [file.path]])
    assert.equal(composer.input().props.value, '留给下一条的草稿')
  }

  const confirmation = '選択されたデザインスタイル「Sumi」。'
  await composer.edit({ id: 'standalone', text: confirmation, attachments: [] })
  assert.equal(composer.input().props.value, confirmation)
  composer.key({ key: 'Escape' })
  await tick()
  assert.equal(composer.input().props.value, '留给下一条的草稿')
  assert.equal(saved.length, 2)
})
