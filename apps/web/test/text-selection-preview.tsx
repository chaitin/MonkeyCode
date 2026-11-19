/**
 * [INPUT]: 真实正文、工具审批、文件、问答、终端显示器与生产样式，隔离预览运行时。
 * [OUTPUT]: accent-links 使用真实 Markdown 与主题 Provider 对照浅色主题填充、文件链接、网页链接和普通代码；验证默认禁选与正文例外、嵌套控件和原生编辑；记录文件打开次数以核对拖选不误开；临时报告用合成元数据与正文验证失效说明，终端只写合成输出，不运行命令。窄栏对话夹具展示换行、已完成、混合嵌套与带编号的 Markdown 待办项，配合文件搜索与真实源码正文，核对全选不跨区且不选中占位文字。
 * [POS]: text-selection.browser.mjs 的本地夹具；工作台、设置、账单和白板另用各自真实页面夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef } from 'react'
import type { MarkdownFiles } from '../src/shared/markdown/MarkdownFile'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import { installSelectScope } from '../src/shared/select-scope'
import '../src/app/styles.css'
import '../src/app/emboss.css'
import '../src/features/sessions/execution-trace.css'
import '@xterm/xterm/css/xterm.css'

installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} } : {})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const params = new URLSearchParams(location.search)
document.documentElement.classList.toggle('dark', params.has('dark'))
installSelectScope()
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { Markdown } = await import('../src/shared/markdown/Markdown')
const { FileSource } = await import('../src/features/workspace/FileSource')
const { ToolDetails } = await import('../src/entities/tool-call/ToolDetails')
const { QuestionCard } = await import('../src/shared/ui/QuestionCard')
const { Button } = await import('@monkeyai/ui/components/button')
const { createTerminalDisplay } = await import('../src/features/workspace/terminal-display')

function TerminalPreview() {
  const container = useRef<HTMLDivElement>(null)
  const selected = useRef<HTMLOutputElement>(null)
  useEffect(() => {
    let disposed = false
    let display: Awaited<ReturnType<typeof createTerminalDisplay>> | undefined
    void createTerminalDisplay({ theme: { background: '#fff', foreground: '#222' }, input() {}, link() {} }).then(async current => {
      if (disposed) { current.dispose(); return }
      display = current
      current.mount(container.current!)
      current.terminal.resize(60, 3)
      current.terminal.onSelectionChange(() => { if (selected.current) selected.current.textContent = current.terminal.getSelection() })
      await new Promise<void>(resolve => current.terminal.write('Terminal copy selection\r\n', resolve))
      if (!disposed) container.current!.dataset.ready = 'true'
    })
    return () => { disposed = true; display?.dispose() }
  }, [])
  return <section><h2>终端</h2><div ref={container} data-terminal style={{ height: 70 }} /><output ref={selected} data-terminal-selection hidden /></section>
}

const temporaryReports: MarkdownFiles = {
  resolve: async input => input.includes('missing') ? { input, status: 'missing' } : input.startsWith('/outside/') ? { input, status: 'outside' } : { input, status: 'resolved', kind: 'file', path: '@temporary/%2Fprivate%2Ftmp/pptwork/REPORT.md' },
  open(file) {
    document.documentElement.dataset.temporaryReportOpened = file.path
    document.querySelector('[data-temporary-preview]')!.textContent = '测试报告正文可以读取和复制'
  },
}

function Preview() {
  return <main className="mx-auto max-w-3xl space-y-6 p-8">
    <h1>界面标题不可选</h1>
    <label className="block">字段标题<input aria-label="单行输入" defaultValue="input editable content" className="block border p-2" /></label>
    <textarea aria-label="多行输入" defaultValue="textarea editable content" className="block border p-2" />
    <div role="textbox" contentEditable suppressContentEditableWarning aria-label="文档编辑" className="border p-2">document editable content</div>
    <section data-markdown><Markdown files={{ resolve: async input => ({ input, path: input, status: 'resolved', kind: 'file' }), open() { document.documentElement.dataset.fileOpenCount = String(Number(document.documentElement.dataset.fileOpenCount ?? 0) + 1) } }} text={'正文可以复制，操作按钮不可选。\n\n```js\nconst answer = 42\n```\n\n[源码文件](src/index.ts)\n\n`work/collection-experts/专家包20261104/skill-collection-expert/skills/resource-collection/references/contract.md:9`\n\n| 名称 | 数值 |\n| --- | --- |\n| 实际内容 | 42 |'} /></section>
    <section data-temporary-reports><Markdown files={temporaryReports} text={'[查看测试报告](/tmp/pptwork/REPORT.md)\n\n[已删除的报告](/tmp/pptwork/missing/REPORT.md)\n\n[其他外部文件](/outside/private/REPORT.md)'} /><output data-temporary-preview className="select-text" /></section>
    <section data-nested className="select-text"><span>可复制的内容</span><Button>不可选择的操作</Button></section>
    <section data-file><FileSource content={'const fileContent = "copyable"\nsecond line'} /></section>
    <section data-approval><ToolDetails approval cwd="/preview/workspace" call={{ id: 'approval', name: 'Bash', title: 'Bash', status: 'pending', input: { command: 'pnpm test', timeout: 120000 } }} /></section>
    <section data-read><ToolDetails disclosure={false} call={{ id: 'read', name: 'Read', title: 'Read', status: 'completed', input: { file_path: '/preview/file.ts' }, output: '1\tconst result = 42\n2\tconsole.log(result)' }} /></section>
    <QuestionCard ask={{ requestId: 'question', resolve() {}, questions: [{ header: '选择', question: '这一段问题正文允许复制吗？', multiSelect: false, options: [{ label: '允许', description: '选择该答案，不拖选标签' }] }] }} onSubmit={() => { document.documentElement.dataset.answered = 'true' }} onSkip={() => {}} />
    <div role="alert">错误详情可以复制<Button>重试按钮不可选</Button></div>
    <TerminalPreview />
    <section className="chat-page" data-select-fixture="chat">
      <div className="chat-scroll" style={{ maxWidth: '15rem' }}>
        <p className="select-text">对话正文可全选</p>
        <Markdown variant="chat" text={[
          '- [ ] 选出今天最重要的一件事，写清完成标准',
          '  - 附上验收说明',
          '- [x] 回顾**完成情况**',
          '- 准备资料',
          '  - [ ] 核对附件',
          '',
          '3. [x] 按编号归档',
        ].join('\n')} />
      </div>
      <textarea className="conversation-composer" aria-label="对话输入" placeholder="描述任务，输入 / 使用技能" />
    </section>
    <section className="workspace-panel" data-select-fixture="preview">
      <input aria-label="搜索文件" placeholder="搜索文件" />
      <div className="file-panel-body"><FileSource path=".gitignore" content={'预览正文可全选\nbin/\n.DS_Store\n'} /></div>
    </section>
  </main>
}
if (params.has('accent-links')) {
  const { ThemeProvider } = await import('../src/shared/theme/ThemeProvider')
  const { usePrefs } = await import('../src/shared/prefs/store')
  const theme = params.get('theme')
  usePrefs.setState({
    theme: theme === 'dark' || theme === 'century-blue' || theme === 'textured-gray' ? theme : 'light',
    accent: 'custom', customAccent: params.get('color') ?? '#D9C7F5',
  })
  window.addEventListener('preview:accent-color', event => usePrefs.getState().update({ customAccent: (event as CustomEvent<string>).detail }))
  const text = [
    '已经整理好了。',
    '笔记：`meeting_notes_outline.md`',
    '清单：[`meeting_notes_links.md`](notes/meeting_notes_links.md)',
    '[查看网页说明](https://github.com/Simon-He95/markstream-vue)',
    '普通代码：`const answer = 42`',
  ].join('\n\n')
  const files: MarkdownFiles = {
    resolve: async input => ({ input, path: input, status: 'resolved', kind: 'file' }),
    open() { document.documentElement.dataset.fileOpenCount = String(Number(document.documentElement.dataset.fileOpenCount ?? 0) + 1) },
  }
  createRoot(document.getElementById('root')!).render(<ThemeProvider>
    <main data-accent-preview className="mx-auto max-w-3xl space-y-6 p-8" style={{ minHeight: '100svh', background: 'var(--card)' }}>
      <Button data-accent-fill>核对主题色</Button>
      <Markdown variant="chat" files={files} text={text} />
    </main>
  </ThemeProvider>)
} else {
  createRoot(document.getElementById('root')!).render(<Preview />)
}
