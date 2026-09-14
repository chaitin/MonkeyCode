import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ResourceOwnership } from '@monkeyai/protocol'
import { groupResources, resourceCategory } from '../src/features/settings/resources.ts'

test('ownership separates team, personal and incoming shares without treating recipients as owners', () => {
  const owner = 'current-user'
  const resources: (ResourceOwnership & { id: string; source?: string })[] = [
    { id: 'team', ownership_type: 'system' as const, user: { id: owner, name: 'Owner' } },
    { id: 'mine', ownership_type: 'user' as const, user: { id: owner, name: 'Owner' }, shared_users: [{ id: 'recipient', name: 'Recipient' }] },
    { id: 'incoming', ownership_type: 'user' as const, user: { id: 'another-user', name: 'Owner' }, source: 'server' },
    { id: 'builtin', origin: 'builtin' as const },
    { id: 'local', origin: 'local' as const },
  ]
  const grouped = groupResources(resources, owner)
  assert.deepEqual(grouped.team.map((r) => r.id), ['team', 'builtin'])
  assert.deepEqual(grouped.mine.map((r) => r.id), ['mine', 'local'])
  assert.deepEqual(grouped.shared.map((r) => r.id), ['incoming'])
  assert.equal(resources.length, Object.values(grouped).flat().length)
})

test('missing or changed identity never grants ownership of a server resource', () => {
  const resource = { ownership_type: 'user' as const, user: { id: 'first-user', name: 'Owner' }, source: 'mine' }
  assert.equal(resourceCategory(resource, 'first-user'), 'mine')
  assert.equal(resourceCategory(resource, 'second-user'), 'shared')
  assert.equal(resourceCategory(resource), 'shared')
  assert.equal(resourceCategory({ ownership_type: 'user' }), 'shared')
})

test('all three categories remain present for empty directories', () => {
  assert.deepEqual(groupResources([], 'current-user'), { team: [], mine: [], shared: [] })
  assert.equal(resourceCategory({ origin: 'builtin' }), 'team')
})
