import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { reconcileDraft, readDraftLinks } from '../src/features/sessions/skill-draft-links.ts'
import { skillChatDestination } from '../src/features/sessions/skill-chat-destination.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const dir = 'skill-drafts/meeting-check'
const file = { status: 'resolved', kind: 'file' }

test('同一工作区跨对话删除后，重开创建对话不会恢复入口或草稿卡', async t => {
  const scope = 'cross-session'
  const existing = new Set(['a', 'b', 'other'])
  const loader = createSourceLoader({
    '@/services/host': { windowTarget: () => undefined },
    '@/services/acp': {}, '@/services/acp/files': {},
    '@/services/acp/file-references': { clientFileReferences: { resolveCurrent: async (id: string, path: string, refresh: boolean) => {
      assert.equal(path, dir + '/SKILL.md'); assert.equal(refresh, true)
      return existing.has(id) ? file : { status: 'missing' }
    } } },
    '@monkeyai/ui/components/button': { Button: 'button' },
  })
  const { SessionSkillDrafts } = loader.load(loader.source('features/sessions/SessionSkillDrafts.tsx'))
  const el = document.createElement('div'), root = createRoot(el)
  t.after(async () => { await React.act(async () => root.unmount()) })
  const show = (session: string, operation: string) => React.act(async () => {
    const cwd = session === 'other' ? '/work/other' : '/work/one'
    root.render(React.createElement(SessionSkillDrafts, { key: session, cwd, session, account: scope,
      files: [{ path: cwd + '/' + dir + '/SKILL.md', operation, toolCallId: 't', messageId: 'm' }], onPrompt() {}, onImport() {} }))
  })
  await show('a', 'created'); assert.match(el.textContent!, /meeting-check/)
  await show('other', 'created'); assert.equal(readDraftLinks(scope).length, 2)
  existing.delete('a'); existing.delete('b')
  await show('b', 'deleted'); assert.deepEqual(readDraftLinks(scope).map(l => l.session), ['other'])
  await show('a', 'created'); assert.equal(el.textContent, '')
  assert.deepEqual(readDraftLinks(scope).map(l => l.workspace), ['/work/other'])
  existing.add('b'); await show('b', 'created'); assert.match(el.textContent!, /meeting-check/)
  assert.equal(readDraftLinks(scope).length, 2)
})

test('只编辑过流程的会话在原草稿删除后不显示旧卡片', async t => {
  let present = true
  const scope = 'flow-only', history = (name: string, operation: string) => [{ path: '/one/' + dir + '/' + name, operation, toolCallId: 't', messageId: 'm' }]
  const loader = createSourceLoader({
    '@/services/host': { windowTarget: () => undefined },
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/files': { clientFiles: { preview: async () => ({content: present ? '{"version":2,"routes":[{"id":"main","steps":[{"id":"review","transitions":{"manual":{"结束":"completed"}}}]}]}' : ''}) } },
    '@/services/acp/file-references': { clientFileReferences: { resolveCurrent: async () => present ? file : {status:'missing'} } },
    '@monkeyai/ui/components/button': { Button: 'button' },
  })
  const { SessionSkillDrafts } = loader.load(loader.source('features/sessions/SessionSkillDrafts.tsx'))
  const el = document.createElement('div'), root = createRoot(el)
  t.after(async () => { await React.act(async () => root.unmount()) })
  const visit = (session: string, files: ReturnType<typeof history>) => React.act(async () => {
    root.render(React.createElement(SessionSkillDrafts, {key:session, account:scope, cwd:'/one', session, files, onPrompt() {}, onImport() {}}))
  })
  await visit('a', history('SKILL.md', 'created'))
  await visit('b', history('workflow.json', 'updated')); assert.match(el.textContent!, /meeting-check/); assert.doesNotMatch(el.textContent!, /review/)
  assert.deepEqual(readDraftLinks(scope).map(l => l.session), ['a'])
  present = false
  await visit('a', [...history('SKILL.md', 'deleted'), ...history('workflow.json', 'deleted')])
  await visit('b', history('workflow.json', 'updated'))
  assert.equal(el.textContent, '')
  assert.deepEqual(readDraftLinks(scope), [])
})

test('断线和迟到的旧查询不能清除有效入口或恢复已删除的草稿', async () => {
  const scope = 'race', cwd = '/work', signal = new AbortController().signal
  const run = (probe: () => Promise<{status: string; kind?: string}>, token = signal) => reconcileDraft(scope, cwd, 's', dir, true, probe, token)
  await run(async () => file)
  await run(async () => { throw Error('断线') }); await run(async () => ({status: 'denied'}))
  assert.equal(readDraftLinks(scope).length, 1)
  let finish!: (value: typeof file) => void
  const older = run(() => new Promise(resolve => { finish = resolve }))
  await run(async () => ({status: 'missing'})); finish(file); await older
  assert.deepEqual(readDraftLinks(scope), [])
  const controller = new AbortController()
  const disposed = run(() => new Promise(resolve => { finish = resolve }), controller.signal)
  controller.abort(); finish(file); await disposed
  assert.deepEqual(readDraftLinks(scope), [])
})

test('没有工作目录的旧记录只能按原会话核对', async () => {
  const scope = 'migration', signal = new AbortController().signal
  window.localStorage.setItem('skill-draft-links.v1.' + scope, JSON.stringify(['a','other'].map(session => ({session, name:'meeting-check', dir}))))
  await reconcileDraft(scope, '/one', 'a', dir, true, async () => file, signal)
  await reconcileDraft(scope, '/one', 'b', dir, false, async () => ({status:'missing'}), signal)
  assert.deepEqual(readDraftLinks(scope).map(l => l.session), ['other'])
  await reconcileDraft(scope, '', 'other', dir, false, async () => ({status:'missing'}), signal)
  assert.equal(readDraftLinks(scope).length, 0)
})

test('首页和已有会话沿用目录；无关页面不带旧工作区进入首页', () => {
  for (const pathname of ['/', '/sessions/meeting']) {
    const {to, options} = skillChatDestination({pathname, search:'?settings=skills&keep=1', state:{cwd:'/pick', settingsOverlay:true}}, '核对')
    assert.equal(to.pathname, pathname); assert.equal(to.search, 'keep=1&compose=skill'); assert.deepEqual(options.state, {cwd:'/pick', skillScope:'核对'})
  }
  const fallback = skillChatDestination({pathname:'/sessions/creating/temp', search:'?settings=skills', state:{cwd:'/stale'}})
  assert.equal(fallback.to.pathname, '/'); assert.equal('cwd' in fallback.options.state, false)
})
