/**
 * [INPUT]: 依赖真实输入框、模型控件、品牌缓存与本地模型夹具。
 * [OUTPUT]: 提供可切换模型与思考档位的预览，支持 dark、lang=en 查询参数。
 * [POS]: test 的浏览器验收夹具；偏好仅保存在页面内存，不连接模型服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { ChatModelListing, ModelThinking, SessionPermissionMode } from '@monkeyai/protocol'
import '../src/app/styles.css'

const params = new URLSearchParams(location.search)
window.monkeyai = { ...createBrowserHost(), getBranding: async () => ({ productName: 'MonkeyAI', workspaceName: '研发团队' }) }
const { initI18n } = await import('../src/shared/i18n')
await initI18n(params.get('lang') === 'en' ? 'en-US' : 'zh-CN')
if (params.has('dark')) document.documentElement.classList.add('dark')
const { useAuth } = await import('../src/entities/account/store')
useAuth.setState({ status: 'authenticated', account: { id: 'preview-account', server: { kind: 'official', url: 'https://preview.invalid' }, user: { id: 'me', name: '小马', email: 'me@example.invalid' }, lastUsedAt: new Date().toISOString() } })

const base = { protocol: 'openai_responses' as const, ownership_type: 'user' as const, source: 'mine' as const, user: { id: 'me', name: '小马' }, ready: true, context_window_tokens: 128000, max_output_tokens: 32000, supports_vision: true }
const models: ChatModelListing[] = [
  { ...base, id: 'grok', model: 'grok-4.7', display_name: 'grok-4.7', credit_multiplier: 1 },
  { ...base, id: 'deepseek-mine', model: 'deepseek-v4-flash', display_name: 'deepseek-flash', credit_multiplier: 0.5 },
  { ...base, id: 'deepseek-shared', model: 'deepseek-v4-flash', display_name: 'deepseek-flash', source: 'shared', user: { id: 'chen', name: '小陈', email: 'chen@example.invalid' }, credit_multiplier: 0.25 },
  { ...base, id: 'deepseek-team', model: 'deepseek-v4-flash', display_name: 'deepseek-v4-flash', ownership_type: 'system', source: 'system', credit_multiplier: 0.5 },
  { ...base, id: 'kimi', model: 'kimi-k3', display_name: 'kimi-k3', protocol: 'anthropic', source: 'shared', user: { id: 'lin', name: '林晓', email: 'lin@example.invalid' }, credit_multiplier: 1.5 },
  { ...base, id: 'long', model: 'house-blend-7', display_name: '团队代码审查与长文档分析专用模型', source: 'shared', user: { id: 'design', name: '产品设计与研发协作团队' }, credit_multiplier: 2 },
]
const { useSettings } = await import('../src/features/settings/store')
useSettings.setState({
  config: {
    viewRevision: 1, resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} }, resourceSkills: [], resourceRules: [], rulesReady: true,
    expertIssues: {}, expertSummaries: [], models: { default_model_id: 'grok', all: models, thinking: {}, status: null },
    mcp: [], rules: '', server: { rules: [], skills: [], experts: [], connectors: [] },
    workspace: { additional_directories: [], last_workspace: '' }, display: { tool_summaries: true }, experts: [], skills: [], skillsDir: '', engineDir: '',
  },
  rememberThinking: async (id, thinking) => {
    useSettings.setState(state => state.config ? { config: { ...state.config, models: { ...state.config.models, thinking: { ...state.config.models.thinking, [id]: thinking } } } } : {})
  },
})

const { SessionControls } = await import('../src/widgets/session-controls/SessionControls')
const { ConversationComposer } = await import('../src/features/sessions/ConversationComposer')
const { TooltipProvider } = await import('@monkeyai/ui/components/tooltip')

function Preview() {
  const [modelId, setModelId] = useState('grok')
  const [thinking, setThinking] = useState<ModelThinking>({ enabled: true, effort: 'medium' })
  const [mode, setMode] = useState<SessionPermissionMode>('default')
  return createElement('main', { style: { width: 'min(760px, calc(100% - 32px))', margin: '0 auto', paddingTop: 'max(420px, 55vh)' } },
    createElement(ConversationComposer, {
      draftKey: 'model-controls-preview', workspace: '', placeholder: '输入消息或引用文件…', mode, onModeChange: setMode, onSubmit: async () => {},
      modelControl: createElement(SessionControls, { models, modelId, thinking,
        onModelChange: (id, next) => { setModelId(id); setThinking(next) }, onThinkingChange: setThinking,
      }),
    }),
    createElement('p', { style: { marginTop: '14px', color: 'var(--muted-foreground)', fontSize: '12px', textAlign: 'center' } }, '模型名称、Owner 与倍率均为预览数据'),
  )
}

const router = createMemoryRouter([{ path: '/', element: createElement(Preview) }])
createRoot(document.getElementById('root')!).render(createElement(TooltipProvider, null, createElement(RouterProvider, { router })))
