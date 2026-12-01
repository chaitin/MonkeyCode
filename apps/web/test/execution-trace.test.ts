/**
 * [INPUT]: 真实消息分组、工具摘要和搜索文字、搜索与文件上下文替身、隔离 Hook 状态及历史提醒依赖的 AssistantMessage。
 * [OUTPUT]: 验证纯思考与混合思考均使用 18px Y 形灯丝矢量灯泡、思考默认不展示内容、运行中与历史均可点击展开全文、工具活动可随时收起且更新不重开，任务结果读取与停止在普通步骤、单操作及多操作批次和插入消息等待提示中使用当前会话任务名称，后台进程和子代理均按真实身份匹配，缺失名称时隐藏 ID 且不改原始参数；任务更新通过真实消息分组进入普通步骤、单操作与混合批次，只更新状态时关联任务名称，名称缺失时隐藏 ID，名称不被描述或外层摘要覆盖，展开保留原始子操作记录；工作流标题使用真实名称且缺失时回退通用标签，以及多操作批次优先展示收到的摘要，无摘要时按动作汇总真实对象，关闭摘要默认展开不撑高视口、单操作直接显示对象、开启摘要时多操作批次默认收起，关闭摘要时简短标题且默认展开子操作，手动选择不随开关、历史或追加重置；执行箭头位于完整标题后，不展示冗余状态文字，执行过程总览与步骤标题均不显示操作次数角标；操作图标区分真实工具类型与批次子操作，失败保留警告；通用工具行按图标、工具调用、工具原名展示且不附参数；读取和写入行仅展示文件名且保留路径提示与原文件导航，单工具与单操作批次点击后只展示实际工具的完整调用记录，不附参数、结果或技术详情入口，真实工具和技能搜索展示查询对象且不被小结覆盖；ExecuteCode 有子工具时不提供额外详情，无子工具时可展开实际脚本记录，并保留完整调用记录和导航；有无导航回调均优先保留说明，文件与网址独立导航并保留来源和详情，允许拖选复制且不误触导航，网址使用禁用原生拖放的真实链接且阻止页面跳转，单击与键盘打开保持可用。
 * [POS]: 会话执行过程的组件回归，已结束回复只保留外层执行入口、内部直接展示步骤且最终正文独立显示，压缩信息按原位置展示并保留释放量；不连接运行时或执行工具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createSourceLoader } from './helpers/load-source.ts'
import * as blocks from '../src/features/sessions/message-blocks.ts'
import * as presentation from '../src/entities/tool-call/presentation.ts'
import { taskUpdateSubjects } from '../src/entities/tool-call/task-subjects.ts'
import * as generatedImage from '../src/features/sessions/generated-image.ts'
import { imageRowStep } from '../src/features/sessions/image-row.ts'
import * as generatedVideo from '../src/features/sessions/generated-video.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const sourceLoader = createSourceLoader({})
const searchText = sourceLoader.load(sourceLoader.source('features/sessions/conversation-search-text.ts'))
const code = ts.transpileModule(readFileSync(new URL('../src/features/sessions/AssistantMessage.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const searchCode = ts.transpileModule(readFileSync(new URL('../src/entities/tool-call/ToolSearchContext.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture(extra: Record<string, unknown> = {}) {
  let cells: unknown[] = []
  let cursor = 0
  let effects: (() => void)[] = []
  const useEffect = (effect: () => void, deps: unknown[]) => {
    const values = cells, index = cursor++, previous = values[index] as unknown[] | undefined
    if (!previous || deps.some((dep, i) => !Object.is(dep, previous[i]))) {
      effects.push(() => { values[index] = deps; effect() })
    }
  }
  const dependencies: Record<string, unknown> = {
    react: {
      memo: (component: unknown) => component,
      createContext: (value: unknown) => ({ value }),
      useContext: (context: { value: unknown }) => context.value,
      useMemo: (compute: () => unknown) => compute(),
      useEffect,
      useLayoutEffect: useEffect,
      useRef: (initial: unknown) => {
        const index = cursor++
        if (!(index in cells)) cells[index] = { current: initial }
        return cells[index]
      },
      useState: (initial: unknown) => {
        const values = cells,
          index = cursor++
        if (!(index in values)) values[index] = initial
        return [
          values[index],
          (next: unknown) => {
            values[index] = next
          },
        ]
      },
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: 'Icon' },
    '@hugeicons/core-free-icons': new Proxy({}, { get: (_, name) => String(name) }),
    '@/shared/FileTypeIcon': { FileTypeIcon: 'FileTypeIcon' },
    '@monkeyai/ui/components/collapsible': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/components/spinner': { Spinner: 'Spinner' },
    '@/shared/markdown/Markdown': { Markdown: 'Markdown' },
    '@/shared/markdown/MarkdownFile': { FileReference: 'FileReference', MarkdownFileContext: { value: null, Provider: 'MarkdownFilesProvider' } },
    './message-blocks': blocks,
    './CreatedResourceCard': { isCreationCall: () => false },
    './KnowledgeResultImage': { isKnowledgeImageCall: () => false, KnowledgeResultImage: 'KnowledgeResultImage' },
    './conversation-search-text': searchText,
    './useMessageFiles': { useMessageFiles: () => undefined },
    './ActivityViewport': { ActivityViewport: 'ActivityViewport' },
    './ExecutionReveal': { ExecutionReveal: 'ExecutionReveal' },
    './generated-video': generatedVideo,
    './generated-image': { isImageGeneration: () => false, isPendingImageGeneration: () => false },
    './GeneratedVideo': { GeneratedVideo: 'GeneratedVideo', GeneratingVideo: 'GeneratingVideo' },
    './GeneratedImage': { GeneratedImage: 'GeneratedImage' },
    './GeneratedImageRow': { GeneratedImageRow: 'GeneratedImageRow' },
    './generation-copy': { useGenerationCopy: () => (_key: string, fallback: string) => fallback },
    './CompactionNotice': { CompactionNotice: 'CompactionNotice' },
    './ErrorNotice': { ErrorNotice: 'ErrorNotice' },
    './AssistantMessageBoundary': {
      AssistantMessageBoundary: ({ children }: { children?: unknown }) => children,
      plainText: () => '',
    },
    './SubagentStep': { SubagentStep: 'SubagentStep' },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: 'AttachmentImage' },
    '@/entities/tool-call/presentation': presentation,
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    '@/entities/tool-call/ToolDetails': { ToolDetails: 'ToolDetails' },
    '@/entities/tool-call/ToolName': { ToolName: 'ToolName' },
    './execution-trace.css': {},
    ...extra,
  }
  const load = (name: string) => {
    if (name.endsWith('.css')) return {}
    if (name === '@monkeyai/protocol') return protocol
    if (!(name in dependencies)) throw new Error('Unexpected dependency: ' + name)
    return dependencies[name]
  }
  const search = { exports: {} as Record<string, unknown> }
  new Function('require', 'exports', 'module', searchCode)(load, search.exports, search)
  dependencies['@/entities/tool-call/ToolSearchContext'] = search.exports
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)(load, module.exports, module)
  return {
    assistant: module.exports.AssistantMessage,
    renderer: (component: any) => {
      const values: unknown[] = []
      return () => {
        cells = values
        cursor = 0
        effects = []
        const tree = component.type(component.props)
        for (const effect of effects) effect()
        return tree
      }
    },
  }
}

function elements(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node?.props) return []
  return [node, ...elements(node.props.children)]
}

const stoppedProcess: protocol.SessionTask = {
  id: '7de60f30', type: 'process', status: 'stopped',
  subject: '启动 Python 后台 HTTP 服务', background: true,
  toolCallId: 'start-http', startedAt: 1000, finishedAt: 229000,
}

test('任务引用按进程 ID 或子代理 ID 显示名称，未知任务仅显示动作且不改原始调用', () => {
  const agent: protocol.SessionTask = { id: 'agent-call', type: 'agent', agentId: 'agent-1', subject: '检查兼容性', status: 'running', background: true, toolCallId: 'agent-call', startedAt: 1000 }
  for (const [name, action] of [['TaskStop', 'taskStop'], ['TaskOutput', 'taskOutput']]) {
    const call = { id: 'task-reference', name, title: name, status: 'completed' as const, input: { task_id: stoppedProcess.id } }
    const before = structuredClone(call)
    const described = presentation.describeTool(call, '', undefined, [stoppedProcess])
    assert.equal(described.action, action)
    assert.equal(described.summary, stoppedProcess.subject)
    assert.equal(described.fullSummary, stoppedProcess.subject)
    assert.deepEqual(call, before)
    assert.equal(presentation.describeTool(call).summary, '')
    assert.equal(presentation.describeTool(call, '', undefined, [{ ...stoppedProcess, id: 'other' }]).summary, '')
    assert.equal(presentation.describeTool(call, '', undefined, [{ ...stoppedProcess, subject: '' }]).summary, '')
    assert.deepEqual(presentation.describeToolBatch([call], '', undefined, '，', [stoppedProcess]), [
      { action, summary: stoppedProcess.subject, fullSummary: stoppedProcess.subject },
    ])
    const agentCall = { ...call, input: { task_id: agent.agentId } }
    assert.equal(presentation.describeTool(agentCall, '', undefined, [agent]).summary, agent.subject)
    assert.equal(presentation.describeTool({ ...call, input: { task_id: agent.id } }, '', undefined, [agent]).summary, agent.subject)
    assert.equal(agentCall.input.task_id, agent.agentId)
  }
})

test('查看结果及停止任务的普通记录和单操作、多操作批次都展示名称并保留原始详情', () => {
  for (const name of ['TaskStop', 'TaskOutput']) for (const mode of ['direct', 'single', 'multiple']) {
    const f = fixture()
    const stop = { id: 'stop', name, title: name, status: 'completed', input: { task_id: stoppedProcess.id }, ...(mode !== 'direct' ? { parentToolCallId: 'batch' } : {}) }
    const calls = mode === 'direct' ? [stop] : [
      { id: 'batch', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', input: { code: 'await tools.' + name + '({ task_id: "7de60f30" })' }, summary: mode === 'single' ? '处理后台服务任务' : undefined },
      stop,
      ...(mode === 'multiple' ? [{ id: 'read', name: 'Read', title: 'Read', status: 'completed', input: { file_path: 'README.md' }, parentToolCallId: 'batch' }] : []),
    ]
    const tree = f.assistant({
      sessionId: 'session', tasks: [stoppedProcess], parts: calls.map(call => ({ type: 'tool_call', toolCallId: call.id })),
      toolCalls: Object.fromEntries(calls.map(call => [call.id, call])), running: true, streaming: true,
    })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const renderTrace = f.renderer(trace)
    const step = { ...elements(renderTrace()).find(node => node.type?.name === 'ToolStep') }
    const refresh = () => { step.props = elements(renderTrace()).find(node => node.type?.name === 'ToolStep').props }
    let render = f.renderer(step)
    if (mode === 'multiple') {
      render().props.onOpenChange(true)
      refresh()
      const child = elements(render()).find(node => node.type?.name === 'ToolStep' && node.props.call.id === 'stop')
      render = f.renderer(child)
    }
    const row = render()
    const object = elements(row).find(node => node.props.className === 'execution-tool-summary')
    assert.equal(object?.props.children, stoppedProcess.subject, mode)
    const trigger = elements(row).find(node => node.props.className === 'execution-tool-trigger')
    assert.match(object.props.title ?? trigger.props.title, /启动 Python 后台 HTTP 服务/, mode)
    assert.doesNotMatch(trigger.props.title, /7de60f30/, mode)
    row.props.onOpenChange(true)
    if (mode === 'single') refresh()
    const details = elements(render()).find(node => node.type === 'ToolDetails' && node.props.call.id === 'stop')
    assert.equal(details.props.call.input.task_id, stoppedProcess.id, mode)
    assert.equal(details.props.recordOnly, true, mode)
  }
})

test('查看结果与停止任务在所有步骤中使用名称映射，未知名称时仅显示动作并保留详情', () => {
  for (const [name, action] of [['TaskOutput', 'taskOutput'], ['TaskStop', 'taskStop']]) for (const mode of ['direct', 'single', 'multiple']) for (const known of [false, true]) {
    const f = fixture()
    const call = { id: 'reference', name, title: name + ' ' + stoppedProcess.id, status: 'completed', input: { task_id: stoppedProcess.id }, ...(mode === 'direct' ? {} : { parentToolCallId: 'batch' }) }
    const calls = mode === 'direct' ? [call] : [
      { id: 'batch', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', summary: '外层小结 ' + stoppedProcess.id, input: { code: '保留原始程序' } },
      call,
      ...(mode === 'multiple' ? [{ id: 'read', name: 'Read', title: 'Read', status: 'completed', input: { file_path: 'README.md' }, parentToolCallId: 'batch' }] : []),
    ]
    const tree = f.assistant({ parts: calls.map(item => ({ type: 'tool_call', toolCallId: item.id })), toolCalls: Object.fromEntries(calls.map(item => [item.id, item])), taskSubjects: known ? new Map([[stoppedProcess.id, stoppedProcess.subject]]) : new Map(), running: true, streaming: true })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const renderTrace = f.renderer(trace)
    const step = { ...elements(renderTrace()).find(node => node.type?.name === 'ToolStep') }
    const refresh = () => { step.props = elements(renderTrace()).find(node => node.type?.name === 'ToolStep').props }
    let render = f.renderer(step)
    if (mode === 'multiple') {
      render().props.onOpenChange(true)
      refresh()
      const child = elements(render()).find(node => node.type?.name === 'ToolStep' && node.props.call.id === call.id)
      assert.ok(child, mode)
      render = f.renderer(child)
    }
    const nodes = elements(render())
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-name')?.props.children, 'tools.actions.' + action)
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-summary')?.props.children ?? '', known ? stoppedProcess.subject : '')
    assert.doesNotMatch(nodes.find(node => node.props.className === 'execution-tool-trigger').props.title, /7de60f30/)
    render().props.onOpenChange(true)
    if (mode === 'single') refresh()
    const details = elements(render()).find(node => node.type === 'ToolDetails')
    assert.equal(details.props.call.input.task_id, stoppedProcess.id)
  }
})

test('任务名称迟到时原位更新读取与停止记录，不沿用其他任务的名字', () => {
  for (const name of ['TaskStop', 'TaskOutput']) {
    const f = fixture()
    const tree = f.assistant({
      parts: [{ type: 'tool_call', toolCallId: 'task-reference' }],
      toolCalls: { 'task-reference': { id: 'task-reference', name, title: name, status: 'in_progress', input: { task_id: stoppedProcess.id } } },
      running: true, streaming: true,
    })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const element = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    const step = { ...element, props: { ...element.props } }
    const render = f.renderer(step)
    const object = () => elements(render()).find(node => node.props.className === 'execution-tool-summary')?.props.children ?? ''
    assert.equal(object(), '')
    step.props.tasks = [stoppedProcess]
    assert.equal(object(), stoppedProcess.subject)
    step.props.tasks = [{ ...stoppedProcess, id: 'another-task', subject: '不相关任务' }]
    assert.equal(object(), '')
  }
})

test('插入消息等待任务读取或停止时同样显示任务名称', () => {
  const loader = createSourceLoader({ '@/entities/tool-call/presentation': presentation })
  const { steerWaitReason } = loader.load(loader.source('features/sessions/steer-wait.ts'))
  for (const [name, action] of [['TaskOutput', 'taskOutput'], ['TaskStop', 'taskStop']]) {
    const view = {
      cwd: '/repo', tasks: [stoppedProcess],
      messages: [{ role: 'assistant', parts: [{ type: 'tool_call', toolCallId: 'task-reference' }] }],
      toolCalls: { 'task-reference': { id: 'task-reference', name, title: name, status: 'in_progress', input: { task_id: stoppedProcess.id } } },
    }
    assert.deepEqual(steerWaitReason(view), { kind: 'tool', action, summary: stoppedProcess.subject })
  }
})

test('任务更新在实时与历史的普通、单操作和混合批次中显示真实名称，而非运行脚本', () => {
  for (const includeSubject of [true, false]) for (const mode of ['direct', 'single', 'multiple']) for (const running of [false, true]) for (const summariesEnabled of [false, true]) for (const summary of mode === 'direct' ? [undefined] : [undefined, '外层批次的小结']) {
    const f = fixture()
    const update = {
      id: 'update', name: 'TaskUpdate', title: 'TaskUpdate', status: running ? 'in_progress' : 'completed',
      input: { task_id: '20931a5b', ...(includeSubject ? { subject: '定位持续协议错误，保证后续对话不受影响' } : {}), status: 'pending', description: '完整的进展说明不应成为操作标题' },
      output: 'Updated task 20931a5b: [status subject description]',
      ...(mode !== 'direct' ? { parentToolCallId: 'batch' } : {}),
    }
    const calls = mode === 'direct' ? [update] : [
      {
        id: 'batch', name: 'ExecuteCode', title: 'ExecuteCode', status: update.status, summary,
        input: { code: 'await tools.TaskUpdate({ task_id: "20931a5b", subject: "不能从脚本猜测的名称" })' },
        output: JSON.stringify({ output: update.output, tool_calls: [{ id: update.id, name: update.name, status: 'completed' }] }),
      },
      update,
      ...(mode === 'multiple' ? [{ id: 'read', name: 'Read', title: 'Read', status: update.status, input: { file_path: 'README.md' }, parentToolCallId: 'batch' }] : []),
    ]
    const toolCalls = Object.fromEntries(calls.map(call => [call.id, call]))
    const before = structuredClone(toolCalls)
    const parts: protocol.MessagePart[] = calls.map(call => ({ type: 'tool_call', toolCallId: call.id }))
    if (!running) parts.push({ type: 'text', text: '任务已更新。' })
    const taskSubjects = taskUpdateSubjects([{ id: 'create', name: 'TaskCreate', title: '', status: 'completed', output: JSON.stringify({ task: { id: '20931a5b', subject: '定位持续协议错误，保证后续对话不受影响' } }) }])
    const tree = f.assistant({ sessionId: 'session', parts, toolCalls, taskSubjects, running, streaming: running, completed: !running, summariesEnabled })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    assert.ok(trace, '任务更新不能被计划工具过滤规则隐藏')
    assert.equal(trace.props.embedded, !running, '历史应沿真实的完成回复路径展示')
    const renderTrace = f.renderer(trace)
    const step = { ...elements(renderTrace()).find(node => node.type?.name === 'ToolStep') }
    const refresh = () => { step.props = elements(renderTrace()).find(node => node.type?.name === 'ToolStep').props }
    let render = f.renderer(step)
    if (mode === 'multiple') {
      render().props.onOpenChange(true)
      refresh()
      const child = elements(render()).find(node => node.type?.name === 'ToolStep' && node.props.call.id === update.id)
      assert.ok(child, '混合批次应保留任务更新子操作')
      render = f.renderer(child)
    }
    const nodes = elements(render())
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-name')?.props.children, 'tools.actions.taskUpdate', mode)
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-summary')?.props.children, '定位持续协议错误，保证后续对话不受影响', mode)
    assert.equal(nodes.some(node => node.props.children === 'tools.runScript'), false)
    render().props.onOpenChange(true)
    if (mode === 'single') refresh()
    const details = elements(render()).filter(node => node.type === 'ToolDetails')
    assert.equal(details.length, 1, '展开只显示实际任务更新，不混入外层脚本')
    assert.equal(details[0].props.call, update)
    assert.equal(details[0].props.recordOnly, true)
    assert.deepEqual(toolCalls, before)
  }
})

test('定时操作显示八字正文，普通步骤和单操作批次均不回退到编号', () => {
  for (const single of [false, true]) for (const sample of [
    { name: 'CronDelete', action: 'scheduleDelete', input: { id: '11fc968b' }, known: true, want: '提醒提交周报' },
    { name: 'CronDelete', action: 'scheduleDelete', schedulePreview: '提醒提交周报', want: '提醒提交周报' },
    { name: 'CronDelete', action: 'scheduleDelete', input: { id: '11fc968b' }, want: undefined },
    { name: 'CronCreate', action: 'schedule', input: { prompt: '提醒提交周报并发送给同事' }, want: '提醒提交周报并发…' },
    { name: 'CronList', action: 'scheduleList', want: undefined },
  ]) {
    const f = fixture()
    const child = { ...sample, title: sample.name + ' 11fc968b', id: 'scheduled', status: 'completed', parentToolCallId: single ? 'batch' : undefined }
    const batch = { id: 'batch', name: 'ExecuteCode', status: 'completed', title: 'ExecuteCode', summary: '删除 11fc968b' }
    const calls = single ? [batch, child] : [child]
    const tree = f.assistant({ completed: true, parts: [...calls.map(call => ({ type: 'tool_call', toolCallId: call.id })), { type: 'text', text: '已处理。' }], toolCalls: Object.fromEntries(calls.map(call => [call.id, call])), taskSubjects: new Map(sample.known ? [['cron:11fc968b', '提醒提交周报']] : []) })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    const nodes = elements(f.renderer(step)())
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-name')?.props.children, 'tools.actions.' + sample.action)
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-summary')?.props.children, sample.want)
  }
})

test('任务更新名称流式到达后原位补全，缺失时不展示 ID 或猜测脚本名称', () => {
  const f = fixture()
  const tree = f.assistant({
    parts: [{ type: 'tool_call', toolCallId: 'batch' }, { type: 'tool_call', toolCallId: 'update' }],
    toolCalls: {
      batch: { id: 'batch', name: 'ExecuteCode', title: 'ExecuteCode', status: 'in_progress', input: { code: 'await tools.TaskUpdate({ subject: "不可信的脚本名称" })' } },
      update: { id: 'update', name: 'TaskUpdate', title: 'TaskUpdate', status: 'pending', parentToolCallId: 'batch' },
    },
    running: true, streaming: true,
  })
  const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
  const step = { ...elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep') }
  const render = f.renderer(step)
  const title = () => elements(render()).find(node => node.props.className === 'execution-tool-name')?.props.children
  assert.equal(title(), 'tools.actions.taskUpdate')
  const update = step.props.nestedCalls[0]
  step.props = { ...step.props, nestedCalls: [{ ...update, input: { task_id: '20931a5b' } }] }
  assert.equal(elements(render()).find(node => node.props.className === 'execution-tool-summary'), undefined)
  step.props = { ...step.props, taskSubjects: new Map([['20931a5b', '从创建记录关联的名称']]) }
  assert.equal(elements(render()).find(node => node.props.className === 'execution-tool-summary')?.props.children, '从创建记录关联的名称')
  step.props = { ...step.props, nestedCalls: [{ ...update, input: { task_id: '20931a5b', subject: '真实的任务名称' } }] }
  assert.equal(title(), 'tools.actions.taskUpdate')
  assert.equal(elements(render()).find(node => node.props.className === 'execution-tool-summary')?.props.children, '真实的任务名称')
})

test('assistant messages show compacted-context notices with token counts between prose and activity', () => {
  const f = fixture()
  const compact = { type: 'compaction', kind: 'auto', tokensSaved: 168460 }
  const tree = f.assistant({
    parts: [{ type: 'text', text: 'Before' }, { type: 'thought', text: 'Plan' }, compact, compact, { type: 'thought', text: 'Continue' }, { type: 'text', text: 'After' }, { type: 'error', reason: 'Failure' }],
    toolCalls: {}, running: true, streaming: true,
  })
  const nodes = elements(tree)
  assert.deepEqual(nodes.filter(node => node.type === 'Markdown').map(node => node.props.text), ['Before', 'After'])
  assert.equal(nodes.filter(node => node.type?.name === 'ExecutionTrace').length, 2)
  assert.equal(nodes.filter(node => node.type === 'ErrorNotice').length, 1)
  assert.deepEqual(nodes.filter(node => node.type === 'CompactionNotice').map(node => node.props.part.tokensSaved), [168460, 168460])
  assert.equal(elements(f.assistant({ parts: [compact, compact], toolCalls: {}, running: false, streaming: false })).filter(node => node.type === 'CompactionNotice').length, 2)
})

test('已结束回复仅保留外层执行过程入口，多个执行段直接显示步骤且最终正文独立', () => {
  const f = fixture()
  const tree = f.assistant({
    completed: true, running: false, streaming: false, cwd: '/repo',
    parts: [
      { type: 'text', text: '开始检查。' },
      { type: 'thought', text: '先读取规范。' },
      { type: 'tool_call', toolCallId: 'read' },
      { type: 'text', text: '接着检查引用。' },
      { type: 'tool_call', toolCallId: 'grep' },
      { type: 'text', text: '最终答复。' },
    ],
    toolCalls: {
      read: { id: 'read', name: 'Read', status: 'completed', input: { file_path: '/repo/说明.md' }, output: '规范正文' },
      grep: { id: 'grep', name: 'Grep', status: 'completed', input: { pattern: 'reference' }, output: '匹配记录' },
    },
  })
  const history = elements(tree).find(node => node.type?.name === 'CompletedHistory')
  const renderHistory = f.renderer(history)
  assert.equal(renderHistory().props.open, false, '默认收起历史过程')
  renderHistory().props.onOpenChange(true)
  assert.equal(renderHistory().props.open, true)
  assert.deepEqual(elements(history).filter(node => node.type === 'Markdown').map(node => node.props.text), ['开始检查。', '接着检查引用。'])
  assert.equal(elements(tree).filter(node => node.type === 'Markdown' && node.props.text === '最终答复。').length, 1, '最终答复留在外层')
  const traces = elements(history).filter(node => node.type?.name === 'ExecutionTrace')
  assert.equal(traces.length, 2)
  const rendered = traces.map(trace => f.renderer(trace)())
  assert.equal(rendered.flatMap(elements).filter(node => node.props.className === 'execution-summary').length, 0, '各执行段不再嵌套同名折叠')
  const steps = rendered.flatMap(elements).filter(node => node.type?.name === 'ToolStep')
  assert.deepEqual(steps.map(step => step.props.call.id), ['read', 'grep'], '一次展开直接显示全部执行段的步骤')
  const thought = rendered.flatMap(elements).find(node => node.type?.name === 'ThoughtStep')
  assert.equal(f.renderer(thought)().props.open, false, '思考正文仍按需展开')
  const renderTool = f.renderer(steps[0])
  assert.equal(renderTool().props.open, false)
  renderTool().props.onOpenChange(true)
  assert.equal(elements(renderTool()).find(node => node.type === 'ToolDetails').props.call.id, 'read', '工具详情仍可独立展开')
})

test('运行中或没有最终答复时保留原执行段入口', () => {
  for (const completed of [false, true]) {
    const f = fixture()
    const tree = f.assistant({
      completed, running: !completed, streaming: !completed,
      parts: [
        { type: 'text', text: '开始检查。' },
        { type: 'tool_call', toolCallId: 'read' },
        ...(!completed ? [{ type: 'text', text: '正在回答。' }] : []),
      ],
      toolCalls: { read: { id: 'read', name: 'Read', status: 'completed' } },
    })
    assert.equal(elements(tree).some(node => node.type?.name === 'CompletedHistory'), false)
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    assert.equal(elements(f.renderer(trace)()).filter(node => node.props.className === 'execution-summary').length, 1)
  }
})

test('tool paths stay workspace-relative and redact external host paths', () => {
  assert.equal(presentation.displayPath('/workspace/notes.md', '/workspace'), 'notes.md')
  assert.equal(presentation.displayPath('/Users/alice/Library/Application Support/MonkeyAI/research.md', '/workspace'), 'research.md')
  assert.equal(presentation.isWorkspacePath('/workspace/notes.md', '/workspace'), true)
  assert.equal(presentation.isWorkspacePath('/Users/alice/Library/Application Support/MonkeyAI/research.md', '/workspace'), false)
  const described = presentation.describeTool({ name: 'Write', kind: 'edit', title: 'Write research.md', input: { file_path: '/Users/alice/Library/Application Support/MonkeyAI/research.md' } }, '/workspace')
  assert.equal(described.summary, 'research.md')
  assert.equal(described.fullSummary, 'research.md')
})

test('批次无摘要时汇总真实对象，收到摘要后优先显示摘要且不重置展开', () => {
  for (const [calls, expected] of [
    [[['Read', { file_path: '/repo/src/a.ts' }], ['Read', { file_path: '/repo/src/b.ts' }]], 'tools.actions.read a.ts，b.ts'],
    [[['Edit', { file_path: '/repo/src/a.ts' }], ['Edit', { file_path: '/repo/src/b.ts' }]], 'tools.actions.edit a.ts，b.ts'],
    [[['Write', { file_path: '/repo/src/a.ts' }], ['Write', { file_path: '/repo/src/b.ts' }]], 'tools.actions.write a.ts，b.ts'],
    [[['Read', { file_path: '/repo/src/a.ts' }], ['Edit', { file_path: '/repo/src/b.ts' }]], 'tools.actions.read a.ts / tools.actions.edit b.ts'],
    [[['Grep', { pattern: 'useState' }], ['Grep', { pattern: 'useEffect' }]], 'tools.actions.grep useState，useEffect'],
    [[['Bash', { command: 'pnpm test', description: '运行测试' }], ['Bash', { command: 'pnpm build', description: '构建前端' }]], 'tools.actions.command 运行测试，构建前端'],
  ] as const) {
    const f = fixture({ 'react-i18next': { useTranslation: () => ({ t: (key: string) => key === 'tools.targetSeparator' ? '，' : key }) } })
    const toolCalls = {
      batch: { id: 'batch', name: 'ExecuteCode', title: 'ExecuteCode', status: 'in_progress' },
      ...Object.fromEntries(calls.map(([name, input], index) => [String(index), { id: String(index), name, title: name, input, status: 'completed', parentToolCallId: 'batch' }])),
    }
    const tree = f.assistant({
      cwd: '/repo', running: true, streaming: true, toolCalls,
      parts: ['batch', ...calls.map((_, index) => String(index))].map(toolCallId => ({ type: 'tool_call', toolCallId })),
    })
    const traceElement = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const trace = { ...traceElement, props: { ...traceElement.props } }
    const renderTrace = f.renderer(trace)
    const batch = () => elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
    const collapsed = f.renderer(batch())()
    const label = elements(collapsed).find(node => node.props.className === 'execution-tool-name')
    assert.equal(label.props.children, expected)
    assert.equal(collapsed.props.open, false)
    assert.equal(elements(collapsed).some(node => node.type?.name === 'ToolStep'), false)
    const title = elements(collapsed).find(node => node.type === 'CollapsibleTrigger').props.title
    if (calls[0][0] === 'Read') assert.match(title, /src\/a\.ts/)
    assert.doesNotMatch(title, /执行操作|\/repo\//)
    collapsed.props.onOpenChange(true)
    trace.props.toolCalls = { ...toolCalls, batch: { ...toolCalls.batch, summary: '迟到的小结' } }
    const updated = f.renderer(batch())()
    assert.equal(updated.props.open, true, '小结更新保留用户选择')
    assert.equal(elements(updated).find(node => node.props.className === 'execution-tool-name').props.children, '迟到的小结')
    assert.equal(elements(updated).filter(node => node.type?.name === 'ToolStep').length, calls.length)
  }
})

test('关闭摘要时多操作批次使用简短标题并默认展开，手动收起后追加和切换开关不重开', () => {
  for (const summary of [undefined, '已有的批次小结']) {
    const f = fixture()
    const toolCalls = {
      batch: { id: 'batch', name: 'ExecuteCode', status: 'in_progress', summary },
      first: { id: 'first', name: 'Read', title: 'Read', status: 'completed', parentToolCallId: 'batch', input: { file_path: '/repo/a.ts' }, output: '文件正文不应自动展开' },
      second: { id: 'second', name: 'Edit', title: 'Edit', status: 'completed', parentToolCallId: 'batch', input: { file_path: '/repo/b.ts' } },
    }
    const tree = f.assistant({
      cwd: '/repo', running: true, streaming: true, toolCalls,
      parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })),
    })
    const traceElement = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const trace = { ...traceElement, props: { ...traceElement.props } }
    trace.props.summariesEnabled = false
    const renderTrace = f.renderer(trace)
    const batch = () => elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
    const renderBatch = () => f.renderer(batch())()
    const opened = renderBatch()
    assert.equal(opened.props.open, true)
    assert.equal(opened.props['data-viewport-expanded'], undefined, '默认展开批次不能撑高视口')
    assert.equal(elements(opened).find(node => node.props.className === 'execution-tool-name').props.children, 'tools.batchCall')
    const children = elements(opened).filter(node => node.type?.name === 'ToolStep')
    assert.equal(children.length, 2)
    for (const child of children) {
      const rendered = f.renderer(child)()
      assert.equal(rendered.props.open, false, '只展开批次，不自动展开文件或修改正文')
      assert.equal(elements(rendered).some(node => node.type === 'ToolDetails'), false)
    }
    opened.props.onOpenChange(false)
    trace.props.block.steps.push({ index: 3, part: { type: 'tool_call', toolCallId: 'third' } })
    trace.props.toolCalls = { ...toolCalls, third: { ...toolCalls.first, id: 'third', input: { file_path: '/repo/c.ts' } } }
    assert.equal(renderBatch().props.open, false)
    trace.props.summariesEnabled = true
    assert.equal(renderBatch().props.open, false)
    const enabledLabel = elements(renderBatch()).find(node => node.props.className === 'execution-tool-name').props.children
    assert.equal(enabledLabel, summary || 'tools.actions.read a.tstools.targetSeparatorc.ts / tools.actions.edit b.ts')
    trace.props.summariesEnabled = false
    assert.equal(renderBatch().props.open, false, '开关切换保留手动收起')
    trace.props.running = false
    trace.props.current = false
    renderTrace().props.onOpenChange(true)
    assert.equal(renderBatch().props.open, false, '历史与外层重新展开同样保留选择')
    renderBatch().props.onOpenChange(true)
    assert.equal(renderBatch().props['data-viewport-expanded'], true, '手动展开仍可为详情增加高度')
    assert.equal(elements(renderBatch()).filter(node => node.type?.name === 'ToolStep').length, 3)
  }
})

test('关闭摘要不自动打开单操作正文，新增第二项后才默认展开批次', () => {
  const f = fixture()
  const toolCalls = {
    batch: { id: 'batch', name: 'ExecuteCode', status: 'in_progress' },
    child: { id: 'child', name: 'Read', status: 'completed', parentToolCallId: 'batch', input: { file_path: '/repo/a.ts' } },
  }
  const tree = f.assistant({ toolCalls, running: true, streaming: true, parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })) })
  const traceElement = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
  const trace = { ...traceElement, props: { ...traceElement.props } }
  trace.props.summariesEnabled = false
  const renderTrace = f.renderer(trace)
  const renderBatch = () => f.renderer(elements(renderTrace()).find(node => node.type?.name === 'ToolStep'))()
  assert.equal(renderBatch().props.open, false)
  assert.equal(elements(renderBatch()).some(node => node.type === 'ToolDetails'), false)
  trace.props.block.steps.push({ index: 2, part: { type: 'tool_call', toolCallId: 'second' } })
  trace.props.toolCalls = { ...toolCalls, second: { ...toolCalls.child, id: 'second', input: { file_path: '/repo/b.ts' } } }
  assert.equal(renderBatch().props.open, true)
  trace.props.summariesEnabled = true
  assert.equal(renderBatch().props.open, false, '未手动选择时默认值跟随摘要开关')
  trace.props.summariesEnabled = false
  assert.equal(renderBatch().props.open, true)
})

test('真实工具和技能搜索在普通步骤与单操作批次保留查询和原始记录', () => {
  for (const [name, action] of [['ToolSearch', 'toolSearch'], ['SkillSearch', 'skillSearch']]) for (const mode of ['direct', 'single']) for (const status of ['pending', 'in_progress', 'completed', 'failed']) for (const summariesEnabled of [true, false]) for (const summary of ['', '运行脚本']) {
    const f = fixture()
    const query = name === 'ToolSearch' ? 'mcp__monkey_browser__browser_open_tab' : '海报设计'
    const call = { id: 'lookup', name, status, input: { query, description: '不能覆盖查询的描述' }, output: '搜索结果', ...(mode === 'single' ? { parentToolCallId: 'batch' } : {}) }
    const before = structuredClone(call)
    const toolCalls = mode === 'single' ? {
      batch: { id: 'batch', name: 'ExecuteCode', status, summary, input: { code: '/* 不解析程序 */' } }, lookup: call,
    } : { lookup: call }
    const tree = f.assistant({ parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls, running: true, streaming: true, summariesEnabled })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const renderTrace = f.renderer(trace)
    const step = { ...elements(renderTrace()).find(node => node.type?.name === 'ToolStep') }
    const renderStep = f.renderer(step)
    const render = () => { step.props = elements(renderTrace()).find(node => node.type?.name === 'ToolStep').props; return renderStep() }
    const nodes = elements(render())
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-name')?.props.children, 'tools.actions.' + action)
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-summary')?.props.children, query)
    assert.equal(nodes.find(node => node.type === 'Icon' && node.props.size === 18)?.props.icon, status === 'failed' ? 'Alert02Icon' : 'Search01Icon')
    assert.equal(nodes.some(node => node.type === 'ToolDetails'), false)
    render().props.onOpenChange(true)
    const details = elements(render()).find(node => node.type === 'ToolDetails')
    assert.equal(details?.props.call, call)
    assert.equal(details?.props.recordOnly, true)
    assert.deepEqual(call, before)
  }
})

test('混合批次保留真实搜索子行，不将整个程序识别为搜索', () => {
  const f = fixture()
  const toolCalls = {
    batch: { id: 'batch', name: 'ExecuteCode', status: 'completed', summary: '已搜索工具并读取文件', input: { code: '/* fixture */' } },
    search: { id: 'search', name: 'ToolSearch', status: 'completed', parentToolCallId: 'batch', input: { query: '网页查询' } },
    skill: { id: 'skill', name: 'SkillSearch', status: 'completed', parentToolCallId: 'batch', input: { query: '设计' } },
    read: { id: 'read', name: 'Read', status: 'completed', parentToolCallId: 'batch', input: { file_path: '/repo/README.md' } },
  }
  const tree = f.assistant({ parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls, running: true, streaming: true, summariesEnabled: true })
  const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
  const renderTrace = f.renderer(trace)
  const step = { ...elements(renderTrace()).find(node => node.type?.name === 'ToolStep') }
  const renderStep = f.renderer(step)
  const render = () => { step.props = elements(renderTrace()).find(node => node.type?.name === 'ToolStep').props; return renderStep() }
  assert.equal(elements(render()).find(node => node.props.className === 'execution-tool-name')?.props.children, toolCalls.batch.summary)
  render().props.onOpenChange(true)
  const children = elements(render()).filter(node => node.type?.name === 'ToolStep')
  for (const [id, action, query] of [['search', 'toolSearch', '网页查询'], ['skill', 'skillSearch', '设计']]) {
    const nodes = elements(f.renderer(children.find(node => node.props.call.id === id))())
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-name')?.props.children, 'tools.actions.' + action)
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-summary')?.props.children, query)
  }
})

test('program labels prefer received summaries and never expose source or legacy titles', () => {
  const f = fixture()
  const call = { id: 'program', name: 'ExecuteCode', title: 'ExecuteCode const result = search("tools")', status: 'in_progress', input: { code: 'text(search("tools"))' } }
  function renderProgram(update: { status?: string; summary?: string } = {}) {
    const tree = f.assistant({ parts: [{ type: 'tool_call', toolCallId: call.id }], toolCalls: { program: { ...call, ...update } }, running: true, streaming: true })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    return elements(f.renderer(step)())
  }
  const label = (nodes: any[]) => nodes.find(node => node.props.className === 'execution-tool-name').props.children
  assert.equal(label(renderProgram()), 'tools.preparing')
  assert.equal(label(renderProgram({ status: 'completed' })), 'tools.runScript')
  assert.equal(label(renderProgram({ status: 'completed', summary: '  ' })), 'tools.runScript')
  const nodes = renderProgram({ status: 'completed', summary: '已检查工具配置' })
  assert.equal(label(nodes), '已检查工具配置')
  assert.equal(nodes.some(node => node.props.className === 'execution-tool-summary'), false)
  assert.equal(nodes.find(node => node.type === 'CollapsibleTrigger').props.title, 'ExecuteCode 已检查工具配置')
})

test('workflow steps show the real root name for direct, single-batch and nested calls without duplicate labels', () => {
  for (const mode of ['direct', 'single', 'nested']) for (const name of ['canvas-workflow', '网页原型工作流', '']) {
    const f = fixture()
    const workflow = { id: 'workflow', name: 'Workflow', title: 'Workflow', status: 'completed',
      input: { action: 'select_route', route: 'poster' },
      output: name ? '# Workflow: ' + name + '\n\nWorkflow route=poster current_step=brief' : 'No active workflow.',
      ...(mode !== 'direct' ? { parentToolCallId: 'batch' } : {}),
    }
    const toolCalls = mode === 'direct' ? { workflow } : {
      batch: { id: 'batch', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', input: { code: '/* fixture */' }, summary: mode === 'single' && name ? '执行工作流' : undefined },
      workflow,
      ...(mode === 'nested' ? { other: { id: 'other', name: 'Read', status: 'completed', parentToolCallId: 'batch', input: { file_path: '/repo/notes.md' } } } : {}),
    }
    const tree = f.assistant({ parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })),
      toolCalls, running: true, streaming: true })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const renderTrace = f.renderer(trace)
    let step = elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
    if (mode === 'nested') {
      f.renderer(step)().props.onOpenChange(true)
      const parent = elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
      step = elements(f.renderer(parent)()).find(node => node.type?.name === 'ToolStep' && node.props.call.id === 'workflow')
    }
    const nodes = elements(f.renderer(step)())
    assert.equal(nodes.find(node => node.props.className === 'execution-tool-name').props.children, name ? 'tools.actions.workflow ' + name : 'tools.actions.workflow', mode)
    assert.equal(nodes.some(node => node.props.className === 'execution-tool-summary'), false, 'name must not appear twice')
    assert.ok(nodes.find(node => node.type === 'CollapsibleTrigger'), 'original tool details remain expandable')
  }
})

test('tool expansion arrows follow the visible title without redundant status text', () => {
  for (const call of [
    { name: 'ExecuteCode', summary: '查询功能支持情况', input: { code: 'text("fixture")' } },
    { name: 'Bash', input: { command: 'pwd', description: '检查工作目录' } },
    { name: 'Grep', input: { pattern: 'fixture' } },
    { name: 'mcp__catalog__search', input: { query: 'fixture' } },
  ]) {
    const f = fixture()
    const tree = f.assistant({
      parts: [{ type: 'tool_call', toolCallId: 'step' }],
      toolCalls: { step: { id: 'step', status: 'completed', ...call } },
      running: true, streaming: true,
    })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    const trigger = elements(f.renderer(step)()).find(node => node.type === 'CollapsibleTrigger')
    const nodes = elements(trigger)
    const label = nodes.findIndex(node => ['execution-tool-name', 'execution-tool-identity'].includes(node.props.className))
    const arrow = nodes.findIndex(node => node.props.className === 'execution-chevron')
    assert.equal(nodes.some(node => node.props.className === 'execution-step-status'), false)
    assert.ok(label >= 0 && label < arrow, call.name)
    const summary = nodes.findIndex(node => node.props.className?.startsWith('execution-tool-summary'))
    if (summary >= 0) assert.ok(summary < arrow, '完整可见说明之后才是展开箭头')
  }
})

test('generic tool rows show icon, tool-call label and name without parameter previews', () => {
  for (const label of ['工具调用', 'Tool call']) for (const nested of [false, true]) for (const name of [
    'mcp__canvas__canvas_commit_html', 'mcp__canvas__canvas_capture_preview', 'UnfamiliarTool',
  ]) for (const input of [{ node_id: 'private-node', include_node_ids: ['private-selection'] }, {}]) {
    const f = fixture({ 'react-i18next': { useTranslation: () => ({ t: (key: string) => key === 'session.executionTool' ? label : key }) } })
    const target = { id: 'target', name, input, status: 'completed', output: '完整结果', ...(nested ? { parentToolCallId: 'parent' } : {}) }
    const toolCalls = nested ? {
      parent: { id: 'parent', name: 'ExecuteCode', status: 'completed' },
      target,
      sibling: { id: 'sibling', name: 'Read', parentToolCallId: 'parent', status: 'completed', input: { file_path: '/repo/a.ts' } },
    } : { target }
    const tree = f.assistant({
      parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })),
      toolCalls, running: true, streaming: true,
    })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const renderTrace = f.renderer(trace)
    let step = elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
    if (nested) {
      f.renderer(step)().props.onOpenChange(true)
      const parent = elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
      step = elements(f.renderer(parent)()).find(node => node.type?.name === 'ToolStep' && node.props.call.id === 'target')
    }
    const render = f.renderer(step)
    const rows = elements(render())
    const trigger = rows.find(node => node.type === 'CollapsibleTrigger')
    const children = elements(trigger)
    const heading = children.find(node => node.props.className === 'execution-tool-name')
    const identity = children.find(node => node.type === 'ToolName')
    const arrow = children.find(node => node.props.className === 'execution-chevron')
    assert.equal(heading.props.children, label)
    assert.equal(identity.props.name, presentation.toolIdentity(name).name)
    assert.ok(identity.props.title.includes(name), '悬停仍保留完整工具身份')
    assert.ok(children.indexOf(heading) < children.indexOf(identity))
    assert.ok(children.indexOf(identity) < children.indexOf(arrow))
    assert.ok(rows.indexOf(rows.find(node => node.props.className === 'execution-marker')) < rows.indexOf(trigger), '操作图标仍在行首')
    assert.equal(JSON.stringify(trigger).includes('private-'), false, '标题不展示参数值')
    assert.equal(children.some(node => node.props.className?.includes('execution-tool-parameter')), false)
    render().props.onOpenChange(true)
    assert.equal(elements(render()).find(node => node.type === 'ToolDetails').props.call.input, input, '完整参数仍可在详情查看')
  }
})

test('operation rows omit status text and count badges for any batch size', () => {
  for (const navigation of [false, true]) for (const name of ['Read', 'mcp__monkey_browser__browser_builtin_open']) {
    for (const count of [0, 1, 2, 3, 10]) {
      const f = fixture()
      const toolCalls = {
        program: { id: 'program', name: 'ExecuteCode', status: 'completed', input: { code: '/* fixture */' } },
        ...Object.fromEntries(Array.from({ length: count }, (_, index) => ['child' + index, {
          id: 'child' + index, name, status: 'completed', parentToolCallId: 'program', input: name === 'Read' ? { file_path: '/workspace/' + index + '.txt' } : { url: 'https://example.test/' + index },
        }])),
      }
      const tree = f.assistant({
        cwd: '/workspace', sessionId: 'source-session', running: true, streaming: true,
        parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls,
        ...(navigation ? { onOpenWorkspaceFile: () => {}, onOpenBrowser: () => {} } : {}),
      })
      const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
      const renderedTrace = f.renderer(trace)()
      assert.equal(elements(renderedTrace).filter(node => node.props.className === 'execution-summary-count').length, 0, '执行过程总览不展示操作次数')
      const step = elements(renderedTrace).find(node => node.type?.name === 'ToolStep')
      const nodes = elements(f.renderer(step)())
      assert.equal(nodes.some(node => node.props.className === 'execution-step-status'), false)
      assert.equal(nodes.some(node => node.props.className === 'execution-operation-count'), false, '步骤标题不展示操作次数角标')
      assert.equal(nodes.some(node => node.props.title === 'tools.operationCount'), false, '不残留数量提示')
      assert.equal(nodes.some(node => node.props.className === 'execution-chevron'), true, '有子工具或自身脚本记录时均可展开')
      const marker = nodes.find(node => node.props.className === 'execution-marker')
      assert.equal(marker.props['data-status'], 'completed')
      assert.equal(marker.props.role, 'img')
      assert.equal(marker.props['aria-label'], 'session.executionStatus.completed', '图标仍向辅助技术提供状态')
    }
  }
})

test('object summaries retain caption priority without a navigation callback', () => {
  const f = fixture()
  const toolCalls = {
    program: { id: 'program', name: 'ExecuteCode', status: 'completed', summary: '读取生成的图像' },
    child: { id: 'child', name: 'Read', status: 'completed', parentToolCallId: 'program', input: { file_path: '/workspace/.monkeyai/media/generated/image.png' } },
  }
  const tree = f.assistant({ cwd: '/workspace', parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls, running: true, streaming: true })
  const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
  const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
  const trigger = elements(f.renderer(step)()).find(node => node.type === 'CollapsibleTrigger' && node.props.className === 'execution-tool-trigger')
  assert.equal(trigger.props['data-object'], true)
  assert.equal(elements(trigger).find(node => node.props.className === 'execution-tool-name').props.children, '读取生成的图像')
})

test('tool icons reflect real operations and homogeneous or mixed program batches', () => {
  const icon = (name: string, children: string[] = []) => {
    const f = fixture()
    const toolCalls = {
      main: { id: 'main', name, status: 'completed', summary: '不根据这段文案猜图标', input: {} },
      ...Object.fromEntries(children.map((name, index) => ['child' + index, { id: 'child' + index, name, status: 'completed', parentToolCallId: 'main', input: {} }])),
    }
    const tree = f.assistant({ parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls, running: true, streaming: true })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    const marker = elements(f.renderer(step)()).find(node => node.props.className === 'execution-marker')
    return elements(marker).find(node => node.type === 'Icon').props.icon
  }
  for (const [name, expected] of [
    ['WebSearch', 'Search01Icon'], ['Grep', 'Search01Icon'], ['Glob', 'Search01Icon'],
    ['Read', 'File01Icon'], ['Write', 'FileEditIcon'], ['Edit', 'FileEditIcon'], ['TaskUpdate', 'FileEditIcon'],
    ['Bash', 'ComputerTerminal01Icon'], ['PowerShell', 'ComputerTerminal01Icon'],
    ['browser_builtin_open', 'Globe02Icon'], ['WebFetch', 'Globe02Icon'],
    ['unknown_tool', 'Settings02Icon'],
  ]) assert.equal(icon(name), expected, name)
  assert.equal(icon('ExecuteCode', ['WebSearch']), 'Search01Icon')
  assert.equal(icon('ExecuteCode', ['Read', 'Read']), 'File01Icon')
  assert.equal(icon('ExecuteCode', ['TaskUpdate']), 'FileEditIcon')
  assert.equal(icon('ExecuteCode', ['Grep', 'Glob']), 'Search01Icon')
  assert.equal(icon('ExecuteCode', ['Read', 'Bash']), 'Settings02Icon')
  assert.equal(icon('ExecuteCode'), 'Settings02Icon')
})

test('file and web summaries navigate independently of tool details and retain the source session', () => {
  const opened: unknown[] = []
  const f = fixture()
  function renderStep(call: Record<string, unknown>, callbacks = true) {
    const tree = f.assistant({
      sessionId: 'child-session', cwd: '/workspace',
      parts: [{ type: 'tool_call', toolCallId: 'step' }], toolCalls: { step: { id: 'step', status: 'completed', ...call } },
      running: true, streaming: true,
      ...(callbacks ? { onOpenWorkspaceFile: (...args: unknown[]) => opened.push(args), onOpenBrowser: (url: string) => opened.push(url) } : {}),
    })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    return f.renderer(step)
  }
  const file = renderStep({ name: 'Read', input: { file_path: '/workspace/banner-assets/flag-cat.png' } })
  let nodes = elements(file())
  const link = nodes.find(node => node.props.className?.includes('execution-tool-link'))
  assert.equal(link.type, 'button')
  assert.equal(link.props.type, 'button')
  assert.equal(link.props.children, 'flag-cat.png')
  assert.equal(link.props.title, 'banner-assets/flag-cat.png')
  assert.equal(nodes.find(node => node.type === 'Collapsible').props.open, false)
  assert.equal(elements(nodes.find(node => node.type === 'CollapsibleTrigger')).includes(link), false, '导航按钮不能嵌套在详情按钮中')
  link.props.onClick({ detail: 0 })
  assert.deepEqual(opened.pop(), ['banner-assets/flag-cat.png', { origin: { sessionId: 'child-session', cwd: '/workspace' }, mode: 'preview' }])
  assert.equal(elements(file()).find(node => node.type === 'Collapsible').props.open, false, '打开预览不能顺带展开详情')
  nodes.find(node => node.type === 'Collapsible').props.onOpenChange(true)
  assert.ok(elements(file()).some(node => node.type === 'ToolDetails'))
  assert.equal(opened.length, 0, '展开详情不能触发导航')

  for (const name of ['WebFetch', 'browser_builtin_open', 'mcp__monkey_browser__browser_builtin_open', 'mcp__monkeyai_browser__browser_builtin_open']) {
    const web = renderStep({ name, input: { url: 'https://example.com/source' } })
    const link = elements(web()).find(node => node.props.className?.includes('execution-tool-link'))
    assert.equal(link.type, 'a')
    assert.equal(link.props.href, 'https://example.com/source')
    assert.equal(link.props.draggable, false)
    let prevented = false
    link.props.onClick({ detail: 0, preventDefault() { prevented = true } })
    assert.equal(prevented, true, '网址交给内置浏览器，不跳转当前对话页面')
    assert.equal(opened.pop(), 'https://example.com/source')
  }
  for (const call of [
    { name: 'Read', input: { file_path: '/outside/private.png' } },
    { name: 'Read', input: { file_path: '../private.png' } },
    { name: 'WebFetch', input: { url: 'javascript:alert(1)' } },
    { name: 'Grep', input: { pattern: 'cat.png' } },
  ]) assert.equal(elements(renderStep(call)()).some(node => node.props.className?.includes('execution-tool-link')), false)
  assert.equal(elements(renderStep({ name: 'Read', input: { file_path: 'cat.png' } }, false)()).some(node => node.props.className?.includes('execution-tool-link')), false)
})

test('执行记录的文件和网址可拖选，选字不导航且单击与键盘仍可打开', () => {
  const { JSDOM } = require('jsdom')
  for (const program of [false, true]) for (const name of ['Read', 'mcp__monkey_browser__browser_builtin_open']) {
    const opened: unknown[] = []
    const f = fixture()
    const call = { id: 'step', name, status: 'completed', input: name === 'Read' ? { file_path: '/workspace/banner-assets/flag-cat.png' } : { url: 'https://example.com/source' } }
    const tree = f.assistant({
      sessionId: 'child-session', cwd: '/workspace', running: true, streaming: true,
      parts: (program ? ['program', 'step'] : ['step']).map(toolCallId => ({ type: 'tool_call', toolCallId })),
      toolCalls: program ? { program: { id: 'program', name: 'ExecuteCode', status: 'completed', input: { code: '/* synthetic preview */' } }, step: { ...call, parentToolCallId: 'program' } } : { step: call },
      onOpenWorkspaceFile: (...args: unknown[]) => opened.push(args), onOpenBrowser: (url: string) => opened.push(url),
    })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    const rendered = f.renderer(step)()
    const link = elements(rendered).find(node => node.props.className?.includes('execution-tool-link'))
    assert.ok(link.props.className.split(' ').includes('select-text'))
    const dom = new JSDOM(`<${link.type}></${link.type}><p>其他正文</p>`)
    try {
      const doc = dom.window.document, button = doc.querySelector(link.type)!
      button.textContent = link.props.children
      const selection = doc.getSelection()!
      const select = (node: Node) => {
        const range = doc.createRange()
        range.selectNodeContents(node)
        selection.removeAllRanges()
        selection.addRange(range)
      }
      select(button.firstChild!)
      link.props.onClick({ detail: 1, currentTarget: button, preventDefault() {} })
      assert.equal(opened.length, 0, '拖选文件名或网址不触发预览')
      assert.equal(elements(rendered).find(node => node.type === 'Collapsible').props.open, false, '拖选不展开详情')
      link.props.onClick({ detail: 0, currentTarget: button, preventDefault() {} })
      assert.equal(opened.length, 1, '键盘激活不受已有选区阻挡')
      select(doc.querySelector('p')!)
      link.props.onClick({ detail: 1, currentTarget: button, preventDefault() {} })
      assert.equal(opened.length, 2, '无关选区不阻挡打开')
      selection.removeAllRanges()
      link.props.onClick({ detail: 1, currentTarget: button, preventDefault() {} })
      assert.equal(opened.length, 3, '普通单击继续打开')
    } finally { dom.window.close() }
  }
})

test('program batches hide children until clicked and retain choices through updates and outer toggles', () => {
  const f = fixture()
  const toolCalls = {
    program: { id: 'program', name: 'ExecuteCode', status: 'in_progress' },
    child: { id: 'child', name: 'Read', status: 'completed', parentToolCallId: 'program', input: { file_path: '/repo/a.md' } },
    child2: { id: 'child2', name: 'Edit', status: 'completed', parentToolCallId: 'program', input: { file_path: '/repo/b.tsx', old_string: 'before', new_string: 'after' } },
    second: { id: 'second', name: 'ExecuteCode', status: 'in_progress' },
    other: { id: 'other', name: 'Grep', status: 'in_progress', parentToolCallId: 'second' },
    plain: { id: 'plain', name: 'Bash', status: 'completed' },
    orphan: { id: 'orphan', name: 'Read', status: 'completed', parentToolCallId: 'missing' },
  }
  const parts = Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId }))
  const tree = f.assistant({ parts, toolCalls, running: true, streaming: true })
  const traceElement = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
  const trace = { type: traceElement.type, props: { ...traceElement.props } }
  const render = f.renderer(trace)
  const steps = () => elements(render()).filter(node => node.type?.name === 'ToolStep')
  const ids = () => steps().flatMap(node => [node.props.call.id, ...elements(f.renderer(node)()).filter(child => child.type?.name === 'ToolStep').map(child => child.props.call.id)])
  const program = () => steps().find(node => node.props.call.id === 'program')
  const topLevel = ['program', 'second', 'plain', 'orphan']
  assert.deepEqual(ids(), topLevel, '展开执行过程不自动展开批次')
  const collapsed = f.renderer(program())()
  assert.equal(collapsed.props.open, false)
  assert.equal(elements(collapsed).some(node => node.type?.name === 'ToolStep'), false)
  assert.equal(elements(collapsed).find(node => node.type === 'CollapsibleTrigger').props.disabled, false, '没有详情但有内层调用时仍可展开')
  collapsed.props.onOpenChange(true)
  assert.deepEqual(ids(), ['program', 'child', 'child2', 'second', 'plain', 'orphan'])
  assert.equal(f.renderer(program())().props.open, true)
  const children = elements(f.renderer(program())()).filter(node => node.type?.name === 'ToolStep').map(node => f.renderer(node)())
  assert.deepEqual(children.map(node => elements(node).find(row => row.props.className === 'execution-tool-summary').props.children), ['a.md', 'b.tsx'], '点击批次后显示真实子操作')
  assert.ok(children.every(node => !node.props.open && !elements(node).some(row => row.type === 'ToolDetails')), '子操作详情仍各自默认收起')
  trace.props.block.steps.push({ index: parts.length, part: { type: 'tool_call', toolCallId: 'late' } })
  trace.props.toolCalls = { ...toolCalls, late: { id: 'late', name: 'Glob', status: 'in_progress', parentToolCallId: 'second' } }
  assert.equal(ids().includes('late'), false, '追加第二项操作也不自动展开未点击的批次')
  assert.equal(f.renderer(steps().find(node => node.props.call.id === 'second'))().props.open, false, '新增工具行不展开批次详情')
  f.renderer(program())().props.onOpenChange(false)
  assert.deepEqual(ids(), topLevel, '收起批次后移除其子操作')
  trace.props.running = false
  trace.props.current = false
  render()
  render().props.onOpenChange(true)
  assert.deepEqual(ids(), topLevel, '展开历史执行过程也不自动展开批次')
  f.renderer(program())().props.onOpenChange(true)
  assert.equal(ids().includes('child'), true, '用户点击后才能查看子操作')
  render().props.onOpenChange(false)
  assert.deepEqual(ids(), [])
  render().props.onOpenChange(true)
  assert.equal(ids().includes('child'), true, '外层收起再展开保留用户已打开的批次')
  assert.equal(ids().includes('late'), false, '其他未点击批次仍收起')
})

test('single file operations expose their targets before expansion with or without an engine summary', () => {
  for (const name of ['Read', 'Write', 'Edit']) for (const summary of [undefined, '已核对项目文件']) for (const navigation of [false, true]) {
    const f = fixture()
    const toolCalls = {
      parent: { id: 'parent', name: 'ExecuteCode', status: 'in_progress', summary, input: { code: 'fixture source' } },
      child: { id: 'child', name, status: 'completed', parentToolCallId: 'parent', input: { file_path: '/repo/src/App.tsx' }, output: 'done' },
    }
    const tree = f.assistant({
      sessionId: 'source', cwd: '/repo', running: true, streaming: true,
      parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls,
      ...(navigation ? { onOpenWorkspaceFile: () => {} } : {}),
    })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    const rendered = f.renderer(step)()
    const rows = elements(rendered)
    assert.equal(rendered.props.open, false)
    assert.equal(rows.some(node => node.type === 'ToolDetails'), false)
    const target = rows.find(node => node.props.className?.includes('execution-tool-summary'))
    assert.equal(target.props.children, 'App.tsx', name + ' 的对象不被小结替代')
    assert.equal(target.props.title, 'src/App.tsx', '悬停仍能区分同名文件的目录')
    const label = rows.find(node => node.props.className?.includes('execution-tool-name'))
    assert.equal(label.props.children, summary || 'tools.actions.' + name.toLowerCase())
    if (navigation) {
      assert.equal(target.type, 'button')
      assert.equal(typeof target.props.onClick, 'function')
      assert.equal(label.props.className?.includes('execution-tool-link'), false, '前面的说明不打开文件')
      assert.equal(label.props.onClick, undefined)
    }
  }
})

test('program groups use real child descriptions, retain nested navigation and keep user choices across updates', () => {
  const f = fixture()
  const toolCalls = {
    program: { id: 'program', name: 'ExecuteCode', title: 'ExecuteCode secret source', status: 'in_progress', input: { code: 'text("source")' } },
    child: { id: 'child', name: 'Bash', status: 'in_progress', parentToolCallId: 'program', input: { command: 'pwd && ls', description: '查看工作目录' } },
  }
  const parts = Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId }))
  const traceElement = elements(f.assistant({ parts, toolCalls, running: true, streaming: true })).find(node => node.type?.name === 'ExecutionTrace')
  const trace = { ...traceElement, props: { ...traceElement.props } }
  const renderTrace = f.renderer(trace)
  const program = () => elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
  const label = (node: any) => elements(node).find(child => child.props.className === 'execution-tool-name').props.children
  assert.equal(label(f.renderer(program())()), '查看工作目录')
  assert.equal(JSON.stringify(f.renderer(program())()).includes('secret source'), false)
  f.renderer(program())().props.onOpenChange(true)
  const open = f.renderer(program())()
  const nodes = elements(open)
  assert.equal(nodes.some(node => node.type?.name === 'ToolStep'), false, '单操作不再重复子步骤标题')
  const details = nodes.filter(node => node.type === 'ToolDetails')
  assert.equal(details[0].props.call.input.command, 'pwd && ls')
  assert.equal(details.length, 1, '单操作只挂一个技术详情入口')
  assert.equal(details[0].props.recordCall, undefined, '完整记录只包含实际工具，不混入父脚本')
  assert.equal(details[0].props.recordOnly, true)
  open.props.onOpenChange(false)
  trace.props.toolCalls = { ...toolCalls, program: { ...toolCalls.program, summary: '检查目录', status: 'completed' } }
  assert.equal(f.renderer(program())().props.open, false, '小结和状态更新不重开批次')
  assert.equal(label(f.renderer(program())()), '检查目录')
  renderTrace().props.onOpenChange(false)
  trace.props.toolCalls = { ...trace.props.toolCalls, child: { ...toolCalls.child, output: 'new output' } }
  assert.equal(renderTrace().props.open, false, '子步骤输出更新不重开外层过程')
})

test('真实脚本文件名在普通命令、单操作及多操作批次标题中可见', () => {
  for (const mode of ['direct', 'single', 'multiple']) {
    const f = fixture()
    const command = { id: 'command', name: 'Bash', status: 'completed', input: { command: 'node scripts/build.mjs', description: '构建项目' }, ...(mode === 'direct' ? {} : { parentToolCallId: 'program' }) }
    const toolCalls = {
      command,
      ...(mode === 'direct' ? {} : { program: { id: 'program', name: 'ExecuteCode', status: 'completed', summary: mode === 'multiple' ? undefined : '执行构建' } }),
      ...(mode === 'multiple' ? { other: { id: 'other', name: 'Read', status: 'completed', parentToolCallId: 'program', input: { file_path: '/repo/config.json' } } } : {}),
    }
    const trace = elements(f.assistant({ parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls, running: true, streaming: true })).find(node => node.type?.name === 'ExecutionTrace')
    const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    const rendered = f.renderer(step)()
    const visible = elements(rendered).filter(node => ['execution-tool-name', 'execution-tool-summary'].includes(node.props.className)).map(node => node.props.children).join(' ')
    assert.ok(visible.includes('build.mjs'), mode)
    assert.equal(visible.includes('node scripts/'), false, '标题只展示文件名，不回显整条命令')
    assert.equal(elements(rendered).some(node => node.props.className?.includes('execution-tool-link')), false, '脚本名不变成导航按钮')
  }
})

test('standalone scripts expand their own record without inventing a script name', () => {
  for (const data of [
    { input: { code: 'text("检查结果")' }, status: 'in_progress' },
    { input: 'text("检查结果")', output: '检查结果', status: 'completed' },
    { output: '脚本执行失败', status: 'failed' },
    { status: 'pending' },
  ]) {
    const f = fixture()
    const call = { id: 'program', name: 'ExecuteCode', ...data }
    const trace = elements(f.assistant({ parts: [{ type: 'tool_call', toolCallId: call.id }], toolCalls: { program: call }, running: true, streaming: true })).find(node => node.type?.name === 'ExecutionTrace')
    const renderTrace = f.renderer(trace)
    const step = () => elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
    const rendered = f.renderer(step())()
    const trigger = elements(rendered).find(node => node.type === 'CollapsibleTrigger')
    const hasRecord = 'input' in data || 'output' in data
    assert.equal(trigger.props.disabled, !hasRecord)
    assert.equal(elements(rendered).some(node => node.type === 'ToolDetails'), false)
    if (!hasRecord) continue
    rendered.props.onOpenChange(true)
    const details = elements(f.renderer(step())()).filter(node => node.type === 'ToolDetails')
    assert.equal(details.length, 1)
    assert.equal(details[0].props.call, call)
    assert.equal(details[0].props.recordOnly, true)
    assert.equal(details[0].props.recordCall, undefined)
    f.renderer(step())().props.onOpenChange(false)
    assert.equal(elements(f.renderer(step())()).some(node => node.type === 'ToolDetails'), false)
  }
})

test('a single write has one heading and expands directly to its original details', () => {
  const f = fixture()
  const toolCalls = {
    parent: { id: 'parent', name: 'ExecuteCode', status: 'completed', summary: '写入文件 · 吐槽.txt', input: { code: 'write fixture' }, output: '{"output":"Created fixture","tool_calls":[]}' },
    child: { id: 'child', name: 'Write', status: 'completed', parentToolCallId: 'parent', input: { file_path: '/repo/吐槽.txt', content: '保留完整写入内容' }, output: 'Created fixture' },
  }
  const traceNode = elements(f.assistant({ parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls, running: true, streaming: true })).find(node => node.type?.name === 'ExecutionTrace')
  const trace = { ...traceNode, props: { ...traceNode.props } }
  const renderTrace = f.renderer(trace)
  const parent = () => elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
  f.renderer(parent())().props.onOpenChange(true)
  const rendered = f.renderer(parent())()
  assert.equal(elements(rendered).filter(node => node.props.className === 'execution-tool-name').length, 1)
  assert.equal(elements(rendered).some(node => node.type?.name === 'ToolStep'), false)
  const details = elements(rendered).filter(node => node.type === 'ToolDetails')
  assert.equal(details[0].props.call, toolCalls.child)
  assert.equal(details.length, 1)
  assert.equal(details[0].props.recordCall, undefined)
  assert.equal(details[0].props.recordOnly, true, '点击工具后只展示完整调用记录')
  trace.props.toolCalls = { ...toolCalls, child: { ...toolCalls.child, status: 'failed' } }
  assert.equal(elements(f.renderer(parent())()).find(node => node.props.className === 'execution-marker').props['data-status'], 'failed', '精简后仍展示子操作失败')
  trace.props.toolCalls = { ...toolCalls, child: { ...toolCalls.child, name: 'Agent' } }
  assert.equal(elements(f.renderer(parent())()).some(node => node.type === 'SubagentStep'), true, '子代理保留独立入口')
  trace.props.toolCalls = toolCalls
  const late = { id: 'late', name: 'Grep', status: 'completed', parentToolCallId: 'parent' }
  trace.props.toolCalls = { ...toolCalls, late }
  trace.props.block.steps = [...trace.props.block.steps, { index: 2, part: { type: 'tool_call', toolCallId: 'late' } }]
  assert.equal(f.renderer(parent())().props.open, true, '新增第二项操作不丢失用户详情展开选择')
  assert.equal(elements(f.renderer(parent())()).filter(node => node.type?.name === 'ToolStep').length, 2)
  assert.equal(elements(f.renderer(parent())()).some(node => node.type === 'ToolDetails'), false, '批次只有子步骤，不附父调用技术详情')
})

test('standalone tools and scripts open only their own complete record', () => {
  for (const name of ['Read', 'ExecuteCode']) {
    const f = fixture()
    const toolCalls = { read: { id: 'read', name, status: 'completed', input: name === 'Read' ? { file_path: '/repo/package.json' } : { code: 'fixture source' }, output: 'fixture output' } }
    const trace = elements(f.assistant({
      parts: [{ type: 'tool_call', toolCallId: 'read' }], toolCalls, running: true, streaming: true,
    })).find(node => node.type?.name === 'ExecutionTrace')
    const renderTrace = f.renderer(trace)
    const step = () => elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
    const render = name === 'ExecuteCode' ? () => f.renderer(step())() : f.renderer(step())
    assert.equal(elements(render()).some(node => node.type === 'ToolDetails'), false)
    render().props.onOpenChange(true)
    const details = elements(render()).find(node => node.type === 'ToolDetails')
    assert.equal(details.props.call, toolCalls.read)
    assert.equal(details.props.recordOnly, true)
    render().props.onOpenChange(false)
    assert.equal(elements(render()).some(node => node.type === 'ToolDetails'), false)
  }
})

test('nested file steps retain workspace navigation with the original source session', () => {
  const opened: unknown[] = []
  const f = fixture()
  const toolCalls = {
    program: { id: 'program', name: 'ExecuteCode', status: 'in_progress', input: { code: 'await tools.Read({file_path:"/repo/a.md"})' } },
    child: { id: 'child', name: 'Read', status: 'completed', parentToolCallId: 'program', input: { file_path: '/repo/a.md' }, output: 'file content' },
  }
  const tree = f.assistant({
    sessionId: 'source-session', cwd: '/repo', running: true, streaming: true,
    parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls,
    onOpenWorkspaceFile: (...args: unknown[]) => opened.push(args),
  })
  const renderTrace = f.renderer(elements(tree).find(node => node.type?.name === 'ExecutionTrace'))
  const parent = () => elements(renderTrace()).find(node => node.type?.name === 'ToolStep')
  const renderParent = () => f.renderer(parent())()
  elements(renderParent()).find(node => node.props.className?.includes('execution-tool-link')).props.onClick({ detail: 0 })
  assert.deepEqual(opened, [['a.md', { origin: { sessionId: 'source-session', cwd: '/repo' }, mode: 'preview' }]])
  assert.equal(renderParent().props.open, false, '点击文件仍不展开详情')
  renderParent().props.onOpenChange(true)
  assert.equal(elements(renderParent()).some(node => node.type?.name === 'ToolStep'), false)
  const detail = elements(renderParent()).find(node => node.type === 'ToolDetails')
  assert.equal(detail.props.call.id, 'child')
  assert.equal(detail.props.sessionId, 'source-session')
})

test('generated videos stay visible outside the collapsed execution trace and belong only to their source message', () => {
  const f = fixture()
  const call = { id: 'video', name: 'mcp__monkeyai-media__media_generate_video', title: '生成视频', status: 'completed', output: JSON.stringify({ source_path: '.monkeyai/media/generated/clip.mp4' }) }
  const props = { sessionId: 'source', parts: [{ type: 'tool_call', toolCallId: 'video' }, { type: 'text', text: '视频已生成。' }], toolCalls: { video: call }, running: false, streaming: false }
  const tree = f.assistant(props)
  const card = elements(tree).find(node => node.type === 'GeneratedVideo')
  assert.equal(card.props.sessionId, 'source')
  assert.equal(card.props.call, call)
  const trace = elements(tree).find(node => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const collapsed = f.renderer(trace)()
  assert.equal(collapsed.props.open, false)
  assert.equal(elements(collapsed).some(node => node.type === 'GeneratedVideo'), false, '播放器不在执行过程或工具详情里')
  assert.equal(elements(f.assistant({ ...props, toolCalls: { video: { ...call, status: 'in_progress' } } })).some(node => node.type === 'GeneratedVideo'), false)
  assert.equal(elements(f.assistant({ ...props, parts: [{ type: 'text', text: '另一条回复' }] })).some(node => node.type === 'GeneratedVideo'), false)
  const repeated = f.assistant({ ...props, parts: [...props.parts, { type: 'tool_call', toolCallId: 'video' }] })
  assert.equal(elements(repeated).filter(node => node.type === 'GeneratedVideo').length, 1)
})

test('an image row pages one picture at a time and stops at either end', () => {
  assert.equal(imageRowStep(0, [0, 280, 560], 1), 280)
  assert.equal(imageRowStep(270, [0, 280, 560], 1), 560)
  assert.equal(imageRowStep(560, [0, 280, 560], 1), undefined)
  assert.equal(imageRowStep(560, [0, 280, 560], -1), 280)
  assert.equal(imageRowStep(0, [0, 280], -1), undefined)
  assert.equal(imageRowStep(0, [], 1), undefined)
  assert.equal(imageRowStep(Number.NaN, [0], 1), undefined)
})

test('知识库原图入口随成功调用显示在消息中', () => {
  const f = fixture({ './KnowledgeResultImage': {
    isKnowledgeImageCall: (call?: { status: string }) => call?.status === 'completed', KnowledgeResultImage: 'KnowledgeResultImage',
  } })
  const call = { id: 'doc-image', name: 'mcp__kb__kb_get_document_image', status: 'completed' }
  const tree = f.assistant({ sessionId: 's', parts: [{ type: 'tool_call', toolCallId: call.id }], toolCalls: { [call.id]: call }, running: false, streaming: false })
  const images = elements(tree).filter(node => node.type === 'KnowledgeResultImage')
  assert.equal(images.length, 1)
  assert.deepEqual(images[0].props, { sessionId: 's', call })
})

test('generated images from separate execution steps share one gallery after the reply text', () => {
  const f = fixture({ './generated-image': generatedImage })
  const first = { id: 'one', name: 'media_generate_image', title: '生成图片', status: 'completed', output: JSON.stringify({ source_path: '.monkeyai/media/generated/one.png', mime_type: 'image/png' }) }
  const second = { id: 'two', name: 'media_edit_image', title: '改图', status: 'completed', output: JSON.stringify({ source_path: '.monkeyai/media/generated/two.png', mime_type: 'image/png' }) }
  const tree = f.assistant({
    sessionId: 'source',
    parts: [
      { type: 'text', text: '先说明' },
      { type: 'tool_call', toolCallId: 'one' },
      { type: 'text', text: '这张之后还有话' },
      { type: 'tool_call', toolCallId: 'two' },
      { type: 'tool_call', toolCallId: 'two' },
      { type: 'text', text: '最后一句' },
    ],
    toolCalls: { one: first, two: second },
    running: false,
    streaming: false,
  })
  const order = elements(tree.props.children).flatMap(node => node.type === 'Markdown' ? [node.props.text] : node.type === 'GeneratedImage' ? [node.props.call.id] : node.type?.name === 'ExecutionTrace' ? ['trace'] : [])
  assert.deepEqual(order, ['先说明', 'trace', '这张之后还有话', 'trace', '最后一句', 'one', 'two'])
  const rows = elements(tree).filter(node => node.type === 'GeneratedImageRow')
  assert.equal(rows.length, 1)
  assert.deepEqual(elements(rows[0].props.children).filter(node => node.type === 'GeneratedImage').map(node => node.props.call.id), ['one', 'two'])
  const sideBySide = f.assistant({ sessionId: 'source', parts: [{ type: 'tool_call', toolCallId: 'one' }, { type: 'tool_call', toolCallId: 'two' }], toolCalls: { one: first, two: second }, running: false, streaming: false })
  const shared = elements(sideBySide).filter(node => node.type === 'GeneratedImageRow')
  assert.equal(shared.length, 1)
  assert.deepEqual(elements(shared[0].props.children).filter(node => node.type === 'GeneratedImage').map(node => node.props.call.id), ['one', 'two'])
  assert.equal(elements(tree).find(node => node.type === 'GeneratedImage' && node.props.call.id === 'one').props.sessionId, 'source')
  const design = f.assistant({ sessionId: 'source', inlineGeneratedImages: false, parts: [{ type: 'tool_call', toolCallId: 'one' }], toolCalls: { one: first }, running: false, streaming: false })
  assert.equal(elements(design).some(node => node.type === 'GeneratedImage'), false)
  const pending = { ...first, id: 'pending', status: 'in_progress', output: undefined }
  const waiting = f.assistant({ sessionId: 'source', inlineGeneratedImages: false, parts: [{ type: 'text', text: '等待' }, { type: 'tool_call', toolCallId: 'pending' }, { type: 'text', text: '还没好' }], toolCalls: { pending }, running: true, streaming: true })
  const waitingOrder = elements(waiting.props.children).flatMap(node => node.type === 'Markdown' ? [node.props.text] : node.type === 'GeneratedImage' ? ['image'] : [])
  assert.deepEqual(waitingOrder, ['等待', '还没好', 'image'])
})

test('live tools can stay manually collapsed across updates while thoughts remain independently expandable', () => {
  const f = fixture()
  const parts = [
    { type: 'text', text: 'Introduction' },
    { type: 'thought', text: 'Private work detail' },
    { type: 'tool_call', toolCallId: 'read' },
  ]
  const toolCalls = { read: { id: 'read', name: 'Read', title: 'Read notes', status: 'completed', input: { file_path: '/notes' }, output: 'Full output' } }
  const tree = f.assistant({ parts, toolCalls, running: true, streaming: true })
  assert.equal(elements(tree).find((node) => node.type === 'Markdown').props.text, 'Introduction')
  const traceElement = elements(tree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const trace = { type: traceElement.type, props: { ...traceElement.props } }
  const render = f.renderer(trace)
  const expanded = render()
  assert.equal(expanded.props.open, true)
  assert.equal(
    elements(expanded).some((node) => node.props?.className === 'running-node'),
    false,
  )
  assert.equal(
    elements(expanded).some((node) => node.type === 'Markdown'),
    false,
  )
  assert.equal(elements(expanded).filter((node) => node.type === 'li').length, 2)
  const thoughtElement = elements(expanded).find((node) => typeof node.type === 'function' && node.type.name === 'ThoughtStep')
  const thought = { type: thoughtElement.type, props: { ...thoughtElement.props, streaming: true } }
  const renderThought = f.renderer(thought)
  const liveThought = renderThought()
  assert.equal(liveThought.props.open, false)
  assert.equal(elements(liveThought).some((node) => node.props?.className === 'running-node'), false)
  const thoughtIcon = elements(liveThought).find(node => node.type?.name === 'ThoughtIcon')
  const thoughtSvg = thoughtIcon.type()
  assert.equal(thoughtSvg.type, 'svg')
  assert.equal(thoughtSvg.props.width, 18)
  assert.equal(thoughtSvg.props.height, 18)
  assert.equal(thoughtSvg.props.viewBox, '0 0 256 256')
  assert.equal(thoughtSvg.props.fill, 'currentColor')
  assert.equal(thoughtSvg.props['aria-hidden'], 'true')
  assert.equal(thoughtSvg.props.className, 'execution-thought-icon')
  assert.equal(thoughtSvg.props.children.type, 'path')
  assert.match(thoughtSvg.props.children.props.d, /L128,132\.69l26\.34-26\.35/)
  assert.equal(liveThought.props['data-active'], true)
  thought.props.streaming = false
  const finishedThought = renderThought()
  assert.equal(elements(finishedThought).find(node => node.type?.name === 'ThoughtIcon').type, thoughtIcon.type)
  assert.equal(finishedThought.props['data-active'], undefined)
  thought.props.streaming = true
  assert.equal(elements(liveThought).some((node) => node.type === 'Markdown'), false)
  assert.equal(elements(liveThought).some(node => node.props?.className === 'execution-thought-preview'), false)
  assert.equal(JSON.stringify(liveThought).includes('Private work detail'), false, '折叠时不展示思考内容，包括悬停提示')
  assert.equal(elements(liveThought).find(node => node.type === 'CollapsibleTrigger').props.title, 'session.thoughtExpand')
  thought.props.text += ' streamed tail'
  assert.equal(renderThought().props.open, false)
  assert.equal(JSON.stringify(renderThought()).includes('Private work detail'), false, '追加思考不自动显示内容')
  liveThought.props.onOpenChange(true)
  assert.equal(renderThought().props.open, true, '运行中也可手动展开思考')
  assert.equal(elements(renderThought()).find(node => node.type === 'Markdown').props.text, 'Private work detail streamed tail')
  assert.equal(elements(renderThought()).find(node => node.type === 'Markdown').props.streaming, true)
  thought.props.text += ' latest detail'
  assert.equal(elements(renderThought()).find(node => node.type === 'Markdown').props.text, thought.props.text, '展开后继续更新全文')
  renderThought().props.onOpenChange(false)
  assert.equal(elements(renderThought()).some(node => node.type === 'Markdown'), false)
  thought.props.streaming = false
  assert.equal(renderThought().props.open, false, '历史混合记录中的思考仍默认收起')
  renderThought().props.onOpenChange(true)
  assert.equal(elements(renderThought()).find(node => node.type === 'Markdown').props.text, thought.props.text)
  const tool = elements(expanded).find((node) => typeof node.type === 'function' && node.type.name === 'ToolStep')
  const renderTool = f.renderer(tool)
  const collapsedTool = renderTool()
  assert.equal(collapsedTool.props.open, false)
  assert.equal(
    elements(collapsedTool).some((node) => node.type === 'ToolDetails'),
    false,
  )
  collapsedTool.props.onOpenChange(true)
  assert.equal(
    elements(renderTool()).some((node) => node.type === 'ToolDetails' && node.props.call.output === 'Full output'),
    true,
  )
  trace.props.block = blocks.groupAssistantParts([...parts, { type: 'thought', text: 'More reasoning' }] as any, toolCalls)[1]
  trace.props.lastPartIndex = 3
  assert.equal(render().props.open, true)
  expanded.props.onOpenChange(false)
  trace.props.block = blocks.groupAssistantParts([...parts, { type: 'thought', text: 'More reasoning streamed tail' }] as any, toolCalls)[1]
  const stillClosed = render()
  assert.equal(stillClosed.props.open, false, '运行中主动收起后，新增内容不重新展开')
  assert.equal(stillClosed.props['aria-busy'], true)
  assert.equal(elements(stillClosed).find(node => node.props?.className === 'execution-summary').type, 'CollapsibleTrigger')
  assert.equal(elements(stillClosed).filter(node => node.type === 'ol').length, 0)
  assert.equal(elements(stillClosed).some(node => node.type === 'ActivityViewport'), false)
  const proseParts = [...parts, { type: 'thought', text: 'More reasoning streamed tail' }, { type: 'text', text: 'I will now install dependencies.' }]
  const prose = f.assistant({ parts: proseParts, toolCalls, running: true, streaming: true })
  Object.assign(trace.props, elements(prose).find((node) => node.type === trace.type).props)
  assert.equal(
    elements(render()).some((node) => node.props?.className === 'running-node'),
    false,
  )
  assert.equal(render().props.open, false, 'new assistant text collapses the preceding process before the turn ends')

  const continued = f.assistant({
    parts: [...proseParts, { type: 'tool_call', toolCallId: 'install' }],
    toolCalls: { ...toolCalls, install: { id: 'install', name: 'Bash', title: 'Install dependencies', status: 'in_progress', input: { command: 'npm install' } } },
    running: true,
    streaming: true,
  })
  const traces = elements(continued).filter((node) => node.type === trace.type)
  assert.equal(traces.length, 2)
  assert.equal(traces[0].key, traceElement.key, 'the previous process keeps its component identity')
  Object.assign(trace.props, traces[0].props)
  assert.equal(render().props.open, false, 'the next process does not reopen the previous one')
  const nextTrace = { type: traces[1].type, props: { ...traces[1].props } }
  const renderNext = f.renderer(nextTrace)
  assert.equal(renderNext().props.open, true, 'the new process automatically shows its steps')
  nextTrace.props.running = false
  nextTrace.props.current = false
  assert.equal(elements(renderNext()).some((node) => node.props?.className === 'running-node'), false)
  const finished = renderNext()
  assert.equal(finished.props.open, false)
  assert.equal(elements(finished).filter((node) => node.type === 'ol').length, 0)
  finished.props.onOpenChange(true)
  assert.equal(renderNext().props.open, true, 'the completed process can still be reopened')
  nextTrace.props.running = true
  assert.equal(renderNext().props.open, true, 'a later turn preserves manual expansion of history')
  finished.props.onOpenChange(false)
  assert.equal(renderNext().props.open, false, 'a later turn does not reopen history')

  const history = f.assistant({ parts, toolCalls, running: true, streaming: false })
  const renderHistory = f.renderer(elements(history).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace'))
  assert.equal(renderHistory().props.open, false, 'historical steps start collapsed while another reply is running')
})

test('mixed thought steps expand independently in live activity and history', () => {
  for (const running of [true, false]) {
    const f = fixture()
    const parts = [
      { type: 'thought', text: 'First thought detail' },
      { type: 'tool_call', toolCallId: 'read' },
      { type: 'thought', text: 'Second thought detail' },
    ]
    const tree = f.assistant({
      parts, running, streaming: running,
      toolCalls: { read: { id: 'read', name: 'Read', status: 'completed' } },
    })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const renderTrace = f.renderer(trace)
    if (!running) { renderTrace(); renderTrace().props.onOpenChange(true) }
    const steps = elements(renderTrace()).filter(node => node.type?.name === 'ThoughtStep')
    assert.equal(steps.length, 2)
    const first = f.renderer(steps[0])
    const second = f.renderer(steps[1])
    assert.equal(first().props.open, false)
    assert.equal(second().props.open, false)
    assert.equal(elements(first()).some(node => node.type === 'Markdown'), false)
    assert.equal(elements(second()).some(node => node.type === 'Markdown'), false)
    first().props.onOpenChange(true)
    assert.equal(elements(first()).find(node => node.type === 'Markdown').props.text, parts[0].text)
    assert.equal(second().props.open, false, '展开一条思考不会顺带展开其他思考')
    second().props.onOpenChange(true)
    assert.equal(elements(second()).find(node => node.type === 'Markdown').props.text, parts[2].text)
    first().props.onOpenChange(false)
    assert.equal(elements(first()).some(node => node.type === 'Markdown'), false)
    assert.equal(second().props.open, true, '收起一条思考不会影响其他思考')
  }
})

test('operation icons stay stable while status changes and stale calls stop looking active', () => {
  const f = fixture()
  const parts = [{ type: 'tool_call', toolCallId: 'done' }, { type: 'tool_call', toolCallId: 'run' }]
  const calls = (status: string) => ({
    done: { id: 'done', name: 'Read', title: 'Read notes', status: 'completed', input: { file_path: '/notes' } },
    run: { id: 'run', name: 'Bash', title: 'Run tests', status, input: { command: 'npm test' } },
  })
  const steps = (status: string, running = true) => {
    const tree = f.assistant({ parts, toolCalls: calls(status), running, streaming: running })
    const trace = elements(tree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
    const render = f.renderer(trace)
    let rendered = render()
    // 回合结束后执行过程默认收起，手动展开再看步骤
    if (!rendered.props.open) { rendered.props.onOpenChange(true); rendered = render() }
    return elements(rendered).filter((node) => typeof node.type === 'function' && node.type.name === 'ToolStep').map((step) => f.renderer(step)())
  }
  const marks = (step: any) => elements(step).filter((node) => node.props?.className === 'running-node').length
  const [finished, active] = steps('in_progress')
  const icon = (step: any) => elements(elements(step).find(node => node.props.className === 'execution-marker')).find(node => node.type === 'Icon').props.icon
  assert.equal(active.props['data-active'], true)
  assert.equal(marks(active), 0)
  assert.equal(icon(active), 'ComputerTerminal01Icon')
  assert.equal(icon(finished), 'File01Icon')
  assert.equal(elements(active).some((node) => node.type === 'Spinner'), false)
  assert.equal(finished.props['data-active'], undefined)
  assert.equal(marks(finished), 0)
  const [, completed] = steps('completed')
  assert.equal(icon(completed), icon(active))
  assert.equal(completed.props['data-active'], undefined)
  assert.equal(marks(completed), 0)
  // 回合结束后还挂着 in_progress 的调用不再算进行中
  const [, stale] = steps('in_progress', false)
  assert.equal(stale.props['data-active'], undefined)
  const [, failed] = steps('failed')
  assert.equal(icon(failed), 'Alert02Icon')
  assert.equal(elements(failed).find(node => node.props.className === 'execution-marker').props['data-status'], 'failed')
})

test('failed calls are marked on their own rows, not counted again in the trace heading', () => {
  const f = fixture()
  const parts = [{ type: 'tool_call', toolCallId: 'a' }, { type: 'tool_call', toolCallId: 'b' }]
  const toolCalls = {
    a: { id: 'a', name: 'TaskOutput', title: 'Task output', status: 'failed' },
    b: { id: 'b', name: 'TaskOutput', title: 'Task output', status: 'failed' },
  }
  const trace = elements(f.assistant({ parts, toolCalls, running: false, streaming: false })).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const heading = elements(f.renderer(trace)()).find((node) => node.props?.className === 'execution-summary')
  // 每一行自己有叹号，标题上再数一遍"N 次失败"只是噪音：模型重试几次很常见，最后成没成看正文
  assert.equal(JSON.stringify(heading.props.children).includes('executionFailures'), false)
  assert.equal(elements(heading).some((node) => node.props?.className === 'execution-failed'), false)
})

test('trace headings never show call counts and retain the fixed label, summary and expand arrow', () => {
  const f = fixture()
  const parts = [
    { type: 'tool_call', toolCallId: 'read' },
    { type: 'tool_call', toolCallId: 'grep' },
  ]
  const plain = { read: { id: 'read', name: 'Read', title: 'Read notes', status: 'completed' }, grep: { id: 'grep', name: 'Grep', title: 'Grep', status: 'completed' } }
  const row = (toolCalls: Record<string, unknown>, running: boolean) => {
    const block = blocks.groupAssistantParts(parts as any, toolCalls as any)[0]
    const traceElement = elements(f.assistant({ parts, toolCalls, running, streaming: running })).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
    const rendered = f.renderer({ type: traceElement.type, props: { ...traceElement.props, block } })()
    const heading = elements(rendered).find((node) => node.props?.className === 'execution-summary')
    const pick = (className: string) => elements(heading).find((node) => node.props?.className === className)
    assert.equal(JSON.stringify(heading).includes('session.executionCalls'), false, '悬停和辅助阅读文本也不保留次数')
    assert.ok(pick('execution-chevron'), '保留展开箭头')
    return { label: pick('execution-summary-label'), count: pick('execution-summary-count'), detail: pick('execution-summary-detail') }
  }
  for (const running of [true, false]) {
    const before = row(plain, running)
    assert.equal(before.label.props.children.props.children, 'session.executionProcess')
    assert.equal(before.count, undefined, '没有小结时也不显示操作次数')
    assert.equal(before.detail, undefined)
    const summarised = {
      read: { ...plain.read, summary: '检查了认证实现' },
      grep: { ...plain.grep, summary: '检查了认证实现' },
    }
    const after = row(summarised, running)
    assert.equal(after.label.props.children.props.children, 'session.executionProcess', '左边的标签是固定锚点，不随小结变')
    assert.equal(after.count, undefined)
    assert.equal(after.detail.props.children, '检查了认证实现')
    assert.equal(after.detail.props.title, '检查了认证实现')
  }
})

test('pure thinking hides content until clicked during streaming and in history', () => {
  const f = fixture()
  const parts = [{ type: 'thought', text: '先看一眼工作区里有什么，再决定怎么搭工程。' }]
  const label = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary-label')
  const detail = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary-detail')
  const trigger = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary')

  // 活动中也只显示标签，不挂载预览、全文或滚动视口。
  const streamingTree = f.assistant({ parts, toolCalls: {}, running: true, streaming: true })
  const streamingTrace = elements(streamingTree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const liveTrace = { type: streamingTrace.type, props: { ...streamingTrace.props } }
  const renderStreaming = f.renderer(liveTrace)
  const open = renderStreaming()
  assert.equal(open.props.open, false)
  assert.equal(open.props['aria-busy'], true)
  assert.equal(label(open).props.children.props.children, 'session.thought')
  assert.equal(trigger(open).type, 'CollapsibleTrigger')
  assert.equal(trigger(open).props.title, 'session.thoughtExpand')
  assert.equal(elements(open).some((node) => typeof node.type === 'function' && node.type.name === 'ThoughtStep'), false, '纯思考不再套第二层折叠')
  assert.equal(elements(open).filter((node) => node.type === 'ol').length, 0)
  assert.equal(detail(open), undefined)
  assert.equal(elements(open).some(node => node.type === 'Markdown' || node.type === 'ActivityViewport'), false)
  const preview = (tree: any) => elements(tree).find(node => node.props?.className === 'execution-thought-preview')
  assert.equal(preview(open), undefined)
  assert.equal(JSON.stringify(open).includes(parts[0].text), false)
  const fullText = parts[0].text + '\n\n**后续思考**：' + '检查顺序与边界。'.repeat(50) + '最新结论。'
  liveTrace.props.block = blocks.groupAssistantParts([{ type: 'thought', text: fullText }], {})[0]
  assert.equal(preview(renderStreaming()), undefined)
  assert.equal(elements(renderStreaming()).some(node => node.type === 'Markdown'), false, '追加内容不自动展开')
  open.props.onOpenChange(true)
  const liveOpen = renderStreaming()
  assert.equal(liveOpen.props.open, true, '运行中可点击展开全文')
  assert.equal(elements(liveOpen).find(node => node.type === 'Markdown').props.text, fullText)
  assert.equal(elements(liveOpen).find(node => node.type === 'Markdown').props.streaming, true)
  const latestText = fullText + '\n继续核对实现。'
  liveTrace.props.block = blocks.groupAssistantParts([{ type: 'thought', text: latestText }], {})[0]
  assert.equal(elements(renderStreaming()).find(node => node.type === 'Markdown').props.text, latestText)
  liveOpen.props.onOpenChange(false)
  assert.equal(renderStreaming().props.open, false)
  assert.equal(elements(renderStreaming()).some(node => node.type === 'Markdown' || node.type === 'ActivityViewport'), false)
  renderStreaming().props.onOpenChange(true)
  assert.equal(renderStreaming().props.open, true)
  liveTrace.props.running = false
  liveTrace.props.current = false
  renderStreaming()
  const stopped = renderStreaming()
  assert.equal(stopped.props.open, false, '结束后重新收起用户已展开的实时思考')
  assert.equal(preview(stopped), undefined)
  stopped.props.onOpenChange(true)
  const history = renderStreaming()
  assert.equal(history.props.open, true)
  assert.equal(elements(history).find(node => node.type === 'Markdown').props.text, latestText)

  // 结束后收起，预览不再保留。
  const doneTree = f.assistant({ parts, toolCalls: {}, running: false, streaming: false })
  const doneTrace = elements(doneTree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const closed = f.renderer({ type: doneTrace.type, props: { ...doneTrace.props } })()
  assert.equal(closed.props.open, false)
  assert.equal(label(closed).props.children.props.children, 'session.thought')
  assert.equal(trigger(closed).props.title, 'session.thoughtExpand')
  assert.equal(detail(closed), undefined, '收起时也不放预览：原始思考流截出的半句话没有信息量')
  assert.equal(elements(closed).some(node => node.type === 'ActivityViewport'), false, '完成后卸载视口，折叠内容不参与键盘导航')
  assert.equal(elements(closed).some((node) => node.type === 'Markdown'), false)

  // 同一个块长出工具后立刻回到执行过程形态——组件类型不变，所以不会重挂载丢掉展开状态
  const mixed = f.assistant({
    parts: [...parts, { type: 'tool_call', toolCallId: 'read' }],
    toolCalls: { read: { id: 'read', name: 'Read', title: 'Read notes', status: 'completed' } },
    running: false,
    streaming: false,
  })
  const mixedTrace = elements(mixed).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  assert.equal(mixedTrace.type, doneTrace.type, '仍是同一个组件，React 不会卸载重建')
  const grown = f.renderer({ type: mixedTrace.type, props: { ...mixedTrace.props, block: { ...mixedTrace.props.block }, } })()
  assert.equal(label(grown).props.children.props.children, 'session.executionProcess')
})
