/**
 * [INPUT]: 依赖真实会话输入框、能力菜单与知识库预览的隔离账号。
 * [OUTPUT]: 提供继承默认库的会话多选、提交回显和连接器隔离的浏览器夹具。
 * [POS]: 复用知识库预览页面；只在内存保存草稿，不调用真实执行端。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { KNOWLEDGE_BASE_CONNECTOR_ID, type ResourcePreferenceChange } from '@monkeyai/protocol'
import { useSettings, type ConfigView } from '../src/features/settings/store'
import { ConversationComposer } from '../src/features/sessions/ConversationComposer'
import { ConversationCapabilities } from '../src/widgets/capabilities/ConversationCapabilities'
import { replaceDraftChange } from '../src/widgets/capabilities/capability-choices'

useSettings.setState({ config: {
  resourcePreferences: useSettings.getState().config?.resourcePreferences ?? { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} },
  resourceSkills: [], resourceRules: [], expertSummaries: [], experts: [], mcp: [], capabilities: {},
  server: { rules: [], skills: [], experts: [], connectors: [{ id: KNOWLEDGE_BASE_CONNECTOR_ID, name: '知识库', runtimeName: 'server_kb', authorization_mode: 'none', tools: [] }] },
} as unknown as ConfigView })

export function KnowledgeSelectionPreview() {
  const [changes, setChanges] = useState<ResourcePreferenceChange[]>([])
  const [submitted, setSubmitted] = useState('')
  return <main className="mx-auto flex h-dvh max-w-3xl flex-col justify-end gap-6 p-6">
    <div className="flex-1 pt-12"><h1 className="text-2xl font-semibold">从你的知识开始</h1><p className="mt-3 text-muted-foreground">选择这次会话需要的资料，再开始提问。</p></div>
    {submitted && <output className="break-all text-sm">{submitted}</output>}
    <ConversationComposer draftKey="knowledge-selection-preview" modelControl={null} mode="default" onModeChange={() => {}} onSubmit={async () => { setSubmitted(JSON.stringify(changes)) }}
      capabilityControl={close => <ConversationCapabilities onManage={() => { location.search = '?settings=knowledgeBases' }} onCloseMenu={close}
        draft={{ changes, onChange: change => setChanges(previous => replaceDraftChange(previous, change)) }} />} />
  </main>
}
