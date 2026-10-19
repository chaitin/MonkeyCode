/**
 * [INPUT]: 真实制作问答、交互保存管道、画布 Store 与本地隔离制作服务。
 * [OUTPUT]: 浏览器复跑入口；仅替换账号传输，不替换制作校验或问答组件。
 * [POS]: production-duration.browser.mjs 专用夹具，不访问真实账号或调用生成模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useSyncExternalStore } from 'react'
import type { SessionView } from '../src/features/sessions/types'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { DESIGN_UI_MCP_NAME } from '@monkeyai/protocol'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { installPreviewCapability, installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'

installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} } : {})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
installPreviewCapability(DESIGN_UI_MCP_NAME, async (tool, args) => {
  const response = await fetch('/duration-replay/call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool, args }) })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
})

const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { useDesignCanvas } = await import('../src/entities/design-canvas/store')
const { QuestionCard } = await import('../src/features/sessions/InteractionCards')
const { ProductionQuestionDetails } = await import('../src/features/design-canvas/ProductionQuestionDetails')
const { createInteractions } = await import('../src/features/sessions/interactions')
const { emptyView } = await import('../src/features/sessions/transcript')
const bootstrap = await (await fetch('/duration-replay/bootstrap')).json()
const sessionId = 'duration-replay'
let views: Record<string, SessionView> = { [sessionId]: emptyView(sessionId, '/isolated-replay') }
const listeners = new Set<() => void>()
const emit = () => listeners.forEach(listener => listener())
let questionCount = 0
const resumed: Array<{ targetDurationMs?: number; header: string }> = []
const interactions = createInteractions({
  views: () => views,
  ensureView: () => {},
  patchView: (id, update) => { views = { ...views, [id]: update(views[id]!) }; emit() },
  setStatus: () => {}, syncRequest: () => {}, nextId: prefix => `${prefix}-${questionCount}`,
  beforeQuestionAnswer: async (request, answers) => useDesignCanvas.getState().answerProductionQuestion(request.sessionId, request.questions, answers),
})
const sync = async () => useDesignCanvas.getState().load(sessionId)
await sync()
const showQuestion = async () => {
  await sync()
  const root = useDesignCanvas.getState().documents[sessionId]!.nodes.find(node => node.id === bootstrap.rootId)
  if (root?.type !== 'text' || !root.production?.confirmation) throw new Error('没有实际持久化的制作问题')
  const pending = root.production.confirmation
  questionCount++
  void interactions.onQuestion({ sessionId, requestId: pending.id, questions: pending.questions }).then(response => {
    if (!('answers' in response)) return
    const current = useDesignCanvas.getState().documents[sessionId]!.nodes.find(node => node.id === bootstrap.rootId)
    resumed.push({ header: pending.questions[0]!.header, targetDurationMs: current?.type === 'text' ? current.production?.targetDurationMs : undefined })
  })
}
Object.assign(window, { productionReplay: { sync, showQuestion, inspect: () => ({ questionCount, resumed, document: useDesignCanvas.getState().documents[sessionId] }) } })

function Preview() {
  const question = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => views[sessionId]!.question)
  return <main className="min-h-svh bg-background p-6 text-foreground">
    <h1 className="mb-4 text-lg font-medium">片长确认 · 隔离复跑</h1>
    <div className="mx-auto max-w-xl">
      {question ? <QuestionCard key={question.requestId} ask={question} onSubmit={answers => interactions.answerQuestion(sessionId, answers)} onSkip={() => interactions.dismissQuestion(sessionId)} renderQuestionDetails={onReviewReady => <ProductionQuestionDetails sessionId={sessionId} designPath=".monkeyai/design/canvas" questions={question.questions} onReviewReady={onReviewReady} />} /> : <p data-replay-idle>当前没有待确认问题</p>}
    </div>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
