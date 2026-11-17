/**
 * [INPUT]: 真实 Markdown、代码块、高亮依赖与生产样式；不连接真实账号。
 * [OUTPUT]: 短块、长块、内容缩短及高亮失败回退的独立验收页面。
 * [POS]: markdown-code.browser.mjs 的隔离夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Markdown } from '../src/shared/markdown/Markdown'
import { CODE_BLOCK_OPTIONS, StreamingCodeBlock } from '../src/shared/markdown/CodeBlock'
import { ThemeProvider } from '../src/shared/theme/ThemeProvider'
import { initI18n } from '../src/shared/i18n'
import '../src/app/styles.css'
import '../src/app/emboss.css'

await initI18n('zh-CN')
const code = (lines: number) => Array.from({ length: lines }, (_, index) => 'const value' + index + ' = "' + '保留长行和原始缩进 '.repeat(30) + '"').join('\n')
const short = code(11)
const long = code(40)
const markdown = (value: string) => ['```javascript', value, '```'].join('\n')
const fallbackOptions = { ...CODE_BLOCK_OPTIONS, onController() { throw new Error('模拟高亮初始化失败') } }

function Preview() {
  const [content, setContent] = useState(long)
  return <ThemeProvider><main className="mx-auto max-w-3xl p-6">
    <h1>代码块展开验收</h1>
    <label>输入检查<input aria-label="输入检查" /></label>
    <section data-code-case="short"><Markdown text={markdown(short)} /></section>
    <section data-code-case="long"><Markdown text={markdown(long)} /></section>
    <section data-code-case="changing">
      <button type="button" onClick={() => setContent(short)}>切换为短内容</button>
      <Markdown text={markdown(content)} />
    </section>
    <section data-code-case="fallback" className="markstream-react">
      <StreamingCodeBlock node={{ type: 'code_block', language: 'javascript', code: long, raw: long }} loading={false}
        showPreviewButton={false} showFontSizeButtons={false} showTooltips={false} codeBlockOptions={fallbackOptions} />
    </section>
  </main></ThemeProvider>
}
createRoot(document.getElementById('root')!).render(<Preview />)
