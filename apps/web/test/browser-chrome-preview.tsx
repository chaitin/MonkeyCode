/**
 * [INPUT]: 真实 BrowserChrome、WorkbenchHeader、共享工作区导航样式、主题、对话滚动样式和 observeScrollActivity。
 * [OUTPUT]: 提供复用生产导航样式的工具导航与浏览器标签原位切换、偏好恢复及对话滚动条验收页；参数 theme、lang、tabs、accent 与 annotation 控制初始状态，包含地址栏前的四角选框加光标批注入口。
 * [POS]: test 中复用共享工作区样式的浏览器外观验收；不创建原生页面、不访问账号或网站。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HugeiconsIcon } from '@hugeicons/react'
import { CursorRectangleSelection01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { BrowserChrome } from '../src/features/workspace/BrowserChrome'
import { BrowserImportDialog } from '../src/features/workspace/BrowserImportDialog'
import { WorkbenchHeader } from '../src/features/workspace/WorkbenchHeader'
import { DesignSurfaceNavigation } from '../src/features/workspace/DesignSurfaceNavigation'
import { ThemeProvider } from '../src/shared/theme/ThemeProvider'
import { usePrefs, type Theme } from '../src/shared/prefs/store'
import { initI18n } from '../src/shared/i18n'
import { observeScrollActivity } from '../src/shared/scroll-activity'
import '../src/features/workspace/workspace.css'
import '../src/app/styles.css'
import '../src/app/emboss.css'

const params = new URLSearchParams(location.search)
const importPreview = params.get('preview') === 'browser-import'
await initI18n(params.get('lang') === 'en-US' ? 'en-US' : 'zh-CN')
await usePrefs.getState().hydrate()
if (!importPreview) usePrefs.setState({ theme: (params.get('theme') ?? 'light') as Theme, accent: params.get('accent') === 'blue' ? 'blue' : 'ink' })
else if (params.has('theme')) usePrefs.setState({ theme: params.get('theme') as Theme })
const noop = () => {}

function Preview() {
  const address = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const serial = useRef(0)
  const [tabs, setTabs] = useState(() => Array.from({ length: Math.max(1, Math.min(16, Number(params.get('tabs') ?? 1))) }, (_, i) => ({ id: String(i), title: i ? `页面 ${i + 1} — 一个很长的网页标题，用于检查截断` : 'MonkeyAI · 工作区' })))
  const [active, setActive] = useState('0')
  const [url, setUrl] = useState('https://example.invalid/workspace')
  const [copied, setCopied] = useState(false)
  const [importOpen, setImportOpen] = useState(importPreview)
  const [profile, setProfile] = useState('')
  const [annotating, setAnnotating] = useState(params.has('annotation'))
  useEffect(() => observeScrollActivity(scroll.current!), [])
  return <ThemeProvider><main style={{ padding: 16, background: 'var(--background)', color: 'var(--foreground)', minHeight: '100vh' }}>
    <section data-browser-preview style={{ border: '1px solid var(--workspace-divider)', borderRadius: 16, overflow: 'hidden' }}>
      {importOpen && <BrowserImportDialog site="www.baidu.com" selected={profile} profiles={['个人', '工作', '测试'].map(name => ({id:name, name}))} fileAction={async kind=>kind==='use-password'?0:1} historySource={{account:'import-preview',read:async()=>[{url:'https://example.invalid/',title:'示例网页',visited:1}],visit:noop}} onSelect={setProfile} onClose={() => setImportOpen(false)} onImport={() => setImportOpen(false)} />}
      <WorkbenchHeader navigation={<DesignSurfaceNavigation active="browser" terminalAvailable onCanvas={noop} onBrowser={noop} onWorkspace={noop} />} actions={<button type="button" aria-label="关闭浏览器">×</button>}>
      <BrowserChrome state={{ accountId: 'preview', sessionId: 'preview', url, title: '', loading: false, canGoBack: true, canGoForward: false }} url={url} addressRef={address} tabs={tabs} activeTabId={active}
        onUrl={setUrl} onNavigate={noop} onAction={noop} canNewTab={tabs.length < 16} onNewTab={() => { const id = `new-${++serial.current}`; setTabs([...tabs, { id, title: '' }]); setActive(id); setUrl(''); address.current?.focus() }}
        onSelectTab={setActive} onCloseTab={id => { const next = tabs.filter(tab => tab.id !== id); if (!next.length) next.push({ id: '0', title: '' }); setTabs(next); if (id === active) setActive(next[0].id) }}
        toolbarStart={<Button type="button" variant="ghost" size="icon-sm" className="browser-annotation-toggle" aria-label={annotating ? '退出批注' : '批注'} aria-pressed={annotating} onClick={() => setAnnotating(!annotating)}><HugeiconsIcon icon={CursorRectangleSelection01Icon} size={18} strokeWidth={1.5} aria-hidden="true" /></Button>}
        onImportCookies={importPreview ? () => setImportOpen(true) : undefined} importCookiesLabel="从浏览器导入" onCapture={noop} onOpenExternal={noop} onCopy={() => setCopied(true)} bookmarked={copied} />
      <div data-preview-content style={{ minHeight: 120, padding: 24 }}>网页内容区域</div>
      </WorkbenchHeader>
    </section>
    <section style={{ marginTop: 20, border: '1px solid var(--workspace-divider)', borderRadius: 16, overflow: 'hidden' }}>
      <header style={{ padding: 16, borderBottom: '1px solid var(--workspace-divider)' }}>对话滚动条</header>
      <div ref={scroll} className="chat-scroll auto-hide-scrollbar" style={{ height: 240, overflow: 'auto' }}>
        {Array.from({ length: 30 }, (_, i) => <p key={i} style={{ margin: 0, padding: 18 }}>消息 {i + 1} · 滚动到顶部和底部，滑块两端不渐隐。</p>)}
      </div>
    </section>
  </main></ThemeProvider>
}
createRoot(document.getElementById('root')!).render(<Preview />)
