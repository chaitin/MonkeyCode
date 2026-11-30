/**
 * [INPUT]: 真实模型表单、生产样式及隔离预览运行时。
 * [OUTPUT]: 预览手填写入与从示例列表批量添加，或通过 ?edit 打开已配置思考档位的模型。lang=ar 用于验证从右到左排版，保存写入内存。
 * [POS]: 模型编辑与类型切换的浏览器测试夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import type { UserModelInput } from '@monkeyai/protocol'
import { DEFAULT_CHAT_TOKEN_LIMITS, defaultReasoningConfig } from '@monkeyai/protocol/models'
import type { ConfigView } from '../src/features/settings/store'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'
import '../src/pages/settings/settings.css'

document.documentElement.setAttribute('data-settings-open', '')
installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} } : {})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const { initI18n } = await import('../src/shared/i18n')
await initI18n(new URLSearchParams(location.search).get('lang') === 'ar' ? 'ar' : 'zh-CN')
const { useSettings } = await import('../src/features/settings/store')
const { ModelDialog } = await import('../src/pages/settings/sections/ModelDialog')
const { Button } = await import('@monkeyai/ui/components/button')
const writes: UserModelInput[] = []
useSettings.setState({
  config: { models: { all: [], status: null } } as unknown as ConfigView,
  getModel: async id => ({
    id, model_id: 'deepseek-flash', display_name: 'DeepSeek Flash', protocol: 'openai_responses',
    base_url: 'https://gateway.example/v1', api_key_configured: true, enabled: true,
    advanced_config: { ...DEFAULT_CHAT_TOKEN_LIMITS, supports_vision: true, supports_reasoning: true, reasoning: defaultReasoningConfig() },
    ownership_type: 'user', user: { id: 'preview', name: 'Preview' }, credit_multiplier: 1,
    authorization: { user_ids: [], group_ids: [] }, created_at: '', updated_at: '',
  }),
  saveModel: async input => { writes.push(input); return { reasoning_saved: true } },
  discoverModels: async () => [{ id: 'deepseek-flash' }, { id: 'vision-model', supports_vision: true }],
  createModels: async inputs => {
    writes.push(...inputs)
    return inputs.map((_, index) => ({ index, id: 'preview-' + index, reasoning_saved: true }))
  },
  testModel: async () => ({ ok: true }),
})
function Preview() {
  const editing = new URLSearchParams(location.search).has('edit')
  const [open, setOpen] = useState(editing)
  return <main className="min-h-svh bg-background p-6 text-foreground">
    <Button onClick={() => setOpen(true)}>{editing ? '编辑测试模型' : '新增测试模型'}</Button>
    <output data-save-count>{writes.length}</output>
    <output hidden data-saved-models>{JSON.stringify(writes.map(({ model_id, advanced_config }) => ({ model_id, advanced_config })))}</output>
    <output data-saved-efforts>{JSON.stringify(writes.at(-1)?.advanced_config?.reasoning) ?? 'inherited'}</output>
    {open && <ModelDialog id={editing ? 'preview' : null} onClose={() => setOpen(false)} />}
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
