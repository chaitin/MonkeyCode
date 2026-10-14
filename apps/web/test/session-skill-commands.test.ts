import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ExpertSummary, SessionResourceState } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({})
const { draftSkillCommands, sessionSkillCommands, skillCommands } = loader.load(loader.source('widgets/capabilities/capability-choices.ts'))

const skill = (id: string, commandName: string | undefined, extra: Record<string, unknown> = {}) => ({ id, name: id, description: 'about ' + id, version: '1', enabled: true, commandName, ...extra })
const expert: ExpertSummary = { id: 'reviewer', name: 'Reviewer', description: '', skills: [{ id: 'fixed-review', name: 'review', description: 'fixed review' }, { id: 'hidden', name: 'internal', description: '', invokable: false }] }
const config = {
  viewRevision: 1,
  expertSummaries: [expert],
  resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} },
  resourceSkills: [skill('a', 'alpha'), skill('b', 'Beta'), skill('c', 'beta'), skill('d', undefined), skill('e', 'bad name'), skill('f', 'broken', { error: 'missing files' }), skill('g', 'Review'), skill('fixed-review', 'review-cmd')],
  resourceRules: [], mcp: [], server: { connectors: [] },
}
/** 没启用的技能带 enableId，写成 name+id 方便一眼看出哪些要先启用 */
const listed = (commands: { name: string; enableId?: string }[]) => commands.map((c) => c.enableId ? `${c.name}+${c.enableId}` : c.name)

test('skill commands come from the expert first, then enabled library skills with a real command name; case-insensitive name clashes are dropped', () => {
  const enabled = Object.fromEntries(config.resourceSkills.map((s) => [s.id, true]))
  assert.deepEqual(listed(skillCommands(expert, enabled, config.resourceSkills)), ['review', 'alpha'], 'no command name, invalid names, broken skills, ambiguous Beta/beta and Review vs fixed review all fall away')
  assert.deepEqual(listed(skillCommands(undefined, { a: true, b: true }, config.resourceSkills)), ['alpha', 'Beta', 'Review+g', 'review-cmd+fixed-review'],
    'skills not enabled follow with the id to enable; beta would clash with the enabled Beta once enabled, so it stays out')
  assert.deepEqual(skillCommands(expert, {}, config.resourceSkills), [{ name: 'review', description: 'fixed review' }, { name: 'alpha', description: 'about a', title: 'a', enableId: 'a' }],
    'missing preference means not enabled, matching how the runtime resolves /commands; ambiguous Beta/beta and Review vs fixed review are still dropped')
})

test('team skills that are not downloaded are listed by catalog name and resolved on choice; explicit non-invokable ones are not', () => {
  const server = (id: string, extra: Record<string, unknown> = {}) => ({ id, resourceId: 'skill/server/' + id, name: 'Team ' + id, description: 'about ' + id, required: false, version: '1', updated_at: '', ready: false, tags: [], ...extra })
  const catalog = { ...config, server: { connectors: [], skills: [
    server('notes'),
    server('hidden', { invokable: false }),
    server('named', { command_name: 'named-cmd', invokable: true }),
    server('a'),
  ] }, resourceSkills: [...config.resourceSkills, skill('skill/server/a', 'already-here')] }
  assert.deepEqual(listed(draftSkillCommands(catalog, '', [{ kind: 'resource', id: 'skill/server/notes', enabled: true }])).slice(-3),
    ['already-here+skill/server/a', 'named-cmd+skill/server/named', 'Team notes'], 'a downloaded copy wins over the catalog entry, and an enabled undownloaded skill only needs resolving')
  const pending = draftSkillCommands(catalog, '', []).filter((c: { resolveId?: string }) => c.resolveId)
  assert.deepEqual(pending, [{ name: 'Team notes', description: 'about notes', resolveId: 'skill/server/notes', enableId: 'skill/server/notes' }],
    'catalog entries without a command name are resolved by downloading; explicit invokable: false stays out')
})

test('new sessions apply draft changes on top of defaults while existing sessions use the pushed per-session state', () => {
  assert.deepEqual(listed(draftSkillCommands(config, 'reviewer', [])), ['review', 'alpha+a'], 'catalog skills without a selection are offered for enabling')
  assert.deepEqual(listed(draftSkillCommands(config, 'reviewer', [{ kind: 'resource', id: 'a', enabled: true }])), ['review', 'alpha'])
  assert.deepEqual(listed(draftSkillCommands(config, 'reviewer', [{ kind: 'resource', id: 'a', enabled: false }])), ['review', 'alpha+a'], 'an explicit opt-out can be reversed from the / menu')
  assert.deepEqual(draftSkillCommands(null, 'reviewer', []), [])

  const state: SessionResourceState = { sessionId: 's1', instance: 1, snapshot: null, updating: false, error: null, preferencesRevision: 3,
    preferences: { enabled: { b: true }, tool_states: {}, builtin_tools: {}, connector_bindings: {} },
    expert: { id: 'writer', name: 'Writer', description: '', skills: [{ id: 'fixed-write', name: 'write', description: 'fixed write' }] } }
  assert.deepEqual(listed(sessionSkillCommands(config, state, 'reviewer')), ['write', 'Beta', 'alpha+a', 'Review+g', 'review-cmd+fixed-review'], 'the session state wins over the expert id from the view')
  assert.deepEqual(listed(sessionSkillCommands(config, undefined, 'reviewer')), ['review', 'alpha+a'], 'before the state arrives only explicit defaults and the view expert are used')
  assert.deepEqual(sessionSkillCommands(null, state, 'reviewer'), [])
})
