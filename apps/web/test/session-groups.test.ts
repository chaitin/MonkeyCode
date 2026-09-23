import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionSummary } from '../src/features/sessions/types.ts'
import { groupSessions, projectTasks, splitByProject } from '../src/features/sessions/session-groups.ts'

// 分组按本地日期算：以本地零点为基准取时间点，任何时区下结果一致
const start = new Date(2026, 8, 16, 0, 0, 0).getTime()
const hour = 60 * 60 * 1000
const day = 24 * hour
const now = start + 12 * hour
const at = (offset: number) => new Date(start + offset).toISOString()
const session = (id: string, updated: number, extra: Partial<SessionSummary> = {}): SessionSummary => ({ id, cwd: '/w', title: id, status: 'idle', updatedAt: at(updated), ...extra })

const sessions: SessionSummary[] = [
  session('a', 1 * hour, { pinned: true }),
  session('f', 2 * hour, { pinned: true, projectId: 'p' }),
  session('i', 3 * hour),
  session('h', 4 * hour, { projectId: 'p' }),
  session('b', -1 * hour, { projectId: 'p' }),
  session('c', -3 * day),
  session('j', -10 * day),
  session('d', -10 * day, { archivedAt: at(10 * hour) }),
  session('e', 5 * hour, { archivedAt: at(2 * hour) }),
  session('g', 6 * hour, { pinned: true, archivedAt: at(11 * hour) }),
]
const ids = (items: SessionSummary[]) => items.map((s) => s.id)

test('pinned sessions lead regardless of project, archived ones trail by archive time, and the rest bucket by recency', () => {
  const groups = groupSessions(sessions, (s) => s.projectId === 'p', now)
  assert.deepEqual(ids(groups.pinned), ['f', 'a'], 'pinned sessions are sorted by recent activity, project or not')
  assert.deepEqual(groups.time.map((g) => [g.key, ids(g.items)]), [['today', ['i']], ['week', ['c']], ['older', ['j']]], 'project, pinned and archived sessions stay out of the time buckets')
  assert.deepEqual(ids(groups.archived), ['g', 'd', 'e'], 'archiving wins over pinning and orders by archive time')
})

test('project task lists exclude pinned and archived sessions and sort by recent activity', () => {
  assert.deepEqual(ids(projectTasks(sessions, 'p')), ['h', 'b'])
  assert.deepEqual(projectTasks(sessions, 'other'), [])
})

test('a project orders its tasks by the time and direction it remembers', () => {
  // 建立顺序和活动顺序相反：两种时间各排出各的结果，不会互相冒充
  const tasks = [
    session('old-busy', 5 * hour, { projectId: 'p', createdAt: at(-5 * day) }),
    session('new-quiet', -2 * hour, { projectId: 'p', createdAt: at(-1 * hour) }),
    session('middle', 1 * hour, { projectId: 'p', createdAt: at(-2 * day) }),
  ]
  assert.deepEqual(ids(projectTasks(tasks, 'p')), ['old-busy', 'middle', 'new-quiet'], '不传排序方式时还是最近活动在前')
  assert.deepEqual(ids(projectTasks(tasks, 'p', 'updated-desc')), ['old-busy', 'middle', 'new-quiet'])
  assert.deepEqual(ids(projectTasks(tasks, 'p', 'updated-asc')), ['new-quiet', 'middle', 'old-busy'])
  assert.deepEqual(ids(projectTasks(tasks, 'p', 'created-desc')), ['new-quiet', 'middle', 'old-busy'])
  assert.deepEqual(ids(projectTasks(tasks, 'p', 'created-asc')), ['old-busy', 'middle', 'new-quiet'])
  // 旧运行时不带创建时间，按创建时间排也不能乱序抖动：没有的排在最后，彼此按 id 定序
  const mixed = [session('z', 0, { projectId: 'p' }), session('a', 0, { projectId: 'p' }), session('dated', 0, { projectId: 'p', createdAt: at(-1 * day) })]
  assert.deepEqual(ids(projectTasks(mixed, 'p', 'created-desc')), ['dated', 'a', 'z'])
  assert.deepEqual(ids(projectTasks(mixed, 'p', 'created-asc')), ['a', 'z', 'dated'])
})

test('time buckets follow the local day boundary and unparsable timestamps fall to the end', () => {
  const groups = groupSessions([session('late', -1), session('early', 0), session('bad', 0, { updatedAt: 'nonsense' })], () => false, now)
  assert.deepEqual(groups.time.map((g) => [g.key, ids(g.items)]), [['today', ['early']], ['yesterday', ['late']], ['older', ['bad']]])
})

test('global groups fold project sessions into folders ordered by first appearance and keep the rest loose', () => {
  const projects = [{ id: 'p', name: 'P' }, { id: 'q', name: 'Q' }]
  const items = [session('x', 0), session('y', 0, { projectId: 'q' }), session('z', 0, { projectId: 'p' }), session('w', 0, { projectId: 'q' }), session('v', 0, { projectId: 'gone' })]
  const tree = splitByProject(items, projects)
  assert.deepEqual(tree.folders.map((f) => [f.project.id, ids(f.items)]), [['q', ['y', 'w']], ['p', ['z']]])
  assert.deepEqual(ids(tree.loose), ['x', 'v'], 'sessions of deleted projects are listed loose')
})

test('sub-agent child sessions never enter the sidebar groups or project task lists', () => {
  const child = session('child', 7 * hour, { projectId: 'p', parent: { sessionId: 'h', toolCallId: 'tc' }, agent: { type: 'explore', description: '查找引用' } })
  const pinnedChild = session('pinned-child', 8 * hour, { pinned: true, parent: { sessionId: 'a', toolCallId: 'tc2' } })
  const groups = groupSessions([...sessions, child, pinnedChild], (s) => s.projectId === 'p', now)
  const all = [...groups.pinned, ...groups.time.flatMap((g) => g.items), ...groups.archived]
  assert.equal(all.some((s) => s.parent), false, 'children stay out of every group, pinned or not')
  assert.equal(projectTasks([...sessions, child], 'p').some((s) => s.id === 'child'), false)
})
