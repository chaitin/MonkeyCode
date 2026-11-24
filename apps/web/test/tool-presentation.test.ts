/**
 * [INPUT]: 工具原始参数、输出与中英文动作词表。
 * [OUTPUT]: 验证操作摘要、真实工具与技能搜索、任务名称关联、无名称时隐藏 ID、数据不变性及双语动作一致性。
 * [POS]: 工具展示纯转换回归，不运行实际工具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentResult, capabilityResults, codeModeResult, continuedAgentId, describeTool, describeToolBatch, displayPath, editReplacements, globFiles, readFileLines, searchMatches, toolIdentity, toolInputPreview } from '../src/entities/tool-call/presentation.ts'
import { taskUpdateSubjects } from '../src/entities/tool-call/task-subjects.ts'
import type { ToolCallView } from '../src/entities/tool-call/types.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import enUS from '../src/shared/i18n/locales/en-US.ts'

test('tool summaries describe the action and target without changing protocol input or commands', () => {
  const input = { command: 'ls -la /repo/src', description: '查看项目结构' }
  const before = structuredClone(input)
  assert.deepEqual(describeTool({ name: 'Bash', title: 'Bash', kind: 'execute', input }, '/repo'), {
    action: 'command',
    summary: 'ls -la /repo/src',
    fullSummary: 'ls -la /repo/src',
    code: true,
    isPath: false,
  })
  assert.deepEqual(input, before)
  const literal = 'echo "$HOME" && ls -la "/repo/my folder"'
  assert.equal(describeTool({ name: 'Bash', title: 'Bash', kind: 'execute', input: { command: literal } }, '/repo').summary, literal)
  assert.equal(describeTool({ name: 'Read', title: 'Read', kind: 'read', input: { file_path: '/repo/apps/web/index.ts' } }, '/repo').summary, 'index.ts')
  assert.equal(describeTool({ name: 'Grep', title: 'Grep', kind: 'search', input: { path: '/repo/src', pattern: 'useState' } }, '/repo').summary, 'useState')
  assert.equal(describeTool({ name: 'Agent', title: 'Agent', kind: 'think', input: { prompt: 'Detailed assignment', description: 'Review changes' } }).summary, 'Review changes')
  // 后台运行的命令和子代理只是启动，标签要和前台调用区分开
  assert.equal(describeTool({ name: 'Bash', title: 'Bash', kind: 'execute', input: { command: 'npm run dev', run_in_background: true } }).action, 'commandBackground')
  assert.equal(describeTool({ name: 'Agent', title: 'Agent', kind: 'think', input: { prompt: 'Audit', description: 'Audit deps', run_in_background: true } }).action, 'agentBackground')
  assert.equal(describeTool({ name: 'Read', title: 'Read', kind: 'read', input: { file_path: '/repo/a.ts', run_in_background: true } }).action, 'read')
})

test('定时摘要区分时间、网址和标题冒号，历史短正文不重复裁剪', () => {
  for (const [prompt, want] of [
    ['9:30 看盘', '9:30 看盘'], ['9:30 提醒看盘', '9:30 提醒看…'],
    ['９：３０ 看盘', '９：３０ 看盘'], ['https://example.org 更新', 'https://…'],
    ['看盘：9:30 检查行情', '看盘'], ['周报: 发送给同事', '周报'],
  ]) {
    const call = { name: 'CronCreate', title: '', input: { prompt } }
    assert.equal(describeTool(call).summary, want)
    assert.equal(describeTool({ name: 'CronList', title: '', status: 'completed', output: JSON.stringify([{ prompt }]) }).summary, want)
  }
  assert.equal(describeTool({ name: 'CronDelete', title: '', schedulePreview: '每日早晨在09:…' }).summary, '每日早晨在09:…')
})

test('read, write and edit summaries show only the filename while keeping safe paths and navigation targets', () => {
  for (const name of ['Read', 'Write', 'Edit']) for (const [path, cwd, filename, fullSummary] of [
    ['/repo/.monkeyai/design/project/assets/设计 稿.html', '/repo', '设计 稿.html', '.monkeyai/design/project/assets/设计 稿.html'],
    ['src/index.ts', '/repo', 'index.ts', 'src/index.ts'],
    ['C:\\Work\\App\\src\\Main.ts', 'c:\\work\\app', 'Main.ts', 'src/Main.ts'],
    ['src\\Main.ts', '', 'Main.ts', 'src\\Main.ts'],
    ['/outside/private/index.ts', '/repo', 'index.ts', 'index.ts'],
    ['index.ts', '/repo', 'index.ts', 'index.ts'],
  ]) {
    const input = { file_path: path }
    const described = describeTool({ name, title: name, input }, cwd)
    assert.equal(described.summary, filename)
    assert.equal(described.fullSummary, fullSummary)
    assert.equal(input.file_path, path)
  }
  const first = describeTool({ name: 'Read', title: 'Read', input: { file_path: '/repo/a/index.ts' } }, '/repo')
  const second = describeTool({ name: 'Read', title: 'Read', input: { file_path: '/repo/b/index.ts' } }, '/repo')
  assert.equal(first.summary, second.summary)
  assert.notDeepEqual(first.target, second.target, '同名文件仍导航至各自目录')
})

test('任务更新使用真实 subject，缺失时隐藏 ID，不把描述当名称', () => {
  const input = { task_id: '20931a5b', subject: '定位持续协议错误，保证后续对话不受影响', description: '完整的执行说明不应变成标题', status: 'pending' }
  const before = structuredClone(input)
  const call = { name: 'TaskUpdate', title: 'TaskUpdate', input }
  const described = describeTool(call)
  assert.equal(described.action, 'taskUpdate')
  assert.equal(described.summary, input.subject)
  assert.equal(described.fullSummary, input.subject)
  assert.equal(described.target, undefined)
  assert.equal(described.code, false)
  assert.deepEqual(input, before)
  assert.equal(zhCN.tools.actions.taskUpdate, '更新任务')
  assert.equal(enUS.tools.actions.taskUpdate, 'Update task')
  assert.equal(describeTool({ ...call, input: { task_id: input.task_id, description: input.description, status: 'completed' } }).summary, '')
  assert.equal(describeTool({ ...call, input: undefined }).summary, '')
})

test('仅更新状态时关联真实任务名称，未知名称不回显 ID 或旧标题', () => {
  const create: ToolCallView = { id: 'create', name: 'TaskCreate', title: 'TaskCreate', status: 'completed', output: JSON.stringify({ task: { id: '327d1503', subject: '检查页面布局' } }) }
  const update: ToolCallView = { id: 'update', name: 'TaskUpdate', title: 'TaskUpdate 327d1503', status: 'completed', input: { task_id: '327d1503', status: 'completed', description: '不能当名称的描述' } }
  const before = structuredClone([create, update])
  const subjects = taskUpdateSubjects([create, update])
  assert.equal(describeTool(update, '', undefined, undefined, subjects).summary, '检查页面布局')
  assert.equal(describeTool({ ...update, input: { ...update.input as object, subject: '本次明确的新名称' } }, '', undefined, undefined, subjects).summary, '本次明确的新名称')
  assert.deepEqual(describeToolBatch([update], '', undefined, '，', undefined, subjects), [{ action: 'taskUpdate', summary: '检查页面布局', fullSummary: '检查页面布局' }])
  for (const names of [undefined, new Map([['other', '无关任务']])]) {
    const described = describeTool(update, '', undefined, undefined, names)
    assert.equal(described.summary, '')
    assert.equal(described.fullSummary, '')
  }
  assert.deepEqual([create, update], before)
})

test('任务名称只采纳完整成功的真实记录，按对话顺序应用重命名', () => {
  const create: ToolCallView = { id: 'create', name: 'TaskCreate', title: '', status: 'completed', output: JSON.stringify({ task: { id: '327d1503', subject: '原始名称' } }) }
  const rename: ToolCallView = { id: 'rename', name: 'TaskUpdate', title: '', status: 'completed', input: { task_id: '327d1503', subject: '新的任务名称' }, output: 'Updated task 327d1503: [subject]' }
  assert.equal(taskUpdateSubjects([create, rename]).get('327d1503'), '新的任务名称')
  for (const invalid of [
    { ...create, status: 'failed' as const },
    { ...create, output: '{"task":' },
    { ...create, output: JSON.stringify({ task: { id: '327d1503', subject: ' ' } }) },
    { ...create, name: 'ExecuteCode', input: { code: 'TaskCreate({ subject: "不能猜测" })' } },
  ]) assert.equal(taskUpdateSubjects([invalid]).size, 0)
  for (const failed of [{ ...rename, status: 'failed' as const }, { ...rename, output: 'Error: task not found' }]) {
    assert.equal(taskUpdateSubjects([create, failed]).get('327d1503'), '原始名称')
  }
})

test('工具与技能搜索使用真实调用的查询，不解析程序或改写记录', () => {
  for (const [name, action] of [['ToolSearch', 'toolSearch'], ['SkillSearch', 'skillSearch']]) for (const query of ['mcp__monkey_browser__browser_open_tab', '查找图像编辑能力']) {
    const input = { query, description: '不能覆盖搜索对象的描述' }
    const before = structuredClone(input)
    const described = describeTool({ name, title: name, input, summary: '不能覆盖搜索对象的小结' })
    assert.equal(described.action, action)
    assert.equal(described.summary, query)
    assert.equal(described.fullSummary, query)
    assert.equal(described.target, undefined)
    assert.deepEqual(input, before)
  }
  for (const code of [
    'const s = ALL_TOOLS.filter(t => t.name === "Read"); text(s);',
    'text(search("Read"));',
    'text((await tools.ToolSearch({query:"Read"})).output);',
    'await tools.SkillSearch({query:"设计"}); await tools.Read({file_path:"README.md"});',
  ]) {
    const described = describeTool({ name: 'ExecuteCode', title: 'ExecuteCode', input: { code } })
    assert.equal(described.action, 'executeCode')
    assert.equal(described.summary, '')
  }
  assert.equal(zhCN.tools.actions.toolSearch, '搜索工具')
  assert.equal(zhCN.tools.actions.skillSearch, '搜索技能')
  assert.equal(enUS.tools.actions.toolSearch, 'Search tools')
  assert.equal(enUS.tools.actions.skillSearch, 'Search skills')
})

test('code mode programs show only received summaries, never source code or legacy titles', () => {
  const call = { name: 'ExecuteCode', title: 'ExecuteCode const secret = await tools.Read({})', input: { code: 'const secret = await tools.Read({})' } }
  assert.equal(describeTool(call).summary, '')
  assert.equal(describeTool({ ...call, summary: '' }).summary, '')
  assert.equal(describeTool({ ...call, summary: '   ' }).summary, '')
  const described = describeTool({ ...call, summary: '  已检查工具配置  ' })
  assert.equal(described.summary, '已检查工具配置')
  assert.equal(described.fullSummary, '已检查工具配置')
  assert.equal(described.code, false)
  assert.equal(described.isPath, false)
})

test('code mode programs use a readable action label and parse the inner call ledger without hiding the raw result', () => {
  const described = describeTool({ name: 'ExecuteCode', title: 'ExecuteCode', input: { code: 'const a = await tools.Bash({ command: "ls" })' } })
  assert.equal(described.action, 'executeCode')
  assert.equal(described.summary, '')
  assert.equal(zhCN.tools.actions.executeCode, '运行程序')
  assert.equal(enUS.tools.actions.executeCode, 'Run program')
  const parsed = codeModeResult(JSON.stringify({ output: 'listed', error: 'program failed', tool_calls: [{ id: 't', name: 'Bash', status: 'error' }] }))
  assert.deepEqual(parsed, { output: 'listed', error: 'program failed', tool_calls: [{ id: 't', name: 'Bash', status: 'error' }] })
  assert.equal(codeModeResult('{"output":"partial'), null, 'truncated output falls back to the raw result')
})

test('workflow summaries use the runtime root name instead of the route, action or model summary', () => {
  const input = { action: 'select_route', route: 'poster' }
  const call = { name: 'Workflow', title: 'Workflow select_route', input, summary: '推进海报步骤' }
  const before = structuredClone(input)
  const described = describeTool({ ...call, output: '# Workflow: canvas-workflow\n\nWorkflow route=poster current_step=brief' })
  assert.equal(described.action, 'workflow')
  assert.equal(described.summary, 'canvas-workflow')
  assert.equal(described.fullSummary, 'canvas-workflow')
  assert.equal(described.code, false)
  assert.equal(described.target, undefined)
  assert.deepEqual(input, before)
  for (const output of [
    undefined, '', 'No active workflow.', '# Workflow: canvas-workflow',
    'Workflow route=poster current_step=brief', 'Error\n# Workflow: unrelated\n\n',
    '# Workflow:   \n\n', '# Workflow: \n\n', '{"name":"not-a-workflow"}',
  ]) assert.equal(describeTool({ ...call, output }).summary, '', 'unknown or incomplete identities keep the generic label')
  assert.equal(describeTool({ ...call, output: '# Workflow: 网页原型工作流\r\n\r\nWorkflow is completed.' }).summary, '网页原型工作流')
  assert.equal(describeTool({ name: 'Read', title: 'Read', input: { file_path: 'notes.md' }, output: '# Workflow: ignored\n\n' }).summary, 'notes.md')
})

test('workspace paths show relative to the workspace, external paths collapse to their file name, and Windows drives match case-insensitively', () => {
  assert.equal(displayPath('/repo/a.ts', '/repo/'), 'a.ts')
  // 工作区之外的路径只留文件名：目录结构可能带用户名等信息，不该原样出现在摘要里；能否复制完整路径由 isWorkspacePath 决定
  assert.equal(displayPath('/repository/a.ts', '/repo'), 'a.ts', 'a sibling directory sharing the prefix is still outside the workspace')
  assert.equal(displayPath('/outside/a.ts', '/repo'), 'a.ts')
  assert.equal(displayPath('/Users/alice/notes/a.ts'), 'a.ts', 'without a workspace an absolute path is external')
  assert.equal(displayPath('src/a.ts'), 'src/a.ts', 'relative paths are already workspace-relative')
  assert.equal(displayPath('/repo', '/repo'), '.')
  assert.equal(displayPath('C:\\Work\\App\\src\\Main.ts', 'c:\\work\\app'), 'src/Main.ts')
  assert.equal(displayPath('C:\\Work\\App.ts', 'C:\\Work\\App'), 'App.ts')
  assert.equal(displayPath('D:\\Work\\a.ts', 'C:\\Work'), 'a.ts', 'another drive is outside the workspace')
  assert.equal(displayPath('C:\\Work\\a.ts', 'c:\\'), 'Work/a.ts')
  assert.equal(displayPath('/tmp/a.ts', '/'), 'tmp/a.ts')
  assert.equal(displayPath('/', '/'), '.')
})

test('capability loaders describe exact targets and preserve legacy skill calls', () => {
  assert.equal(describeTool({ name: 'CapabilitySearch', title: 'CapabilitySearch', input: { query: 'review' } }).action, 'capabilitySearch')
  const input = { ids: ['tool:builtin:LSP', 'tool:mcp:my%20docs:find_issue'], generation: 'sha256:fixture' }
  assert.equal(describeTool({ name: 'ToolLoad', title: 'ToolLoad', input }).action, 'toolLoad')
  assert.equal(describeTool({ name: 'ToolLoad', title: 'ToolLoad', input }).summary, 'LSP, my docs / find_issue')
  assert.equal(input.ids[1], 'tool:mcp:my%20docs:find_issue')
  assert.equal(describeTool({ name: 'SkillLoad', title: 'SkillLoad', input: { id: 'skill:root:catalog%3Amine:review' } }).summary, 'review')
  assert.equal(describeTool({ name: 'SkillLoad', title: 'SkillLoad', input: { id: 'skill:catalog:skill%2Flocal%2Freview' } }).summary, 'skill/local/review')
  assert.equal(describeTool({ name: 'Skill', title: 'Skill', input: { skill: 'review' } }).summary, 'review')
  assert.equal(describeTool({ name: 'ToolLoad', title: 'ToolLoad', input: { ids: ['tool:builtin:%invalid'] } }).summary, 'tool:builtin:%invalid')
  assert.equal(capabilityResults('{"results":['), null)
  assert.equal(capabilityResults('{"results":[{"id":"tool:builtin:LSP","name":null}]}'), null)
  assert.equal(capabilityResults('{"results":[{"id":"x","name":"x","type":{}}]}'), null)
})

test('only a SendMessage that actually resumed an agent points back at it', () => {
  assert.equal(continuedAgentId({ name: 'SendMessage', output: JSON.stringify({ status: 'async_launched', agentId: 'daed9237', note: 'resumed' }) }), 'daed9237')
  assert.equal(continuedAgentId({ name: 'SendMessage', output: 'Agent daed9237 is still working on its current task.' }), undefined, 'refusals are plain text')
  assert.equal(continuedAgentId({ name: 'SendMessage', output: JSON.stringify({ status: 'error', agentId: 'daed9237' }) }), undefined)
  assert.equal(continuedAgentId({ name: 'SendMessage', output: undefined }), undefined, 'still running, no result yet')
  assert.equal(continuedAgentId({ name: 'Agent', output: JSON.stringify({ status: 'async_launched', agentId: 'x' }) }), undefined, 'only SendMessage resumes')
  assert.equal(continuedAgentId(undefined), undefined)
})

test('unknown and partially streamed tools retain their identity and do not invent a translation', () => {
  assert.deepEqual(describeTool({ name: 'mcp__docs__search', kind: 'search', title: 'mcp__docs__search', input: undefined }), {
    action: 'other',
    summary: 'search',
    fullSummary: 'search',
    code: true,
    isPath: false,
  })
  assert.equal(describeTool({ name: 'constructor', kind: 'other', title: '', input: null }).action, 'other')
  assert.equal(describeTool({ kind: 'other', title: 'Fetching resource', input: '{"query":' }).summary, 'Fetching resource')
  assert.equal(describeTool({ name: 'mcp__monkeyai_browser__browser_research', kind: 'fetch', title: 'browser_research', input: { queries: ['食品溯源 定义', '食品溯源 案例'] } }).action, 'webSearch')
  assert.equal(describeTool({ name: 'mcp__monkeyai_browser__browser_research', kind: 'fetch', title: 'browser_research', input: { queries: ['食品溯源 定义', '食品溯源 案例'] } }).summary, '食品溯源 定义；食品溯源 案例')
  assert.deepEqual(describeTool({ name: 'mcp__monkeyai_browser__browser_builtin_open', kind: 'fetch', title: 'browser_builtin_open', input: { url: 'https://example.com/source' } }), {
    action: 'webFetch', summary: 'https://example.com/source', fullSummary: 'https://example.com/source', code: false, isPath: false,
    target: { kind: 'url', url: 'https://example.com/source' },
  })
})

test('navigation targets come only from real inputs and stay within web or workspace boundaries', () => {
  const file = (path: string, cwd = '/repo') => describeTool({ name: 'Read', title: 'Read', input: { file_path: path } }, cwd).target
  assert.deepEqual(file('/repo/banner-assets/flag-cat.png'), { kind: 'file', path: 'banner-assets/flag-cat.png', directory: false })
  assert.deepEqual(file('banner-assets/flag-cat.png'), file('/repo/banner-assets/flag-cat.png'))
  assert.deepEqual(file('C:\\Repo\\assets\\cat.png', 'c:\\repo'), { kind: 'file', path: 'assets/cat.png', directory: false })
  for (const path of ['/outside/private.png', '../private.png', '/repo/../private.png']) assert.equal(file(path), undefined)
  assert.equal(file('cat.png', ''), undefined)
  assert.equal(describeTool({ name: 'Read', title: 'Read cat.png' }, '/repo').target, undefined)
  assert.equal(describeTool({ name: 'Grep', title: 'Grep', input: { pattern: 'cat.png', path: '/repo' } }, '/repo').target, undefined)
  assert.deepEqual(describeTool({ name: 'Glob', title: 'Glob', input: { path: '/repo/assets' } }, '/repo').target, { kind: 'file', path: 'assets', directory: true })
  for (const name of ['WebFetch', 'browser_builtin_open', 'mcp__monkey_browser__browser_builtin_open', 'mcp__monkeyai_browser__browser_builtin_open']) {
    assert.deepEqual(describeTool({ name, title: name, input: { description: '网页', url: 'https://example.com/source' } }).target, { kind: 'url', url: 'https://example.com/source' })
    for (const url of ['javascript:alert(1)', 'file:///private.txt', 'data:text/html,test', 'https://']) assert.equal(describeTool({ name, title: name, input: { url } }).target, undefined)
    assert.equal(describeTool({ name, title: name + ' https://example.com/source' }).target, undefined)
  }
  assert.equal(describeTool({ name: 'Bash', title: 'Bash', input: { command: 'cat banner-assets/flag-cat.png' } }, '/repo').target, undefined)
})

test('new browser namespace retains web actions alongside historical names', () => {
  for (const namespace of ['monkey_browser', 'monkeyai_browser']) {
    assert.equal(describeTool({ name: `mcp__${namespace}__browser_research`, title: 'browser_research', input: { queries: ['品牌'] } }).action, 'webSearch')
    assert.equal(describeTool({ name: `mcp__${namespace}__browser_builtin_open`, title: 'browser_builtin_open', input: { url: 'https://example.com/' } }).action, 'webFetch')
  }
})

test('MCP tool identity is independent of argument values and preserves the entire provider tool name', () => {
  const name = 'cs-1e4d5facb1b34f0f1bdf08f5d2__release__release__queryaudits'
  const call = { name: 'mcp__connector__' + name, title: '李昌志', input: { name: '李昌志', active: false } }
  assert.equal(describeTool(call).summary, name)
  assert.deepEqual(toolIdentity(call.name, new Map([['connector', '致用']])), { name, source: '致用' })
  assert.deepEqual(toolIdentity(call.name), { name, source: 'connector' })
  assert.deepEqual(toolIdentity(name), { name, source: '' })
  assert.deepEqual(toolInputPreview(call.input), { key: 'name', value: '李昌志' })
  for (const value of [false, 0, null, [], {}, '']) {
    assert.deepEqual(toolInputPreview({ original_key: value }), { key: 'original_key', value: JSON.stringify(value) })
  }
  assert.equal(toolInputPreview({}), undefined)
  assert.equal(toolInputPreview('{partial'), undefined)
})

test('read, search, and batch edit adapters preserve content and fall back on incomplete formats', () => {
  assert.deepEqual(readFileLines('41\t  const value = 1\n42\t\treturn value\n'), [
    { number: 41, text: '  const value = 1' },
    { number: 42, text: '\treturn value' },
  ])
  assert.equal(readFileLines('Error reading file: denied'), null)
  assert.equal(readFileLines('1\ta\n3\tb\n'), null)
  assert.equal(readFileLines('1\ta\n[truncated]'), null)
  assert.deepEqual(globFiles('src/a (draft).ts (42 bytes)\nsrc/b.ts (0 bytes)\n'), [
    { path: 'src/a (draft).ts', bytes: 42 },
    { path: 'src/b.ts', bytes: 0 },
  ])
  assert.equal(globFiles('src/a.ts (42 bytes)\n... more files'), null)
  assert.deepEqual(searchMatches('C:\\Work\\a.ts:12:const url = "https://a"\n'), [{ path: 'C:\\Work\\a.ts', line: 12, text: 'const url = "https://a"' }])
  assert.equal(searchMatches('src/a.ts:3:match\n--\ncontext'), null)
  assert.deepEqual(
    editReplacements({
      edits: [
        { old_string: 'a', new_string: 'b', replace_all: true },
        { old_string: 'delete me', new_string: '' },
      ],
    }),
    [
      { before: 'a', after: 'b', all: true },
      { before: 'delete me', after: '', all: false },
    ],
  )
  assert.deepEqual(editReplacements({ old_string: 'partial' }), [])
  const result = JSON.stringify({ agentId: 'a', content: 'Review complete', status: 'completed' })
  assert.equal(agentResult(result), 'Review complete')
  assert.equal(agentResult('{"agentId":"a"'), '{"agentId":"a"')
  assert.equal(agentResult('{"content":"a normal document"}'), '{"content":"a normal document"}')
})

test('both languages cover the same tool actions and parameter labels', () => {
  assert.deepEqual(Object.keys(zhCN.tools.actions).sort(), Object.keys(enUS.tools.actions).sort())
  assert.deepEqual(Object.keys(zhCN.tools.fields).sort(), Object.keys(enUS.tools.fields).sort())
  assert.equal(zhCN.tools.actions.glob, '查找文件')
  assert.equal(enUS.tools.actions.glob, 'Find files')
})
