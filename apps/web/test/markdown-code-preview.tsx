/**
 * [INPUT]: 真实 Markdown、代码块、高亮依赖与生产样式；不连接真实账号。
 * [OUTPUT]: 短块、长块、内容缩短及高亮失败回退的独立验收页面。
 * [POS]: markdown-code.browser.mjs 的隔离夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Markdown } from '../src/shared/markdown/Markdown'
import { ChatCodeBlock } from '../src/shared/markdown/ChatCodeBlock'
import { FileSource } from '../src/features/workspace/FileSource'
import '../src/features/workspace/file-panel.css'
import { ThemeProvider } from '../src/shared/theme/ThemeProvider'
import { usePrefs } from '../src/shared/prefs/store'
import { initI18n } from '../src/shared/i18n'
import '../src/app/styles.css'
import '../src/app/emboss.css'

await initI18n('zh-CN')
const theme = new URLSearchParams(location.search).get('theme')
if (theme === 'dark' || theme === 'light') usePrefs.setState({ theme })
const code = (lines: number) => Array.from({ length: lines }, (_, index) => 'const value' + index + ' = "' + '保留长行和原始缩进 '.repeat(30) + '"').join('\n')
const short = code(11)
const long = code(40)
const markdown = (value: string) => ['```javascript', value, '```'].join('\n')
const sample = ['export async function loadNotes(folder: string) {', '  const files = await readDirectory(folder)', '', '  return files', '    .filter(file => file.name.endsWith(".md"))', '    .map(file => ({ title: file.name, path: file.path }))', '}'].join('\n')
const config = '{"name":"notes","preview":true,"formats":["markdown","text"]}\r\n'

function Preview() {
  const [content, setContent] = useState(long)
  const [streaming, setStreaming] = useState(true)
  if (new URLSearchParams(location.search).has('syntax')) return <ThemeProvider><main>
    <button onClick={() => setStreaming(false)}>完成代码块</button>
    <section data-code-case="stream"><Markdown variant="chat" streaming={streaming} text={'~~~go\nif true { return "ready" }' + (streaming ? '' : '\n~~~')} /></section>
    {['py', 'elixir', '', 'unknown-language'].map(label => <section key={label} data-code-case={label || 'plain'}>
      <Markdown variant="chat" text={['~~~' + label, label === 'elixir' ? 'def text, do: "ready"' : 'if True: print("ready")', '~~~'].join('\n')} />
    </section>)}
  </main></ThemeProvider>
  if (!new URLSearchParams(location.search).has('test')) return <ThemeProvider><main className="mx-auto max-w-3xl space-y-8 px-5 py-12">
    <h1 className="text-2xl font-semibold">代码阅读预览</h1>
    <section><h2 className="mb-3 text-sm text-muted-foreground">聊天中的代码片段</h2><Markdown variant="chat" text={['~~~typescript', sample, '~~~'].join('\n')} /></section>
    <section><h2 className="mb-3 text-sm text-muted-foreground">文件源码 · 跳转到第 5 行</h2><FileSource path="src/notes/load.ts" content={sample} position={{ line: 5 }} /></section>
    <section><h2 className="mb-3 text-sm text-muted-foreground">配置文件 · 可切换原文</h2><FileSource path="notes.config.json" content={config} /></section>
  </main></ThemeProvider>
  return <ThemeProvider><main className="mx-auto max-w-3xl p-6">
    <h1>代码块展开验收</h1>
    <label>输入检查<input aria-label="输入检查" /></label>
    <section data-code-case="short"><Markdown variant="chat" text={markdown(short)} /></section>
    <section data-code-case="long"><Markdown variant="chat" text={markdown(long)} /></section>
    <section data-code-case="changing">
      <button type="button" onClick={() => setContent(short)}>切换为短内容</button>
      <Markdown variant="chat" text={markdown(content)} />
    </section>
    <section data-code-case="fallback" className="markstream-react">
      <ChatCodeBlock node={{ type: 'code_block', language: 'unrecognized-language', code: long, raw: long }} loading={false} />
    </section>
    <section data-code-case="file"><FileSource path="notes.config.json" content={config} /></section>
    <section data-code-case="document"><Markdown text={markdown('const x = 1')} /></section>
  </main></ThemeProvider>
}
createRoot(document.getElementById('root')!).render(<Preview />)
