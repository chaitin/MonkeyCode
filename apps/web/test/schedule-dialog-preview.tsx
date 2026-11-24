/**
 * [INPUT]: 首页任务输入框、项目底栏、专家和模型控件，以及本地示例数据。
 * [OUTPUT]: 计划编辑复用首页输入框，运行追问复用会话输入框；两者仅向预览页发送草稿。
 * [POS]: 仅预览，不连接账号，不保存计划。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import type { ModelListing, SessionPermissionMode } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { Folder01Icon } from '@hugeicons/core-free-icons'
import { DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { TooltipProvider } from '@monkeyai/ui/components/tooltip'
import { ConversationComposer, type ComposerHandle } from '../src/features/sessions/ConversationComposer'
import { ExpertChip } from '../src/widgets/capabilities/ExpertChip'
import { SessionControls } from '../src/widgets/session-controls/SessionControls'
import { initI18n } from '../src/shared/i18n'
import { ThemeProvider } from '../src/shared/theme/ThemeProvider'
import '../src/app/styles.css'
import '../src/shared/ui/composer.css'
import '../src/pages/home.css'
import '../src/widgets/session-controls/session-controls.css'
import '../src/app/emboss.css'

await initI18n('zh-CN')
const params = new URLSearchParams(location.search)
const runKey = params.get('run')
const user = { id: 'preview', name: '预览' }
const models: ModelListing[] = ['GPT-Ox', 'DeepSeek-V4.1-Flash', 'DeepSeek-V4-Pro'].map((name, index) => ({
  id: `preview-${index}`, model: `preview-${index}`, display_name: name, protocol: 'openai_chat_completions', kind: 'text',
  source: 'system', ready: true, ownership_type: 'system', user, credit_multiplier: 1,
  supports_vision: true, context_window_tokens: 128000, max_output_tokens: 8192,
}))
const skills = [
  { name: 'brief', description: '整理简报' }, { name: 'review', description: '检查交付时间' },
  { name: 'sync', description: '核对素材清单' }, { name: 'report', description: '汇总项目进展' },
]
const files = ['项目进展.md', '交付清单.md']

class Boundary extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: '' }
  static getDerivedStateFromError(error: unknown) { return { error: error instanceof Error ? error.stack ?? error.message : String(error) } }
  render() { return this.state.error ? <pre>{this.state.error}</pre> : this.props.children }
}
function Preview() {
  const composer = useRef<ComposerHandle>(null)
  const [expertId, setExpertId] = useState('')
  const [modelId, setModelId] = useState(models[0]!.id)
  const [mode, setMode] = useState<SessionPermissionMode>('auto')
  const entry = useRef<HTMLElement>(null)
  useEffect(() => { if (!runKey) composer.current?.setText(params.get('prompt') ?? '') }, [])
  useEffect(() => {
    const node = entry.current
    if (!node || parent === window) return
    const resize = () => parent.postMessage({ type: 'schedule-composer-size', height: Math.ceil(node.getBoundingClientRect().height), expanded: !!node.querySelector('[data-expanded]') }, '*')
    const size = new ResizeObserver(resize)
    const state = new MutationObserver(resize)
    size.observe(node)
    state.observe(node, { subtree: true, attributes: true, attributeFilter: ['data-expanded'] })
    return () => { size.disconnect(); state.disconnect() }
  }, [])
  return <ThemeProvider><TooltipProvider><section ref={entry} className={runKey ? 'chat-column' : 'new-session-entry schedule-entry'} style={runKey ? { width: '100%', padding: '10px 4px' } : undefined} data-composer-region>
    <ConversationComposer
      ref={composer}
      draftKey={runKey ? 'schedule-run-' + runKey : 'schedule-dialog-preview'}
      newSession={!runKey}
      permissionPreset={!!runKey}
      mode={mode}
      onModeChange={setMode}
      workspaceControl={runKey ? undefined : <span className="composer-workspace inline-flex items-center" title="当前预览工作目录：MonkeyAI-design-others"><HugeiconsIcon icon={Folder01Icon} size={14} strokeWidth={1.6} />MonkeyAI-design-others</span>}
      placeholder={runKey ? '追问这次结果…' : '描述任务，输入 / 使用技能，@ 引用文件…'}
      skillCommands={skills}
      resourceCount={skills.length}
      capabilityControl={(_, useSkill) => <DropdownMenuItem onClick={useSkill}>使用技能</DropdownMenuItem>}
      searchFiles={async query => ({ entries: files.filter(path => path.includes(query)).map(path => ({ path, kind: 'file' })), indexed: files.length, truncated: false })}
      expertControl={<ExpertChip expertId={expertId} onSelect={setExpertId} />}
      modelControl={<SessionControls models={models} modelId={modelId} thinking={null} onModelChange={setModelId} onThinkingChange={() => {}} />}
      onSubmit={async text => { parent.postMessage(runKey ? { type: 'schedule-followup', run: runKey, text } : { type: 'schedule-draft', text }, '*') }}
    />
  </section></TooltipProvider></ThemeProvider>
}

createRoot(document.getElementById('root')!).render(<Boundary><MemoryRouter><Preview /></MemoryRouter></Boundary>)
document.documentElement.style.background = 'transparent'
document.body.style.margin = '0'
document.body.style.background = 'transparent'
