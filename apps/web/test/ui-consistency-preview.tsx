/**
 * [INPUT]: 真实统一模型菜单与 UI 组件、生产 CSS 与隔离的预览运行时。
 * [OUTPUT]: 提供旧变更入口迁移、统一文件目录树、逐题问答、审批、普通/设计会话面板及原位切换和媒体工程的隔离验收；工作台工具菜单位于会话标题旁；workbench-session 使用 SessionWorkspace 挂载真实 SessionPage、消息流与输入框，使用隔离状态且不连接真实账号。
 * 审批场景加载桌面十语词表，支持请求展示期间切换语言。
 * [POS]: 仅测试夹具；fields 场景对照真实字段控件的焦点与错误样式；不登录账号，不调用模型，不写真实工作区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { SidebarProvider } from '@monkeyai/ui/components/sidebar'
import type { SessionView } from '../src/features/sessions/types'
import { createRoot } from 'react-dom/client'
import { createBrowserHost, isDesktopLocale } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import type { AudioCanvasNode, MediaProjectCanvasNode, MediaProjectClip, MediaProjectTrack, ModelListing } from '@monkeyai/protocol'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import { FieldRelationsPreview } from './field-relations-preview'
import '../src/app/styles.css'
import '../src/features/sessions/execution-trace.css'
import '../src/shared/ui/composer.css'
import '../src/features/design-canvas/design-canvas.css'
import '../src/app/emboss.css'

const params = new URLSearchParams(location.search)
const theme = params.get('theme') ?? 'light'
document.documentElement.dataset.theme = theme
document.documentElement.classList.toggle('dark', theme === 'dark' || theme === 'textured-gray')
document.documentElement.dataset.accent = params.get('accent') ?? 'ink'
const wav = new Uint8Array(44 + 44_100 * 2 * 3)
const header = new DataView(wav.buffer)
for (const [offset, value] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']] as const) for (let i = 0; i < value.length; i++) wav[offset + i] = value.charCodeAt(i)
header.setUint32(4, wav.length - 8, true); header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true)
header.setUint32(24, 44_100, true); header.setUint32(28, 88_200, true); header.setUint16(32, 2, true); header.setUint16(34, 16, true); header.setUint32(40, wav.length - 44, true)
const audioUrl = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} } : request.method.includes('workspace/link') ? { url: audioUrl } : request.method.includes('workspace/list') ? { path: '/preview', entries: [], nextOffset: null } : request.method.includes('workspace/changes') ? { git: params.get('git') !== 'false', files: params.get('scene') === 'changes' && params.get('git') !== 'false' ? [{ path: '/preview/index.html', operation: 'created', staged: false }, { path: '/preview/styles.css', operation: 'updated', staged: false }] : [] } : {})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const { initI18n, setLocale } = await import('../src/shared/i18n')
const language = params.get('lang')
await initI18n(isDesktopLocale(language) ? language : language === 'en' ? 'en-US' : 'zh-CN')
if (params.get('scene') === 'permission') Object.assign(window, { permissionLocalePreview: { setLocale } })
const { Button } = await import('@monkeyai/ui/components/button')
const { AudioTrimDialog } = await import('../src/features/design-canvas/AudioNodeContent')
const { MediaProjectEditor } = await import('../src/features/design-canvas/MediaProjectTools')
const { MediaProjectAdjustPanel } = await import('../src/features/design-canvas/MediaProjectAdjustPanel')
const { DesignTaskPicker, DesignCategoryPicker, DesignExamples } = await import('../src/features/sessions/DesignTaskPicker')
const { SessionControls } = await import('../src/widgets/session-controls/SessionControls')
const { SelectField } = await import('../src/shared/ui/SelectField')
const { SessionHeader } = await import('../src/features/sessions/SessionHeader')
const { SessionTools } = await import('../src/pages/SessionTools')
const { WorkspacePanel } = await import('../src/features/workspace/WorkspacePanel')
const { WorkbenchToolButtons } = await import('../src/features/workspace/WorkbenchPanels')
const { SessionWorkspace, WorkspaceChatClose } = await import('../src/features/workspace/SessionWorkspace')
const { WorkbenchTools } = await import('../src/features/workspace/WorkbenchTools')
const { useContextPanel } = await import('../src/features/workspace/useContextPanel')
const { PermissionCard, QuestionCard } = await import('../src/features/sessions/InteractionCards')
const { PermissionControl } = await import('../src/features/sessions/ComposerControls')
const { TypographyPreview } = await import('./typography-preview')
const Shell = params.get('scene') === 'workbench-shell' ? (await import('../src/app/shell/AppShell')).AppShell : null
const FullSessionPage = Shell || params.get('scene') === 'workbench-session' ? (await import('../src/pages/SessionPage')).SessionPage : null
if (FullSessionPage) {
  const { useSessions } = await import('../src/features/sessions/store')
  const { useSettings } = await import('../src/features/settings/store')
  const { writeSessionUiState, readSessionUiState } = await import('../src/shared/session-ui-state')
  const previewAt = Date.UTC(2026, 9, 30, 10, 25)
  const session: SessionView = {
    id: 'workbench-full', title: '介绍花豹', cwd: '/preview', isDefaultWorkspace: true,
    thinking: null, configuring: false, mode: 'auto', status: 'interrupted', tasks: [], plan: [], files: [], toolCalls: {},
    ask: null, question: null, olderCursor: null, newerCursor: null, pages: [], loading: null, newMessages: false, sending: false,
    design: { designType: 'video', phase: 'APPLICATION', designSessionId: 'workbench-full', localDesignPath: '.monkeyai/design/workbench-full', templateRef: null, designSystemRef: null, mediaModelId: null, snapshot: { localVersion: 1, remoteVersion: 1, status: 'local' }, provider: { status: 'ready' } },
    messages: [
      { id: 'request', role: 'user', at: previewAt, parts: [{ type: 'text', text: '做一份介绍花豹的演示文稿，突出它的斑纹、栖息地和生活习性。' }] },
      { id: 'response', role: 'assistant', at: previewAt + 60000, startedAt: previewAt, endedAt: previewAt + 60000, parts: [{ type: 'text', text: '## 花豹：森林中的独行猎手\n\n封面以花豹为主角。环状斑块使用断裂的深色轮廓，更接近真实毛皮的纹理。\n\n### 内容安排\n\n- 外形与识别：环状斑纹、修长体型与有力的四肢。\n- 栖息地：森林、草原以及山地边缘。\n- 生活习性：独居、善于攀爬，主要在黄昏与夜间活动。\n\n你可以继续修改内容，也可以从对话框上方打开需要的工具。' }] },
    ],
  }
  useSessions.setState({ ready: true, views: { [session.id]: session }, open: async () => {}, queue: async () => {} })
  useSettings.setState({ load: async () => {} })
  if (!readSessionUiState(':' + session.id).workbenchPanels) writeSessionUiState(':' + session.id, { workbenchPanels: [] })
  if (Shell) {
    const { usePrefs } = await import('../src/shared/prefs/store')
    const { useWorkspacePanel } = await import('../src/features/workspace/store')
    usePrefs.setState({ sidebarOpen: false })
    useSessions.setState({ sessions: [{ id: session.id, title: session.title, cwd: session.cwd, createdAt: '2026-10-30', updatedAt: '2026-10-30', status: 'interrupted' }] })
    const scope = { accountId: '', sessionId: session.id }, store = useWorkspacePanel.getState()
    for (const tool of ['canvas', 'browser', 'files'] as const) store.showTool(scope, tool)
    store.selectFile(scope, { source: 'workspace', path: '说明.md', mode: 'content' })
    store.setLayout(scope, 'grid')
  }
}

function FullSessionPreview() {
  const workspace = useContextPanel()
  return <SessionWorkspace scope={workspace.scope} visible={workspace.visible}>{FullSessionPage && <FullSessionPage />}</SessionWorkspace>
}

function QuestionPreview() {
  const [result, setResult] = useState('')
  const questions = [
    { header: '场合', question: params.has('long') ? '最终交付以哪个为准？应用已修好并实测通过，但两个画布节点仍是旧版：旧字号层级、没有搜索筛选、390px 下勾选框偏大。' : '这份「花豹」演示主要用在什么场合？', multiSelect: false, options: [
      { label: '课堂/科普讲解', description: '面向学生或普通听众，讲清花豹是什么、怎么生活、为何特别' },
      { label: '自然保护主题分享', description: '面向公众或机构，侧重濒危现状、人兽冲突与保护行动' },
      { label: '内容创作素材', description: '为视频、文章或社交媒体准备，偏视觉冲击与知识点提炼' },
    ] },
    { header: '内容', question: '希望重点介绍哪些内容？', multiSelect: true, options: [
      { label: '栖息地与生活习性', description: '用具体场景讲清它如何适应环境' },
      { label: '自然保护与行动', description: '用真实案例说明威胁与保护方式' },
    ] },
    { header: '详略', question: '希望讲多深、多长？', multiSelect: false, options: [
      { label: '约 8 页的概览', description: '封面、6 页内容与收尾，每页一个核心知识点' },
      { label: '约 15 页的完整讲解', description: '加入案例、对比图和互动问题' },
    ] },
  ].map((question, i) => params.get('input') === 'only' || (params.get('input') === 'mixed' && i !== 1) ? { ...question, multiSelect: false, options: [] } : question)
  return <main style={{ maxWidth: 680, margin: '0 auto', padding: '32px 16px' }}>
    <p className="mb-5 text-sm" data-question-surrounding>内容已经整理好了，继续前需要你确认下面的问题。</p>
    {result ? <pre data-question-result className="whitespace-pre-wrap break-words">{result}</pre> : <QuestionCard ask={{ requestId: 'question-preview', questions: params.has('single') ? questions.slice(0, 1) : questions, resolve() {} }} onSubmit={answers => setResult(JSON.stringify(answers))} onSkip={() => setResult('稍后回答')} />}
    <p className="mt-5 text-xs text-muted-foreground" data-question-surrounding>等待你的回答</p>
  </main>
}

function PermissionPreview() {
  const [mode, setMode] = useState('auto')
  const [pending, setPending] = useState(true)
  const [result, setResult] = useState('')
  const cwd = '/Users/demo/Library/Application Support/MonkeyAI/workspaces/chat-preview'
  const description = params.get('purpose') === 'missing' ? undefined : params.get('purpose') ?? '启动本地静态服务器'
  const changeMode = async (next: string) => {
    setMode(next)
    if (next === 'bypassPermissions') { setPending(false); setResult('已开启完全信任，正在继续') }
  }
  return <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 p-4 sm:p-8">
    <p className="text-sm">网页已生成，接下来检查页面能否正常打开。</p>
    {pending && <PermissionCard ask={{ id: 'preview-approval', toolCall: { toolCallId: 'preview-command', name: 'Bash', rawInput: { description, command: `cd "${cwd}" && (python3 -m http.server 8765 >/tmp/snake_server.log 2>&1 &) ; sleep 1; curl -s -o /dev/null -w "%{http_code}\\n" http://127.0.0.1:8765/index.html` } }, options: [{ optionId: 'once', kind: 'allow_once', name: '允许' }, { optionId: 'always', kind: 'allow_always', name: '总是允许' }, { optionId: 'reject', kind: 'reject_once', name: '拒绝' }], resolve() {} }} cwd={cwd} permissions={{ mode, onChange: changeMode }} onAnswer={id => { setPending(false); setResult(id === 'once' ? '已允许这次操作' : '已拒绝这次操作') }} />}
    {result && <p role="status" className="text-sm" data-permission-result>{result}</p>}
    {!pending && <QuestionCard ask={{ requestId: 'business-choice', questions: [{ header: '方案', question: '页面使用哪一种配色？', multiSelect: false, options: [{ label: '浅色', description: '' }, { label: '深色', description: '' }] }], resolve() {} }} onSubmit={() => setResult('已记录配色选择')} onSkip={() => {}} />}
    <div className="mt-auto rounded-xl border p-3">
      <textarea aria-label="消息草稿" className="mb-2 w-full resize-none bg-transparent text-sm outline-none" defaultValue="保留未发送的草稿" />
      <PermissionControl mode={mode} onChange={next => { void changeMode(next).catch(() => {}) }} />
    </div>
  </main>
}

function DesignNavigationCanvas({ deck }: { deck: boolean }) {
  const workspace = useContextPanel()
  return <div style={{ height: '100%', padding: '90px 24px' }}>
    {deck && <div className="design-canvas-global-toolbar" role="toolbar" aria-label="画布工具">
      <button type="button" onClick={() => workspace.openWorkspaceFile('presentation.pptx', { mode: 'preview' })}>预览 PPT</button>
    </div>}
    <textarea aria-label="画布草稿" defaultValue="保留我的画布草稿" />
  </div>
}

function DesignNavigationPreview() {
  const workspace = useContextPanel()
  const deck = params.get('deck') === 'true'
  useEffect(() => {
    workspace.restore(true)
    if (params.get('surface') === 'files') {
      for (const tool of ['canvas', 'browser', 'terminal'] as const) workspace.closeTool(tool)
      workspace.showTool('files')
    }
  }, [workspace.restore, workspace.closeTool, workspace.showTool])
  return <div style={{ height: '100svh', padding: 12 }}><div className="session-workspace-tools is-workbench" style={{ height: '100%', display: 'flex', flexDirection: 'column', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
    <SessionTools design cwd="/preview" sessionId={workspace.scope.sessionId} scope={workspace.scope} navigation={null} deck={deck}
      panels={workspace.panels} onOpenPanel={workspace.showTool} onReplacePanel={workspace.replaceTool} onClosePanel={workspace.closeTool}
      files={[]}>
      <DesignNavigationCanvas deck={deck} />
    </SessionTools>
  </div></div>
}

function WorkbenchPreview() {
  const workspace = useContextPanel()
  useEffect(() => {
    workspace.restore(true)
    if (params.get('all') === 'true') for (const tool of ['browser', 'files', 'terminal'] as const) workspace.showTool(tool)
  }, [workspace.restore, workspace.showTool])
  const session = { id: workspace.scope.sessionId, title: '我的工作台', cwd: '/preview', isDefaultWorkspace: true, status: 'interrupted' as const, ask: null, question: null, files: [], tasks: [] }
  return <div className="flex" style={{ height: '100svh' }}>
    <aside className="preview-session-sidebar" style={{ width: 'min(180px, 16vw)', flex: 'none', padding: 'min(16px, 2vw)', background: 'var(--sidebar)' }}><p className="mb-5 text-sm">我的会话</p><p className="text-sm text-muted-foreground">我的工作台</p></aside>
    <SessionWorkspace scope={workspace.scope} visible={workspace.visible} tools={
      <WorkbenchTools scope={workspace.scope} panels={workspace.panels} onReplace={workspace.replaceTool} onClose={workspace.closeTool}
        renderCanvas={() => <div style={{ flex: 1, padding: 24, background: 'var(--muted)' }}><h2 style={{ marginBottom: 16 }}>自由安排你的创作空间</h2><textarea aria-label="画布草稿" defaultValue="保留未保存的画布内容" style={{ width: '100%', minHeight: 100, padding: 12, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--background)' }} /></div>}
        renderPanel={(tool, active) => <WorkspacePanel cwd="/preview" files={[]} fixedTab={tool} active={active} />} />
    }>
      <div className="chat-page flex h-full min-h-0 flex-col">
        <SessionHeader session={session} sidebarTrigger={false} closeAction={<WorkspaceChatClose />} tools={<WorkbenchToolButtons scope={workspace.scope} sessionTitle={session.title} panels={workspace.panels} layout={workspace.layout} onOpen={workspace.showTool} onClose={workspace.closeTool} onLayoutChange={workspace.setLayout} />} />
        <div className="chat-body"><div className="chat-main chat-column" style={{ padding: 24 }}><p>你可以在这里继续对话。</p><p>从上方打开需要的工具。</p></div></div>
        <div style={{ padding: 16 }}><textarea aria-label="对话草稿" defaultValue="对话始终保留" style={{ width: '100%', padding: 12, border: '1px solid var(--border)', borderRadius: 8 }} /></div>
      </div>
    </SessionWorkspace>
  </div>
}

function ChangesPreview() {
  const workspace = useContextPanel()
  useEffect(() => workspace.showTool('changes'), [workspace.showTool])
  const files = params.get('empty') === 'true' ? [] : [{ path: '/preview/index.html', operation: 'created' as const, toolCallId: 'write', messageId: 'm' }]
  return <main style={{ height: '100svh', padding: 12 }}>
    {params.get('layout') === 'design' ? <div className="session-workspace-tools is-workbench" style={{ height: '100%' }}><SessionTools design cwd="/preview" sessionId={workspace.scope.sessionId} scope={workspace.scope} navigation={null}
      panels={workspace.panels} onOpenPanel={workspace.showTool} onReplacePanel={workspace.replaceTool} onClosePanel={workspace.closeTool}
      files={files}>
      <div />
    </SessionTools></div> : <WorkspacePanel cwd="/preview" files={files} />}
  </main>
}

function HeaderPreview() {
  const [panel, setPanel] = useState<'browser' | 'workspace' | null>(null)
  const session = { id: 'preview', title: '生成一段四秒视频并检查会话页头在长标题下的显示效果', cwd: '/preview', isDefaultWorkspace: true, status: 'interrupted' as const, ask: null, question: null, files: [], tasks: [] }
  const header = <SessionHeader session={session} sidebarTrigger={false} closeAction={<WorkspaceChatClose />}
    browser={{ visible: panel === 'browser', toggle: () => setPanel(value => value === 'browser' ? null : 'browser') }}
    workspace={{ visible: panel === 'workspace', toggle: () => setPanel(value => value === 'workspace' ? null : 'workspace') }}
 />
  const content = <>
    <div className="chat-scroll min-h-0 flex-1 overflow-y-auto" data-preview-scroll><div className="chat-column py-6">
      {Array.from({ length: 32 }, (_, index) => <p key={index} className="mb-4 text-sm">滚动验收 {index + 1}：内容在面板内部滚动，页头与草稿区域保持可达。</p>)}
    </div></div>
    <div className="chat-column py-4"><textarea aria-label="验收草稿" defaultValue="保留未发送的文字" className="w-full rounded-lg border border-border p-3 text-sm" /></div>
  </>
  const conversation = <div className="chat-page flex h-full min-h-0 flex-col">{header}{content}</div>
  const visible = params.get('dock') === 'design' || params.get('dock') === 'workspace'
  return <div className="flex" style={{ height: '100svh' }}><SessionWorkspace scope={{ accountId: '', sessionId: 'header-preview' }} visible={visible} tools={<div aria-label="画布面板" />}>{conversation}</SessionWorkspace></div>
}

const models: ModelListing[] = (['image', 'video'] as const).map(kind => ({ id: kind, model: 'preview', kind, display_name: kind === 'image' ? '预览生图模型' : '预览视频模型', ready: true, source: 'system', protocol: kind === 'image' ? 'image_generation' : 'video_generation', ownership_type: 'system', user: { id: 'preview', name: 'Preview' }, credit_multiplier: 1, context_window_tokens: 0, max_output_tokens: 0, supports_vision: false }))
const audio: AudioCanvasNode = { id: 'audio', type: 'audio', title: '音频剪辑验收', source: 'voice.wav', durationMs: 3000, x: 0, y: 0, width: 480, height: 112, zIndex: 0 }
const project: MediaProjectCanvasNode = { id: 'project', type: 'media-project', projectKind: 'video', title: 'UI 验收工程', durationMs: 6000, x: 0, y: 0, width: 1920, height: 1080, zIndex: 0, tracks: [{ id: 'text', kind: 'text', name: '文字', clips: [{ id: 'caption', kind: 'text', text: '用户作品的字体和颜色保持独立', startMs: 0, durationMs: 6000, style: { fontFamily: 'Arial', fontSize: 56, fontWeight: 400, color: '#ffffff', textAlign: 'center', lineHeight: 1.4, letterSpacing: 0 } }] }] }
function AdjustPreview() {
  const kind = params.get('kind') ?? 'video'
  const text = { id: 'text', kind: 'text' as const, text: '窄栏文字样式验收', startMs: 0, durationMs: 4460, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 700, color: '#ffffff', textAlign: 'center' as const, lineHeight: 1.2, letterSpacing: 0 } }
  const [clip, setClip] = useState<MediaProjectClip>(() => kind === 'text' || kind === 'subtitle' ? text : {
    id: 'visual', kind: kind === 'audio' ? 'audio' : kind === 'image' ? 'image' : 'video', title: '按照分镜01生成雨落画面视频——检查很长的片段名称', source: 'assets/images/preview.png', startMs: 0, durationMs: 4460,
    ...(kind === 'audio' ? {} : { effects: [{ kind: 'blur' as const, intensity: .5 }], chromaKey: { enabled: true, keyColor: { r: 0, g: 1, b: 0 }, tolerance: .3, edgeSoftness: .1, spillSuppression: .5 }, masks: [{ id: 'mask', shape: 'rectangle' as const, points: [{ x: .25, y: .25 }, { x: .75, y: .75 }], feathering: 0, expansion: 0, opacity: 1, inverted: false }] }),
  })
  const track: MediaProjectTrack = { id: 'track', kind: kind === 'subtitle' ? 'subtitle' : kind === 'text' ? 'text' : kind === 'audio' ? 'audio' : 'video', name: '验收轨道', clips: [clip], locked: params.get('locked') === 'true' }
  return <div className="media-project-editor" style={{ width: Math.min(Number(params.get('width')) || 330, innerWidth), height: '100svh' }}>
    <div className="media-project-workspace"><aside className="media-project-library" style={{ width: '100%' }}><div className="media-project-library-content">
      <MediaProjectAdjustPanel clip={clip} track={track} projectSize={{ width: 1920, height: 1080 }} sourceSize={{ width: 1920, height: 1080 }} onCrop={() => {}} onChange={update => setClip(current => update(current))} />
    </div></aside></div><output data-adjust-value hidden>{JSON.stringify(clip)}</output>
  </div>
}

function Preview() {
  const [mode, setMode] = useState(true)
  const [open, setOpen] = useState(false)
  const [ratio, setRatio] = useState('16:9')
  const [model, setModel] = useState({})
  if (params.get('scene') === 'question') return <QuestionPreview />
  if (params.get('scene') === 'permission') return <PermissionPreview />
  if (params.get('scene') === 'typography') return <TypographyPreview />
  if (params.get('scene') === 'fields') return <FieldRelationsPreview />
  if (params.get('scene') === 'design-navigation') return <MemoryRouter initialEntries={['/sessions/navigation-preview']}><DesignNavigationPreview /></MemoryRouter>
  if (Shell && FullSessionPage) return <MemoryRouter initialEntries={['/sessions/workbench-full']}><Routes><Route element={<Shell />}><Route path="/sessions/:id" element={<FullSessionPage />} /></Route></Routes></MemoryRouter>
  if (FullSessionPage) return <div className="flex" style={{ height: '100svh' }}><MemoryRouter initialEntries={['/sessions/workbench-full']}><aside className="preview-session-sidebar" style={{ width: 'min(180px, 16vw)', flex: 'none', padding: 'min(16px, 2vw)', background: 'var(--sidebar)' }}><p className="mb-5 text-sm">我的会话</p><p className="text-sm text-muted-foreground">我的工作台</p></aside><div className="flex min-w-0 flex-1"><Routes><Route path="/sessions/:id" element={<FullSessionPreview />} /></Routes></div></MemoryRouter></div>
  if (params.get('scene') === 'workbench') return <MemoryRouter initialEntries={['/sessions/workbench-preview']}><WorkbenchPreview /></MemoryRouter>
  if (params.get('scene') === 'changes') return <MemoryRouter initialEntries={['/sessions/changes-preview']}><ChangesPreview /></MemoryRouter>
  if (params.get('scene') === 'header') return <HeaderPreview />
  if (params.get('scene') === 'adjust') return <AdjustPreview />
  if (params.get('scene') === 'media') return <div className="media-project-page"><MediaProjectEditor sessionId="preview" designPath="preview" node={project} nodes={[]} onClose={() => {}} onConfirm={async () => {}} onExportToCanvas={async () => {}} /></div>
  return <main style={{ maxWidth: 960, margin: '0 auto', padding: 24 }}>
    <h1 className="mb-6 text-lg font-semibold">MonkeyAI · UI 一致性验收</h1>
    <DesignTaskPicker active={mode} onChange={setMode} />
    <div className="my-6"><DesignCategoryPicker onPrimaryChange={() => {}} /></div>
    <div className="flex flex-wrap items-center gap-4">
      <Button onClick={() => setOpen(true)}>打开音频剪辑</Button>
      <div style={{ width: 140 }}><SelectField label="画幅" value={ratio} options={['16:9', '1:1', '9:16'].map(value => ({ value, label: value }))} onChange={setRatio} /></div>
      <SessionControls models={models} thinking={null} media={{ value: model, onChange: setModel }} onModelChange={() => {}} onThinkingChange={() => {}} />
    </div>
    <DesignExamples value={{ designType: 'prototype', templateRef: null, designSystemRef: null, mediaModelId: null }} loading={false} catalog={{ templates: [], designSystems: [], ohMyInspireMcpConnected: false, error: '离线验收：检查失败说明与重试入口' }} onRetry={() => {}} onChange={() => {}} onUse={() => {}} />
    {open && <AudioTrimDialog sessionId="preview" designPath="preview" node={audio} onClose={() => setOpen(false)} onConfirm={() => setOpen(false)} />}
  </main>
}
const needsSidebar = ['workbench', 'workbench-session'].includes(params.get('scene') ?? '')
createRoot(document.getElementById('root')!).render(needsSidebar ? <SidebarProvider style={{ display: 'contents' }}><Preview /></SidebarProvider> : <Preview />)
