/**
 * [INPUT]: 隔离 Electron 烟测提供的原生桥，及真实 BrowserPane、Composer 和主题。
 * [OUTPUT]: 附件返回原网页修改、实时网页连续点选、可信输入条、附件缩略图和详情预览验收入口。
 * [POS]: 仅测试入口，不访问用户账号，不替代生产界面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { useWorkspacePanel } from '../src/features/workspace/store'
import { BrowserPane } from '../src/features/workspace/BrowserPane'
import { ConversationComposer, type ComposerHandle } from '../src/features/sessions/ConversationComposer'
import { ThemeProvider } from '../src/shared/theme/ThemeProvider'
import { initI18n } from '../src/shared/i18n'
import { usePrefs } from '../src/shared/prefs/store'
import { host } from '../src/services/host'
import '../src/app/styles.css'
import '../src/app/emboss.css'
import '../src/features/workspace/workspace.css'
const bridge = (window as any).annotationTest
Object.assign(host, bridge, { kind: 'electron', features: { ...host.features, chromeImport: false } })
await initI18n('zh-CN')
usePrefs.setState({ theme: 'light' })
const scope = { accountId: 'annotation-test', sessionId: 'annotation-session' }
function Preview() {
  const composer = useRef<ComposerHandle>(null)
  const route = useWorkspacePanel(state => state.views[`${scope.accountId}:${scope.sessionId}`]?.annotationBrowser)
  return <ThemeProvider><main style={{ height: '100vh', display: 'grid', gridTemplateColumns: '410px minmax(0,1fr)', gap: 14, padding: 14, background: 'var(--background)', color: 'var(--foreground)' }}>
    <section className="chat-column" style={{ display: 'flex', flexDirection: 'column', minWidth: 0, width: '100%', maxWidth: '100%', padding: 8 }}>
      <header style={{ padding: '8px 4px 24px', fontWeight: 600 }}>网页截图批注</header>
      <div style={{ flex: 1, fontSize: 13, lineHeight: 1.8, color: 'var(--muted-foreground)' }}>在右侧点选或框选需要修改的地方。<br />“加入聊天”只添加草稿。<br />点击附件可查看固定截图和全部批注。</div>
      <ConversationComposer ref={composer} draftKey="annotation-test:s:annotation-session" sessionId={scope.sessionId} annotationsAvailable onAnnotationEdit={(target, id, itemId) => useWorkspacePanel.getState().editAnnotation(scope, target, id, itemId)}
        modelControl={<span style={{ fontSize: 12 }}>验收模式</span>} mode="auto" onModeChange={() => {}} onAnnotationsChange={annotations => { void host.browser.syncAnnotations?.(scope,annotations) }} onSubmit={async (_text,files) => { await bridge.submit(files) }} />
    </section>
    <section style={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden', border: '1px solid var(--border)', borderRadius: 14 }}>
      <BrowserPane scope={route?.target ?? scope} active navigation={route ? null : { id: 1, url: new URL('/annotation-fixture', location.href).href }} annotationEdit={route?.edit} onAnnotationEditHandled={requestId => useWorkspacePanel.getState().completeAnnotationEdit(scope, requestId)}
        annotation={{ available: true, find: id => composer.current?.findAnnotation(id), save: file => composer.current?.insertAnnotation(file) ?? false, remove: ids => composer.current?.removeAnnotations(ids) ?? false, send: ids => composer.current?.sendAnnotations(ids) ?? Promise.resolve(false) }} />
    </section>
  </main><Toaster /></ThemeProvider>
}
createRoot(document.getElementById('root')!).render(<Preview />)
