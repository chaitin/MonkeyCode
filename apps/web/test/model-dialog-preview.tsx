/**
 * [INPUT]: 真实模型表单、生产样式及隔离预览运行时。
 * [OUTPUT]: 供真实浏览器验证模型切换，不访问账号、不调用模型、不保存真实配置。
 * [POS]: 模型类型切换的浏览器测试夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import type { UserModelInput } from '@monkeyai/protocol'
import type { ConfigView } from '../src/features/settings/store'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'

installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} } : {})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { useSettings } = await import('../src/features/settings/store')
const { ModelDialog } = await import('../src/pages/settings/sections/ModelDialog')
const { Button } = await import('@monkeyai/ui/components/button')
const writes: UserModelInput[] = []
useSettings.setState({
  config: { models: { model_effort_overrides: {}, all: [], status: null } } as unknown as ConfigView,
  saveModel: async input => { writes.push(input) },
  discoverModels: async () => [],
  testModel: async () => ({ ok: true }),
})
function Preview() {
  const [open, setOpen] = useState(false)
  return <main className="min-h-svh bg-background p-6 text-foreground">
    <Button onClick={() => setOpen(true)}>新增测试模型</Button>
    <output data-save-count>{writes.length}</output>
    <output data-saved-efforts>{JSON.stringify(writes.at(-1)?.thinking_efforts) ?? 'inherited'}</output>
    {open && <ModelDialog id={null} onClose={() => setOpen(false)} />}
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
