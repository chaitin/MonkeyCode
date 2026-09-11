import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeResourceCatalog, type CatalogResource } from './resource-catalog.ts'
import { resourceFolder, resourceRoot } from './resource-paths.ts'

test('every resource catalog uses the same ownership fields and excludes executable config and secrets', t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-resource-catalog-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  for (const kind of ['models', 'rules', 'skills', 'experts', 'connectors'] as const) {
    const resources = (['team', 'mine', 'shared'] as const).map(scope => ({
      id: scope, name: scope, scope, origin: 'server' as const,
      ownership_type: scope === 'team' ? 'system' as const : 'user' as const,
      user: { id: scope === 'shared' ? 'colleague' : 'self', name: 'Owner' },
      path: resourceFolder(profile, kind, scope, scope), version: 'version-1',
      api_key: 'MODEL_SECRET', headers: { Authorization: 'MCP_SECRET' }, env: { TOKEN: 'ENV_SECRET' },
      manifest: { prompt: 'EXPERT_BODY' }, content: 'RULE_BODY', mcp_gateway: { url: 'https://secret.invalid' },
    }))
    resources.forEach(resource => mkdirSync(resource.path, { recursive: true }))
    writeResourceCatalog(profile, kind, resources, true)
    const text = readFileSync(join(resourceRoot(profile), kind, '.catalog.json'), 'utf8')
    assert.doesNotMatch(text, /MODEL_SECRET|MCP_SECRET|ENV_SECRET|EXPERT_BODY|RULE_BODY|secret\.invalid/)
    const catalog = JSON.parse(text)
    assert.equal(catalog.kind, kind)
    assert.deepEqual(new Set(catalog.resources.map((r: CatalogResource) => r.scope)), new Set(['team', 'mine', 'shared']))
    for (const resource of catalog.resources) {
      assert.equal(resource.origin, 'server')
      assert.equal(resource.path, `${kind}/${resource.scope === 'mine' ? 'user' : resource.scope}/${resource.id}`)
      assert.equal(resource.user.id, resource.scope === 'shared' ? 'colleague' : 'self')
    }
    const file = join(resourceRoot(profile), kind, '.catalog.json')
    const timestamp = statSync(file).mtimeMs
    writeResourceCatalog(profile, kind, resources, true)
    assert.equal(statSync(file).mtimeMs, timestamp, 'unchanged catalogs are not rewritten')
  }
})

test('cold catalogs retain relative package locations until refresh completes and remain account isolated', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-catalog-restart-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = join(root, 'one'), other = join(root, 'two')
  const path = resourceFolder(profile, 'skills', 'shared', 'review')
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'SKILL.md'), 'review')
  writeResourceCatalog(profile, 'skills', [{ id: 'review', name: 'Review', scope: 'shared', origin: 'server', path }], true)
  const local: CatalogResource = { id: 'local', name: 'Local', scope: 'mine', origin: 'local' }
  writeResourceCatalog(profile, 'skills', [local], false)
  const read = () => JSON.parse(readFileSync(join(resourceRoot(profile), 'skills', '.catalog.json'), 'utf8')).resources as CatalogResource[]
  assert.equal(read().find(r => r.id === 'review')?.path, 'skills/shared/review')
  assert.equal(read().length, 2)
  writeResourceCatalog(other, 'skills', [local], true)
  assert.equal(JSON.parse(readFileSync(join(resourceRoot(other), 'skills', '.catalog.json'), 'utf8')).resources.length, 1)
  writeResourceCatalog(profile, 'skills', [local], true)
  assert.deepEqual(read().map(r => r.id), ['local'], 'a confirmed catalog removes revoked resources from the inventory')
})
