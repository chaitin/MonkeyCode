import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
import { cn } from '@monkeyai/ui/lib/utils'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'
import * as fileReference from '../src/shared/markdown/file-reference.ts'
import * as parser from '../src/shared/markdown/parser.ts'
import * as workspacePath from '../src/shared/workspace-path.ts'
import type { MarkdownFiles } from '../src/shared/markdown/MarkdownFile'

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
  '@/shared/workspace-path': workspacePath,
  './parser': parser,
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

dependencies['./file-reference'] = fileReference
dependencies['./file-reference.css'] = {}
dependencies['./MarkdownFile'] = loadComponent('MarkdownFile')
dependencies['./MarkdownFileBlock'] = loadComponent('MarkdownFileBlock')
const snippetLoader = createSourceLoader({ ...dependencies, './code-highlight': { highlightCode: async () => null } })
dependencies['@/shared/ui/CodeSnippet'] = snippetLoader.load(snippetLoader.source('shared/ui/CodeSnippet.tsx'))
dependencies['./CodeBlock'] = loadComponent('CodeBlock')
dependencies['./ChatCodeBlock'] = loadComponent('ChatCodeBlock')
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

function withFiles(files: MarkdownFiles) {
  return (props: { text: string; streaming?: boolean }) => React.createElement(Markdown, { ...props, files })
}

test('file links validate their target, keep labels and line positions, and revalidate on click', async t => {
  const requests: [string, boolean | undefined][] = []
  const selected: unknown[] = []
  const files: MarkdownFiles = {
    paths: ['src/index.ts'],
    resolve: async (path, refresh) => { requests.push([path, refresh]); return { input: path, status: 'resolved', path: 'src/index.ts', kind: 'file' } },
    open: (file, position) => selected.push([file.path, position]),
  }
  const view = await mount(t, '[`different.ts`](file:///project/src/index.ts#L12) and `src/index.ts:3:2`', false, withFiles(files))
  assert.deepEqual([...new Set(requests.map(item => item[0]))], ['file:///project/src/index.ts', 'src/index.ts'])
  assert.equal(view.container.querySelectorAll('button[data-file-status="resolved"]').length, 2)
  assert.equal(view.container.querySelector('button')!.textContent, 'different.ts')
  assert.equal(view.container.querySelectorAll('button button').length, 0)
  await React.act(async () => view.container.querySelectorAll<HTMLButtonElement>('button')[1]!.click())
  assert.deepEqual(requests.at(-1), ['src/index.ts', true])
  assert.deepEqual(selected, [['src/index.ts', { line: 3, column: 2 }]])
})

test('文件文字拖选不会打开，单击和键盘激活仍会重新验证并打开', async t => {
  const requests: boolean[] = [], selected: string[] = []
  const files: MarkdownFiles = {
    resolve: async (input, refresh) => { requests.push(Boolean(refresh)); return { input, status: 'resolved', path: input, kind: 'file' } },
    open: file => { selected.push(file.path) },
  }
  const view = await mount(t, '[`src/index.ts`](src/index.ts)\n\n其他正文', false, withFiles(files))
  const button = view.container.querySelector<HTMLButtonElement>('.markdown-file-reference')!
  const selection = document.getSelection()!
  t.after(() => selection.removeAllRanges())
  const select = (node: Node) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  const click = async () => {
    await React.act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 })) })
  }

  requests.length = 0
  select(button.querySelector('code')!)
  await click()
  assert.deepEqual(requests, [], '拖选不应发起打开前验证')
  assert.deepEqual(selected, [])
  assert.equal(selection.toString(), 'src/index.ts')

  await React.act(async () => button.click())
  assert.deepEqual(selected, ['src/index.ts'], '键盘或辅助技术激活不受已有选区阻挡')

  select(view.container.querySelectorAll('p')[1]!)
  await click()
  assert.deepEqual(selected, ['src/index.ts', 'src/index.ts'], '无关正文的选区不应阻止打开')

  selection.removeAllRanges()
  await click()
  assert.deepEqual(selected, ['src/index.ts', 'src/index.ts', 'src/index.ts'])
  assert.deepEqual(requests, [true, true, true])
})

test('inline paths wait until the answer ends and links wait for closure; program code and commands stay literal', async t => {
  const requests: string[] = []
  const files: MarkdownFiles = { resolve: async path => { requests.push(path); return { input: path, status: 'missing' } }, open: () => assert.fail('not opened') }
  const view = await mount(t, 'Read `src/index.ts', true, withFiles(files))
  assert.equal(requests.length, 0)
  await view.render('Read `src/index.ts` and [source](src/other.ts', true)
  assert.equal(requests.length, 0)
  assert.equal(requests.includes('src/other.ts'), false)
  await view.render('Read `src/index.ts` and [source](src/other.ts)', true)
  assert.ok(requests.includes('src/other.ts'))
  assert.equal(requests.includes('src/index.ts'), false)
  await view.render('Read `src/index.ts` and [source](src/other.ts)')
  assert.ok(requests.includes('src/index.ts'))
  requests.length = 0
  await view.render('`cat src/a.ts` `npm run build` `python3 make_ppt.py`\n\n```ts\nsrc/code.ts\n```\n\nplain src/plain.ts')
  assert.deepEqual(requests, [])
})

test('PATH explanations stay ordinary inline code when candidate files cannot be verified', async t => {
  const paths = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/usr/local/go/bin', '~/.local/bin', '~/.cargo/bin', '/opt/*/bin', '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin']
  const requests: string[] = []
  const failures = ['unavailable', 'missing', 'outside', 'denied', 'rejected', 'invalid', 'unsupported'] as const
  const files: MarkdownFiles = {
    resolve: async input => {
      requests.push(input)
      const status = failures[paths.indexOf(input)]
      assert.ok(status, 'expressions must not reach file validation')
      if (status === 'rejected') throw new Error('runtime_unavailable')
      return { input, status }
    },
    open: () => assert.fail('unverified paths cannot open'),
  }
  const source = paths.map(path => '`' + path + '`').join('、')
  const view = await mount(t, source, false, withFiles(files))
  assert.deepEqual([...view.container.querySelectorAll('code')].map(code => code.textContent), paths)
  assert.ok(!view.container.querySelector('.markdown-file-reference'))
  assert.ok(!view.container.querySelector('button, a'))
  assert.deepEqual([...new Set(requests)], paths.slice(0, 7))
})

test('inferred paths only gain file controls after verification and return to code if the file disappears', async t => {
  let finish!: (value: protocol.WorkspaceReference) => void
  const pending = new Promise<protocol.WorkspaceReference>(resolve => { finish = resolve })
  let files: MarkdownFiles = {
    resolve: async (input, refresh) => refresh ? { input, status: 'missing' } : pending,
    open: () => assert.fail('failed click validation cannot open'),
  }
  const Dynamic = (props: { text: string }) => React.createElement(Markdown, { ...props, files })
  const source = '`src/a.ts`'
  const view = await mount(t, source, false, Dynamic)
  assert.ok(!view.container.querySelector('.markdown-file-reference'))
  assert.equal(view.container.querySelector('code')?.textContent, 'src/a.ts')
  await React.act(async () => finish({ input: 'src/a.ts', status: 'resolved', path: 'src/a.ts', kind: 'file' }))
  assert.equal(view.container.querySelector('button code')?.textContent, 'src/a.ts')
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('button')!.click())
  assert.ok(!view.container.querySelector('.markdown-file-reference'))
  assert.equal(view.container.querySelector('code')?.textContent, 'src/a.ts')
  // A fresh connection/turn context retries verification without leaving a speculative retry link.
  files = { ...files, resolve: async input => ({ input, status: 'resolved', path: input, kind: 'file' }) }
  await view.render(source)
  assert.equal(view.container.querySelector('button code')?.textContent, 'src/a.ts')
})

for (const failure of ['unavailable', 'rejected'] as const) test(`verified inline files can retry ${failure} validation without opening stale results or trusting another path or context`, async t => {
  let available = true
  const requests: [string, boolean | undefined][] = [], selected: string[] = []
  let files: MarkdownFiles = {
    resolve: async (input, refresh) => {
      requests.push([input, refresh])
      if (available) return { input, status: 'resolved', path: input, kind: 'file' }
      if (failure === 'rejected') throw new Error('runtime_unavailable')
      return { input, status: 'unavailable' }
    },
    open: file => selected.push(file.path),
  }
  const Dynamic = (props: { text: string }) => React.createElement(Markdown, { ...props, files })
  const source = '`src/a.ts`'
  const view = await mount(t, source, false, Dynamic)
  available = false
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('button')!.click())
  assert.ok(view.container.querySelector('button[data-file-status="unavailable"]'), 'a previously verified file must retain a retry control')
  assert.deepEqual(selected, [])
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('button')!.click())
  assert.ok(view.container.querySelector('button[data-file-status="unavailable"]'))
  assert.deepEqual(selected, [])
  available = true
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('button')!.click())
  assert.deepEqual(selected, ['src/a.ts'])
  assert.deepEqual(requests.filter(([, refresh]) => refresh), Array(3).fill(['src/a.ts', true]))

  available = false
  await view.render('`src/other.ts`')
  assert.ok(!view.container.querySelector('.markdown-file-reference'), 'verification must not carry to another path')
  available = true
  await view.render(source)
  assert.ok(view.container.querySelector('button[data-file-status="resolved"]'))
  available = false
  files = { ...files }
  await view.render(source)
  assert.ok(!view.container.querySelector('.markdown-file-reference'), 'verification must not carry to another connection or session')
})

test('a follow-up listing makes the directory in a text block and bare filenames in a table clickable', async t => {
  const cwd = '/Users/example/Library/Application Support/MonkeyAI Dev/profiles/account/workspaces/snake'
  const requests: [string, boolean | undefined][] = [], selected: unknown[] = []
  const files: MarkdownFiles = {
    root: cwd,
    resolve: async (path, refresh) => {
      requests.push([path, refresh])
      return { input: path, status: 'resolved', path: path === cwd ? '.' : path, kind: path === cwd ? 'directory' : 'file' }
    },
    open: file => selected.push([file.path, file.kind]),
  }
  const source = `文件都在当前工作区根目录：\n\n\`\`\`text\n${cwd}\n\`\`\`\n\n目录下的文件：\n\n| 文件 | 说明 |\n| --- | --- |\n| \`贪吃蛇-项目介绍.pptx\` | PPT 成品 |\n| \`make_ppt.py\` | 生成脚本 |`
  const view = await mount(t, source, false, withFiles(files))
  assert.deepEqual([...new Set(requests.map(item => item[0]))], [cwd, '贪吃蛇-项目介绍.pptx', 'make_ppt.py'])
  const directory = view.container.querySelector<HTMLButtonElement>('.markdown-file-list button[data-file-status="resolved"]')!
  assert.equal(directory.textContent, 'files.reference.workspace')
  assert.ok(directory.title.includes(cwd))
  assert.equal(view.container.textContent?.includes(cwd), false)
  assert.equal(view.container.querySelector('[data-slot="code-block"]'), null)
  assert.equal(view.container.querySelectorAll('button[data-file-status="resolved"]').length, 3)
  for (const button of view.container.querySelectorAll<HTMLButtonElement>('button[data-file-status="resolved"]')) await React.act(async () => button.click())
  assert.deepEqual(selected, [['.', 'directory'], ['贪吃蛇-项目介绍.pptx', 'file'], ['make_ppt.py', 'file']])
  assert.equal(requests.filter(item => item[1]).length, 3)
  let copied = ''
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied = text } } })
  t.after(() => clipboard ? Object.defineProperty(navigator, 'clipboard', clipboard) : Reflect.deleteProperty(navigator, 'clipboard'))
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('[aria-label="files.reference.copy"]')!.click())
  assert.equal(copied, cwd)
})

test('path blocks wait for the closing fence, preserve literal spaces and do not interpret commands or source code', async t => {
  const requests: string[] = []
  const files: MarkdownFiles = { resolve: async path => { requests.push(path); return { input: path, status: 'missing' } }, open: () => assert.fail('not opened') }
  const view = await mount(t, '```text\n/Users/example/Application Support/project', true, withFiles(files))
  assert.equal(requests.length, 0)
  await view.render('```text\n/Users/example/Application Support/project\n```', true)
  assert.deepEqual([...new Set(requests)], ['/Users/example/Application Support/project'])
  requests.length = 0
  await view.render('```text\npython3 make_ppt.py\n```\n\n```python\noutput = "file.pptx"\n```\n\n```bash\n/project/file.pptx\n```')
  assert.equal(requests.length, 0)
  assert.equal(view.container.querySelector('.markdown-file-list'), null)
})

test('unverified or outside paths preserve the original code block', async t => {
  let finish!: (result: protocol.WorkspaceReference) => void
  const files: MarkdownFiles = {
    resolve: path => new Promise(resolve => { finish = resolve }),
    open: () => {},
  }
  const source = '```text\n/not-in-this-workspace/important.txt\n```'
  t.after(() => finish?.({ input: '/not-in-this-workspace/important.txt', status: 'outside' }))
  const view = await mount(t, source, false, withFiles(files))
  assert.equal(view.container.querySelector('.markdown-file-list'), null)
  assert.ok(view.container.textContent?.includes('/not-in-this-workspace/important.txt'))
  await React.act(async () => finish({ input: '/not-in-this-workspace/important.txt', status: 'outside' }))
  assert.equal(view.container.querySelector('.markdown-file-list'), null)
  assert.ok(view.container.textContent?.includes('/not-in-this-workspace/important.txt'))
})

test('compact path blocks distinguish same-named files in different directories', async t => {
  const files: MarkdownFiles = {
    root: '/project',
    resolve: async input => ({ input, status: 'resolved', path: input.replace('/project/', ''), kind: 'file' }),
    open: () => {},
  }
  const view = await mount(t, '```text\n/project/src/index.ts\n/project/tests/index.ts\n```', false, withFiles(files))
  assert.deepEqual([...view.container.querySelectorAll('.markdown-file-name')].map(el => el.textContent), ['src/index.ts', 'tests/index.ts'])
})

test('refresh keeps a verified directory compact while disabling access until the new result arrives', async t => {
  const source = '```text\n/project\n```'
  let files: MarkdownFiles = { contextKey: 'session', root: '/project', resolve: async input => ({ input, status: 'resolved', kind: 'directory', path: '.' }), open: () => assert.fail('checking references cannot open') }
  const Dynamic = (props: { text: string }) => React.createElement(Markdown, { ...props, files })
  const view = await mount(t, source, false, Dynamic)
  let finish!: (value: protocol.WorkspaceReference) => void
  const pending = new Promise<protocol.WorkspaceReference>(resolve => { finish = resolve })
  t.after(() => finish({ input: '/project', status: 'missing' }))
  files = { ...files, resolve: () => pending }
  await view.render(source)
  assert.equal(view.container.querySelector('.markdown-file-name')?.textContent, 'files.reference.workspace')
  assert.equal(view.container.querySelector('button[data-file-status="resolved"]'), null)
  assert.equal(view.container.querySelector('[data-slot="code-block"]'), null)
  await React.act(async () => finish({ input: '/project', status: 'missing' }))
  assert.equal(view.container.querySelector('.markdown-file-list'), null)
  assert.ok(view.container.textContent?.includes('/project'))
})

test('copy uses the resolved file path and follows a changed target after click revalidation', async t => {
  let rootExists = false, copied = ''
  const files: MarkdownFiles = {
    root: '/project', paths: ['outputs/report.pptx'],
    resolve: async input => input === 'report.pptx' && !rootExists ? { input, status: 'missing' } : { input, status: 'resolved', path: input, kind: 'file' },
    open: () => {},
  }
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied = text } } })
  t.after(() => clipboard ? Object.defineProperty(navigator, 'clipboard', clipboard) : Reflect.deleteProperty(navigator, 'clipboard'))
  const view = await mount(t, '```text\nreport.pptx\n```', false, withFiles(files))
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('.markdown-file-copy')!.click())
  assert.equal(copied, '/project/outputs/report.pptx')
  rootExists = true
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('button[data-file-status="resolved"]')!.click())
  assert.equal(view.container.querySelector('.markdown-file-name')?.textContent, 'report.pptx')
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('.markdown-file-copy')!.click())
  assert.equal(copied, '/project/report.pptx')
})

test('bare file references prefer the root and only fall back to one recorded path after a missing result', async t => {
  const requests: string[] = [], selected: string[] = []
  let rootExists = false
  const files: MarkdownFiles = {
    paths: ['outputs/report.pptx', 'first/index.ts', 'second/index.ts'],
    resolve: async path => {
      requests.push(path)
      return (path === 'report.pptx' && rootExists) || path === 'outputs/report.pptx'
        ? { input: path, status: 'resolved', path, kind: 'file' }
        : { input: path, status: 'missing' }
    },
    open: file => selected.push(file.path),
  }
  const view = await mount(t, '`report.pptx` and `index.ts`', false, withFiles(files))
  assert.deepEqual([...new Set(requests)], ['report.pptx', 'index.ts', 'outputs/report.pptx'])
  assert.equal(view.container.querySelectorAll('[data-file-status="resolved"]').length, 1)
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('button[data-file-status="resolved"]')!.click())
  assert.deepEqual(selected, ['outputs/report.pptx'])
  // A new root file wins on click, without opening the previously cached fallback.
  rootExists = true
  requests.length = 0
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('button[data-file-status="resolved"]')!.click())
  assert.deepEqual(requests, ['report.pptx'])
  assert.deepEqual(selected, ['outputs/report.pptx', 'report.pptx'])
})

test('deleted and outside files never open; unavailable validation can retry', async t => {
  let status: protocol.WorkspaceReference['status'] = 'resolved'
  const openedFiles: string[] = []
  const files: MarkdownFiles = { resolve: async path => status === 'resolved' ? { input: path, status, path, kind: 'file' } : { input: path, status } as protocol.WorkspaceReference, open: file => openedFiles.push(file.path) }
  const view = await mount(t, '[file](src/a.ts)', false, withFiles(files))
  status = 'missing'
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('button')!.click())
  assert.equal(view.container.querySelector('[data-file-status="missing"]')?.tagName, 'SPAN')
  assert.deepEqual(openedFiles, [])
  status = 'outside'
  await view.render('[private](../private.txt)')
  assert.equal(view.container.querySelector('[data-file-status="outside"]')?.tagName, 'SPAN')
  status = 'unavailable'
  await view.render('[retry](src/retry.ts)')
  assert.equal(view.container.querySelector('[data-file-status="unavailable"]')?.tagName, 'BUTTON')
  status = 'resolved'
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('button')!.click())
  assert.deepEqual(openedFiles, ['src/retry.ts'])
})

test('an in-flight click cannot open a previous session after the file context changes', async t => {
  let finish!: (value: protocol.WorkspaceReference) => void
  const selected: string[] = []
  let files: MarkdownFiles = { resolve: async (path, refresh) => refresh ? new Promise(resolve => { finish = resolve }) : { input: path, status: 'resolved', kind: 'file', path }, open: () => selected.push('old') }
  const Dynamic = (props: { text: string }) => React.createElement(Markdown, { ...props, files })
  const view = await mount(t, '`src/a.ts`', false, Dynamic)
  await React.act(async () => view.container.querySelector<HTMLButtonElement>('button')!.click())
  files = { resolve: async path => ({ input: path, status: 'missing' }), open: () => selected.push('new') }
  await view.render('`src/a.ts`')
  await React.act(async () => finish({ input: 'src/a.ts', status: 'resolved', path: 'src/a.ts', kind: 'file' }))
  assert.deepEqual(selected, [])
  assert.equal(view.container.querySelector('.markdown-file-reference'), null)
  assert.equal(view.container.querySelector('code')?.textContent, 'src/a.ts')
})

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
  const { ChatCodeBlock } = loadComponent('ChatCodeBlock')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.clear() })
  const block = (code: string, loading = false) => React.createElement(ChatCodeBlock, { node: { type: 'code_block', code, language: 'text', raw: '' }, loading, isDark: false })
  // 闭合围栏：a\nb\n 是两行，内容里的空行（a\nb\n\n）才保留成第三行
  await React.act(async () => root.render(block('a\nb\n')))
  assert.equal(container.querySelector('pre code')!.textContent, 'a\nb')
  await React.act(async () => root.render(block('a\nb\n\n')))
  assert.equal(container.querySelector('pre code')!.textContent, 'a\nb\n')
  // 流式未闭合的素文本同样只画两行
  await React.act(async () => root.render(block('a\nb', true)))
  assert.equal(container.querySelector('[data-gutter]')?.getAttribute('data-number'), '1\n2')
  assert.equal(container.querySelector('pre code')!.textContent, 'a\nb')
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
