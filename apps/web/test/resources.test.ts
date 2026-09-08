import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupResources, resourceCategory } from '../src/features/settings/resources.ts'

test('ownership separates team, personal and incoming shares without treating recipients as owners', () => {
  const owner = 'current-user'
  const resources = [
    { id: 'team', ownership_type: 'system' as const, owner_user_id: owner },
    { id: 'mine', ownership_type: 'user' as const, owner_user_id: owner, shared_users: [{ id: 'recipient' }] },
    { id: 'incoming', ownership_type: 'user' as const, owner_user_id: 'another-user', source: 'server' },
    { id: 'builtin', source: 'builtin' },
    { id: 'local', source: 'user' },
    { id: 'legacy', source: 'server' },
  ]
  const grouped = groupResources(resources, owner)
  assert.deepEqual(grouped.team.map((r) => r.id), ['team', 'builtin', 'legacy'])
  assert.deepEqual(grouped.mine.map((r) => r.id), ['mine', 'local'])
  assert.deepEqual(grouped.shared.map((r) => r.id), ['incoming'])
  assert.equal(resources.length, Object.values(grouped).flat().length)
})

test('missing or changed identity never grants ownership of a server resource', () => {
  const resource = { ownership_type: 'user' as const, owner_user_id: 'first-user', source: 'mine' }
  assert.equal(resourceCategory(resource, 'first-user'), 'mine')
  assert.equal(resourceCategory(resource, 'second-user'), 'shared')
  assert.equal(resourceCategory(resource), 'shared')
  assert.equal(resourceCategory({ ownership_type: 'user' }), 'shared')
})

test('all three categories remain present for empty directories', () => {
  assert.deepEqual(groupResources([], 'current-user'), { team: [], mine: [], shared: [] })
  assert.equal(resourceCategory({ source: 'system' }), 'team')
  assert.equal(resourceCategory({ source: 'shared' }), 'shared')
})
