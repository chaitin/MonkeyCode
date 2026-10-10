import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assistantRequestsStyle, styleCardVisible, styleQuestionOf } from '../src/features/sessions/style-card.ts'
import type { SessionView } from '../src/features/sessions/types.ts'

// 设计会话的风格卡片替代引擎的"选风格"提问：提问在就一定要显示出来；别的情况按手头的设计状态决定。

const question = (text: string, multiSelect = false) => ({ requestId: 'q1', questions: [{ header: '设计风格', question: text, multiSelect, options: [{ label: '简约', description: '' }] }], resolve: () => {} })
const view = (patch: Partial<SessionView> = {}): SessionView => ({
  id: 's1', cwd: '/w', status: 'idle', messages: [], toolCalls: {}, files: [], tasks: [], plan: [],
  design: { designType: 'prototype', designTypeSource: 'user', templateRef: null, designSystemRef: null, mediaModelId: null, phase: 'BRIEFING', designSessionId: 's1', localDesignPath: '', snapshot: { localVersion: 0, remoteVersion: 0, status: 'local' } },
  question: null,
  ...patch,
} as unknown as SessionView)
const idle = { submitting: false, styleChosen: false, styleSkipped: false, hasHtmlNodes: false, assistantRequestedStyle: false, styleGateWaiting: false }

test('a style question from the engine always shows the card, even while the design state is still being fetched', () => {
  const asked = view({ question: question('请选择视觉风格'), designPending: true })
  assert.equal(styleQuestionOf(asked)?.question, '请选择视觉风格')
  assert.equal(styleQuestionOf(view({ question: question('Please select a visual style') }))?.question, 'Please select a visual style')
  assert.equal(styleCardVisible(asked, idle), true)
  assert.equal(styleCardVisible(view({ question: question('请选择视觉风格') }), idle), true)
  // 提问挂着时会话就是 running
  assert.equal(styleCardVisible(view({ question: question('请选择视觉风格'), status: 'running' }), idle), true)
  // 多选、别的话题：不是风格问题，留给通用的问题卡
  assert.equal(styleCardVisible(view({ question: question('请选择视觉风格', true) }), idle), false)
  assert.equal(styleCardVisible(view({ question: { ...question('要几页？'), questions: [{ header: '页数', question: '要几页？', multiSelect: false, options: [] }] } }), idle), false)
})

test('without a question the card follows the assistant text and waits for the design state', () => {
  assert.equal(assistantRequestsStyle('请先选一种视觉风格'), true)
  assert.equal(assistantRequestsStyle('Please choose a design style'), true)
  assert.equal(assistantRequestsStyle('请选择文案风格'), false)
  assert.equal(styleCardVisible(view(), { ...idle, assistantRequestedStyle: true }), true)
  // 模型让用户选风格却没结束本轮（在轮询设计文件）：卡片照样要出，否则两边互相等
  assert.equal(styleCardVisible(view({ status: 'running' }), { ...idle, assistantRequestedStyle: true }), true)
  assert.equal(styleCardVisible(view({ designPending: true }), { ...idle, assistantRequestedStyle: true }), false, 'the capability may already know a decision: wait for it')
  assert.equal(styleCardVisible(view(), idle), false)
})

test('a waiting style tool overrides stale local and queue state', () => {
  const stale = view({ designPending: true, design: { ...view().design!, styleDecision: 'selected' } })
  assert.equal(styleCardVisible(stale, { ...idle, styleChosen: true, styleSkipped: true, hasHtmlNodes: true, styleGateWaiting: true }), true)
  assert.equal(styleCardVisible(stale, { ...idle, submitting: true, styleGateWaiting: true }), true, 'the accepted turn may retain its queue id while the tool is already waiting')
  assert.equal(styleCardVisible(view({ design: undefined, designPending: true }), { ...idle, styleGateWaiting: true }), true, 'runtime gate must remain visible before design state synchronization')
})

test('a decided or already-built session hides the card while recoverable requests keep it', () => {
  const asked = view({ question: question('选个设计风格') })
  assert.equal(styleCardVisible(asked, { ...idle, submitting: true }), true, 'a runtime question outranks a lagging queue acknowledgement')
  assert.equal(styleCardVisible(view(), { ...idle, submitting: true, assistantRequestedStyle: true }), false, 'assistant prose alone still waits for submission acknowledgement')
  assert.equal(styleCardVisible({ ...asked, status: 'error' } as SessionView, idle), true)
  assert.equal(styleCardVisible(asked, { ...idle, styleChosen: true }), false)
  assert.equal(styleCardVisible(asked, { ...idle, styleSkipped: true }), false)
  assert.equal(styleCardVisible(asked, { ...idle, hasHtmlNodes: true }), false)
  assert.equal(styleCardVisible(view({ question: question('选个设计风格'), design: { ...view().design!, styleDecision: 'selected' } }), idle), false)
  assert.equal(styleCardVisible(view({ question: question('选个设计风格'), design: { ...view().design!, designType: 'image' } }), idle), false)
})
