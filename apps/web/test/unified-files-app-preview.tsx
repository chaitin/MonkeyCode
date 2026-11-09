/**
 * [INPUT]: 依赖真实 WorkbenchTools、FilesWorkspace、静态示例文件与隔离 ACP 运行时。
 * [OUTPUT]: 用真实组件验证合并文件工具、目录调宽与恢复、复制路径通知、搜索、差异及预览生命周期。
 * [POS]: 正式布局验收页；与交互稿共用示例数据，不触及账号和真实文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { Toaster } from '@monkeyai/ui/components/sonner'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import { demoFiles, coffeePreview } from './unified-files-data'
import '../src/app/styles.css'
import '../src/app/emboss.css'
import '../src/shared/notifications.css'
import '../src/features/workspace/workspace.css'

const params = new URLSearchParams(location.search)
const recordPath = '/tmp/mc-doc.json'
const recordContent = JSON.stringify({ document: { createdAt: 1793897578888, id: '2f0d0860-95d8-4ca3-9b58-eb99267618d8', nodes: [{ id: '99fd1d94-ea22-4691-9c45-53f7f48963da', title: 'MonkeyCode Logo 概念板', type: 'html', contentWidth: 1200, contentHeight: 1000, entry: 'artifacts/99fd1d94/index.html', preview: 'previews/99fd1d94.jpg', width: 1200, height: 1000, draft: false }] }, metadata: { version: 1, theme: 'light' } })
document.documentElement.dataset.theme = params.get('theme') ?? 'light'
document.documentElement.classList.toggle('dark', ['dark', 'textured-gray'].includes(params.get('theme') ?? ''))
document.documentElement.dataset.accent = 'ink'
installPreviewRuntime(({ method, params: request }) => {
  if (method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  const path = (request?.path ?? '').replace(/^\/project\//, '')
  if (method === '_monkeyai/workspace/changes') return { git: params.get('git') !== 'false', files: params.get('git') === 'false' ? [] : demoFiles.filter(file => file.operation).map(file => ({ path: file.path, operation: file.operation, staged: false })) }
  if (method === '_monkeyai/workspace/list') {
    const prefix = path ? path + '/' : ''
    const names = [...new Set(demoFiles.filter(file => file.operation !== 'deleted' && file.path.startsWith(prefix)).map(file => file.path.slice(prefix.length).split('/')[0]))]
    return { path: '/project/' + path, entries: names.map(name => ({ name, path: prefix + name, kind: demoFiles.some(file => file.path.startsWith(prefix + name + '/')) ? 'directory' : 'file' })), nextOffset: null }
  }
  if (method === '_monkeyai/workspace/search') return { entries: demoFiles.filter(file => file.operation !== 'deleted' && file.path.includes(request.query)).map(file => ({ path: file.path, kind: 'file' })), indexed: demoFiles.length, truncated: false }
  if (request?.path === recordPath && method.includes('/files/preview')) return { path: recordPath, kind: 'text', content: recordContent, tool: { id: 'record', name: 'Write', title: 'Write', status: 'completed', input: { file_path: recordPath, content: recordContent }, output: 'Created /tmp/mc-doc.json (1043 bytes)' } }
  if (request?.path === recordPath && method.endsWith('/read')) return { path: recordPath, kind: 'text', content: recordContent }
  const file = demoFiles.find(file => file.path === path)
  if (method === '_monkeyai/workspace/diff') {
    const before = (file?.previous ?? '').split('\n'), after = (file?.content ?? '').split('\n')
    return { path, diff: `@@ -1,${before.length} +1,${after.length} @@\n` + before.map(line => '-' + line).join('\n') + '\n' + after.map(line => '+' + line).join('\n'), truncated: false, untracked: file?.operation === 'created' }
  }
  if (method === '_monkeyai/workspace/read' || method === '_monkeyai/session/files/preview') return !file || file.operation === 'deleted' ? { path, kind: 'unavailable', reason: 'missing' }
    : { path, kind: file.kind === 'code' ? 'text' : file.kind === 'svg' ? 'image' : file.kind, content: file.kind === 'html' ? coffeePreview : file.content, imageUrl: 'data:image/svg+xml,' + encodeURIComponent(file.content), ...(method.includes('/session/') ? { tool: { id: path, name: 'Write', title: 'Write', status: 'completed', input: { file_path: path, content: file.content } } } : {}) }
  return {}
})
window.monkeyai = { ...createBrowserHost(), getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const { initI18n } = await import('../src/shared/i18n')
await initI18n(params.get('lang') === 'en' ? 'en-US' : 'zh-CN')
const { WorkbenchTools } = await import('../src/features/workspace/WorkbenchTools')
const { FilesWorkspace } = await import('../src/features/workspace/FilesWorkspace')
const { useWorkspacePanel, EMPTY_WORKSPACE } = await import('../src/features/workspace/store')
const scope = { accountId: 'files-ui-preview', sessionId: 'files-ui-preview' }
const files = demoFiles.filter(file => file.session).map(file => ({ path: file.path, operation: file.operation ?? 'updated' as const, toolCallId: file.path, messageId: 'preview' }))
useWorkspacePanel.getState().restore(scope)
useWorkspacePanel.getState().selectFile(scope, params.get('scene') === 'record' ? { source: 'session', path: recordPath, mode: 'changes', toolCallId: 'record', messageId: 'record' } : { source: 'workspace', path: 'index.html', mode: 'preview' }, 'all')
useWorkspacePanel.getState().showTool(scope, 'files')
function Preview() {
  const view = useWorkspacePanel(state => state.views['files-ui-preview:files-ui-preview'] ?? EMPTY_WORKSPACE)
  return <main style={{ height: 'calc(100dvh - 32px)', maxWidth: 1120, margin: '16px auto', padding: '0 12px' }}>
    <WorkbenchTools scope={scope} panels={view.panels ?? []} onClose={tool => useWorkspacePanel.getState().closeTool(scope, tool)} onReplace={(from, to) => useWorkspacePanel.getState().replaceTool(scope, from, to)} renderCanvas={() => <p>画布</p>} renderPanel={(tool, active) => tool === 'files' ? <FilesWorkspace scope={scope} cwd="/project" files={files} view={view} active={active} /> : <p>{tool}</p>} />
  </main>
}
createRoot(document.getElementById('root')!).render(<><Preview /><Toaster theme={document.documentElement.classList.contains('dark') ? 'dark' : 'light'} position="top-center" offset={64} mobileOffset={64} closeButton /></>)
