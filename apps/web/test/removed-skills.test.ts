import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionResourceState } from '@monkeyai/protocol'
import { removedSkillsTitle, takeRemovedSkillsNotice } from '../src/features/settings/removed-skills.ts'

const t = (key: string, options?: Record<string, unknown>) => key + ' ' + JSON.stringify(options ?? {})
const state = (notice: string, at: number, names: (string | null)[]) => ({
  sessionId: 's', instance: 1, snapshot: null, updating: false, error: null, preferencesRevision: 1,
  preferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} },
  removedSkills: { notice, at, skills: names.map((name, i) => ({ id: 'skill/server/' + i, name })) },
}) as SessionResourceState

test('removed skills are named when every name is known and counted otherwise, never shown by ID', () => {
  assert.equal(removedSkillsTitle([{ id: 'skill/server/a', name: 'Release notes' }, { id: 'skill/server/b', name: 'Style guide' }], t, 'en'),
    t('capabilities.skills.removedNamed', { names: 'Release notes and Style guide' }))
  const counted = removedSkillsTitle([{ id: 'skill/server/a', name: 'Release notes' }, { id: 'skill/server/b', name: null }], t, 'en')
  assert.equal(counted, t('capabilities.skills.removedCount', { count: 2 }))
  assert.doesNotMatch(counted, /skill\/server/)
})

test('each removal is announced once and only while it is recent', () => {
  const now = 1_000_000
  assert.ok(takeRemovedSkillsNotice(state('first', now - 1000, ['A']), now))
  assert.equal(takeRemovedSkillsNotice(state('first', now - 1000, ['A']), now), undefined, 'a later state carrying the same notice does not repeat it')
  assert.equal(takeRemovedSkillsNotice(state('stale', now - 10 * 60_000, ['A']), now), undefined, 'reopening a conversation later does not replay an old removal')
  assert.equal(takeRemovedSkillsNotice(state('empty', now, []), now), undefined)
})
