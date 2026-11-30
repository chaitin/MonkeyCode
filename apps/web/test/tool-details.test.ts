/**
 * [INPUT]: 真实工具详情、搜索上下文、翻译、输出转换与隔离复制环境。
 * [OUTPUT]: 验证 recordOnly 仅展示原始完整调用记录、保留复制和全文补读入口，其余普通结果和错误仅出现在默认收起的技术详情内，更新保留选择；内部结果保留结构化展示、复制与手动折叠，审批输入直接可见；单操作可由外层步骤直接展开正文，批次仍保留唯一技术详情入口，ExecuteCode 不单列结果或异常但原始记录完整保留，浏览器操作记录保留通用结果样式。
 * [POS]: 工具详情组件回归，不执行真实工具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { renderToStaticMarkup } from 'react-dom/server'
import { createInstance } from 'i18next'
import * as reactI18next from 'react-i18next'
import * as icons from '@hugeicons/core-free-icons'
import * as presentation from '../src/entities/tool-call/presentation.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import enUS from '../src/shared/i18n/locales/en-US.ts'

const require = createRequire(import.meta.url)
const { I18nextProvider } = reactI18next
const ts = require('typescript')
const syntaxLoader = createSourceLoader({ '@/shared/theme/ThemeProvider': { useIsDark: () => false }, 'stream-diffs/pierre': await import('stream-diffs/pierre') })
function load(url: URL, dependencies: Record<string, unknown> = {}, navigator?: unknown) {
  const code = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const localRequire = createRequire(url)
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', 'navigator', code)((name: string) => {
    if (name in dependencies) return dependencies[name]
    if (name === '@/shared/text-search' || name === '@/shared/source-language' || name === '@/shared/ui/use-code-syntax') return syntaxLoader.load(syntaxLoader.source(name.slice(2) + '.ts'))
    if (name.endsWith('.css')) return {}
    if (name === './ToolSearchContext' || name === './tool-search') return load(new URL(name + '.ts', url), dependencies, navigator)
    if (name === './ToolName' || name === './disclosure-motion') return load(new URL(name + '.tsx', url), dependencies, navigator)
    if (name === '@/shared/ui/ToolCopyButton') return load(new URL('../src/shared/ui/ToolCopyButton.tsx', import.meta.url), dependencies, navigator)
    return localRequire(name)
  }, module.exports, module, navigator)
  return module.exports
}
const button = load(new URL('../../../packages/ui/src/components/button.tsx', import.meta.url))
const tooltip = load(new URL('../../../packages/ui/src/components/tooltip.tsx', import.meta.url))
const dependencies = { './presentation': presentation, './server-labels': { useServerLabels: () => new Map() }, './output': { fetchToolOutput: async () => '' }, './BrowserToolDetails': { BrowserToolDetails: () => null }, '@hugeicons/core-free-icons': icons, 'react-i18next': reactI18next, '@monkeyai/ui/components/button': button, '@monkeyai/ui/components/tooltip': tooltip }
const { ToolDetails } = load(new URL('../src/entities/tool-call/ToolDetails.tsx', import.meta.url), dependencies)
const call = (name: string, input: unknown, output?: string, status = 'completed') => ({ id: 'test', name, title: name, kind: 'other', status, input, output })

async function locale(lng = 'zh-CN') {
  const i18n = createInstance()
  await i18n.init({ lng, fallbackLng: false, resources: { 'zh-CN': { translation: zhCN }, 'en-US': { translation: enUS } }, interpolation: { escapeValue: false } })
  return i18n
}

test('搜索命中行在原有布局中着色，不改变缩进、原文和行号', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const i18n = await locale(), source = '  return "ready"'
  const { getSharedHighlighter } = await import('stream-diffs/pierre')
  await getSharedHighlighter({ langs: ['go'], themes: ['github-light'] })
  await React.act(async () => root.render(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
    disclosure: false, call: call('Grep', { pattern: '.' }, 'main.go:1024:' + source),
  }))))
  const pre = container.querySelector<HTMLElement>('.tool-search-match > pre')!
  assert.equal(pre.textContent, source)
  await dom.reveal(el => el === pre)
  const colors = [...pre.querySelectorAll<HTMLElement>('span[style]')].map(el => el.style.color)
  assert.ok(new Set(colors).size > 1)
  assert.equal(pre.textContent, source)
  assert.equal(container.querySelector('.tool-match-meta')?.textContent, ':1024')
  assert.equal(container.querySelector('.source-block'), null)
})

test('real detail components render translated command, file, search, and edit views without raw parameters', async () => {
  for (const language of ['zh-CN', 'en-US']) {
    const i18n = await locale(language)
    const render = (tool: unknown, extra = {}) =>
      renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, { call: tool, cwd: '/repo', ...extra })))
    const shell = render(call('Bash', { command: 'echo "$HOME" && pwd', timeout: 5000 }, 'done'))
    assert.ok(shell.includes(i18n.t('tools.command')))
    assert.ok(shell.includes('echo &quot;$HOME&quot; &amp;&amp; pwd'))
    assert.ok(shell.includes('done'))
    assert.ok(!shell.includes('tool-raw'))
    assert.ok(!shell.split('<details class="tool-call-details"')[0].includes('&quot;command&quot;:'), '完整调用只放在技术详情内')
    assert.ok(!shell.includes('tools.'), 'no missing translation keys')

    const read = render(call('Read', { file_path: '/repo/src/a.ts', offset: 40 }, '41\t  const a = 1\n42\t\treturn a\n'))
    assert.ok(read.includes('title="/repo/src/a.ts"'))
    assert.ok(read.includes('>src/a.ts</span>'))
    assert.ok(read.includes('class="tool-line-number"'))
    assert.ok(read.includes('<code>  const a = 1</code>'))
    assert.ok(read.includes(i18n.t('tools.fields.startLine')))

    const glob = render(call('Glob', { pattern: '**/*.ts', path: '/repo' }, 'src/a.ts (20 bytes)\nsrc/b.ts (0 bytes)\n'))
    assert.ok(glob.includes(i18n.t('tools.fileCount', { count: 2 })))
    assert.ok(glob.includes(i18n.t('tools.currentFolder')))
    assert.match(glob, /class="tool-match-list select-text"/, 'search results remain selectable')
    assert.ok(!glob.includes('tools.'))

    const grep = render(call('Grep', { pattern: '.', include: '*.ts' }, '/repo/src/a.ts:41:const a = 1\n'))
    assert.ok(grep.includes(i18n.t('tools.matchCount', { count: 1 })))
    assert.ok(grep.includes('class="tool-match-meta">:41</span>'))
    assert.ok(grep.includes('<pre>const a = 1</pre>'))
    const fields: DocumentFragment = require('jsdom').JSDOM.fragment(grep)
    assert.equal(fields.querySelector('.tool-fields dd[title="."] span')?.textContent, '.', 'a dot search expression is not a directory label')
    assert.ok(!grep.includes('tools.'))

    const edit = render(
      call(
        'Edit',
        {
          file_path: '/repo/a.ts',
          edits: [
            { old_string: 'const a = 1', new_string: 'const a = 2', replace_all: true },
            { old_string: 'unused', new_string: '' },
          ],
        },
        'Updated',
      ),
    )
    assert.ok(edit.includes('tool-diff-before'))
    assert.ok(edit.includes('tool-diff-after'))
    assert.ok(edit.includes(i18n.t('tools.before')) && edit.includes(i18n.t('tools.after')))
    assert.ok(edit.includes(i18n.t('tools.replaceAll')))
    assert.ok(edit.includes(i18n.t('tools.emptyContent')))
    assert.ok(!edit.split('<details class="tool-call-details"')[0].includes('old_string'), '原始调用记录不替代修改前后视图')
    const write = render(call('Write', { file_path: '/repo/new.ts', content: 'export const value = 42' }, 'Created /repo/new.ts'))
    assert.ok(write.includes(i18n.t('tools.writeContent')))
    assert.ok(write.includes('export const value = 42'))
    assert.ok(!write.split('<details class="tool-call-details"')[0].includes('&quot;content&quot;:'))
    const patch = '*** Begin Patch\n*** Delete File: unused.ts\n*** End Patch'
    assert.ok(render(call('apply_patch', { patch }, 'Done')).includes(patch))
  }
})

test('result and technical disclosure arrows follow their labels', async () => {
  const i18n = await locale()
  const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
    call: call('WebFetch', { url: 'https://example.test/source' }, '完整返回'),
  })))
  assert.ok(html.indexOf(i18n.t('tools.result')) < html.indexOf('tool-result-chevron'))
  const technical = html.slice(html.indexOf('<details class="tool-call-details"'))
  assert.ok(technical.indexOf(i18n.t('tools.callDetails')) < technical.indexOf('tool-disclosure-chevron'))
})

test('output sections stay inside closed technical details without hiding approval inputs or dropping their content', async () => {
  const i18n = await locale()
  for (const tool of [
    call('WebFetch', { url: 'https://example.test/source' }, '完整网页结果'),
    call('Bash', { command: 'pwd' }, '完整命令结果'),
    call('Read', { file_path: '/repo/a.ts' }, '1\t完整文件结果'),
    call('Read', { file_path: '/repo/a.ts' }, '读取失败', 'failed'),
    call('Read', { file_path: '/repo/a.ts' }, '未编号的文件结果'),
    call('Glob', { pattern: '*.ts' }, 'a.ts (20 bytes)'),
    call('Grep', { pattern: 'value' }, '/repo/a.ts:1:value'),
    call('Grep', { pattern: 'value' }, '未结构化搜索结果'),
    call('ToolLoad', { ids: [] }, 'Loaded for the next model call: tool:builtin:Read.'),
    call('ToolSearch', {}, '{"results":[{"id":"Read","name":"Read","description":"读取文件"}]}'),
    call('mcp__canvas__schema', {}, '{"source":{"type":"string"}}'),
    call('Agent', { prompt: 'Review' }, '{"content":"任务结果"}'),
  ]) {
    const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, { call: tool })))
    const sections = html.match(/<details class="[^"]*tool-result-details"[^>]*>/g) ?? []
    assert.ok(sections.length > 0, tool.name)
    assert.ok(sections.every(section => /\sopen(?:[=\s>])/.test(section)), '打开技术详情后结果默认展开')
    assert.match(html, /<details class="tool-call-details">/, '技术详情默认收起')
    assert.ok(html.indexOf('tool-result-details') > html.indexOf('<details class="tool-call-details"'), '所有结果与错误都在技术详情内')
    assert.ok(html.includes('tool-result-chevron'))
  }
})

test('manual result toggles survive output updates and browser operation loading', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = require('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const i18n = await locale()
  const { BrowserOperationDetails } = load(new URL('../src/entities/tool-call/BrowserToolDetails.tsx', import.meta.url), {
    ...dependencies,
    '@/services/browser': {},
  })
  const render = async (component: any, props: Record<string, unknown>) => {
    await React.act(async () => root.render(React.createElement(I18nextProvider, { i18n }, React.createElement(component, props))))
    return container.querySelector<HTMLDetailsElement>('.tool-result-details')!
  }
  const exercise = async (component: any, initial: Record<string, unknown>, updated: Record<string, unknown>) => {
    let section = await render(component, initial)
    assert.equal(section.open, true, '进入工具详情直接看到结果')
    await React.act(async () => section.querySelector('summary')!.click())
    assert.equal(section.open, false, '用户仍可收起')
    section = await render(component, updated)
    assert.equal(section.open, false, '更新内容不强制重开')
    await React.act(async () => section.querySelector('summary')!.click())
    assert.equal(section.open, true, '仍可重新展开')
    section = await render(component, initial)
    assert.equal(section.open, true, '更新内容不强制收起')
  }
  await exercise(ToolDetails,
    { call: call('Bash', { command: 'pwd' }, undefined, 'in_progress'), running: true },
    { call: call('Bash', { command: 'pwd' }, '/repo'), running: false })
  const browserCall = call('mcp__monkey_browser__browser_tabs', {}, '历史结果')
  await exercise(BrowserOperationDetails,
    { call: browserCall, operation: null },
    { call: browserCall, operation: { tool: 'browser_tabs', input: {}, data: [] } })
})

test('record-only tools show one complete record without extra result, parameter or technical sections', async () => {
  const dom = createMarkdownDom()
  try {
    const i18n = await locale()
    for (const name of ['Read', 'Bash', 'mcp__docs__search', 'Agent']) {
      const original = {
        ...call(name, { file_path: '/repo/package.json', active: false, offset: 0, nested: { values: [], cursor: null } }, '<script>literal</script>\noriginal output', 'failed'),
        outputTruncated: true, outputLength: 100_000,
      }
      const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
        call: original, recordOnly: true, sessionId: 'source',
      })))
      const container = document.createElement('div')
      container.innerHTML = html
      assert.equal(container.querySelectorAll('.tool-section').length, 1)
      assert.deepEqual(JSON.parse(container.querySelector('.tool-text')!.textContent!), original)
      assert.equal(container.querySelector('details, .tool-input-fields, .tool-fields, .tool-error, script'), null)
      assert.ok(!html.includes(i18n.t('tools.callDetails')) && !html.includes(i18n.t('tools.rawResult')))
      assert.ok(!html.includes(i18n.t('tools.fullCallRecord')) && html.includes(i18n.t('tools.loadFullOutput')))
      assert.ok(html.includes('tool-section-copy-only'), '没有标题时复制按钮贴在记录右上角')
      assert.equal(container.querySelectorAll('.tool-truncated').length, 1)
    }
  } finally {
    dom.close()
  }
})

test('parent-owned disclosure exposes the detail body without another technical-details entry', async () => {
  const i18n = await locale()
  const child = call('Read', { file_path: '/repo/package.json' }, '1\tfile contents')
  const parent = call('ExecuteCode', { code: 'read package' }, '{"output":"read done"}')
  for (const recordCall of [undefined, parent]) {
    const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
      call: child, recordCall, disclosure: false,
    })))
    assert.ok(!html.includes('tool-call-details') && !html.includes(i18n.t('tools.callDetails')))
    assert.ok(html.includes('file contents') && html.includes('tool-line-number'))
    assert.ok(html.includes(i18n.t('tools.rawResult')) && html.includes(i18n.t('tools.fullCallRecord')))
    if (recordCall) assert.ok(html.includes('read package') && html.includes('read done'))
  }
})

test('technical details stay closed during output updates and preserve the user choice through failures', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = require('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const i18n = await locale()
  const render = async (output?: string, status = 'in_progress') => {
    await React.act(async () => root.render(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
      call: call('Bash', { command: 'pnpm test' }, output, status), running: status === 'in_progress',
    }))))
    return container.querySelector<HTMLDetailsElement>('.tool-call-details')!
  }
  let details = await render()
  assert.equal(details.open, false)
  details = await render('running tests')
  assert.equal(details.open, false, '流式输出不自动打开技术详情')
  assert.equal(container.querySelectorAll('.tool-details-compact > .tool-result-details').length, 0)
  await React.act(async () => details.querySelector('summary')!.click())
  assert.equal(details.open, true)
  details = await render('test failed', 'failed')
  assert.equal(details.open, true, '用户打开后更新仍保持打开')
  assert.ok(details.querySelector('.tool-error')?.textContent?.includes('test failed'))
  await React.act(async () => details.querySelector('summary')!.click())
  details = await render('retry failed', 'failed')
  assert.equal(details.open, false, '失败也不强制打开已收起的详情')
  assert.equal(container.querySelector('.tool-error')?.closest('.tool-call-details'), details)
})

test('details preserve errors, unfamiliar tools, empty results, and long or incomplete output', async () => {
  const i18n = await locale()
  const render = (tool: unknown, extra = {}) =>
    renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, { call: tool, cwd: '/repo', ...extra })))
  const failed = render(call('Read', { file_path: '/repo/a.ts' }, '<script>alert(1)</script>\npermission denied', 'failed'))
  assert.ok(failed.includes('data-status="failed"'))
  assert.ok(failed.includes(i18n.t('tools.error')))
  assert.ok(failed.includes('&lt;script&gt;'))
  assert.ok(!failed.includes('<script>'))
  const pending = render(call('Bash', { command: 'sleep 1' }, undefined, 'in_progress'), { running: true })
  assert.ok(pending.includes(i18n.t('tools.waitingOutput')))
  const approval = render(call('Bash', { command: 'rm draft.txt' }, undefined, 'pending'), { approval: true })
  assert.ok(approval.includes('rm draft.txt'), 'approval must always expose the actual command')
  assert.ok(approval.includes(i18n.t('status.awaitingApproval')))
  assert.ok(!approval.includes(i18n.t('tools.noResult')))
  assert.ok(render(call('Bash', {}, '')).includes(i18n.t('session.executionNoOutput')))
  assert.ok(render(call('Glob', { pattern: '*.ts' }, 'No files matched the pattern.')).includes(i18n.t('tools.noMatches')))
  const unfamiliar = render(call('mcp__service__tool', { query: 'release notes', filters: { status: 'open' } }, '{partial'))
  assert.ok(unfamiliar.includes('release notes') && unfamiliar.includes('{partial'))
  assert.ok(unfamiliar.includes('filters') && unfamiliar.includes('&quot;status&quot;:'), 'unknown parameters must remain inspectable with their original keys')
  const lengthy = render(call('Bash', { command: 'cat result' }, 'x'.repeat(20_000) + 'END_OF_OUTPUT'))
  assert.ok(lengthy.includes(i18n.t('tools.showAll')))
  assert.ok(!lengthy.includes('END_OF_OUTPUT'))
  const agent = render(call('Agent', { description: 'Review', prompt: 'Check changes' }, JSON.stringify({ agentId: 'child', content: 'All good', status: 'completed' })))
  assert.ok(agent.includes('All good') && agent.includes('Check changes'))
  assert.ok(!agent.split('<details class="tool-call-details"')[0].includes('&quot;agentId&quot;'))
})

test('capability cards show search candidates, load results and skill bodies in both languages', async () => {
  for (const language of ['zh-CN', 'en-US']) {
    const i18n = await locale(language)
    const render = (tool: unknown) => renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, { call: tool })))
    const output = JSON.stringify({ generation: 'sha256:private-diagnostic', results: [{ id: 'tool:mcp:docs:search', name: 'mcp__docs__search', description: 'Search shared documents', status: 'deferred' }] })
    const search = render(call('ToolSearch', { query: 'documents' }, output))
    assert.ok(search.includes('docs / search') && search.includes('Search shared documents'))
    assert.ok(search.includes(i18n.t('tools.availableToLoad')))
    assert.ok(!search.split('<details class="tool-call-details"')[0].includes('sha256:private-diagnostic'))
    const combined = render(call('CapabilitySearch', { query: 'review' }, JSON.stringify({ results: [
      { type: 'tool', id: 'tool:mcp:docs:review', name: 'mcp__docs__review', description: 'Review documents', generation: 'sha256:tool-version', load_with: 'ToolLoad' },
      { type: 'skill', id: 'skill:root:session:review', name: 'review', description: 'Review workflow', generation: 'sha256:skill-version', load_with: 'SkillLoad' },
    ] })))
    assert.ok(combined.includes('docs / review') && combined.includes('Review workflow'))
    assert.ok(combined.includes(i18n.t('tools.capabilityKinds.tool')) && combined.includes(i18n.t('tools.capabilityKinds.skill')))
    assert.ok(!combined.split('<details class="tool-call-details"')[0].includes('sha256:') && !combined.split('<details class="tool-call-details"')[0].includes('load_with'), '索引元数据只留在技术记录，不混入结果摘要')
    const loaded = render(call('ToolLoad', { ids: ['tool:mcp:docs:search'] }, 'Loaded for the next model call: tool:mcp:docs:search. Already loaded: tool:builtin:LSP.'))
    assert.ok(loaded.includes(i18n.t('tools.fields.capabilities')))
    assert.ok(loaded.includes(i18n.t('tools.loaded')) && loaded.includes(i18n.t('tools.alreadyLoaded')))
    assert.ok(loaded.includes('docs / search') && loaded.includes('LSP'))
    for (const name of ['SkillLoad', 'Skill']) {
      const skill = render(call(name, { skill: 'review' }, '# Skill: review\n\nReview the current changes.'))
      assert.ok(skill.includes(i18n.t('tools.instructions')) && skill.includes('Review the current changes.'))
    }
    assert.ok(render(call('SkillSearch', { query: 'missing' }, '{"results":[]}')).includes(i18n.t('tools.noMatches')))
    assert.ok(render(call('ToolSearch', {}, '{partial')).includes('{partial'))
    assert.ok(render(call('ToolLoad', {}, 'Error: stale generation', 'failed')).includes('Error: stale generation'))
  }
})

function elements(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node?.props) return []
  return [node, ...elements(node.props.children)]
}

test('expanding long output preserves content; copying uses the full original value', async () => {
  const i18n = await locale()
  let cells: unknown[] = [],
    cursor = 0
  const writes: string[] = []
  const { ToolDetails: Details } = load(
    new URL('../src/entities/tool-call/ToolDetails.tsx', import.meta.url),
    {
      ...dependencies,
      react: {
        createContext: React.createContext,
        useContext: () => undefined,
        useEffect() {},
        useMemo: (compute: () => unknown) => compute(),
        useState(initial: unknown) {
          const values = cells,
            index = cursor++
          if (!(index in values)) values[index] = initial
          return [
            values[index],
            (next: unknown) => {
              values[index] = next
            },
          ]
        },
      },
      'react-i18next': { useTranslation: () => ({ t: i18n.t }) },
    },
    {
      clipboard: {
        writeText: async (value: string) => {
          writes.push(value)
        },
      },
    },
  )
  const renderer = (element: any) => {
    const state: unknown[] = []
    return () => {
      cells = state
      cursor = 0
      return element.type(element.props)
    }
  }
  const output = Array.from({ length: 200 }, (_, i) => 'line ' + i).join('\n')
  const input = { command: 'cat /repo/a.txt', timeout: 5000 }
  const root = Details({ call: call('Bash', input, output), cwd: '/repo' })
  const resultSection = elements(root).find((node) => node.type.name === 'Section' && node.props.copy === input.command + '\n\n' + output)
  const renderText = renderer(elements(resultSection).find((node) => node.type.name === 'ToolText'))
  const short = renderText()
  assert.ok(
    !elements(short)
      .find((node) => node.type === 'pre')
      .props.children.includes('line 199'),
  )
  elements(short)
    .find((node) => node.type.name === 'MoreButton')
    .props.onClick()
  assert.equal(elements(renderText()).find((node) => node.type === 'pre').props.children, output)

  const section = resultSection.type(resultSection.props)
  const renderCopy = renderer(elements(section).find((node) => node.type.name === 'ToolCopyButton'))
  renderCopy().props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(writes, [input.command + '\n\n' + output])
  assert.equal(renderCopy().props['aria-label'], i18n.t('tools.copied'))
})

test('new and historical browser namespaces use browser details and preserve merged parent records', async () => {
  const { ToolDetails: Details } = load(new URL('../src/entities/tool-call/ToolDetails.tsx', import.meta.url), {
    ...dependencies,
    './BrowserToolDetails': { BrowserToolDetails: () => React.createElement('span', { 'data-browser-details': 'true' }) },
  })
  const i18n = await locale()
  for (const namespace of ['monkey_browser', 'monkeyai_browser']) {
    const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(Details, {
      call: call(`mcp__${namespace}__browser_tabs`, {}), sessionId: 'session1',
    })))
    assert.ok(html.includes('data-browser-details'), namespace)
    const merged = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(Details, {
      call: call(`mcp__${namespace}__browser_tabs`, {}), sessionId: 'session1',
      recordCall: call('ExecuteCode', { code: 'browser_parent_record' }, JSON.stringify({ output: '' })),
    })))
    assert.ok(merged.includes('data-browser-details'), '合并不能替换浏览器专用展示')
    assert.equal((merged.match(/<details class="tool-call-details"/g) ?? []).length, 1)
    assert.ok(merged.includes('browser_parent_record'), '浏览器分支不能提前返回而丢失父调用')
  }
})

test('browser history renders what an operation recorded, and keeps opaque handles out of it', async () => {
  const { BrowserOperationDetails } = load(new URL('../src/entities/tool-call/BrowserToolDetails.tsx', import.meta.url), {
    ...dependencies,
    '@/services/browser': { browserOperation: async () => null, browserArtifact: async () => null, browserState: async () => ({ opens: [] }), onBrowserState: () => () => {} },
    '@/services/host': { host: { kind: 'electron', browserControl: { resolveOpen: async () => {} } } },
    '@/entities/account/store': { useAuth: () => 'account1' },
  })
  const i18n = await locale('zh-CN')
  const render = (props: Record<string, unknown>) => renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(BrowserOperationDetails, props)))
  const record = (extra: Record<string, unknown>) => ({ operationId: 'op1', sessionId: 'session1', toolCallId: 'test', tool: 'browser_tabs', startedAt: 1, outcome: 'succeeded', input: {}, ...extra })
  const tabsCall = call('mcp__monkeyai_browser__browser_tabs', {})

  const listed = render({ call: tabsCall, operation: record({ data: [{ id: 'tab1', connectionId: 'c1', title: '订单查询', url: 'https://example.com/orders', documentVersion: 'd1', access: 'interact', origins: [], state: 'ready', revision: 1, expiresAt: 0 }] }) })
  assert.ok(listed.includes('订单查询'), listed)
  assert.ok(listed.includes('https://example.com/orders'))
  assert.ok(listed.includes(i18n.t('browserControl.state.ready')))
  assert.ok(!listed.includes('connectionId'), 'the reader sees pages, not the wire shape')

  const empty = render({ call: tabsCall, operation: record({ data: [] }) })
  assert.ok(empty.includes(i18n.t('browserControl.noTabs')), 'an empty result says so instead of rendering a blank card')

  const filled = render({ call: call('mcp__monkeyai_browser__browser_fill', {}), operation: record({ tool: 'browser_fill', input: { tabId: 'opaque-handle', text: { length: 12 } }, data: { valueMatches: true } }) })
  assert.ok(!filled.includes('opaque-handle'), 'opaque handles are noise, not history')
  assert.ok(filled.includes(i18n.t('browserControl.textLength', { count: 12 })), filled)
  assert.ok(filled.includes('valueMatches'))

  const navigated = render({ call: call('mcp__monkeyai_browser__browser_navigate', {}), operation: record({ tool: 'browser_navigate', input: { url: 'https://example.com/next' }, page: { url: 'https://example.com/next', title: '下一页', documentVersion: 'd2' } }) })
  assert.ok(navigated.includes(i18n.t('browserControl.fields.url')))
  assert.ok(navigated.includes('下一页'))

  const researched = render({ call: call('mcp__monkeyai_browser__browser_research', { queries: ['品牌官网'] }), operation: record({ tool: 'browser_research', input: { queries: ['品牌官网'] }, data: [{ query: '品牌官网', hits: [{ title: '品牌官方网站', url: 'https://example.com/about', snippet: '品牌介绍' }], summary: '原始搜索摘要', page: { title: '关于品牌', url: 'https://example.com/about', text: '很长的网页正文' } }] }) })
  assert.ok(researched.includes(i18n.t('browserControl.researchResults')))
  assert.ok(researched.includes('品牌官网') && researched.includes('品牌官方网站') && researched.includes('关于品牌') && researched.includes('example.com'))
  assert.ok(researched.includes(i18n.t('browserControl.researchSourceRead')), 'the page actually opened and read is distinguished from search-result links')
  assert.ok(!researched.includes('&quot;hits&quot;') && !researched.includes('很长的网页正文') && !researched.includes('mcp__monkeyai_browser'), 'research history is a result list rather than raw JSON or an internal tool record')

  const outputOnly = render({ call: call('mcp__monkeyai_browser__browser_research', { queries: ['品牌官网'] }, JSON.stringify({ data: [{ query: '品牌官网', hits: [{ title: '品牌官方网站', url: 'https://example.com/about' }] }] })), operation: null })
  assert.ok(outputOnly.includes('品牌官方网站') && !outputOnly.includes('&quot;data&quot;'), 'historical output keeps the structured result view when its operation record is unavailable')

  const opened = render({ call: call('mcp__monkeyai_browser__browser_builtin_open', { url: 'https://example.com/about' }), operation: record({ tool: 'browser_builtin_open', input: { url: 'https://example.com/about' }, data: { title: '关于品牌', url: 'https://example.com/about', text: '具体网站正文' } }) })
  assert.ok(opened.includes(i18n.t('browserControl.researchPageRead')) && opened.includes('关于品牌') && opened.includes('example.com'))
  assert.ok(!opened.includes('具体网站正文') && !opened.includes('mcp__monkeyai_browser'), 'visited pages show provenance and text length without dumping body text or internal names')

  const untitled = render({ call: call('mcp__monkeyai_browser__browser_builtin_open', { url: 'https://mp.weixin.qq.com/s/example' }), operation: record({ tool: 'browser_builtin_open', input: { url: 'https://mp.weixin.qq.com/s/example' }, data: { title: '', url: 'https://mp.weixin.qq.com/s/example', text: '正文' } }) })
  assert.ok(untitled.includes('<strong>mp.weixin.qq.com</strong>') && !untitled.includes('<strong>https://'), 'an untitled page uses the host instead of repeating a long URL as its title')

  const evaluated = render({ call: call('mcp__monkey_browser__browser_evaluate', {}), operation: record({
    tool: 'browser_evaluate', input: { expression: { length: 331 } }, data: { value: ['页面元素'] },
    page: { url: 'https://example.com/source', title: '页面标题' },
    error: { code: 'fixture_error', recovery: '保留错误' },
    artifacts: [{ id: 'snapshot-1', kind: 'snapshot' }, { id: 'image-1', kind: 'screenshot' }],
  }), artifact: { kind: 'snapshot', data: btoa('snapshot fixture') }, loading: true, error: true })
  assert.ok(evaluated.includes('331') && evaluated.includes('页面元素') && evaluated.includes('页面标题'))
  assert.ok(evaluated.includes('保留错误') && evaluated.includes('snapshot fixture'))
  assert.ok(evaluated.includes(i18n.t('browserControl.snapshot')) && evaluated.includes(i18n.t('browserControl.screenshot')))
  assert.ok(evaluated.includes(i18n.t('browserControl.expired')) && evaluated.includes(i18n.t('browserControl.loading')))
  const rawFallback = render({ call: call('mcp__monkey_browser__browser_evaluate', {}, '{"value":"fallback"}'), operation: null })
  assert.ok(rawFallback.includes('fallback'))
  for (const html of [listed, empty, filled, navigated, researched, outputOnly, opened, untitled, evaluated, rawFallback]) {
    assert.match(html, /<div class="execution-tool-details tool-details-compact">/)
    assert.match(html, /<details class="tool-section tool-result-details" open="">/, '所有浏览器结果都默认展开')
    assert.equal((html.match(/<details/g) ?? []).length, 1, '只保留一层结果折叠')
    const summary = html.slice(html.indexOf('<summary'), html.indexOf('</summary>'))
    assert.match(summary, /tool-result-title/)
    assert.match(summary, /tool-result-chevron tool-disclosure-chevron/)
    assert.ok(summary.indexOf('tool-result-title') < summary.indexOf('tool-disclosure-chevron'), '复用其他结果的文字后置箭头')
  }

  i18n.addResourceBundle('ar', 'translation', require('../src/shared/i18n/locales/ar.ts').default)
  await i18n.changeLanguage('ar')
  for (const [count, caption] of [[0, 'لا نتائج'], [1, 'نتيجة واحدة'], [2, 'نتيجتان'], [5, (5).toLocaleString('ar') + ' نتائج']] as const) {
    const hits = Array.from({ length: count }, (_, i) => ({ title: 'example ' + i, url: 'https://example.com/' + i, snippet: '' }))
    const html = render({ call: call('mcp__monkeyai_browser__browser_research', {}), operation: record({ tool: 'browser_research', data: [{ query: 'example', hits }] }) })
    assert.ok(html.includes('<span>' + caption + '</span>'), html)
    assert.equal((html.match(/class="browser-research-hit-text/g) ?? []).length, Math.min(count, 3))
  }
})

test('MCP tool names show the connection name instead of the derived engine server name', () => {
  const labels = new Map([['coqwcog', '万众 CRM']])
  assert.equal(presentation.mcpToolLabel('mcp__coqwcog__search', labels), '万众 CRM · search')
  assert.equal(presentation.mcpToolLabel('mcp__coqwcog__cs-1__wanzhong__list', labels), '万众 CRM · cs-1__wanzhong__list')
  assert.equal(presentation.mcpToolLabel('mcp__unknown__search', labels), 'mcp__unknown__search')
  assert.equal(presentation.mcpToolLabel('Read', labels), 'Read')
  assert.equal(presentation.capabilityName('tool:mcp:coqwcog:search', labels), '万众 CRM / search')
  assert.equal(presentation.capabilityName('tool:mcp:unknown:search', labels), 'unknown / search')
  assert.equal(presentation.describeTool({ name: 'mcp__coqwcog__search', title: 'mcp__coqwcog__search', input: {} }, '', labels).summary, 'search')
  assert.equal(presentation.toolIdentity('mcp__coqwcog__search', labels).source, '万众 CRM')
})

test('program code, parameters and raw response share one closed technical section without repeated code', async () => {
  for (const language of ['zh-CN', 'en-US']) {
    const i18n = await locale(language)
    const source = 'const unique_source = 42'
    const output = JSON.stringify({ output: 'unique batch conclusion', tool_calls: [] })
    const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
      call: call('ExecuteCode', { code: source }, output),
    })))
    assert.equal((html.match(/<details class="tool-call-details"/g) ?? []).length, 1)
    assert.ok(!html.includes('<details class="tool-call-details" open'))
    assert.equal((html.match(/const unique_source = 42/g) ?? []).length, 1)
    assert.ok(html.indexOf('unique batch conclusion') > html.indexOf('<details class="tool-call-details"'))
    assert.ok(html.indexOf(source) > html.indexOf('<details class="tool-call-details"'))
    assert.ok(html.indexOf(i18n.t('tools.rawResult')) > html.indexOf('<details class="tool-call-details"'))
    assert.ok(html.includes(i18n.t('tools.callDetails')))
    assert.ok(!html.includes('tools.'))
  }
})

test('program output and script errors exist only in raw technical records, with or without child tools', async () => {
  const i18n = await locale()
  const child = { ...call('Read', { file_path: 'a' }, 'file contents'), id: 'child' }
  for (const nestedCalls of [[], [child], [{ ...child, outputTruncated: true }]]) {
    for (const output of [
      JSON.stringify({ output: 'Additional conclusion', error: 'script failed' }),
      JSON.stringify({ output: 'file contents' }),
      'legacy script result',
      '',
      undefined,
    ]) {
      const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
        call: call('ExecuteCode', { code: 'fixture source' }, output), nestedCalls,
      })))
      assert.match(html, /<details class="tool-call-details"/)
      assert.ok(!html.includes('tool-result-details') && !html.includes('tool-error'), '脚本不再单列执行结果或异常')
      assert.ok(!html.includes(i18n.t('session.executionNoOutput')), '脚本不再单列空输出提示')
      const beforeRaw = html.slice(0, html.indexOf(i18n.t('tools.rawResult')))
      assert.ok(!beforeRaw.includes('Additional conclusion') && !beforeRaw.includes('script failed'))
      if (output) assert.ok(html.includes(output.startsWith('{') ? 'output' : output), '原始输出仍可查看')
      if (output?.includes('script failed')) assert.ok(html.includes('Additional conclusion') && html.includes('script failed'))
    }
  }
  const approval = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
    call: call('ExecuteCode', { code: 'text("approval source")' }, undefined, 'pending'), approval: true,
  })))
  assert.ok(approval.includes('approval source') && !approval.includes('<details'))
})

test('single-operation technical details merge command parameters, raw output and the parent call without another disclosure', async () => {
  for (const language of ['zh-CN', 'en-US']) {
    const i18n = await locale(language)
    const child = { ...call('Bash', { command: 'pwd', timeout: 5000, run_in_background: false }, '/repo'), id: 'child' }
    const parent = { ...call('ExecuteCode', { code: 'const command_record = await tools.Bash({command:"pwd"})' }, JSON.stringify({ output: '/repo', tool_calls: [{ id: 'child' }] })), id: 'parent' }
    const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
      call: child, recordCall: parent, cwd: '/repo',
    })))
    assert.equal((html.match(/<details class="tool-call-details"/g) ?? []).length, 1)
    assert.equal((html.match(/class="tool-call-label"/g) ?? []).length, 1)
    const technical = html.slice(html.indexOf('<details class="tool-call-details"'))
    for (const key of ['commandParameters', 'rawResult', 'fullCallRecord']) assert.ok(technical.includes(i18n.t('tools.' + key)))
    assert.ok(technical.indexOf(i18n.t('tools.commandParameters')) < technical.indexOf(i18n.t('tools.rawResult')))
    assert.ok(technical.indexOf(i18n.t('tools.rawResult')) < technical.indexOf(i18n.t('tools.fullCallRecord')))
    assert.ok(technical.includes('command_record') && technical.includes('parent'))
    assert.ok(technical.includes('5000') && technical.includes('false'))
    assert.equal((technical.match(/<details class="tool-call-details"/g) ?? []).length, 1, '完整记录不再嵌套相同入口')
    assert.ok(!technical.includes('>tools.'), '分组标题必须有译文，脚本里的 tools.Bash 不受影响')
  }
})

test('merged details preserve parent-only results and errors without repeating child echoes', async () => {
  const i18n = await locale()
  const render = (output: string, error?: string) => renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
    call: call('Bash', { command: 'pwd' }, '/repo'),
    recordCall: call('ExecuteCode', { code: 'wrapper' }, JSON.stringify({ output, error })),
  })))
  const html = render('额外结论', '批次错误')
  const beforeDetails = html.split('<details class="tool-call-details"')[0]
  assert.ok(!beforeDetails.includes('额外结论') && !beforeDetails.includes('批次错误'))
  assert.ok(html.includes('额外结论') && html.includes('批次错误'))
  assert.ok(!html.includes('tool-error'), '父脚本报错不再单列为工具异常')
  assert.ok(!html.split(i18n.t('tools.fullCallRecord'))[0].includes('额外结论'), '父调用结果只留在完整记录')
  const results = render('/repo').split(i18n.t('tools.rawResult'))[0]
  assert.equal((results.match(/<pre[^>]*>\/repo<\/pre>/g) ?? []).length, 1)
})

test('batches use the same technical-details label only when they add information', async () => {
  const i18n = await locale()
  const children = [call('Bash', { command: 'pwd' }, '/repo'), { ...call('Read', { file_path: 'a' }, 'file body'), id: 'second' }]
  const render = (input: unknown, output: string) => renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
    call: call('ExecuteCode', input, output), nestedCalls: children,
  })))
  const echoed = JSON.stringify({ output: '/repo\nfile body', tool_calls: children.map(child => ({ id: child.id, name: child.name, status: child.status })) })
  assert.ok(!render({}, echoed).includes('tool-call-details'), '只有子步骤回显不另造批次入口')
  for (const [input, output] of [
    [{ code: '批次独有脚本' }, echoed],
    [{}, JSON.stringify({ output: '额外结论', tool_calls: [] })],
    [{}, JSON.stringify({ output: '/repo', error: '批次错误' })],
    [{}, JSON.stringify({ output: '/repo', diagnostics: '批次诊断' })],
    [{}, JSON.stringify({ output: '/repo', tool_calls: [{ id: 'missing-child', name: 'Bash', status: 'failed', error: '额外调用错误' }] })],
    [{}, JSON.stringify({ output: '/repo', tool_calls: [null] })],
  ] as [unknown, string][]) {
    const html = render(input, output)
    assert.ok(html.includes(i18n.t('tools.callDetails')))
    assert.ok(!html.includes(i18n.t('tools.batchRecord')), '不再显示旧的批次记录标题')
    assert.equal((html.match(/<details class="tool-call-details"/g) ?? []).length, 1)
  }
})

test('background command approval exposes the full command and directory before any disclosure', async () => {
  const i18n = await locale()
  const command = 'pnpm install\npnpm build'
  const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, {
    call: call('Bash', { command, run_in_background: true, description: 'Build project' }, undefined, 'pending'), cwd: '/repo', approval: true,
  })))
  assert.ok(html.includes(command) && html.includes('/repo'))
  assert.ok(html.includes(i18n.t('status.awaitingApproval')))
  assert.ok(!html.includes('<details'), 'approval inputs must not require a second expansion')
})

test('MCP details keep original parameter keys, nested values, false, zero, null, empty strings and arrays', async () => {
  const i18n = await locale()
  const input = { query: '<script>literal</script>', filters: { status: 'open' }, active_only: false, offset: 0, cursor: null, ids: [], empty: '' }
  const original = structuredClone(input)
  const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, { call: call('mcp__docs__search', input, 'result first') })))
  for (const key of Object.keys(input)) assert.ok(html.includes('>' + key + '</code>'))
  for (const value of ['false', '0', 'null', '[]', '&quot;&quot;']) assert.ok(html.includes('>' + value + '</pre>'), value)
  assert.ok(html.includes('&lt;script&gt;literal&lt;/script&gt;'))
  assert.ok(!html.includes('<script>'))
  assert.ok(html.indexOf('result first') > html.indexOf('<details class="tool-call-details"'))
  assert.ok(!html.includes('<details class="tool-call-details" open'))
  assert.deepEqual(input, original)
})

test('loading tools shows connection names for capability ids and engine tool names', () => {
  const labels = new Map([['coqwcog', '万众 CRM']])
  assert.deepEqual(presentation.capabilityTargets({ ids: ['tool:mcp:coqwcog:search', 'tool:builtin:Read'] }, labels), ['万众 CRM / search', 'Read'])
  assert.deepEqual(presentation.loadedCapabilities('Loaded for the next model call: mcp__coqwcog__search, tool:mcp:coqwcog:list.', labels), { loaded: ['万众 CRM · search', '万众 CRM / list'], alreadyLoaded: [] })
  assert.equal(presentation.describeTool({ name: 'ToolLoad', title: 'ToolLoad', input: { ids: ['tool:mcp:coqwcog:search'] } }, '', labels).summary, '万众 CRM / search')
})
