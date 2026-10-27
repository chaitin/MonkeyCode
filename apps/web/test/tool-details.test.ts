import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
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
function load(url: URL, dependencies: Record<string, unknown> = {}, navigator?: unknown) {
  const code = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const localRequire = createRequire(url)
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', 'navigator', code)((name: string) => {
    if (name in dependencies) return dependencies[name]
    if (name.endsWith('.css')) return {}
    if (name === './ToolName' || name === './ToolCopyButton') return load(new URL(name + '.tsx', url), dependencies, navigator)
    return localRequire(name)
  }, module.exports, module, navigator)
  return module.exports
}
const button = load(new URL('../../../packages/ui/src/components/button.tsx', import.meta.url))
const dependencies = { './presentation': presentation, './server-labels': { useServerLabels: () => new Map() }, './output': { fetchToolOutput: async () => '' }, './BrowserToolDetails': { BrowserToolDetails: () => null }, '@hugeicons/core-free-icons': icons, 'react-i18next': reactI18next, '@monkeyai/ui/components/button': button }
const { ToolDetails } = load(new URL('../src/entities/tool-call/ToolDetails.tsx', import.meta.url), dependencies)
const call = (name: string, input: unknown, output?: string, status = 'completed') => ({ id: 'test', name, title: name, kind: 'other', status, input, output })

test('inner built-in details keep every original input key and value', async () => {
  const i18n = await locale()
  const tool = { ...call('Read', { file_path: 'README.md', offset: 0, limit: 20 }, 'file body'), parentToolCallId: 'exec-1' }
  const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, { call: tool })))
  for (const key of ['file_path', 'offset', 'limit']) assert.ok(html.includes('>' + key + '</code>'))
  assert.ok(html.includes('>0</pre>'))
  assert.ok(html.includes('>20</pre>'))
  assert.ok(html.includes('>README.md</pre>'))
})

test('parent program code and output are lazy behind a secondary disclosure, including browser tools', async () => {
  for (const language of ['zh-CN', 'en-US']) {
    const i18n = await locale(language)
    const parentProgram = { ...call('ExecuteCode', { code: 'parent-code-marker' }, JSON.stringify({ output: 'parent-output-marker' })), id: 'exec-1' }
    for (const name of ['Write', 'mcp__monkeyai_browser__browser_click']) {
      const tool = { ...call(name, { file_path: 'note.txt', content: 'file body' }, 'Created note.txt'), parentToolCallId: 'exec-1' }
      const html = renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, { call: tool, parentProgram, sessionId: 's' })))
      assert.ok(html.includes(i18n.t('tools.programDetails')))
      assert.ok(!html.includes('parent-code-marker'))
      assert.ok(!html.includes('parent-output-marker'))
      assert.ok(!html.includes('tools.programDetails'), 'both languages include the disclosure label')
    }
  }
})

async function locale(lng = 'zh-CN') {
  const i18n = createInstance()
  await i18n.init({ lng, fallbackLng: false, resources: { 'zh-CN': { translation: zhCN }, 'en-US': { translation: enUS } }, interpolation: { escapeValue: false } })
  return i18n
}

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
    assert.ok(!shell.includes('&quot;command&quot;:'), 'raw input is not displayed')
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
    assert.ok(grep.includes('title="."><span>.</span>'), 'a dot search expression is not a directory label')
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
    assert.ok(!edit.includes('old_string'), 'raw edit JSON should not replace the before/after view')
    const write = render(call('Write', { file_path: '/repo/new.ts', content: 'export const value = 42' }, 'Created /repo/new.ts'))
    assert.ok(write.includes(i18n.t('tools.writeContent')))
    assert.ok(write.includes('export const value = 42'))
    assert.ok(!write.includes('&quot;content&quot;:'))
    const patch = '*** Begin Patch\n*** Delete File: unused.ts\n*** End Patch'
    assert.ok(render(call('apply_patch', { patch }, 'Done')).includes(patch))
  }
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
  assert.ok(!agent.includes('&quot;agentId&quot;'))
})

test('capability cards show search candidates, load results and skill bodies in both languages', async () => {
  for (const language of ['zh-CN', 'en-US']) {
    const i18n = await locale(language)
    const render = (tool: unknown) => renderToStaticMarkup(React.createElement(I18nextProvider, { i18n }, React.createElement(ToolDetails, { call: tool })))
    const output = JSON.stringify({ generation: 'sha256:private-diagnostic', results: [{ id: 'tool:mcp:docs:search', name: 'mcp__docs__search', description: 'Search shared documents', status: 'deferred' }] })
    const search = render(call('ToolSearch', { query: 'documents' }, output))
    assert.ok(search.includes('docs / search') && search.includes('Search shared documents'))
    assert.ok(search.includes(i18n.t('tools.availableToLoad')))
    assert.ok(!search.includes('sha256:private-diagnostic'))
    const combined = render(call('CapabilitySearch', { query: 'review' }, JSON.stringify({ results: [
      { type: 'tool', id: 'tool:mcp:docs:review', name: 'mcp__docs__review', description: 'Review documents', generation: 'sha256:tool-version', load_with: 'ToolLoad' },
      { type: 'skill', id: 'skill:root:session:review', name: 'review', description: 'Review workflow', generation: 'sha256:skill-version', load_with: 'SkillLoad' },
    ] })))
    assert.ok(combined.includes('docs / review') && combined.includes('Review workflow'))
    assert.ok(combined.includes(i18n.t('tools.capabilityKinds.tool')) && combined.includes(i18n.t('tools.capabilityKinds.skill')))
    assert.ok(!combined.includes('sha256:') && !combined.includes('load_with'), 'index metadata stays in the raw copy, not the user-facing result')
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
        useEffect() {},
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
  assert.ok(html.indexOf('result first') < html.indexOf('<details'))
  assert.ok(!html.includes('<details class="tool-call-details" open'))
  assert.deepEqual(input, original)
})

test('loading tools shows connection names for capability ids and engine tool names', () => {
  const labels = new Map([['coqwcog', '万众 CRM']])
  assert.deepEqual(presentation.capabilityTargets({ ids: ['tool:mcp:coqwcog:search', 'tool:builtin:Read'] }, labels), ['万众 CRM / search', 'Read'])
  assert.deepEqual(presentation.loadedCapabilities('Loaded for the next model call: mcp__coqwcog__search, tool:mcp:coqwcog:list.', labels), { loaded: ['万众 CRM · search', '万众 CRM / list'], alreadyLoaded: [] })
  assert.equal(presentation.describeTool({ name: 'ToolLoad', title: 'ToolLoad', input: { ids: ['tool:mcp:coqwcog:search'] } }, '', labels).summary, '万众 CRM / search')
})
