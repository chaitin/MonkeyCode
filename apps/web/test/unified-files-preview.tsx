/**
 * [INPUT]: 依赖共享按钮、菜单、ExpandableIconButton、主题与静态示例文件。
 * [OUTPUT]: 演示可收起目录树，开关固定在目录左上角；隐藏目录保留状态和右侧文件视图。
 * [POS]: 独立交互稿；所有状态只在当前页面内保存，不连接账号、运行时或真实文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiDrawingIcon, ArrowDown01Icon, ArrowRight01Icon, ComputerTerminal01Icon, File01Icon, Folder01Icon, Globe02Icon, Search01Icon, SidebarRight01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { ExpandableIconButton } from '../src/shared/ui/ExpandableIconButton'
import { coffeePreview, demoFiles, type DemoFile } from './unified-files-data'
import '@monkeyai/ui/styles.css'
import './unified-files-preview.css'

type Scope = 'all' | 'session' | 'git'
type Mode = 'preview' | 'content' | 'changes'
type Tool = 'canvas' | 'browser' | 'files' | 'terminal'
type Selection = { path: string; mode: Mode; basis: 'session' | 'git' }
type Entry = { path: string; name: string; folder: boolean; depth: number; file?: DemoFile }
const scopeLabels: Record<Scope, string> = { all: '全部文件', session: '本次对话', git: '项目未提交改动' }
const modeLabels: Record<Mode, string> = { preview: '预览', content: '内容', changes: '差异' }
const operationLabels = { created: '新增', updated: '修改', deleted: '删除' }
const tools = [
  { id: 'canvas', label: '画布', icon: AiDrawingIcon },
  { id: 'browser', label: '浏览器', icon: Globe02Icon },
  { id: 'files', label: '文件', icon: Folder01Icon },
  { id: 'terminal', label: '终端', icon: ComputerTerminal01Icon },
] as const
const filesInScope = (scope: Scope) => demoFiles.filter(file => scope === 'session' ? file.session : scope === 'git' ? file.operation : file.operation !== 'deleted')
const canPreview = (file: DemoFile) => file.kind !== 'code' && file.operation !== 'deleted'
const params = new URLSearchParams(location.search)
const NARROW_WORKSPACE = '(max-width: 760px)'

// -- 示例差异 ---------------------------------------------------------------
// 由同一份前后文本生成行差异，预览、源码和差异始终对应同一文件。
function diffLines(before: string, after: string) {
  const oldLines = before ? before.split('\n') : []
  const newLines = after ? after.split('\n') : []
  const lengths = Array.from({ length: oldLines.length + 1 }, () => Array<number>(newLines.length + 1).fill(0))
  for (let i = oldLines.length - 1; i >= 0; i--) {
    for (let j = newLines.length - 1; j >= 0; j--) {
      lengths[i][j] = oldLines[i] === newLines[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1])
    }
  }
  const lines: { text: string; kind: 'same' | 'add' | 'remove'; old?: number; next?: number }[] = []
  let i = 0, j = 0
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      lines.push({ text: oldLines[i], kind: 'same', old: ++i, next: ++j })
    } else if (j < newLines.length && (i === oldLines.length || lengths[i][j + 1] > lengths[i + 1][j])) {
      lines.push({ text: newLines[j], kind: 'add', next: ++j })
    } else {
      lines.push({ text: oldLines[i], kind: 'remove', old: ++i })
    }
  }
  return lines
}

function FilePresentation({ file, mode, basis }: { file: DemoFile; mode: Mode; basis: Selection['basis'] }) {
  const lines = useMemo(() => diffLines(file.previous ?? '', file.content), [file])
  if (mode === 'changes') return <div className="uf-file-display" data-view="changes">
    <div className="uf-diff-meta">
      <span>{basis === 'session' ? '本次文件操作 · 修改前 → 修改后' : '上次 Git 提交 → 当前文件'}</span>
      <span><b className="uf-added">+{lines.filter(line => line.kind === 'add').length}</b><b className="uf-removed">−{lines.filter(line => line.kind === 'remove').length}</b></span>
    </div>
    {file.operation === 'deleted' && <div className="uf-deleted-note">此文件已删除，下面是删除前的内容。</div>}
    <div className="uf-code-scroll" tabIndex={0} aria-label="文件差异">
      <div className="uf-code uf-diff">
        {lines.map((line, index) => <div key={index} className="uf-code-line" data-kind={line.kind}>
          <span className="uf-line-number">{line.old}</span><span className="uf-line-number">{line.next}</span>
          <span className="uf-diff-symbol">{line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '}</span><code>{line.text || ' '}</code>
        </div>)}
      </div>
    </div>
  </div>
  if (mode === 'content') return <div className="uf-code-scroll" tabIndex={0} aria-label="文件内容" data-view="content"><div className="uf-code">
    {file.content.split('\n').map((line, index) => <div key={index} className="uf-code-line"><span className="uf-line-number">{index + 1}</span><code>{line || ' '}</code></div>)}
  </div></div>
  if (file.kind === 'html') return <iframe className="uf-html-preview" title="index.html 页面预览" sandbox="" srcDoc={coffeePreview} data-view="preview" />
  if (file.kind === 'svg') return <div className="uf-image-preview" data-view="preview"><img src={'data:image/svg+xml,' + encodeURIComponent(file.content)} alt="山野咖啡品牌标志" /><p>brand.svg · 矢量图</p></div>
  return <div className="uf-document-scroll" data-view="preview"><article className="uf-document">
    {file.content.split('\n').map((line, index) => line.startsWith('# ') ? <h1 key={index}>{line.slice(2)}</h1>
      : line.startsWith('## ') ? <h2 key={index}>{line.slice(3)}</h2>
      : line.startsWith('- ') ? <p key={index} className="uf-list-line">• {line.slice(2)}</p>
      : line ? <p key={index}>{line}</p> : null)}
  </article></div>
}

function UnifiedFilesDemo() {
  const [dark, setDark] = useState(params.get('theme') === 'dark')
  const [git, setGit] = useState(params.get('git') !== 'false')
  const [tool, setTool] = useState<Tool>('files')
  const [scope, setScope] = useState<Scope>('all')
  const [queries, setQueries] = useState<Record<Scope, string>>({ all: '', session: '', git: '' })
  const [folders, setFolders] = useState<Record<string, boolean>>({ '': true, assets: true, docs: true })
  const [treeOpen, setTreeOpen] = useState(() => !window.matchMedia(NARROW_WORKSPACE).matches)
  const [selection, setSelection] = useState<Selection | null>(() => {
    const file = demoFiles.find(value => value.path === params.get('file') && value.operation !== 'deleted') ?? demoFiles[0]
    return { path: file.path, mode: canPreview(file) ? 'preview' : 'content', basis: file.session ? 'session' : 'git' }
  })
  const query = queries[scope]
  const file = selection ? demoFiles.find(value => value.path === selection.path) : undefined
  const hasChanges = Boolean(file?.operation && (file.session || git))
  const modes: Mode[] = file ? [...(canPreview(file) ? ['preview' as const] : []), ...(file.operation !== 'deleted' ? ['content' as const] : []), ...(hasChanges ? ['changes' as const] : [])] : []
  const mode = selection && modes.includes(selection.mode) ? selection.mode : modes[0]
  const counts = { all: demoFiles.filter(value => value.operation !== 'deleted').length, session: demoFiles.filter(value => value.session).length, git: demoFiles.filter(value => value.operation).length }
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.dataset.accent = 'ink'
  }, [dark])

  const updateQuery = (value: string) => setQueries(previous => ({ ...previous, [scope]: value }))
  const openFile = (next: DemoFile, from: Scope = scope, requestedMode?: Mode) => {
    setSelection({ path: next.path, mode: requestedMode ?? (from === 'all' ? canPreview(next) ? 'preview' : 'content' : 'changes'), basis: from === 'git' || !next.session ? 'git' : 'session' })
    setFolders(previous => {
      const expanded: Record<string, boolean> = { ...previous, '': true }
      const parts = next.path.split('/')
      for (let i = 1; i < parts.length; i++) expanded[parts.slice(0, i).join('/')] = true
      return expanded
    })
    if (window.matchMedia(NARROW_WORKSPACE).matches) setTreeOpen(false)
    setTool('files')
  }
  const changeScope = (value: Scope) => {
    setScope(value)
    const candidates = filesInScope(value)
    const next = candidates.find(item => item.path === selection?.path) ?? candidates[0]
    if (next) openFile(next, value)
    else setSelection(null)
  }
  const openChatFile = (path: string, requestedMode?: Mode) => {
    setScope('session')
    setQueries(previous => ({ ...previous, session: '' }))
    openFile(demoFiles.find(value => value.path === path)!, 'session', requestedMode ?? 'preview')
  }
  const reset = () => {
    setScope('all'); setQueries({ all: '', session: '', git: '' }); setGit(true)
    setTreeOpen(!window.matchMedia(NARROW_WORKSPACE).matches)
    setFolders({ '': true, assets: true, docs: true }); openFile(demoFiles[0], 'all')
  }
  const changeGit = (enabled: boolean) => {
    setGit(enabled)
    if (!enabled && scope === 'git') changeScope('session')
  }
  const relevant = filesInScope(scope).filter(value => value.path.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const entries = useMemo(() => {
    const matching = filesInScope(scope).filter(value => value.path.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
    const collect = (prefix: string, depth: number): Entry[] => {
      const siblings = new Map<string, Entry>()
      for (const value of matching) {
        if (!value.path.startsWith(prefix)) continue
        const rest = value.path.slice(prefix.length), name = rest.split('/')[0], folder = rest.includes('/')
        siblings.set(name, { path: prefix + name, name, folder, depth, ...(folder ? {} : { file: value }) })
      }
      return [...siblings.values()].sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name))
        .flatMap(entry => [entry, ...(entry.folder && (query || folders[entry.path]) ? collect(entry.path + '/', depth + 1) : [])])
    }
    return folders[''] || query ? collect('', 0) : []
  }, [scope, query, folders])

  const scopeMenu = <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="uf-scope-trigger" aria-label="文件查看范围" />}>
      <span className="uf-scope-label">{scopeLabels[scope]}</span>{scope !== 'all' && <span className="uf-count">{counts[scope]}</span>}<HugeiconsIcon icon={ArrowDown01Icon} size={14} />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="uf-scope-menu">
      <DropdownMenuRadioGroup value={scope} onValueChange={value => changeScope(value as Scope)}>
        {(['all', 'session', ...(git ? ['git'] : [])] as Scope[]).map(value => <DropdownMenuRadioItem key={value} value={value} closeOnClick>
          <span>{scopeLabels[value]}</span><span className="uf-menu-count">{counts[value]}</span>
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>

  return <div className="uf-demo">
    <header className="uf-demo-bar"><div className="uf-demo-brand"><strong>MonkeyAI</strong><span>文件面板 · 交互 Demo</span></div>
      <div className="uf-demo-options"><label><input type="checkbox" checked={git} onChange={event => changeGit(event.target.checked)} />Git 项目</label>
        <Button variant="ghost" size="sm" onClick={() => setDark(value => !value)}>{dark ? '浅色' : '深色'}</Button><Button variant="ghost" size="sm" onClick={reset}>重置</Button></div>
    </header>
    <main className="uf-workspace">
      <aside className="uf-chat">
        <header className="uf-chat-heading"><span>山野咖啡品牌首页</span><span className="uf-chat-badge">设计专家</span></header>
        <div className="uf-messages">
          <div className="uf-user-message">把首页标题改成「让日常，慢下来」，颜色暖一点，再补一个品牌标志。</div>
          <div className="uf-assistant-avatar">M</div>
          <div className="uf-assistant-message"><p>首页已经调整好了。</p><p>标题更简洁，底色换成了暖米白，搭配植物绿。品牌标志也放进了素材目录。</p></div>
          <div className="uf-chat-artifacts">
            <button onClick={() => openChatFile('index.html')} className="uf-artifact uf-artifact-main" aria-label="从对话预览 index.html">
              <span className="uf-artifact-thumbnail"><span>让日常，<br />慢下来。</span><i /></span>
              <span className="uf-artifact-description"><strong>品牌首页</strong><small>index.html</small></span><HugeiconsIcon icon={ArrowRight01Icon} size={15} />
            </button>
            <button onClick={() => openChatFile('assets/brand.svg')} className="uf-artifact" aria-label="从对话预览 brand.svg">
              <img src={'data:image/svg+xml,' + encodeURIComponent(demoFiles[2].content)} alt="" /><span className="uf-artifact-description"><strong>品牌标志</strong><small>assets/brand.svg</small></span><HugeiconsIcon icon={ArrowRight01Icon} size={15} />
            </button>
          </div>
          <div className="uf-chat-actions"><button onClick={() => changeScope('session')}>查看本次 3 个文件</button><span>·</span><button onClick={() => openChatFile('styles.css', 'changes')}>查看样式修改</button></div>
        </div>
        <div className="uf-composer"><span>继续描述你的想法…</span><div><span>设计专家⌄</span><span className="uf-send" aria-hidden="true">↑</span></div></div>
      </aside>
      <section className="uf-panel" aria-label="工具工作区">
        <header className="uf-panel-header"><nav className="uf-tool-nav" aria-label="工作区工具">
          {tools.map(item => <ExpandableIconButton key={item.id} label={item.label} aria-label={item.label} aria-pressed={tool === item.id} onClick={() => setTool(item.id)} className="uf-tool-button" data-tool={item.id}><HugeiconsIcon icon={item.icon} size={17} /></ExpandableIconButton>)}
        </nav></header>
        {tool === 'files' ? <div className="uf-files-split" data-tree-open={treeOpen}>
          <Button variant="ghost" size="icon-sm" className="uf-tree-toggle" aria-label={treeOpen ? '收起目录' : '展开目录'} title={treeOpen ? '收起目录' : '展开目录'} aria-expanded={treeOpen} aria-controls="demo-file-tree" onClick={() => setTreeOpen(value => !value)}><HugeiconsIcon icon={SidebarRight01Icon} size={16} className="uf-tree-toggle-icon" /></Button>
          {treeOpen && <button className="uf-tree-scrim" aria-label="关闭文件目录" onClick={() => setTreeOpen(false)} />}
          <aside id="demo-file-tree" className="uf-tree" aria-label="文件导航" hidden={!treeOpen}>
            <div className="uf-tree-toolbar">{scopeMenu}</div>
            <label className="uf-search"><HugeiconsIcon icon={Search01Icon} size={14} /><input aria-label="搜索文件" placeholder="搜索文件…" value={query} onChange={event => updateQuery(event.target.value)} />{query && <button aria-label="清空搜索" onClick={() => updateQuery('')}>×</button>}</label>
            <nav className="uf-tree-scroll" aria-label="文件目录">
              <button className="uf-tree-root" aria-expanded={Boolean(query) || folders['']} onClick={() => setFolders(previous => ({ ...previous, '': !previous[''] }))}>
                <HugeiconsIcon icon={query || folders[''] ? ArrowDown01Icon : ArrowRight01Icon} size={12} /><span>shanye-coffee</span>
              </button>
              {entries.map(entry => <button key={entry.path} className="uf-tree-row" data-path={entry.path} data-folder={entry.folder}
                aria-label={entry.path} aria-current={!entry.folder && file?.path === entry.path ? 'page' : undefined}
                aria-expanded={entry.folder ? Boolean(query) || Boolean(folders[entry.path]) : undefined}
                style={{ paddingLeft: 12 + entry.depth * 16 }}
                onClick={() => entry.folder ? setFolders(previous => ({ ...previous, [entry.path]: !previous[entry.path] })) : openFile(entry.file!)}>
                <span className="uf-tree-chevron">{entry.folder && <HugeiconsIcon icon={query || folders[entry.path] ? ArrowDown01Icon : ArrowRight01Icon} size={11} />}</span>
                <HugeiconsIcon icon={entry.folder ? Folder01Icon : File01Icon} size={15} />
                <span className="uf-tree-name">{entry.name}</span>
                {entry.file?.operation && (entry.file.session || git) && <span className="uf-tree-status" data-operation={entry.file.operation} title={operationLabels[entry.file.operation]}>{operationLabels[entry.file.operation]}</span>}
              </button>)}
              {!relevant.length && <div className="uf-tree-empty"><p>没有匹配的文件</p><button onClick={() => updateQuery('')}>清空搜索</button></div>}
            </nav>
            <footer className="uf-tree-footer"><span>{scope === 'all' ? '工作目录' : scope === 'session' ? '对话文件记录' : 'Git 未提交改动'}</span><span>{relevant.length} 个文件</span></footer>
          </aside>
          <section className="uf-reader" aria-label="文件内容区">
            {file && selection ? <>
              <div className="uf-view-bar">
                <div className="uf-file-meta"><HugeiconsIcon icon={File01Icon} size={15} /><span title={file.path}>{file.path}</span></div>
                <div className="uf-view-modes" role="group" aria-label="文件查看方式">{modes.map(value => <button key={value} aria-pressed={mode === value} onClick={() => setSelection({ ...selection, mode: value })}>{modeLabels[value]}</button>)}</div>
              </div>
              <FilePresentation key={file.path + mode} file={file} mode={mode} basis={selection.basis} />
              <footer className="uf-reader-footer"><span>{file.kind === 'code' ? 'CSS' : file.kind.toUpperCase()}<i>·</i>{file.size}</span><span>{file.operation && hasChanges ? operationLabels[file.operation] + '于 ' : ''}{file.time}</span></footer>
            </> : <div className="uf-empty"><HugeiconsIcon icon={File01Icon} size={28} /><p>从左侧选择文件</p></div>}
          </section>
        </div> : tool === 'terminal' ? <div className="uf-terminal"><p>shanye-coffee $ ls</p><pre>assets/    docs/    index.html    README.md    styles.css</pre><p>shanye-coffee $ <span className="uf-terminal-cursor">▌</span></p><Button variant="outline" size="sm" onClick={() => changeScope('all')}>在文件中查看</Button></div>
          : <div className={'uf-other-tool ' + (tool === 'canvas' ? 'uf-canvas' : '')}>
            <div className="uf-other-toolbar"><span>{tool === 'canvas' ? '山野咖啡 · 品牌首页' : 'shanye-coffee / index.html'}</span><Button variant="ghost" size="sm" onClick={() => openChatFile('index.html')}>在文件中打开 <HugeiconsIcon icon={ArrowRight01Icon} size={14} /></Button></div>
            <iframe title={tool === 'canvas' ? '画布示例' : '浏览器示例'} sandbox="" srcDoc={coffeePreview} />
          </div>}
      </section>
    </main>
    <footer className="uf-demo-footer"><span>左侧选择文件，右侧切换预览、内容与差异。</span><span>示例数据 · 不读写真实文件</span></footer>
  </div>
}

createRoot(document.getElementById('root')!).render(<UnifiedFilesDemo />)
