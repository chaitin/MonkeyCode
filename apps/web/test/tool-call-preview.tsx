/**
 * [INPUT]: 共享 UI 主题、Button / Collapsible 与示例工具名称、连接、原始参数和结果。
 * [OUTPUT]: 单行工具摘要、长名中间省略与结果优先的详情；完整名称保留用于悬停、查看和复制。
 * [POS]: 独立预览入口；所有操作仅修改页面内的示例状态，不连接账号或执行工具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '@monkeyai/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import '@monkeyai/ui/styles.css'
import '../src/shared/ui/activity.css'
import './tool-call-preview.css'

type Status = 'success' | 'error' | 'running' | 'stopped' | 'rejected' | 'approval'
type Scene = 'workflow' | 'edge' | 'names'
type Result =
  | { kind: 'code' | 'text'; text: string }
  | { kind: 'diff'; before: string; after: string }
  | { kind: 'json'; value: unknown }
  | { kind: 'empty'; message: string }

type Tool =
  | { kind: 'builtin'; name: 'Read' | 'Edit' | 'Bash' }
  | { kind: 'mcp'; name: string; connection: { runtimeName: string; name?: string } }

interface Step {
  id: string
  tool: Tool
  description?: string
  input: Record<string, unknown>
  target?: string
  command?: boolean
  cwd?: string
  background?: boolean
  status: Status
  duration: string
  result: Result
  error?: string
}

// 只为应用内置工具提供固定文案；MCP 名称原样展示，不截取最后一段作为别名。
const builtinTitles = { Read: '读取文件', Edit: '修改文件', Bash: '执行命令' }
const toolTitle = (tool: Tool) => tool.kind === 'builtin' ? builtinTitles[tool.name] : tool.name
const toolSource = (tool: Tool) => tool.kind === 'builtin' ? '本机' : tool.connection.name || tool.connection.runtimeName
const rawToolName = (tool: Tool) => tool.kind === 'builtin' ? tool.name : `mcp__${tool.connection.runtimeName}__${tool.name}`

const workflow: Step[] = [
  {
    id: 'read', tool: { kind: 'builtin', name: 'Read' },
    description: '检查项目配置与开发服务器的启动方式。', target: 'package.json',
    input: { file_path: 'package.json', offset: 0, limit: 20 },
    status: 'success', duration: '0.1 秒', result: { kind: 'code', text: '{\n  "name": "monkeyai",\n  "scripts": {\n    "dev:web": "vite",\n    "test": "node --test"\n  }\n}' },
  },
  {
    id: 'lookup-failed', tool: { kind: 'mcp', name: 'search_people', connection: { runtimeName: 'demo_directory', name: '企业通讯录' } },
    description: 'Search people by name or keyword. Returns their user ID, department and active status.',
    input: { query: 'chaitin' },
    status: 'error', duration: '10 秒', error: '连接企业通讯录超时，10 秒内未收到响应。',
    result: { kind: 'empty', message: '查询已完成，没有找到与 chaitin 匹配的人员。' },
  },
  {
    id: 'person', tool: { kind: 'mcp', name: 'search_people', connection: { runtimeName: 'demo_directory', name: '企业通讯录' } },
    description: 'Search people by name or keyword. Returns their user ID, department and active status.',
    input: { name: '李昌志', active_only: true, limit: 10 },
    status: 'success', duration: '0.8 秒', result: { kind: 'json', value: { user_id: 'demo-1042', name: '李昌志', department: '产品研发部', active: true } },
  },
  {
    id: 'okr', tool: { kind: 'mcp', name: 'cs-demo__okr__okr__getcurrentokr', connection: { runtimeName: 'demo_okr', name: 'OKR' } },
    description: 'Get objectives and key results for the specified person and quarter.',
    input: { name: '李昌志', period: '2026 Q4', include_key_results: true },
    status: 'success', duration: '1.2 秒', result: { kind: 'json', value: { objectives: [
      { title: '提升 Agent 任务执行的可靠性', progress: 68, key_result_count: 3 },
      { title: '让工具调用过程清楚、可追溯', progress: 45, key_result_count: 3 },
    ] } },
  },
  {
    id: 'edit', tool: { kind: 'builtin', name: 'Edit' },
    description: '为开发服务器添加固定端口，便于打开本地预览。', target: 'package.json',
    input: { file_path: 'package.json', old_string: '"dev:web": "vite"', new_string: '"dev:web": "vite --port 5180"' },
    status: 'success', duration: '0.1 秒', result: { kind: 'diff', before: '"dev:web": "vite"', after: '"dev:web": "vite --port 5180"' },
  },
  {
    id: 'test', tool: { kind: 'builtin', name: 'Bash' }, command: true, cwd: '/workspace/MonkeyAI',
    description: '运行项目测试，确认配置修改没有影响现有行为。',
    input: { command: 'pnpm test', timeout: 120000 },
    status: 'success', duration: '3.6 秒', result: { kind: 'text', text: '> monkeyai test\n> node --test\n\n✔ configuration\n✔ tool presentation\n✔ session lifecycle\n\nTests: 24 passed, 24 total\nDuration: 3.6s' },
  },
  {
    id: 'server', tool: { kind: 'builtin', name: 'Bash' }, command: true, background: true, cwd: '/workspace/MonkeyAI',
    description: '启动开发服务器。进程会持续运行，启动成功后继续在后台提供预览。',
    input: { command: 'pnpm dev:web', run_in_background: true },
    status: 'running', duration: '', result: { kind: 'text', text: '> monkeyai dev:web\n> vite --port 5180\n\nVITE ready in 246 ms\n\nLocal: http://localhost:5180/\n\n开发服务器正在后台运行。' },
  },
]

const edge: Step[] = [
  {
    id: 'unknown', tool: { kind: 'mcp', name: 'cs-92fa1da083bdc759ec391aa6f0__okr__okr__getcurrentokr', connection: { runtimeName: 'demo_connection' } },
    input: { user_id: 'demo-1042', limit: 0 },
    status: 'success', duration: '0.6 秒', result: { kind: 'json', value: { user_id: 'demo-1042', objectives: [], next_cursor: null } },
  },
  {
    id: 'complex', tool: { kind: 'mcp', name: 'search_documents', connection: { runtimeName: 'demo_docs', name: '团队知识库' } },
    description: 'Search documents with optional filters, exclusions and pagination.',
    input: { query: '工具调用展示', filters: { departments: ['产品', '研发'], updated_after: '2026-10-01', owner: { id: 'demo-1042', name: '李昌志' } }, excluded_ids: [], include_archived: false, offset: 0, cursor: null },
    status: 'success', duration: '0.9 秒', result: { kind: 'json', value: { results: [{ title: '工具调用展示约定', path: 'product/tool-calls.md' }], total: 1, next_cursor: null } },
  },
  {
    id: 'long', tool: { kind: 'builtin', name: 'Bash' }, command: true, cwd: '/workspace/MonkeyAI',
    description: '检查很长的命令在窄窗口下的省略、换行与完整复制。',
    input: { command: 'node scripts/generate-report.mjs --workspace "/workspace/projects/MonkeyAI" --include "apps/web/src/features/sessions/**/*.tsx" --format json --output "/workspace/reports/tool-call-review-2026-10-21.json"' },
    status: 'success', duration: '1.5 秒', result: { kind: 'text', text: 'Report generated.\n42 files reviewed, 0 errors.' },
  },
  {
    id: 'empty', tool: { kind: 'mcp', name: 'list_workspaces', connection: { runtimeName: 'demo_workspace', name: '工作区' } },
    description: 'List available workspaces.',
    input: {}, status: 'success', duration: '0.2 秒', result: { kind: 'empty', message: '执行成功，工具没有返回内容。' },
  },
  {
    id: 'approval', tool: { kind: 'builtin', name: 'Bash' }, command: true, background: true, cwd: '/workspace/MonkeyAI',
    description: '安装依赖并构建项目。确认后以后台任务继续执行。',
    input: { command: 'pnpm install && pnpm build', run_in_background: true },
    status: 'approval', duration: '', result: { kind: 'text', text: '> pnpm install && pnpm build\n\n正在解析依赖并构建项目…' },
  },
]

const longNames: Step[] = ['queryaudits', 'querybugs', 'querydevices', 'queryrelease'].map(operation => ({
  id: operation,
  tool: { kind: 'mcp', name: `cs-1e4d5facb1b34f0f1bdf08f5d2__release__release__${operation}`, connection: { runtimeName: 'demo_zhiyong', name: '致用' } },
  description: `Release.Release_ALL.Release_ALL/${operation.replace('query', 'Query').replace(/audits|bugs|devices|release/, value => value[0].toUpperCase() + value.slice(1))}`,
  input: { id: 'demo-1042' },
  status: 'success', duration: '0.8 秒', result: { kind: 'json', value: { items: [], total: 0 } },
}))

function ToolName({ name, source }: { name: string; source: string }) {
  // 只在渲染层分段，两个片段拼接后仍是完整原名；CSS 仅省略中间的前缀部分。
  const boundary = name.lastIndexOf('__')
  const ending = boundary >= 0 && boundary + 2 < name.length ? name.slice(boundary + 2) : name
  const tail = Array.from(ending).slice(-16).join('')
  const prefix = name.slice(0, name.length - tail.length)
  return <code className="td-tool-identity td-step-title" data-long={Array.from(name).length > 32 || undefined} title={`${source} · ${name}`}>
    {prefix && <span className="td-name-prefix">{prefix}</span>}<span className="td-name-tail">{tail}</span>
  </code>
}

function Icon({ name, className = '' }: { name: 'chevron' | 'check' | 'alert' | 'copy' | 'sun' | 'moon' | 'reset' | 'width' | 'stop'; className?: string }) {
  const paths: Record<typeof name, ReactNode> = {
    chevron: <path d="m9 5 7 7-7 7" />,
    check: <path d="m5 12 4 4L19 6" />,
    alert: <><path d="m10.4 4.8-7.5 13A1.5 1.5 0 0 0 4.2 20h15.6a1.5 1.5 0 0 0 1.3-2.2l-7.5-13a1.85 1.85 0 0 0-3.2 0Z" /><path d="M12 9v4m0 3v.2" /></>,
    copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M15 8V4H4v11h4" /></>,
    sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>,
    moon: <path d="M20 15.4A8.5 8.5 0 0 1 8.6 4 8.5 8.5 0 1 0 20 15.4Z" />,
    reset: <><path d="M4 10a8 8 0 1 1 1 7M4 4v6h6" /></>,
    width: <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 3v18" /></>,
    stop: <rect x="6" y="6" width="12" height="12" rx="1" />,
  }
  return <svg className={'td-icon ' + className} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}

function Copy({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 1800)
    return () => clearTimeout(timer)
  }, [state])
  const name = state === 'copied' ? '已复制' : state === 'failed' ? '复制失败，请重试' : label
  return <Button variant="ghost" size="icon-sm" className="td-copy" data-state={state} aria-label={name} title={name} onClick={() => {
    void navigator.clipboard.writeText(text).then(() => setState('copied'), () => setState('failed'))
  }}><Icon name={state === 'copied' ? 'check' : state === 'failed' ? 'alert' : 'copy'} /><span className="td-sr-only" aria-live="polite">{name}</span></Button>
}

function valueText(value: unknown): string {
  if (value === null) return 'null'
  if (value === '') return '""'
  if (Array.isArray(value)) return value.length ? `${value.length} 项` : '[]'
  if (typeof value === 'object') return Object.keys(value as object).length ? `${Object.keys(value as object).length} 个字段` : '{}'
  return String(value)
}

function ParameterValue({ value, technical = false }: { value: unknown; technical?: boolean }) {
  if (value !== null && typeof value === 'object' && Object.keys(value).length) return <details className="td-nested"><summary>{valueText(value)}<Icon name="chevron" /></summary><pre>{JSON.stringify(value, null, 2)}</pre></details>
  return <span className={technical || typeof value !== 'string' || value === '' ? 'td-mono' : undefined}>{valueText(value)}</span>
}

function rawResult(result: Result): string {
  if (result.kind === 'text' || result.kind === 'code') return result.text
  if (result.kind === 'json') return JSON.stringify(result.value, null, 2)
  if (result.kind === 'empty') return result.message
  const { kind: _kind, ...value } = result
  return JSON.stringify(value, null, 2)
}

function Output({ result }: { result: Result }) {
  if (result.kind === 'diff') return <div className="td-diff"><div><span>修改前</span><pre>− {result.before}</pre></div><div><span>修改后</span><pre>+ {result.after}</pre></div></div>
  if (result.kind === 'empty') return <p className="td-empty">{result.message}</p>
  if (result.kind === 'code') return <div className="td-code-lines" tabIndex={0} aria-label="文件内容">{result.text.split('\n').map((line, index) => <div key={index}><span aria-hidden="true">{index + 1}</span><code>{line || ' '}</code></div>)}</div>
  return <pre className="td-output" tabIndex={0}>{result.kind === 'json' ? JSON.stringify(result.value, null, 2) : result.text}</pre>
}

const statusText = (step: Step, status: Status) => status === 'success' ? '已完成' : status === 'error' ? '连接超时' : status === 'stopped' ? '已停止' : status === 'rejected' ? '已拒绝' : status === 'approval' ? '等待授权' : step.background ? '后台运行中' : '正在重试'

function CallDetails({ step, status }: { step: Step; status: Status }) {
  const fields = Object.entries(step.input)
  const record = { tool: rawToolName(step.tool), source: toolSource(step.tool), input: step.input, cwd: step.cwd, status, duration: step.duration || undefined }
  return <details className="td-call-details">
    <summary><Icon name="chevron" /><span>调用详情</span><span className="td-call-meta">{toolSource(step.tool)}{step.duration && <> · {step.duration}</>}</span></summary>
    <div className="td-call-body">
      <div className="td-call-heading"><code className="td-tool-name" tabIndex={0} title={rawToolName(step.tool)}>{rawToolName(step.tool)}</code><Copy text={JSON.stringify(record, null, 2)} label="复制调用详情" /></div>
      {step.description && <p className="td-description">{step.description}</p>}
      {step.cwd && <div className="td-working-directory"><span>工作目录</span><code>{step.cwd}</code></div>}
      <h3 className="td-parameters-heading">参数</h3>
      {fields.length ? <dl className="td-fields">{fields.map(([key, value]) => <div key={key} data-structured={value !== null && typeof value === 'object' && Object.keys(value).length > 0 || undefined}><dt><code>{key}</code></dt><dd><ParameterValue value={value} technical={key === 'command' || key === 'file_path' || key.endsWith('_id') || key.endsWith('_string')} /></dd></div>)}</dl> : <p className="td-empty">此工具无需参数。</p>}
    </div>
  </details>
}

function StepDetails({ step, status, onAction }: { step: Step; status: Status; onAction: (action: 'retry' | 'stop' | 'approve' | 'reject') => void }) {
  const hasOutput = status === 'success' || status === 'stopped' || (status === 'running' && step.background)
  const command = step.command ? String(step.input.command) : undefined
  const copyText = command ? hasOutput ? `$ ${command}\n\n${rawResult(step.result)}` : command : rawResult(step.result)
  const outputLabel = step.result.kind === 'code' ? '文件内容' : step.result.kind === 'diff' ? '文件变更' : '返回结果'
  return <div className="td-details">
    {(command || hasOutput) && <div className="td-result-panel">
      <div className="td-result-header">
        {command ? <div className="td-command-line"><span aria-hidden="true">$</span><code className="td-command">{command}</code></div> : <span className="td-output-label">{outputLabel}</span>}
        <Copy text={copyText} label={command ? hasOutput ? '复制命令与输出' : '复制命令' : '复制结果'} />
      </div>
      {hasOutput && <Output result={step.result} />}
      {status === 'approval' && <div className="td-approval"><p>允许执行此命令？</p>{step.cwd && <div className="td-working-directory"><span>工作目录</span><code>{step.cwd}</code></div>}<div className="td-approval-actions"><Button size="sm" onClick={() => onAction('approve')}>允许这次</Button><Button size="sm" variant="outline" onClick={() => onAction('reject')}>拒绝</Button></div></div>}
      {status === 'running' && step.background && <div className="td-process-note"><span><i className="running-node" />后台运行中</span><Button variant="ghost" size="sm" onClick={() => onAction('stop')}><Icon name="stop" />停止任务</Button></div>}
      {status === 'stopped' && <p className="td-state-note">进程已停止，以上为停止前的输出。</p>}
      {status === 'rejected' && <p className="td-state-note">此次请求已拒绝，命令未执行。</p>}
    </div>}
    {status === 'error' && <div className="td-error-panel"><p>{step.error}</p><Button variant="outline" size="sm" onClick={() => onAction('retry')}>重试</Button></div>}
    {status === 'running' && !step.background && <p className="td-state-note">正在重新连接企业通讯录…</p>}
    <CallDetails step={step} status={status} />
  </div>
}

function StepRow({ step, status, open, setOpen, onAction }: { step: Step; status: Status; open: boolean; setOpen: (open: boolean) => void; onAction: (action: 'retry' | 'stop' | 'approve' | 'reject') => void }) {
  const keys = Object.keys(step.input).slice(0, 1)
  const summary = step.command ? String(step.input.command) : step.target
  const isMcp = step.tool.kind === 'mcp'
  const identity = isMcp ? `${toolSource(step.tool)} · ${step.tool.name}` : toolTitle(step.tool)
  return <li className="td-step" data-status={status} data-step={step.id}>
    <span className="td-marker" title={statusText(step, status)} aria-label={statusText(step, status)}>{status === 'success' ? <Icon name="check" /> : status === 'error' ? <Icon name="alert" /> : status === 'running' ? <i className="running-node" /> : status === 'approval' ? <i className="td-approval-node" /> : <Icon name="stop" />}</span>
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="td-step-trigger" aria-label={`${identity}：${summary ?? (keys.map(key => `${key}: ${valueText(step.input[key])}`).join('，') || '无参数')}，${statusText(step, status)}`}>
        <span className="td-step-main" data-mcp={isMcp || undefined}>
          {isMcp ? <ToolName name={step.tool.name} source={toolSource(step.tool)} /> : <span className="td-step-title">{toolTitle(step.tool)}</span>}
          {summary ? <code className="td-target" title={summary}>{summary}</code> : keys.length ? <span className="td-argument-list">{keys.map(key => <span className="td-argument" key={key} title={`${key}: ${valueText(step.input[key])}`}><code>{key}: </code><span className={typeof step.input[key] !== 'string' ? 'td-mono' : undefined}>{valueText(step.input[key])}</span></span>)}</span> : null}
        </span>
        <span className="td-step-meta">{status !== 'success' && <span className="td-status-text">{statusText(step, status)}</span>}<Icon name="chevron" className="td-chevron" /></span>
      </CollapsibleTrigger>
      <CollapsibleContent>{open && <StepDetails step={step} status={status} onAction={onAction} />}</CollapsibleContent>
    </Collapsible>
  </li>
}

function Preview() {
  const [scene, setScene] = useState<Scene>(() => {
    const requested = new URLSearchParams(location.search).get('scene')
    return requested === 'edge' || requested === 'names' ? requested : 'workflow'
  })
  const [dark, setDark] = useState(new URLSearchParams(location.search).get('theme') === 'dark')
  const [narrow, setNarrow] = useState(false)
  const [openIds, setOpenIds] = useState(new Set<string>(new URLSearchParams(location.search).get('open')?.split(',') ?? []))
  const [statuses, setStatuses] = useState<Record<string, Status>>({})
  const [elapsed, setElapsed] = useState(23)
  const [notice, setNotice] = useState('')
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  const steps = scene === 'workflow' ? workflow : scene === 'edge' ? edge : longNames
  const getStatus = (step: Step) => statuses[step.id] ?? step.status
  const active = steps.some(step => getStatus(step) === 'running')
  const running = steps.filter(step => getStatus(step) === 'running').length
  const awaiting = steps.filter(step => getStatus(step) === 'approval').length
  const allOpen = steps.every(step => openIds.has(step.id))
  useEffect(() => { document.documentElement.classList.toggle('dark', dark) }, [dark])
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setElapsed(value => value + 1), 1000)
    return () => clearInterval(timer)
  }, [active])
  useEffect(() => () => timers.current.forEach(clearTimeout), [])
  const reset = (nextScene = scene) => {
    timers.current.forEach(clearTimeout)
    timers.current = []
    setScene(nextScene)
    setStatuses({})
    setElapsed(23)
    setNotice('')
    setOpenIds(new Set())
  }
  const act = (step: Step, action: 'retry' | 'stop' | 'approve' | 'reject') => {
    const status: Status = action === 'stop' ? 'stopped' : action === 'reject' ? 'rejected' : 'running'
    setStatuses(current => ({ ...current, [step.id]: status }))
    setNotice(action === 'stop' ? '示例进程已停止。' : action === 'reject' ? '示例请求已拒绝，命令未执行。' : action === 'approve' ? '已模拟授权，示例任务正在后台运行。' : '正在重试示例查询…')
    if (action === 'retry') timers.current.push(setTimeout(() => {
      setStatuses(current => ({ ...current, [step.id]: 'success' }))
      setNotice('重试完成，返回了示例查询结果。')
    }, 1000))
  }
  return <main className="td-demo">
    <header className="td-demo-toolbar"><div className="td-demo-brand"><span className="td-demo-symbol" aria-hidden="true"><i /><i /><i /><i /></span><h1>工具调用</h1><span className="td-preview-label">交互预览</span></div><div className="td-demo-controls"><Button variant="ghost" size="sm" aria-pressed={narrow} onClick={() => setNarrow(value => !value)}><Icon name="width" /><span>窄屏</span></Button><Button variant="ghost" size="icon-sm" aria-label={dark ? '切换浅色模式' : '切换深色模式'} title={dark ? '切换浅色模式' : '切换深色模式'} onClick={() => setDark(value => !value)}><Icon name={dark ? 'sun' : 'moon'} /></Button><Button variant="ghost" size="sm" onClick={() => reset()}><Icon name="reset" />重置</Button></div></header>
    <div className="td-demo-options"><div className="td-scene-switch" role="group" aria-label="预览场景"><Button variant="ghost" size="sm" aria-pressed={scene === 'workflow'} onClick={() => reset('workflow')}>完整流程</Button><Button variant="ghost" size="sm" aria-pressed={scene === 'edge'} onClick={() => reset('edge')}>边界案例</Button><Button variant="ghost" size="sm" aria-pressed={scene === 'names'} onClick={() => reset('names')}>长工具名</Button></div><p>示例数据 · 操作仅在此预览中生效</p></div>
    <div className="td-preview-frame" data-narrow={narrow || undefined}>
      <div className="td-conversation-heading"><span className="td-conversation-dot" /><span>{scene === 'workflow' ? '人员查询与项目检查' : scene === 'edge' ? '复杂输入与执行确认' : '长工具名称展示'}</span><span>MonkeyAI</span></div>
      <div className="td-conversation">
        <div className="td-user-message">{scene === 'workflow' ? '查一下李昌志的本季度 OKR，再检查项目配置、运行测试并启动预览。' : scene === 'edge' ? '用这些案例看看长命令、复杂参数和待确认的操作会怎么展示。' : '这些工具的名字很长，怎么分清每个工具？'}</div>
        <p className="td-assistant-message">{scene === 'workflow' ? '我会先核对人员与目标，再检查项目并启动开发服务器。' : scene === 'edge' ? '工具名称始终保留，参数按实际类型展示；需要确认时，先展示完整命令。' : '这里使用截图里的四个工具名。中间省略，保留操作名结尾；参数和结果为示例数据。'}</p>
        <div className="td-trace-heading"><div><span>执行过程</span><span className="td-trace-count">{steps.length} 个步骤</span></div><Button variant="ghost" size="sm" onClick={() => setOpenIds(allOpen ? new Set() : new Set(steps.map(step => step.id)))}>{allOpen ? '全部收起' : '全部展开'}</Button></div>
        <ol className="td-timeline">{steps.map(step => <StepRow key={step.id} step={step} status={getStatus(step)} open={openIds.has(step.id)} setOpen={open => setOpenIds(current => { const next = new Set(current); if (open) next.add(step.id); else next.delete(step.id); return next })} onAction={action => act(step, action)} />)}</ol>
        <div className="td-activity">{active ? <span className="activity-glyph" aria-hidden="true"><i /><i /><i /><i /><i data-hole="" /><i /><i /><i /><i /></span> : awaiting ? <i className="td-approval-node" aria-hidden="true" /> : <Icon name="check" />}<span>{active ? `${running} 项任务仍在运行` : awaiting ? '等待你的确认' : '本轮执行已结束'}</span><span className="td-activity-time">{Math.floor(elapsed / 60) ? `${Math.floor(elapsed / 60)} 分 ` : ''}{elapsed % 60} 秒</span></div>
        <p className="td-interaction-hint">点击任一步骤，查看参数、结果与原始调用。</p>
      </div>
    </div>
    <footer className="td-demo-footer"><span>MiSans · JetBrains Mono</span><span>支持展开、复制、重试、授权与停止</span></footer>
    <div className="td-notice" role="status" aria-live="polite">{notice}</div>
  </main>
}

createRoot(document.getElementById('root')!).render(<Preview />)
