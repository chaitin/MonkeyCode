/**
 * [INPUT]: 文件候选解析器、实际元数据协调器、可控 ACP 与时间。
 * [OUTPUT]: 验证路径语法及 PATH/模式排除、批次预算、缓存刷新、远程身份与迟到响应隔离。
 * [POS]: 聊天文件引用解析和服务边界回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { RuntimeEndpoint, WorkspaceReference, WorkspaceResolveRequest, WorkspaceResolveResult } from '@monkeyai/protocol'
import { MONKEYAI_METHODS } from '@monkeyai/protocol/methods'
import { fileBlockCandidates, fileCandidate } from '../src/shared/markdown/file-reference.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('reference syntax preserves platform paths and separates URL encoding from line positions', () => {
  for (const input of ['src/a.ts:12:3', 'src/a.ts#L12C3']) assert.deepEqual(fileCandidate(input, true), { path: 'src/a.ts', position: { line: 12, column: 3 } })
  assert.deepEqual(fileCandidate('src/a.ts#L3-L9'), { path: 'src/a.ts', position: { line: 3 } })
  assert.deepEqual(fileCandidate('C:\\project\\a.ts:4', true), { path: 'C:\\project\\a.ts', position: { line: 4 } })
  assert.deepEqual(fileCandidate('file:///C:/work/My%20File.ts#L4'), { path: 'file:///C:/work/My%20File.ts', position: { line: 4 } })
  assert.deepEqual(fileCandidate('docs/%E4%B8%AD%E6%96%87%20%231.md'), { path: 'docs/中文 #1.md' })
  assert.deepEqual(fileCandidate('docs/a%20b.md', true), { path: 'docs/a%20b.md' })
  assert.deepEqual(fileCandidate('docs/'), { path: 'docs/' })
  for (const raw of ['https://a.com/file.ts:3', 'mailto:a@a.com', 'javascript:alert(1)', 'data:text/plain,a', '#section', '//example.com/a', 'bad%xx']) assert.equal(fileCandidate(raw), null, raw)
})

test('inline inference accepts root filenames without guessing ambiguous matches and excludes commands', () => {
  for (const raw of ['cat src/a.ts', 'npm run build', './script.sh --arg', '$HOME/a.txt', 'src/a.ts | cat', 'src/a', '.pptx', '.zip', 'python3 make_ppt.py', 'pip install python-pptx']) assert.equal(fileCandidate(raw, true), null, raw)
  assert.deepEqual(fileCandidate('index.ts', true, ['a/index.ts', 'b/index.ts']), { path: 'index.ts' })
  assert.deepEqual(fileCandidate('index.ts:7', true, ['src/index.ts']), { path: 'index.ts', fallbackPath: 'src/index.ts', position: { line: 7 } })
  assert.deepEqual(fileCandidate('贪吃蛇-项目介绍.pptx', true), { path: '贪吃蛇-项目介绍.pptx' })
  assert.deepEqual(fileCandidate('Project overview.pptx', true), { path: 'Project overview.pptx' })
  assert.deepEqual(fileCandidate('README'), { path: 'README' })
  assert.deepEqual(fileCandidate('src/.env', true), { path: 'src/.env' })
  assert.deepEqual(fileCandidate('assets/my image.png', true), { path: 'assets/my image.png' })
  assert.equal(fileCandidate('目录/' + '中'.repeat(1400) + '.md', true), null)
})

test('inference excludes PATH lists, globs and shell expansions without breaking literal platform paths', () => {
  const expressions = [
    '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin', '/usr/bin:', '/usr/bin:./bin',
    'C:\\Windows;C:\\Program Files\\Go\\bin', '/project/a.ts:/project/b.ts:12',
    '/opt/*/bin', 'src/**/*.ts', 'src/file?.ts',
    '$HOME/.local/bin', '${HOME}/.local/bin', '%USERPROFILE%\\bin', '%ProgramFiles(x86)%\\Go\\bin',
  ]
  for (const raw of expressions) {
    assert.equal(fileCandidate(raw, true), null, raw)
    assert.equal(fileBlockCandidates(raw, 'text'), null, raw)
  }
  for (const raw of ['C:\\Program Files\\Go\\bin', 'C:/work/file.ts', String.raw`\\server\share\file.ts`, String.raw`\\?\C:\work\file.ts`, String.raw`\\?\UNC\server\share\file.ts`, 'file:///C:/work/file.ts', 'file://localhost/C:/work/file.ts', '~/project/file.ts']) {
    assert.deepEqual(fileCandidate(raw + ':12:3', true), { path: raw, position: { line: 12, column: 3 } })
  }
  // Explicit links may intentionally name files whose literal names resemble patterns.
  assert.deepEqual(fileCandidate('docs/literal%3F.md'), { path: 'docs/literal?.md' })
})

test('literal route names and percent-encoded file URIs reach verification without relying on file history', () => {
  const paths = [
    'app/[slug]/page.tsx', 'app/[...slug]/page.tsx', 'src/routes/posts.$postId.tsx',
    'src/routes/$postId/index.tsx', '$postId.tsx', 'docs/{draft}.md', 'outputs/report-2026-10-22T10:15:30.csv',
    'docs/a%20b%20c.md', 'file:///project/My%20First%20File.md', 'file:///project/%E4%B8%AD%E6%96%87.md',
  ]
  for (const path of paths) {
    assert.deepEqual(fileCandidate(path + ':12:3', true), { path, position: { line: 12, column: 3 } })
    assert.deepEqual(fileBlockCandidates(path, 'text')?.map(row => row.candidate), [{ path }])
  }
})

test('plaintext path blocks recognize literal directories but exclude mixed code and bound metadata work', () => {
  const paths = ['/Users/example/Application Support/project', 'C:\\Users\\example\\My Project', 'outputs/', '贪吃蛇-项目介绍.pptx']
  assert.deepEqual(fileBlockCandidates(paths.join('\n'), 'text')?.map(row => row.candidate?.path), paths)
  for (const language of ['', 'txt', 'plaintext', 'plain']) assert.ok(fileBlockCandidates('/project', language))
  for (const language of ['python', 'bash', 'json']) assert.equal(fileBlockCandidates('/project', language), null)
  for (const text of ['hello world', 'python3 make_ppt.py', '/project\nrun code here', 'output = "result.pptx"', '├── make_ppt.py', Array(33).fill('/project').join('\n')]) assert.equal(fileBlockCandidates(text, 'text'), null, text)
})

function fixture(t: TestContext) {
  const loader = createSourceLoader({})
  const { ClientFileReferences } = loader.load(loader.source('services/acp/file-references.ts')) as typeof import('../src/services/acp/file-references')
  let now = 0
  const calls: WorkspaceResolveRequest[] = []
  let reply = async (p: WorkspaceResolveRequest): Promise<WorkspaceResolveResult> => ({ sessionId: p.sessionId, items: p.paths.map(input => ({ input, status: 'resolved', kind: 'file', path: input })) })
  const agent = { request: async (method: string, p: WorkspaceResolveRequest) => { assert.equal(method, '_monkeyai/workspace/resolve'); calls.push(p); return reply(p) } } as unknown as ClientContext
  const files = new ClientFileReferences(() => now)
  files.attach(agent)
  t.after(() => files.detach())
  return { files, agent, calls, reply: (next: typeof reply) => { reply = next }, advance: (ms: number) => { now += ms } }
}

test('metadata batches deduplicate paths, limit each batch, and keep sessions separate', async t => {
  const f = fixture(t)
  const first = f.files.resolve(f.agent, 's', 'src/0.ts')
  assert.equal(first, f.files.resolve(f.agent, 's', 'src/0.ts'))
  const results = await Promise.all([first, ...Array.from({ length: 70 }, (_, i) => f.files.resolve(f.agent, 's', `src/${i}.ts`)), f.files.resolve(f.agent, 'other', 'src/0.ts')])
  assert.equal(results.length, 72)
  assert.equal(f.calls.length, 4)
  assert.ok(f.calls.every(call => call.paths.length <= 32))
  assert.equal(f.calls.filter(call => call.sessionId === 's').flatMap(call => call.paths).length, 70)
  assert.deepEqual(f.calls.at(-1), { sessionId: 'other', paths: ['src/0.ts'] })
})

test('click refresh bypasses positive cache; negative cache expires and session invalidation is scoped', async t => {
  const f = fixture(t)
  await f.files.resolve(f.agent, 's', 'a.ts')
  await f.files.resolve(f.agent, 's', 'a.ts')
  assert.equal(f.calls.length, 1)
  f.reply(async p => ({ sessionId: p.sessionId, items: p.paths.map(input => ({ input, status: 'missing' })) }))
  assert.equal((await f.files.resolve(f.agent, 's', 'a.ts', true)).status, 'missing')
  assert.equal(f.calls.length, 2)
  await f.files.resolve(f.agent, 's', 'a.ts')
  assert.equal(f.calls.length, 2)
  f.advance(2001)
  await f.files.resolve(f.agent, 's', 'a.ts')
  await f.files.resolve(f.agent, 'other', 'a.ts')
  f.files.invalidate('s')
  await f.files.resolve(f.agent, 'other', 'a.ts')
  assert.equal(f.calls.length, 4)
  await f.files.resolve(f.agent, 's', 'a.ts')
  assert.equal(f.calls.length, 5)
})

test('connection replacement rejects pending work and late responses never enter the new cache', async t => {
  const f = fixture(t)
  let finish!: (result: WorkspaceResolveResult) => void
  let started!: () => void
  const running = new Promise<void>(resolve => { started = resolve })
  f.reply(() => { started(); return new Promise(resolve => { finish = resolve }) })
  const pending = f.files.resolve(f.agent, 's', 'a.ts')
  const rejected = assert.rejects(pending, /device_target_changed/)
  await running
  f.files.attach(f.agent)
  await rejected
  finish({ sessionId: 's', items: [{ input: 'a.ts', status: 'resolved', path: 'a.ts', kind: 'file' }] })
  f.reply(async p => ({ sessionId: p.sessionId, items: [{ input: 'a.ts', status: 'missing' }] }))
  assert.equal((await f.files.resolve(f.agent, 's', 'a.ts')).status, 'missing')
  assert.equal(f.calls.length, 2)
})

for (const reason of ['session invalidation', 'click refresh']) test(`${reason} discards in-flight metadata and resolves waiters with a fresh check`, async t => {
  const f = fixture(t)
  let finish!: (result: WorkspaceResolveResult) => void
  let started!: () => void
  const running = new Promise<void>(resolve => { started = resolve })
  f.reply(() => { started(); return new Promise(resolve => { finish = resolve }) })
  const pending = f.files.resolve(f.agent, 's', 'new.txt')
  await running
  if (reason === 'session invalidation') f.files.invalidate('s')
  const refreshed = f.files.resolve(f.agent, 's', 'new.txt', reason === 'click refresh')
  f.reply(async p => ({ sessionId: p.sessionId, items: [{ input: 'new.txt', status: 'resolved', path: 'new.txt', kind: 'file' }] }))
  finish({ sessionId: 's', items: [{ input: 'new.txt', status: 'missing' }] })
  assert.equal((await pending).status, 'resolved')
  assert.equal((await refreshed).status, 'resolved')
  assert.equal(f.calls.length, 2)
})

test('remote metadata is accepted only for the requested device, session, and canonical path', async t => {
  const f = fixture(t)
  const target = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID(), transport: 'relay' as const, name: 'Execution device' }
  const endpoint: RuntimeEndpoint = { target, token: 'test', httpBase: 'https://control.example.test/' }
  const fileRef = { serverId: target.serverId, userId: target.userId, machineId: target.machineId, sessionId: 's', path: 'src/a.ts' }
  f.files.attach(f.agent, endpoint)
  let item: WorkspaceReference = { input: 'C:\\project\\src\\a.ts', status: 'resolved', path: 'src/a.ts', kind: 'file', fileRef }
  f.reply(async p => ({ sessionId: p.sessionId, items: [item] }))
  assert.deepEqual(await f.files.resolve(f.agent, 's', item.input), item)
  for (const change of [{ machineId: randomUUID() }, { sessionId: 'other' }, { path: 'other.ts' }]) {
    item = { ...item, fileRef: { ...fileRef, ...change } }
    await assert.rejects(f.files.resolve(f.agent, 's', item.input, true), /device_target_changed/)
  }
  item = { input: '.', status: 'resolved', kind: 'directory', path: '.' }
  assert.deepEqual(await f.files.resolve(f.agent, 's', '.'), item)
})

test('invalid batch responses fail as a whole and never populate a partial cache', async t => {
  const f = fixture(t)
  f.reply(async p => ({ sessionId: p.sessionId, items: [{ input: 'a.ts', status: 'resolved', path: 'a.ts', kind: 'file' }, { input: 'b.ts', status: 'resolved', path: '../outside', kind: 'file' }] }))
  const results = await Promise.allSettled(['a.ts', 'b.ts'].map(path => f.files.resolve(f.agent, 's', path)))
  assert.ok(results.every(result => result.status === 'rejected'))
  f.reply(async p => ({ sessionId: p.sessionId, items: [{ input: 'a.ts', status: 'missing' }] }))
  assert.equal((await f.files.resolve(f.agent, 's', 'a.ts')).status, 'missing')
})

test('protocol enforces item count and UTF-8 path budget before sending a request', () => {
  const params = MONKEYAI_METHODS.workspaceResolve.params
  assert.deepEqual(params({ sessionId: 's', paths: ['src/a.ts'] }), { sessionId: 's', paths: ['src/a.ts'] })
  for (const paths of [[], Array(33).fill('a.ts'), [''], ['a\n.ts'], ['中'.repeat(1400)]]) assert.throws(() => params({ sessionId: 's', paths }))
})

test('history references use only the attached connection and recover after reconnection', async t => {
  const f = fixture(t)
  f.files.detach()
  await assert.rejects(f.files.resolveCurrent('s', 'a.ts'), /runtime_unavailable/)
  assert.equal(f.calls.length, 0)
  f.files.attach(f.agent)
  assert.equal((await f.files.resolveCurrent('s', 'a.ts')).status, 'resolved')
})
