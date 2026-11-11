/**
 * [INPUT]: 真实会话、工具详情、目录组件与生产样式，隔离的运行时、示例数据与页面注入的摘要开关。
 * [OUTPUT]: 实际组件的批次小结、单行操作对象、多步骤直出与流式更新、技术详情及视频交互预览。
 * [POS]: 本地验收入口；不登录账号，不调用模型或执行命令。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import type { ToolCallView } from '../src/entities/tool-call/types'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'
import '../src/app/emboss.css'
import '../src/shared/ui/activity.css'
import '../src/features/workspace/workspace.css'

const params = new URLSearchParams(location.search)
const videoShape = params.get('videoShape') ?? 'landscape'
const videoSize = videoShape === 'portrait' ? { width: 360, height: 640 } : videoShape === 'square' ? { width: 480, height: 480 } : { width: 640, height: 360 }
const videoMetadata = params.get('videoMetadata') === 'missing' ? {} : params.get('videoMetadata') === 'wrong' ? { width: 640, height: 360 } : videoSize
document.documentElement.classList.toggle('dark', params.get('theme') === 'dark')
document.documentElement.dataset.accent = 'ink'
installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  : request.method === '_monkeyai/workspace/link' ? { url: new URL(`/test/generated-video.webm?shape=${videoShape}`, location.href).href }
  : request.method === '_monkeyai/workspace/list' ? { path: '/preview', entries: [{ name: 'preview.webm', path: '/preview/preview.webm', kind: 'file' }], nextOffset: null }
  : request.method === '_monkeyai/workspace/read' ? { path: '/preview/preview.webm', kind: 'unavailable', reason: 'binary' } : {})
window.monkeyai = { ...createBrowserHost(), kind: ['video', 'file-video'].includes(params.get('scene') ?? '') ? 'browser' : 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const { initI18n } = await import('../src/shared/i18n')
await initI18n(params.get('lang') === 'en' ? 'en-US' : 'zh-CN')
const { AssistantMessage } = await import('../src/features/sessions/AssistantMessage')
const { useSettings } = await import('../src/features/settings/store')
const { ToolDetails } = await import('../src/entities/tool-call/ToolDetails')
const { ToolCatalogItem } = await import('../src/entities/tool-call/ToolCatalogItem')
const { ServerLabelsContext } = await import('../src/entities/tool-call/server-labels')
const { Button } = await import('@monkeyai/ui/components/button')
const { FilesWorkspace } = await import('../src/features/workspace/FilesWorkspace')
const { useWorkspacePanel, EMPTY_WORKSPACE } = await import('../src/features/workspace/store')
const videoScope = { accountId: 'preview', sessionId: 'preview-video' }
function VideoFileScene() {
  const view = useWorkspacePanel(state => state.views['preview:preview-video'] ?? EMPTY_WORKSPACE)
  return <section style={{ height: 450 }} aria-label="视频文件查看区">
    <FilesWorkspace scope={videoScope} cwd="/preview" files={[]} view={view} active />
  </section>
}

const makeCall = (id: string, name: string, input: unknown, output?: string, status: ToolCallView['status'] = 'completed'): ToolCallView => ({ id, name, title: name, input, output, status })
const toolNames = ['queryaudits', 'querybugs', 'querydevices', 'queryrelease'].map(operation => 'cs-1e4d5facb1b34f0f1bdf08f5d2__release__release__' + operation)
const workflow = [
  makeCall('read', 'Read', { file_path: '/preview/package.json' }, '1\t{\n2\t  "name": "monkeyai"\n3\t}\n'),
  makeCall('failed', 'mcp__directory__search_people', { query: 'chaitin' }, '连接超时，10 秒内未收到响应。', 'failed'),
  makeCall('person', 'mcp__directory__search_people', { name: '李昌志', active_only: true, limit: 10 }, '{\n  "name": "李昌志",\n  "department": "产品研发部"\n}'),
  makeCall('okr', 'mcp__zhiyong__cs-demo__okr__okr__getcurrentokr', { name: '李昌志', period: '2026 Q4' }, '{\n  "objectives": []\n}'),
  makeCall('edit', 'Edit', { file_path: '/preview/package.json', old_string: '"test": "node test.js"', new_string: '"test": "node --test"' }, 'Updated package.json'),
  makeCall('test', 'Bash', { command: 'pnpm test', description: '运行项目测试，确认配置修改没有影响现有行为。', timeout: 120000 }, '> monkeyai test\n> node --test\n\n✔ configuration\n✔ tool presentation\n✔ session lifecycle\n\nTests: 24 passed, 24 total\nDuration: 3.6s'),
  makeCall('running', 'Bash', { command: 'pnpm dev:web', run_in_background: true }, undefined, 'in_progress'),
]
const namedCalls = toolNames.map((name, index) => makeCall('long-' + index, 'mcp__zhiyong__' + name, { id: 'demo-1042' }, '{"items":[],"total":0}'))
const edgeCalls = [
  makeCall('nested', 'mcp__unknown_service__search_documents', { query: 'release notes', filters: { status: 'open', owners: ['a', 'b'] }, active_only: false, offset: 0, ids: [], cursor: null, empty: '' }, '{partial'),
  makeCall('long-operation', 'mcp__unknown_service__a_very_long_operation_name_with_no_namespace_separator', {}, '{}'),
  makeCall('empty', 'mcp__unknown_service__list_workspaces', {}, ''),
  makeCall('partial', 'mcp__unknown_service__streaming_tool', '{"query":', undefined, 'in_progress'),
]
const labels = new Map([['directory', '企业通讯录'], ['zhiyong', '致用']])
const videoCalls = [makeCall('video', 'mcp__monkeyai-media__media_generate_video', { prompt: '本地播放器样本' }, JSON.stringify({ source_path: '.monkeyai/media/generated/preview.webm', mime_type: 'video/webm', ...videoMetadata, duration_ms: 4000 }))]

function Preview() {
  const summariesEnabled = useSettings(state => state.config?.display.tool_use_summaries ?? true)
  const [scene, setScene] = useState(params.get('scene') ?? 'workflow')
  const [dark, setDark] = useState(params.get('theme') === 'dark')
  const [videoRevision, setVideoRevision] = useState(0)
  const [batchRevision, setBatchRevision] = useState(0)
  const [batchFinished, setBatchFinished] = useState(false)
  const batchCalls: ToolCallView[] = [
    { ...makeCall('batch', 'ExecuteCode', { code: 'const first = await tools.Bash({ command: "pwd && ls" });\nconst second = await tools.Bash({ command: "ls -a .ohmyagent" });\ntext(first.content); text(second.content);' },
      batchFinished ? JSON.stringify({ output: '/preview\npackage.json\nsrc\nAGENTS.md', tool_calls: [] }) : undefined, batchFinished ? 'completed' : 'in_progress'), summary: '检查工作目录和配置目录' },
    { ...makeCall('directory', 'Bash', { command: 'pwd && ls', description: '查看工作目录' }, '/preview\npackage.json\nsrc'), parentToolCallId: 'batch' },
    { ...makeCall('config', 'Bash', { command: 'ls -a .ohmyagent', description: '查看配置目录' }, batchFinished || batchRevision ? 'AGENTS.md' : undefined, batchFinished || batchRevision ? 'completed' : 'in_progress'), parentToolCallId: 'batch' },
    ...(batchRevision ? [{ ...makeCall('config-read', 'Read', { file_path: '/preview/.ohmyagent/AGENTS.md' }, '1\t项目开发规则'), parentToolCallId: 'batch' }] : []),
    { ...makeCall('read-batch', 'ExecuteCode', { code: 'await tools.Read({ file_path: "/preview/SKILL.md" });' }, JSON.stringify({ output: '', tool_calls: [] })), summary: '核对项目规范' },
    { ...makeCall('read-target', 'Read', { file_path: '/preview/SKILL.md' }, '1\t示例项目规范'), parentToolCallId: 'read-batch' },
    makeCall('edit-batch', 'ExecuteCode', { code: 'await tools.Edit({ file_path: "/preview/src/App.tsx", old_string: "before", new_string: "after" });' }, JSON.stringify({ output: '', tool_calls: [] })),
    { ...makeCall('edit-target', 'Edit', { file_path: '/preview/src/App.tsx', old_string: 'before', new_string: 'after' }, 'Updated src/App.tsx'), parentToolCallId: 'edit-batch' },
    { ...makeCall('script', 'ExecuteCode', { code: 'const rows = [1, 2, 3]; text(rows.length);' }, JSON.stringify({ output: '共整理 3 条记录。', tool_calls: [] })), summary: '整理表格数据' },
  ]
  const currentVideoCalls = videoRevision ? videoCalls.map(call => ({ ...call, output: JSON.stringify({ ...JSON.parse(call.output!), usage: { revision: videoRevision } }), outputTruncated: false })) : videoCalls
  const calls = scene === 'batches' ? batchCalls : scene === 'video' ? currentVideoCalls : scene === 'names' ? namedCalls : scene === 'edge' ? edgeCalls : workflow
  return <ServerLabelsContext value={labels}>
    <main className="mx-auto max-w-4xl px-4 py-8 sm:px-8">
      <header className="mb-8 flex items-center justify-between gap-4">
        <div><h1 className="text-base font-medium">工具展示</h1><p className="mt-1 text-xs text-muted-foreground">本地应用组件 · 示例数据</p></div>
        <Button size="sm" variant="ghost" onClick={() => { setDark(!dark); document.documentElement.classList.toggle('dark', !dark) }}>{dark ? '浅色' : '深色'}</Button>
      </header>
      <nav className="mb-6 flex flex-wrap gap-2" aria-label="预览场景">
        {([['workflow', '会话记录'], ['batches', '批次操作'], ['names', '长工具名'], ['catalog', '工具列表'], ['edge', '复杂参数'], ['approval', '命令审批'], ['video', '视频菜单'], ['file-video', '视频文件']] as const).map(([key, label]) => <Button key={key} variant={scene === key ? 'secondary' : 'ghost'} size="sm" aria-pressed={scene === key} onClick={() => setScene(key)}>{label}</Button>)}
        {scene === 'batches' && <>
          <Button size="sm" variant="ghost" onClick={() => setBatchRevision(value => value + 1)}>补充执行结果</Button>
          <Button size="sm" variant="ghost" onClick={() => setBatchFinished(true)}>结束执行</Button>
        </>}
        {scene === 'video' && <Button size="sm" variant="ghost" onClick={() => setVideoRevision(value => value + 1)}>补全视频结果</Button>}
      </nav>
      {scene === 'file-video' ? <VideoFileScene /> : scene === 'catalog' ? <section className="divide-y" aria-label="致用工具列表">{toolNames.map(name => <ToolCatalogItem key={name} name={name} description={'Release.Release_ALL.Release_ALL/' + name.slice(name.lastIndexOf('__') + 2)} />)}</section>
        : scene === 'approval' ? <ToolDetails approval call={makeCall('approval', 'Bash', { command: 'pnpm install\npnpm build', description: '安装依赖并构建项目。', run_in_background: true, timeout: 120000 }, undefined, 'pending')} cwd="/preview" />
        : <AssistantMessage summariesEnabled={summariesEnabled} key={scene} sessionId={scene === 'video' ? 'preview-video' : undefined} parts={calls.map(call => ({ type: 'tool_call', toolCallId: call.id }))} toolCalls={Object.fromEntries(calls.map(call => [call.id, call]))} streaming={scene !== 'video' && !(scene === 'batches' && batchFinished)} running={scene !== 'video' && !(scene === 'batches' && batchFinished)} cwd="/preview" />}
    </main>
  </ServerLabelsContext>
}
createRoot(document.getElementById('root')!).render(<Preview />)
