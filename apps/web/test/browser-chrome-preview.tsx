/**
 * [INPUT]: 真实 BrowserChrome、主题、对话滚动样式和 observeScrollActivity。
 * [OUTPUT]: 提供独立浏览器标签交互及对话滚动条验收页；参数 theme、lang 和 tabs 控制初始状态。
 * [POS]: test 中不依赖设计样式的浏览器外观验收；不创建原生页面、不访问账号或网站。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserChrome } from '../src/features/workspace/BrowserChrome'
import { ThemeProvider } from '../src/shared/theme/ThemeProvider'
import { usePrefs, type Theme } from '../src/shared/prefs/store'
import { initI18n } from '../src/shared/i18n'
import { observeScrollActivity } from '../src/shared/scroll-activity'
import '../src/app/styles.css'
import '../src/app/emboss.css'

const params = new URLSearchParams(location.search)
await initI18n(params.get('lang') === 'en-US' ? 'en-US' : 'zh-CN')
usePrefs.setState({ theme: (params.get('theme') ?? 'light') as Theme })
const noop = () => {}

function Preview() {
  const address = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const serial = useRef(0)
  const [tabs, setTabs] = useState(() => Array.from({ length: Math.max(1, Math.min(16, Number(params.get('tabs') ?? 1))) }, (_, i) => ({ id: String(i), title: i ? `页面 ${i + 1} — 一个很长的网页标题，用于检查截断` : 'MonkeyAI · 工作区' })))
  const [active, setActive] = useState('0')
  const [url, setUrl] = useState('https://example.invalid/workspace')
  const [copied, setCopied] = useState(false)
  useEffect(() => observeScrollActivity(scroll.current!), [])
  return <ThemeProvider><main style={{ padding: 16, background: 'var(--background)', color: 'var(--foreground)', minHeight: '100vh' }}>
    <section data-browser-preview style={{ border: '1px solid var(--workspace-divider)', borderRadius: 16, overflow: 'hidden' }}>
      <BrowserChrome state={{ accountId: 'preview', sessionId: 'preview', url, title: '', loading: false, canGoBack: true, canGoForward: false }} url={url} addressRef={address} tabs={tabs} activeTabId={active}
        onUrl={setUrl} onNavigate={noop} onAction={noop} canNewTab={tabs.length < 16} onNewTab={() => { const id = `new-${++serial.current}`; setTabs([...tabs, { id, title: '' }]); setActive(id); setUrl(''); address.current?.focus() }}
        onSelectTab={setActive} onCloseTab={id => { const next = tabs.filter(tab => tab.id !== id); if (!next.length) next.push({ id: '0', title: '' }); setTabs(next); if (id === active) setActive(next[0].id) }}
        onCapture={noop} onOpenExternal={noop} onCopy={() => setCopied(true)} bookmarked={copied} />
      <div style={{ minHeight: 120, padding: 24 }}>网页内容区域</div>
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
