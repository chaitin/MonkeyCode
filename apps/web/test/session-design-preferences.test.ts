/**
 * [INPUT]: 真实会话页、设计资源选择器和可控的会话与画布边界。
 * [OUTPUT]: 验证切入设计专家立即显示两类偏好，未定类型及所有设计类型可选择/清除并保留预览标记、风格缩略图和系统色板，切出隐藏而保留画布，并沿用旧设计会话的身份回退规则。
 * [POS]: 会话页设计配置入口的交互回归，不连接运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('切入设计专家后立即显示偏好入口，所有类型均可选择和清除，切出隐藏', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const view: Record<string, any> = {
    id: 's', cwd: '/w', expertId: '', status: 'idle', mode: 'auto',
    messages: [], tasks: [], plan: [], toolCalls: {}, newerCursor: null,
  }
  const calls: unknown[][] = []
  const sessions = {
    views: { s: view }, sessions: [{ id: 's' }], ready: true,
    open: async () => {}, acknowledge() {}, queue: async () => {},
    designCatalog: async () => ({ styles: [], designSystems: [] }),
    setExpert: async (_id: string, expertId: string) => {
      view.expertId = expertId
      if (expertId === 'monkeyai-design') view.design ??= { localDesignPath: '.design/s' }
    },
    designStyleDecision: async (...args: unknown[]) => { calls.push(['style', ...args]) },
    designSystemSet: async (...args: unknown[]) => { calls.push(['system', ...args]) },
  }
  const canvas = { selected: {}, documents: {}, setAgentBusyNodes() {} }
  const useCanvas = Object.assign((select: (state: typeof canvas) => unknown) => select(canvas), { getState: () => canvas })
  const empty = () => null
  let composer: any
  const dependencies: Record<string, unknown> = {
    'markstream-react': await import('markstream-react'),
    'react-i18next': fakeTranslation(),
    'react-router': { useNavigate: () => () => {}, useParams: () => ({ id: 's' }) },
    '@hugeicons/react': { HugeiconsIcon: empty },
    '@hugeicons/core-free-icons': {},
    '@/services/design': { designCall: async () => { throw new Error('preview URL already has a token') } },
    '@/services/host': { host: { kind: 'electron', browser: {} }, windowTarget: () => undefined },
    '@/features/sessions/store': { useSessions: (select: (state: typeof sessions) => unknown) => select(sessions) },
    '@/entities/design-canvas/store': { useDesignCanvas: useCanvas },
    '@/features/settings/store': { useSettings: (select: (state: any) => unknown) => select({ config: { models: { all: [] } }, load: async () => {} }) },
    '@/features/projects/store': { useProjects: (select: (state: any) => unknown) => select({ projects: [] }) },
    '@/entities/account/store': { useAuth: (select: (state: any) => unknown) => select({ account: { id: 'account' } }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ panels: [], restore() {}, scope: { accountId: '', sessionId: 's' }, view: { navigation: null } }) },
    '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/shared/prefs/store': { usePrefs: (select: (state: any) => unknown) => select({ designChatSide: 'right', designChatWidth: 420, update() {} }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/widgets/capabilities/usePrepareSkillCommand': { usePrepareSkillCommand: () => async () => {} },
    '@/features/sessions/ConversationComposer': { ConversationComposer: (props: any) => { composer = props; return React.createElement('div', null, props.designControls) } },
    '@/pages/DesignChatDock': { DesignChatDock: ({ children }: any) => React.createElement('div', null, children) },
    '@/pages/DesignSessionCanvas': { DesignSessionCanvas: empty },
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
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = () => React.act(async () => root.render(React.createElement(SessionPage)))
  const resources = () => Array.from(container.querySelectorAll('button.design-resource-trigger')).map(button => button.getAttribute('aria-label'))
  await render()
  assert.deepEqual(resources(), [])
  await React.act(async () => { composer.expertControl.props.onSelect('monkeyai-design') })
  await render()
  assert.deepEqual(resources(), ['design.resource.style', 'design.resource.system'])
  const style = { ref: { kind: 'style', id: 'image-poster-neon-cyber' }, name: 'Neon', description: 'Neon poster', previewUrl: 'https://hub.example.com/neon.png?token=test' }
  const system = { ref: { kind: 'design-system', id: 'apple' }, name: 'Apple', description: '', colors: ['#111111', '#eeeeee', '#ffcc00'] }
  for (const designType of [undefined, 'image', 'video', 'prototype', 'slide_deck']) {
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
    await React.act(async () => { selectedStyle.props.onSelect(null) })
    assert.deepEqual(calls.at(-1), ['style', 's', 'skipped', undefined])
    await React.act(async () => { composer.designControls.props.children[1].props.onSelect(null) })
    assert.deepEqual(calls.at(-1), ['system', 's', undefined])
    assert.equal(container.querySelectorAll('.design-resource-picker[data-selected]').length, 0)
    assert.equal(container.querySelector('.design-resource-selected-preview'), null)
    assert.equal(container.querySelector('.design-resource-selected-colors'), null)
  }
  await React.act(async () => { composer.expertControl.props.onSelect('') })
  await render()
  assert.deepEqual(resources(), [])
  assert.ok(view.design, '切回通用助理仍保留任务画布')
  delete view.expertId
  await render()
  assert.equal(resources().length, 2, '缺少专家身份的旧设计会话保留偏好入口')
  view.configurationRevision = 1
  await render()
  assert.deepEqual(resources(), [], '已确认新配置的普通专家不沿用旧设计标记')
})
