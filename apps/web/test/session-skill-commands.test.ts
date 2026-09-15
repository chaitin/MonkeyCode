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
const names = (commands: { name: string }[]) => commands.map((c) => c.name)

test('skill commands come from the expert first, then enabled library skills with a real command name; case-insensitive name clashes are dropped', () => {
  const enabled = Object.fromEntries(config.resourceSkills.map((s) => [s.id, true]))
  assert.deepEqual(names(skillCommands(expert, enabled, config.resourceSkills)), ['review', 'alpha'], 'no command name, invalid names, broken skills, ambiguous Beta/beta and Review vs fixed review all fall away')
  assert.deepEqual(names(skillCommands(undefined, { a: true, b: true }, config.resourceSkills)), ['alpha', 'Beta'])
  assert.deepEqual(skillCommands(expert, {}, config.resourceSkills), [{ name: 'review', description: 'fixed review' }], 'missing preference means not enabled, matching how the runtime resolves /commands')
})

test('new sessions apply draft changes on top of defaults while existing sessions use the pushed per-session state', () => {
  assert.deepEqual(names(draftSkillCommands(config, 'reviewer', [])), ['review', 'alpha'], 'library skills default to enabled for a draft')
  assert.deepEqual(names(draftSkillCommands(config, 'reviewer', [{ kind: 'resource', id: 'a', enabled: false }])), ['review'])
  assert.deepEqual(draftSkillCommands(null, 'reviewer', []), [])

  const state: SessionResourceState = { sessionId: 's1', instance: 1, snapshot: null, updating: false, error: null, preferencesRevision: 3,
    preferences: { enabled: { b: true }, tool_states: {}, builtin_tools: {}, connector_bindings: {} },
    expert: { id: 'writer', name: 'Writer', description: '', skills: [{ id: 'fixed-write', name: 'write', description: 'fixed write' }] } }
  assert.deepEqual(names(sessionSkillCommands(config, state, 'reviewer')), ['write', 'Beta'], 'the session state wins over the expert id from the view')
  assert.deepEqual(names(sessionSkillCommands(config, undefined, 'reviewer')), ['review', 'alpha'], 'before the state arrives the defaults for the view expert are used')
  assert.deepEqual(sessionSkillCommands(null, state, 'reviewer'), [])
})
