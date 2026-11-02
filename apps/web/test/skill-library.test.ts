/**
 * [INPUT]: 依赖技能目录纯查询函数、默认启用状态与可选排序快照。
 * [OUTPUT]: 验证分类、自然排序、搜索、标签及实时默认筛选与固定排序的分离。
 * [POS]: 技能索引与查询的单元回归；真实列表交互由资源浏览器回归覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

// 技能库经 @/ 别名引用多语言工具，用源码加载器解析
const loader = createSourceLoader({})
const { emptySkillQuery, indexSkills, querySkills, UNTAGGED } = loader.load(loader.source('features/settings/skill-library.ts')) as typeof import('../src/features/settings/skill-library.ts')

function fixture(count = 5000) {
  return indexSkills({ skills: [{ id: 'skill/local/local', name: 'Local', description: 'Local notes' }], server: { skills: Array.from({ length: count }, (_, i) => ({
    id: String(i), resourceId: 'skill/server/' + i, name: 'skill' + (i + 1), description: i % 2 ? 'Design dashboard' : 'Review code', ready: true, version: 'hash',
    ownership_type: i % 3 ? 'system' : 'user', user: { id: i % 2 ? 'other' : 'self', name: 'Owner' },
    tags: i % 10 ? [{ id: i % 2 ? 'design' : 'code', name: i % 2 ? 'Design' : 'Code' }] : [],
  })) } } as any, 'self')
}

test('large skill libraries use stable natural ordering within their categories', () => {
  const entries = fixture()
  assert.equal(entries.length, 5001)
  assert.deepEqual(entries.slice(1, 4).map(s => s.name), ['skill1', 'skill2', 'skill3'])
  const team = querySkills(entries, emptySkillQuery()).entries
  assert.ok(team.length > 0)
  assert.ok(team.every(skill => skill.category === 'team'))
  assert.deepEqual(team.slice(0, 3).map(skill => skill.name), ['skill2', 'skill3', 'skill5'])
})

test('search relevance, multiple tag OR and other filter AND preserve all resource identities', () => {
  const entries = fixture(100)
  const query = { ...emptySkillQuery('shared'), text: 'SKILL10' }
  assert.equal(querySkills(entries, query).entries[0].name, 'skill10')
  const matched = querySkills(entries, { ...emptySkillQuery(), tags: ['design', 'code'], text: 'review code' })
  assert.ok(matched.entries.length > 0)
  assert.ok(matched.entries.every(s => s.category === 'team' && s.description === 'Review code' && s.tags.length > 0))
  const untagged = querySkills(entries, { ...emptySkillQuery(), tags: [UNTAGGED] }).entries
  assert.ok(untagged.length > 0)
  assert.ok(untagged.every(skill => skill.category === 'team' && !skill.tags.length))
  for (const category of ['mine', 'shared'] as const) {
    const personal = querySkills(entries, { ...emptySkillQuery(category), tags: ['obsolete-team-tag'] })
    assert.deepEqual(personal.entries, entries.filter(skill => skill.category === category), 'hidden team tags must not filter personal skills')
    assert.deepEqual(personal.tags, [])
    assert.equal(personal.untagged, 0)
    assert.ok(personal.entries.every(skill => !skill.tags.length && !skill.search.tags))
  }
})

test('tag facets retain zero-count selections and category ordering', () => {
  const entries = fixture(50)
  const result = querySkills(entries, { ...emptySkillQuery(), text: 'no match', tags: ['code'] })
  assert.deepEqual(result.tags, [{ id: 'code', name: 'Code', count: 0 }])
  const team = entries.filter(s => s.category === 'team')
  assert.deepEqual(querySkills(entries, emptySkillQuery()).entries, team)
})

test('new-conversation defaults sort first without hiding skills or overriding search relevance', () => {
  const entries = fixture()
  const team = querySkills(entries, emptySkillQuery())
  const last = team.entries.at(-1)!
  const defaults = { [last.id]: true, 'skill/server/19': true }
  const ordered = querySkills(entries, emptySkillQuery(), defaults)
  assert.deepEqual(ordered.entries.slice(0, 2).map(skill => skill.id), ['skill/server/19', last.id])
  assert.equal(ordered.entries.length, team.entries.length)
  assert.deepEqual(ordered.tags, team.tags, 'default choices do not change tag counts')
  assert.deepEqual(querySkills(entries, { ...emptySkillQuery(), text: 'skill2' }, defaults).entries.slice(0, 2).map(skill => skill.name), ['skill2', 'skill20'])
  assert.deepEqual(querySkills(entries, emptySkillQuery(), { [last.id]: false }).entries, team.entries)
})

test('only-default filtering combines with category, search and tags and requires an explicit default', () => {
  const entries = fixture(50)
  const defaults = { 'skill/server/1': true, 'skill/server/2': true, 'skill/server/3': true, 'skill/local/local': true, 'skill/server/4': false }
  const query = { ...emptySkillQuery(), defaultOnly: true }
  assert.deepEqual(querySkills(entries, query, defaults).entries.map(skill => skill.id), ['skill/server/1', 'skill/server/2'])
  const matched = querySkills(entries, { ...query, text: 'review', tags: ['code'] }, defaults)
  assert.deepEqual(matched.entries.map(skill => skill.id), ['skill/server/2'])
  assert.deepEqual(matched.tags, [{ id: 'code', name: 'Code', count: 1 }])
  assert.deepEqual(querySkills(entries, { ...query, tags: ['design'], text: 'review' }, defaults).entries, [])
  assert.deepEqual(querySkills(entries, { ...query, source: 'shared' }, defaults).entries.map(skill => skill.id), ['skill/server/3'])
  assert.deepEqual(querySkills(entries, { ...query, source: 'mine' }, defaults).entries.map(skill => skill.id), ['skill/local/local'])
  assert.deepEqual(querySkills(entries, query).entries, [])
})

test('a visit can keep its default order while default-only filtering uses newly saved choices', () => {
  const entries = fixture(50)
  const team = querySkills(entries, emptySkillQuery()).entries
  const first = team[0]!, last = team.at(-1)!
  const before = { [last.id]: true }
  const order = new Map(entries.map(entry => [entry.id, before[entry.id] === true]))
  const changed = { [first.id]: true, [last.id]: false }
  assert.deepEqual(querySkills(entries, emptySkillQuery(), changed, order).entries,
    querySkills(entries, emptySkillQuery(), before).entries)
  assert.deepEqual(querySkills(entries, { ...emptySkillQuery(), defaultOnly: true }, changed, order).entries, [first])
  assert.equal(querySkills(entries, emptySkillQuery(), changed).entries[0], first, '重开使用新默认值排序')
})
