/**
 * [INPUT]: 依赖真实资源分区、设置仓库、生产样式与隔离预览运行时。
 * [OUTPUT]: 挂载可关闭重开的资源分区；写入仅更新内存，重开读取已保存的默认值。
 * [POS]: 资源默认启用的浏览器夹具；通过查询参数选择分区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { connectorServerKey } from '@monkeyai/protocol'
import { Dialog, DialogContent, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Button } from '@monkeyai/ui/components/button'
import type { ConfigView } from '../src/features/settings/store'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'

installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} } : {})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { useSettings } = await import('../src/features/settings/store')
const { SkillsSection } = await import('../src/pages/settings/sections/SkillsSection')
const { RulesSection } = await import('../src/pages/settings/sections/RulesSection')
const { ToolsSection } = await import('../src/pages/settings/sections/ToolsSection')
const sections = { skills: SkillsSection, rules: RulesSection, tools: ToolsSection }
const kind = new URLSearchParams(location.search).get('kind') as keyof typeof sections || 'skills'
const Section = sections[kind]
const resources = Array.from({ length: 95 }, (_, index) => ({
  id: `item-${index}`, name: `资源 ${index}`, description: '用于验证连续选择和滚动位置。', content: '用于验证连续选择和滚动位置。',
  ownership_type: 'system' as const, user: { id: 'author', name: '创建者' }, required: false, version: 'v1', updated_at: '',
  resourceId: `skill/server/item-${index}`, ready: true, tags: [], runtimeName: `item-${index}`,
  authorization_mode: 'none' as const, authorization_status: 'not_required' as const, tools: [],
}))
const preferenceKey = (id: string) => kind === 'skills' ? `skill/server/${id}` : kind === 'rules' ? `rule/server/${id}` : `mcp/${connectorServerKey(id)}`
useSettings.setState({
  config: {
    viewRevision: 1,
    resourcePreferences: { connector_bindings: {}, enabled: Object.fromEntries(resources.map((item, index) => [preferenceKey(item.id), index === 94])), tool_states: {}, builtin_tools: {} },
    resourceSkills: [], resourceRules: [], rulesReady: true, expertIssues: {}, expertSummaries: [],
    skills: [], experts: [], mcp: [],
    models: { all: [], status: null, thinking: {}, default_model_id: '' },
    server: { experts: [], skills: [], rules: [], connectors: [], [kind === 'tools' ? 'connectors' : kind]: resources },
    workspace: { additional_directories: [], last_workspace: '' }, display: { tool_summaries: true },
    rules: '', skillsDir: '', engineDir: '',
  } as ConfigView,
  setResourceEnabled: async (id, enabled) => {
    await new Promise(resolve => setTimeout(resolve, 50))
    useSettings.setState(state => ({ config: { ...state.config!, resourcePreferences: { ...state.config!.resourcePreferences, enabled: { ...state.config!.resourcePreferences.enabled, [id]: enabled } } } }))
  },
})
function Preview() {
  const [open, setOpen] = useState(true)
  return <main className="h-svh bg-background p-6 text-foreground">
    <Button onClick={() => setOpen(true)}>打开资源设置</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent showCloseButton={false} className="flex h-[calc(100svh-3rem)] w-[calc(100%-3rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <DialogTitle className="shrink-0 p-4">资源设置</DialogTitle>
        <div data-settings-scroll className="min-h-0 flex-1 overflow-auto overscroll-contain [scrollbar-gutter:stable]">
          <div className="p-6"><Section /></div>
        </div>
      </DialogContent>
    </Dialog>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
