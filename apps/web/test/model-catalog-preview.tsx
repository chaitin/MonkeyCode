/**
 * [INPUT]: 依赖真实设置页、生产样式、隔离账号与合成模型目录。
 * [OUTPUT]: 预览对话、图片、视频、未知类型、长名称和不同倍率的卡片与列表，支持语言与主题参数。
 * [POS]: 模型信息层级的浏览器夹具；不连接真实账号，不调用模型，写入入口使用桩，不保存配置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { ModelListing } from '@monkeyai/protocol'
import type { ConfigView } from '../src/features/settings/store'
import type { Theme } from '../src/shared/prefs/store'
import '../src/app/styles.css'
import '../src/app/emboss.css'

const params = new URLSearchParams(location.search)
const en = params.get('lang') === 'en'
const theme = params.get('theme') || 'light'
document.documentElement.classList.toggle('dark', theme === 'dark')
if (['century-blue', 'textured-gray'].includes(theme)) document.documentElement.dataset.theme = theme
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin' }
const { initI18n } = await import('../src/shared/i18n')
await initI18n(en ? 'en-US' : 'zh-CN')
const { useAuth } = await import('../src/entities/account/store')
useAuth.setState({ status: 'authenticated', account: { id: 'preview', user: { id: 'me', name: en ? 'Me' : '我' }, server: { kind: 'private', url: 'https://model-preview.invalid' }, lastUsedAt: '' } })
const common: Omit<ModelListing, 'id' | 'model' | 'display_name'> = { protocol: 'anthropic', source: 'system', ownership_type: 'system', user: { id: 'author', name: en ? 'Alex Chen' : '李昌志' }, context_window_tokens: 200000, max_output_tokens: 16000, supports_vision: true, credit_multiplier: 1, ready: true }
const models: ModelListing[] = [
  { ...common, id: 'team-gpt', model: 'baizhi/gpt-xg', display_name: en ? 'GPT for the development team' : '猴子开发组专用 GPT', protocol: 'openai_responses', context_window_tokens: 372000 },
  { ...common, id: 'team-video', model: 'agnes-video-2.5-flash', display_name: 'agnes-video-2.5-flash', kind: 'video', protocol: 'video_generation', context_window_tokens: 0, user: { id: 'author2', name: en ? 'Ray Wu' : '吴权轩' } },
  { ...common, id: 'team-alias', model: 'deepseek-flash', display_name: 'Claude Mythos 5 掺水版' },
  { ...common, id: 'team-deepseek', model: 'deepseek-flash', display_name: 'Deepseek Flash' },
  { ...common, id: 'team-long', model: 'deepseek-flash', display_name: 'Deepseek Flash 标书', context_window_tokens: 1000000, user: { id: 'author3', name: en ? 'Yali Li' : '李亚伟' } },
  { ...common, id: 'team-direct', model: 'deepseek-flash', display_name: 'Deepseek Flash 直连', context_window_tokens: 500000 },
  { ...common, id: 'team-glm', model: 'glm-5.3-flash', display_name: 'GLM 5.3 Flash', credit_multiplier: 3 },
  { ...common, id: 'team-luna', model: 'gpt-6-luna', display_name: 'GPT 6 Luna', protocol: 'openai_responses', context_window_tokens: 372000, credit_multiplier: 0.5 },
  { ...common, id: 'team-image', model: 'gpt-image-2', display_name: en ? 'Product illustrations' : '产品插画', protocol: 'image_generation', kind: 'image', context_window_tokens: 0 },
  { ...common, id: 'team-future', model: 'voice-model', display_name: en ? 'Voice model' : '语音模型', protocol: 'speech_synthesis', kind: 'speech', context_window_tokens: 0, ready: false },
  { ...common, id: 'mine-long', model: 'claude-enterprise-long-upstream-configuration-identifier', display_name: en ? 'A long personal model name for comparing product research and development configurations' : '产品研究与研发协作使用的个人模型 · 长名称显示检查', source: 'mine', ownership_type: 'user', user: { id: 'me', name: en ? 'Me' : '我' }, context_window_tokens: 128512, credit_multiplier: 9 },
  { ...common, id: 'shared-gpt', model: 'gpt-6-luna', display_name: en ? 'Shared research model' : '团队研究模型', source: 'shared', ownership_type: 'user', credit_multiplier: 3 },
]
const { useSettings } = await import('../src/features/settings/store')
useSettings.setState({ config: {
  resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {}, knowledge_base_ids: [] },
  models: { all: models, status: { keyPrefix: 'preview' }, default_model_id: '', thinking: {} },
  resourceSkills: [], resourceRules: [], expertSummaries: [], expertIssues: {}, experts: [], skills: [], mcp: [], capabilities: {},
  server: { rules: [], skills: [], experts: [], connectors: [] },
} as unknown as ConfigView, syncNow: async () => {}, getModel: async id => {
  const model = models.find(model => model.id === id)!
  return { ...model, kind: 'text', ownership_type: 'user', model_id: model.model, protocol: 'anthropic', base_url: 'https://model-preview.invalid/v1', api_key_configured: true, advanced_config: model, authorization: { user_ids: [], group_ids: [] }, enabled: true, created_at: '', updated_at: '' }
}, saveModel: async () => {}, deleteModel: async () => {} })
const { SettingsDialog } = await import('../src/pages/settings/SettingsDialog')
const { Providers } = await import('../src/app/providers')
const { usePrefs } = await import('../src/shared/prefs/store')
usePrefs.setState({ theme: theme as Theme })
const router = createMemoryRouter([{ path: '/', element: <Providers><SettingsDialog /></Providers> }], { initialEntries: ['/?settings=models'] })
createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />)
