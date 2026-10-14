import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
import { cn } from '@monkeyai/ui/lib/utils'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'

const dom = createMarkdownDom()
after(() => dom.close())
const { createRoot } = await import('react-dom/client')
const markstream = await import('markstream-react')

const require = createRequire(import.meta.url)
const ts = require('typescript')
const dependencies: Record<string, unknown> = {
  react: React,
  'react/jsx-runtime': require('react/jsx-runtime'),
  // Keep asynchronous syntax highlighting outside these visibility tests.
  // The renderer, parsing, React hooks, and streaming code fallback stay real.
  'markstream-react': { ...markstream, __esModule: true, CodeBlockNode: markstream.PreCodeNode },
  '@monkeyai/ui/lib/utils': { cn },
  '@/services/host': { host: { openExternal: async (url: string) => { opened.push(url) } } },
  '@/shared/theme/ThemeProvider': { useIsDark: () => false },
  'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
  '@hugeicons/react': { HugeiconsIcon: () => null },
  '@hugeicons/core-free-icons': {},
  '@monkeyai/ui/components/button': { Button: ({ variant, size, ...props }: Record<string, unknown>) => React.createElement('button', props) },
}
const opened: string[] = []

function loadComponent(name: string) {
  const code = ts.transpileModule(readFileSync(new URL('../src/shared/markdown/' + name + '.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const module = { exports: {} as Record<string, React.ComponentType<any>> }
  new Function('require', 'exports', 'module', code)(
    (name: string) => {
      if (name === '@monkeyai/protocol') return protocol
      if (!(name in dependencies)) throw new Error('Unexpected dependency: ' + name)
      return dependencies[name]
    },
    module.exports,
    module,
  )
  return module.exports
}

dependencies['./CodeBlock'] = loadComponent('CodeBlock')
dependencies['./List'] = loadComponent('List')
dependencies['./MermaidBlock'] = { MermaidBlock: markstream.MermaidBlockNode }
dependencies['./MarkdownImage'] = loadComponent('MarkdownImage')
dependencies['./MarkdownTable'] = loadComponent('MarkdownTable')
const { Markdown } = loadComponent('Markdown')

async function mount(t: TestContext, text: string, streaming = false, Component = Markdown) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let commits = 0
  const render = async (text: string, streaming = false) => {
    const content = React.createElement(React.Profiler, { id: 'markdown', onRender: () => commits++ }, React.createElement(Component, { text, streaming }))
    await React.act(async () => root.render(React.createElement(React.StrictMode, null, content)))
    await dom.settle()
  }
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
    dom.clear()
  })
  await render(text, streaming)
  return {
    container, render,
    placeholders: () => container.querySelectorAll('.node-placeholder').length,
    commits: () => commits,
    indices: () => [...container.querySelectorAll('.markdown-renderer > .node-slot')].map(node => Number((node as HTMLElement).dataset.nodeIndex)),
  }
}

// Exercise the dependency's visibility patch separately from the app's retained, batched rendering.
function LibraryMarkdown({ text, streaming }: { text: string; streaming: boolean }) {
  return React.createElement(markstream.default, { content: text, final: !streaming, customId: 'monkeyai', fade: false, smoothStreaming: false })
}
const mountLibrary = (t: TestContext, text: string, streaming = false) => mount(t, text, streaming, LibraryMarkdown)

// Forty blocks precede the tail, matching the library's default eager-render limit.
const prefix = [
  ...Array.from({ length: 39 }, (_, i) => `Paragraph ${i + 1}.`),
  '| Candidate | Reward |\n| --- | --- |\n| 31 | 1 |',
].join('\n\n')
const text = prefix + '\n\n' + [
  'The reward updates the parameters.',
  'Check the reasoning independently.',
  '---',
  'The training loop is:',
  '```text\npredict -> evaluate -> update\n```',
  '**The final conclusion must remain readable.**',
].join('\n\n')

test('completed answers replace deferred blocks when visibility changes without new content or props', async t => {
  const view = await mountLibrary(t, text)
  assert.equal(view.placeholders(), 6, 'offscreen content must still be deferred')
  assert.doesNotMatch(view.container.textContent!, /The final conclusion/)
  const before = view.commits()
  assert.equal(await dom.reveal(), 6)
  assert.equal(view.placeholders(), 0)
  assert.ok(view.commits() > before, 'visibility must trigger a React commit')
  assert.equal(view.container.querySelectorAll('.node-slot').length, 46)
  for (const expected of ['The reward updates', 'Check the reasoning', 'The training loop', 'predict', 'The final conclusion']) assert.ok(view.container.textContent!.includes(expected), expected)
  assert.ok(view.container.querySelector('hr'))
  const settled = view.commits()
  assert.equal(await dom.reveal(), 0, 'revealed nodes are no longer observed')
  assert.equal(view.commits(), settled, 'repeated visibility notifications do not keep rerendering')
})

test('unfinished code beyond forty blocks becomes readable while streaming', async t => {
  const partial = prefix + '\n\nNew streamed text.\n\n```python\nprint("streaming tail")'
  const view = await mountLibrary(t, partial, true)
  assert.equal(view.placeholders(), 2)
  await dom.reveal()
  assert.equal(view.placeholders(), 0)
  assert.match(view.container.textContent!, /New streamed text\./)
  assert.match(view.container.textContent!, /streaming tail/)
  assert.ok(view.container.querySelector('.is-rendering'))
})

test('a newly streamed tail remains revealable after the stream finishes', async t => {
  const view = await mountLibrary(t, prefix, true)
  await view.render(prefix + '\n\nLast streamed paragraph.', true)
  await view.render(prefix + '\n\nLast streamed paragraph.', false)
  assert.equal(view.placeholders(), 1)
  await dom.reveal()
  assert.equal(view.placeholders(), 0)
  assert.match(view.container.textContent!, /Last streamed paragraph\./)
})

test('nested blockquotes use the same visibility fix', async t => {
  const quoted = Array.from({ length: 46 }, (_, i) => `> Quoted paragraph ${i + 1}.`).join('\n>\n')
  const view = await mountLibrary(t, quoted)
  assert.equal(view.placeholders(), 6)
  await dom.reveal()
  assert.equal(view.placeholders(), 0)
  assert.match(view.container.textContent!, /Quoted paragraph 46\./)
})

test('idle fallback reveals offscreen nodes without a scroll notification', async t => {
  const paragraphs = Array.from({ length: 46 }, (_, i) => `Idle paragraph ${i + 1}.`).join('\n\n')
  const view = await mountLibrary(t, paragraphs)
  assert.equal(view.placeholders(), 6)
  await dom.runIdle()
  assert.equal(view.placeholders(), 0)
  assert.match(view.container.textContent!, /Idle paragraph 46\./)
})

for (const count of [39, 40, 41, 100, 320]) {
  test(`visibility updates preserve the default eager limit for ${count} blocks`, async t => {
    const paragraphs = Array.from({ length: count }, (_, i) => `Boundary paragraph ${i + 1}.`).join('\n\n')
    const view = await mountLibrary(t, paragraphs)
    assert.equal(view.placeholders(), Math.max(0, count - 40))
    await dom.reveal()
    assert.equal(view.placeholders(), 0)
    assert.match(view.container.textContent!, new RegExp(`Boundary paragraph ${count}\\.`))
  })
}

for (const count of [321, 1000]) {
  test(`library virtualization can reveal the tail of ${count} blocks`, async t => {
    const paragraphs = Array.from({ length: count }, (_, i) => `Long paragraph ${i + 1}.`).join('\n\n')
    const view = await mountLibrary(t, paragraphs)
    assert.ok(view.container.querySelector('.virtualized'))
    assert.ok(view.indices().length < count)
    for (let n = 0; n < 15 && !view.container.textContent!.includes(`Long paragraph ${count}.`); n++) {
      const last = Math.max(...view.indices())
      await dom.reveal(element => Number((element as HTMLElement).dataset.nodeIndex) >= last - 5)
    }
    assert.equal(view.placeholders(), 0)
    assert.ok(view.indices().length <= 320)
    assert.ok(view.container.textContent!.includes(`Long paragraph ${count}.`))
  })
}

for (const count of [442, 1000]) {
  test(`answers with ${count} blocks keep earlier text available after reaching the tail`, async t => {
    const paragraphs = Array.from({ length: count }, (_, i) => `Retained paragraph ${i + 1}.`).join('\n\n')
    const view = await mount(t, paragraphs)
    for (let n = 0; n < 8; n++) {
      if (!await dom.reveal()) break
    }
    await dom.runIdle()
    await dom.reveal(element => Number((element as HTMLElement).dataset.nodeIndex) < 10)
    assert.match(view.container.textContent!, /Retained paragraph 1\./, 'scrolling forward must not discard the beginning')
    assert.ok(view.container.textContent!.includes(`Retained paragraph ${count}.`))
    assert.equal(view.placeholders(), 0)
    assert.equal(view.container.querySelectorAll('.node-spacer').length, 0, 'unrecoverable spacers must not replace earlier text')
    assert.deepEqual(view.indices(), Array.from({ length: count }, (_, i) => i))
  })
}

test('streaming appends retain earlier batches while the new tail waits to render', async t => {
  const paragraphs = Array.from({ length: 100 }, (_, i) => `Streaming paragraph ${i + 1}.`).join('\n\n')
  const view = await mount(t, paragraphs, true)
  assert.equal(view.placeholders(), 60, 'initial rendering stays batched')
  await dom.runIdle()
  assert.equal(view.placeholders(), 0)
  const extended = paragraphs + '\n\nAppended paragraph.'
  await view.render(extended, true)
  assert.match(view.container.textContent!, /Streaming paragraph 100\./, 'a growing block count must not reset earlier batches')
  await view.render(extended, false)
  assert.match(view.container.textContent!, /Streaming paragraph 100\./)
  await dom.runIdle()
  assert.match(view.container.textContent!, /Appended paragraph\./)
  assert.equal(view.placeholders(), 0)
})

async function settleMath() {
  await dom.runIdle()
  await dom.reveal()
  await React.act(async () => {
    // Exercise the real KaTeX fallback used when no math worker is installed.
    await import('katex')
    // @ts-expect-error mhchem 没有类型声明，运行时用的是真实模块
    await import('katex/contrib/mhchem')
    await new Promise(resolve => setImmediate(resolve))
  })
  await dom.settle()
}

const mathSources = (container: Element) => [...container.querySelectorAll('.katex annotation[encoding="application/x-tex"]')].map(node => node.textContent!.trim())

test('single-dollar inline formulas render from history beside display equations', async t => {
  const text = String.raw`一切狭义相对论效应都由它缩放。$v \ll c$ 时 $\gamma \to 1$；$v \to c$ 时 $\gamma \to \infty$。

设 S′ 系以速度 $v$ 沿 x 轴运动，两系原点在 $t=t'=0$ 重合：

$$
\gamma = \frac{1}{\sqrt{1-\beta^2}}
$$`
  const view = await mount(t, text)
  await settleMath()
  assert.deepEqual(mathSources(view.container), [String.raw`v \ll c`, String.raw`\gamma \to 1`, String.raw`v \to c`, String.raw`\gamma \to \infty`, 'v', "t=t'=0", String.raw`\gamma = \frac{1}{\sqrt{1-\beta^2}}`])
  assert.equal(view.container.querySelectorAll('.katex-error').length, 0)
})

test('rendering math never writes KaTeX strict warnings to the console', async t => {
  // 模型常用顶层 \\ 断行，流式中途的公式也大多解析不通；KaTeX 默认 strict:'warn' 会把这些刷进控制台，
  // 依赖的 worker 路径本来就传 strict:'ignore'，主线程回退路径靠 patches/markstream-react 补齐。
  const warned: unknown[][] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => { warned.push(args) }
  t.after(() => { console.warn = original })
  const text = String.raw`$$
x' = \gamma(x-vt),\quad y'=y,\\
z'=z
$$`
  const view = await mount(t, text, true)
  await settleMath()
  await view.render(text, false)
  await settleMath()
  assert.deepEqual(mathSources(view.container), [String.raw`x' = \gamma(x-vt),\quad y'=y,\\
z'=z`])
  assert.equal(view.container.querySelectorAll('.katex-error').length, 0)
  assert.deepEqual(warned.map(args => String(args[0])).filter(message => message.includes('LaTeX-incompatible')), [])
})

test('parenthesized and double-dollar math retain rendering with single-dollar math enabled', async t => {
  const text = String.raw`括号 \(a+b\)，双美元 $$c+d$$，转义美元 $x+\$5$，结尾转义 $$x+\$$$。

\[
E=mc^2
\]`
  const view = await mount(t, text)
  await settleMath()
  assert.deepEqual(mathSources(view.container), ['a+b', 'c+d', String.raw`x+\$5`, String.raw`x+\$`, 'E=mc^2'])
  assert.equal(view.container.querySelectorAll('.katex-error').length, 0)
})

test('currency, shell variables, escaped dollars and code remain literal beside inline math', async t => {
  const text = [
    String.raw`价格 $5 到 $10，范围 $5-$10。环境变量 $HOME/$PATH 和参数 $1 保留。转义 \$v\$。`,
    '行内代码 `$v$`，有效公式 $v$。',
    '```bash\necho "$HOME" "$v$"\n```',
  ].join('\n\n')
  const view = await mount(t, text)
  await settleMath()
  assert.deepEqual(mathSources(view.container), ['v'])
  for (const literal of ['$5 到 $10', '$5-$10', '$HOME/$PATH', '$1', '转义 $v$']) assert.ok(view.container.textContent!.includes(literal), literal)
  assert.equal(view.container.querySelector('.inline-code')?.textContent, '$v$')
  assert.ok(view.container.querySelector('pre')?.textContent?.includes('echo "$HOME" "$v$"'))
})

test('streamed single-dollar math renders once closed and survives finishing after deferred paragraphs', async t => {
  const prefix = Array.from({ length: 45 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n') + '\n\n'
  const view = await mount(t, prefix + String.raw`速度 $\frac{v`, true)
  await dom.runIdle()
  assert.equal(view.container.querySelectorAll('.math-inline').length, 0)
  const completed = prefix + String.raw`速度 $\frac{v}{c}$。`
  await view.render(completed, true)
  await settleMath()
  assert.deepEqual(mathSources(view.container), [String.raw`\frac{v}{c}`])
  await view.render(completed, false)
  await settleMath()
  assert.deepEqual(mathSources(view.container), [String.raw`\frac{v}{c}`])
  assert.equal(view.container.querySelectorAll('.math-inline__loading, .katex-error').length, 0)
})

test('amounts separated by Chinese text stay literal, including on a streaming chunk boundary', async t => {
  // 流到 "~$" 时结束符后的字符还没到，按金额排除的判断落空，中文就会被送进 KaTeX 刷一串 strict 警告
  const amounts = '保险保费 ~$7T ｜ 石油天然气 ~$6T ｜ 银行 ~$6T，净利率 1–5%'
  const view = await mount(t, amounts.slice(0, amounts.indexOf('6T')), true)
  await settleMath()
  assert.deepEqual(mathSources(view.container), [])
  for (const streaming of [true, false]) {
    await view.render(amounts, streaming)
    await settleMath()
    assert.deepEqual(mathSources(view.container), [], `streaming=${streaming}`)
  }
  assert.ok(view.container.textContent!.includes(amounts))
  // 带 TeX 记号的公式即使夹着中文也照常渲染
  const mixed = await mount(t, String.raw`速度 $v_{\text{平均}} = \frac{s}{t}$，$\gamma$ 同理。`)
  await settleMath()
  assert.deepEqual(mathSources(mixed.container), [String.raw`v_{\text{平均}} = \frac{s}{t}`, String.raw`\gamma`])
  assert.equal(mixed.container.querySelectorAll('.katex-error').length, 0)
})

test('raw HTML from the model is shown as text and never becomes DOM nodes', async t => {
  const hostile = [
    '<style>body{display:none}</style>',
    '<img src=x onerror="alert(1)">',
    '<div style="color:red">styled</div>',
    'inline <b onclick="alert(2)">bold</b> text',
    '[click](javascript:alert(3))',
    '<script>alert(4)</script>',
  ].join('\n\n')
  for (const streaming of [false, true]) {
    const { container } = await mount(t, hostile, streaming)
    assert.equal(container.querySelector('style, img, script, b'), null, `streaming=${streaming}`)
    assert.equal([...container.querySelectorAll('[style]')].some(node => (node.getAttribute('style') ?? '').includes('color:red')), false)
    assert.equal(container.querySelector('a[href^="javascript:"]'), null)
    assert.match(container.textContent!, /<style>body\{display:none\}<\/style>/)
    assert.match(container.textContent!, /<img src=x onerror="alert\(1\)">/)
    assert.match(container.textContent!, /<b onclick="alert\(2\)">bold<\/b>/)
  }
})

test('closed fences hand the highlighter the code without the fence terminator newline', async t => {
  const seen: string[] = []
  const previous = dependencies['markstream-react'] as Record<string, unknown>
  dependencies['markstream-react'] = { ...previous, CodeBlockNode: (props: any) => { seen.push(props.node.code); return React.createElement(markstream.PreCodeNode, props) } }
  let StreamingCodeBlock: React.ComponentType<any>
  try { ({ StreamingCodeBlock } = loadComponent('CodeBlock')) } finally { dependencies['markstream-react'] = previous }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.clear() })
  const block = (code: string, loading = false) => React.createElement(StreamingCodeBlock, { node: { type: 'code_block', code, language: 'text', raw: '' }, loading, isDark: false })
  // 闭合围栏：a\nb\n 是两行，内容里的空行（a\nb\n\n）才保留成第三行
  await React.act(async () => root.render(block('a\nb\n')))
  await React.act(async () => root.render(block('a\nb\n\n')))
  assert.deepEqual(seen, ['a\nb', 'a\nb\n'])
  // 流式未闭合的素文本同样只画两行
  await React.act(async () => root.render(block('a\nb', true)))
  assert.deepEqual(container.querySelector('.markstream-pre__line-numbers-text')!.textContent!.match(/\d+/g), ['1', '2'])
})

test('images are split by source: data URLs render, remote ones only open externally, workspace paths go through the session resolver', async (t) => {
  const resolved: [string, string][] = []
  const remote: [string, string][] = []
  const WithImages = (props: { text: string; streaming?: boolean }) => React.createElement(Markdown, { ...props, images: {
    render: (path: string, alt: string) => { resolved.push([path, alt]); return React.createElement('span', { className: 'resolved-image' }, alt) },
    renderRemote: (url: string, alt: string) => { remote.push([url, alt]); return React.createElement('span', { className: 'resolved-remote' }, alt) },
  } })
  const m = await mount(t, '![inline](data:image/png;base64,AAA)\n\n![Outside](https://example.com/a.png)\n\n![Shot](out/my%20shot.png)\n\n![](../escape.png)', false, WithImages as typeof Markdown)
  assert.equal(m.container.querySelector('img.markdown-image')?.getAttribute('src'), 'data:image/png;base64,AAA', 'data URLs are shown directly')
  assert.equal(m.container.querySelector('img[src^="https"]'), null, 'remote images are never fetched by the renderer')
  assert.equal(m.container.querySelector('.resolved-remote')?.textContent, 'Outside', 'with a session the remote image is handed over for click-to-load')
  assert.deepEqual([...new Set(remote.map((entry) => entry.join(' | ')))], ['https://example.com/a.png | Outside'])
  assert.deepEqual(opened, [])
  // StrictMode 把渲染函数调用两次，只看去重后的结果
  assert.deepEqual([...new Set(resolved.map((entry) => entry.join(' | ')))], ['out/my shot.png | Shot', '../escape.png | escape.png'], 'workspace paths are decoded and handed to the session with the alt text or file name')
  assert.equal(m.container.querySelectorAll('.resolved-image').length, 2)

  const plain = await mount(t, '![Shot](out/shot.png)\n\n![Outside](https://example.com/b.png)')
  assert.equal(plain.container.querySelector('.markdown-image-unavailable')?.textContent, 'Shot', 'without a session resolver a workspace path only shows its name')
  const external = plain.container.querySelector<HTMLButtonElement>('.markdown-image-remote')!
  assert.equal(external.querySelector('.markdown-image-remote-label')?.textContent, 'Outside')
  await React.act(async () => external.click())
  assert.deepEqual(opened, ['https://example.com/b.png'], 'and a remote image can only be opened in the system browser')
})

/** 换掉剪贴板：记下写进去的内容；write / writeText 传 false 就让它失败 */
function stubClipboard(t: TestContext, { write = true, writeText = true }: { write?: boolean; writeText?: boolean } = {}) {
  const written: Record<string, string>[] = []
  const texts: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    write: async (items: { items: Record<string, Blob> }[]) => {
      if (!write) throw new Error('rich write refused')
      for (const item of items) written.push(Object.fromEntries(await Promise.all(Object.entries(item.items).map(async ([type, blob]) => [type, await blob.text()]))))
    },
    writeText: async (text: string) => {
      if (!writeText) throw new Error('text write refused')
      texts.push(text)
    },
  } })
  const global = globalThis as { ClipboardItem?: unknown }
  global.ClipboardItem = class { items: Record<string, Blob>; constructor(items: Record<string, Blob>) { this.items = items } }
  t.after(() => {
    delete (navigator as { clipboard?: unknown }).clipboard
    delete global.ClipboardItem
  })
  return { written, texts, dropClipboardItem: () => { delete global.ClipboardItem } }
}

const copyButton = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('.markdown-table-copy')!

test('a table copies on its own as a rich table and as Markdown', async t => {
  const clipboard = stubClipboard(t)
  const table = [
    '| 名称 | 数量 | 说明 |',
    '| :-- | --: | :-: |',
    '| **苹果** | 3 | 含 `a\\|b` 和 [链接](https://e.com) |',
    '| 梨 \\| 桃 | $x^2$ | 一<br>二 1 < 2 & 3 [相对](docs/a.md) |',
  ].join('\n')
  const { container } = await mount(t, '前言\n\n' + table + '\n\n后记')
  const button = copyButton(container)
  assert.equal(button.getAttribute('aria-label'), 'table.copy')
  await React.act(async () => button.click())
  assert.deepEqual(clipboard.written, [{
    // 富文本带着边框、格式和对齐；只有网页链接保留成链接，公式留 TeX 原文
    'text/html': '<table border="1" style="border-collapse:collapse"><thead><tr><th>名称</th><th style="text-align:right">数量</th><th style="text-align:center">说明</th></tr></thead>'
      + '<tbody><tr><td><strong>苹果</strong></td><td style="text-align:right">3</td><td style="text-align:center">含 <code>a|b</code> 和 <a href="https://e.com">链接</a></td></tr>'
      + '<tr><td>梨 | 桃</td><td style="text-align:right">$x^2$</td><td style="text-align:center">一<br>二 1 &lt; 2 &amp; 3 相对</td></tr></tbody></table>',
    // 纯文本是能原样贴回的 Markdown：竖线重新转义，左对齐是默认不再标
    'text/plain': [
      '| 名称 | 数量 | 说明 |',
      '| --- | --: | :-: |',
      '| **苹果** | 3 | 含 `a\\|b` 和 [链接](https://e.com) |',
      '| 梨 \\| 桃 | $x^2$ | 一<br>二 1 < 2 & 3 [相对](docs/a.md) |',
    ].join('\n'),
  }])
  assert.equal(button.getAttribute('aria-label'), 'table.copied')
  assert.equal(button.querySelector('[role="status"]')!.textContent, 'table.copied', 'the result is announced')

  // 不支持多格式写入时只写 Markdown
  clipboard.dropClipboardItem()
  await React.act(async () => button.click())
  assert.deepEqual(clipboard.texts, [clipboard.written[0]['text/plain']])
})

test('raw HTML in a table cell is copied as the text on screen, and a refused rich write falls back to Markdown before failing', async t => {
  const refused = stubClipboard(t, { write: false })
  const { container } = await mount(t, '| 键 |\n| --- |\n| <kbd>Ctrl</kbd> <img src=x onerror=1> |')
  const cell = container.querySelector('td')!
  assert.equal(cell.textContent, '<kbd>Ctrl</kbd> <img src=x onerror=1>', 'the cell shows the raw HTML as text')
  await React.act(async () => copyButton(container).click())
  assert.deepEqual(refused.texts, ['| 键 |\n| --- |\n| <kbd>Ctrl</kbd> <img src=x onerror=1> |'], 'a refused rich write still leaves the Markdown on the clipboard')
  assert.equal(copyButton(container).getAttribute('aria-label'), 'table.copied')

  const rich = stubClipboard(t)
  await React.act(async () => copyButton(container).click())
  assert.equal(rich.written[0]['text/html'], '<table border="1" style="border-collapse:collapse"><thead><tr><th>键</th></tr></thead><tbody><tr><td>&lt;kbd&gt;Ctrl&lt;/kbd&gt; &lt;img src=x onerror=1&gt;</td></tr></tbody></table>', 'the rich copy keeps the raw HTML as escaped text, never as markup')

  stubClipboard(t, { write: false, writeText: false })
  await React.act(async () => copyButton(container).click())
  assert.equal(copyButton(container).getAttribute('aria-label'), 'table.copyFailed', 'only when both writes fail does the button report it')
})

test('while streaming only a table that may still be growing hides its copy', async t => {
  // jsdom 不算样式：从 styles.css 取出藏按钮的那条选择器，看它命中哪些按钮
  const css = readFileSync(new URL('../src/app/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const hidden = css.match(/([^{}]*\[data-streaming\][^{}]*)\{\s*display:\s*none;?\s*\}/)![1].trim()
  const table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  // 断言只比布尔值，失败时不去打印整棵 DOM
  const growing = await mount(t, '前言\n\n' + table, true)
  assert.equal(copyButton(growing.container).matches(hidden), true, 'the last block may still gain rows')
  const followed = await mount(t, '前言\n\n' + table + '\n\n后面的段落', true)
  assert.equal(copyButton(followed.container).matches(hidden), false, 'a table with more content after it is finished')
  await growing.render('前言\n\n' + table)
  assert.equal(copyButton(growing.container).matches(hidden), false, 'and every table can be copied once the answer ends')
})
