import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { crc32, inflateRawSync } from 'node:zlib'
import type { ManagedResourceType } from '@monkeyai/protocol'
import { AgentApi } from './api.ts'
import { ResourceClient } from './resource-client.ts'
import { createSkillPackage, readSkillPackage } from '../store/skill-package.ts'

const owner = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  id = '33333333-3333-4333-8333-333333333333'
const detail = (extra: Record<string, unknown> = {}) => ({ id, name: 'Example', revision: 1, ownership_type: 'user', user: { id: owner, name: 'Owner' }, grants: [], ...extra })
const response = (value = detail()) => Response.json(value, { headers: { etag: `"${value.revision}"` } })
const client = () => new ResourceClient(new AgentApi('https://server.invalid', async () => 'oauth-token'), owner)

test('expert previews use the public manifest and return only display fields even for unavailable dependencies', async t => {
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    calls.push((options.method ?? 'GET') + ' ' + new URL(url).pathname)
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer oauth-token')
    return Response.json({ expert_id: id, name: 'Team expert', prompt: 'Review the changes', version: 'v1', available: false,
      rules: [{ id: 'rule', name: 'Policy', content: 'Explain findings', required: true, sha256: 'internal-version' }],
      skills: [{ id: 'skill', name: 'Reviewer', description: 'Review code', package_sha256: 'hash', download_path: '/package.zip' }],
      connectors: [{ id: 'connector', name: 'Repository', required: true, tool_allowlist: ['read'], tool_denylist: null, credentials: [{ name: 'Work', secret: 'private' }], mcp_gateway: { url: 'https://private.invalid' } }],
      issues: [{ code: 'authorization_required', blocking: true, connector_id: 'connector', internal: 'private' }], internal: 'private' })
  })
  const preview = await client().expertDetails(id.toUpperCase())
  assert.deepEqual(preview, { expert_id: id, name: 'Team expert', prompt: 'Review the changes', version: 'v1', available: false,
    rules: [{ id: 'rule', name: 'Policy', content: 'Explain findings', required: true }], skills: [{ id: 'skill', name: 'Reviewer', description: 'Review code' }],
    connectors: [{ id: 'connector', name: 'Repository', required: true, tool_allowlist: ['read'], tool_denylist: [] }],
    issues: [{ code: 'authorization_required', blocking: true, connector_id: 'connector' }] })
  assert.deepEqual(calls, [`GET /api/v1/experts/${id}/manifest`], 'preview must not read owner-only details or download packages')
  await assert.rejects(client().expertDetails('../private'), /Invalid resource or user ID/)
  assert.equal(calls.length, 1)
})

test('expert previews reject mismatched or malformed manifests and do not mask authorization errors', async t => {
  const base = { expert_id: id, prompt: '', version: 'v1', available: true, rules: [], skills: [], connectors: [], issues: [] }
  let response: unknown = base, status = 200
  t.mock.method(globalThis, 'fetch', async () => Response.json(response, { status }))
  for (const patch of [{ expert_id: other }, { prompt: null }, { rules: null }, { skills: [{}] }, { connectors: [{ id: 'c', name: 'Connection', required: true, tool_allowlist: 'read' }] }, { issues: [{}] }]) {
    response = { ...base, ...patch }
    await assert.rejects(client().expertDetails(id), /Invalid expert manifest/)
  }
  response = base
  status = 403
  await assert.rejects(client().expertDetails(id), /HTTP 403/)
  status = 200
  assert.equal((await client().expertDetails(id)).prompt, '', 'an empty but valid prompt remains distinguishable from a load failure')
  response = { ...base, skills: [{ id: 'skill', name: 'Reviewer' }], connectors: [{ id: 'connector', name: 'Repository' }] }
  const optional = await client().expertDetails(id)
  assert.deepEqual([optional.skills, optional.connectors], [[{ id: 'skill', name: 'Reviewer', description: '' }], [{ id: 'connector', name: 'Repository', required: false, tool_allowlist: [], tool_denylist: [] }]], 'optional fields left out by the server fall back to defaults')
})

test('OAuth authorization statuses added by the server later are passed through instead of failing the flow', async t => {
  let status: unknown = 'awaiting_consent'
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id, status, credential_id: null, expires_at: null }))
  assert.equal((await client().authorization(id)).status, 'awaiting_consent')
  for (status of [null, '', 7]) await assert.rejects(client().authorization(id), /Invalid authorization status/)
})

test('resource and credential details retain usable revisions behind a gzip proxy', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    const headers = new Headers(options.headers)
    if (options.method === 'PUT' || options.method === 'PATCH') assert.equal(headers.get('if-match'), '"1"')
    const value = url.includes('/credentials')
      ? { id: other, connector_id: id, revision: 1, name: 'Work', user: { id: owner, name: 'Owner' } }
      : detail()
    // The deployed proxy weakens the revision ETag when compressing its response.
    const etag = headers.get('accept-encoding') === 'identity' ? '"1"' : 'W/"1"'
    return Response.json(value, { headers: { etag } })
  })
  const api = client()
  assert.equal((await api.get('connector', id)).etag, '"1"')
  await api.save('connector', { name: 'Connection', url: 'https://mcp.invalid', authorization_mode: 'none' })
  await api.save('connector', { name: 'Renamed' }, id, '"1"')
  await api.createSkill({ name: 'example', description: 'Example', content: 'Instructions' })
  assert.equal((await api.credential(id, other)).etag, '"1"')
  await api.createCredential(id, { name: 'Work', http_headers: { Authorization: 'Bearer fixture' } })
  await api.updateCredential(id, other, { name: 'Renamed' }, '"1"')
  await assert.rejects(api.updateCredential(id, other, { name: 'Renamed' }, 'W/"1"'), /resource_revision_required/)
})

for (const [kind, path, input] of [
  ['rule', 'rules', { name: 'Rule', content: 'Be concise' }],
  ['skill', 'skills', { name: 'new-skill', content: 'Updated instructions' }],
  ['connector', 'connectors', { name: 'Connection', description: 'Test' }],
  ['expert', 'experts', { name: 'Expert', prompt: 'Review the project' }],
] as const) {
  test(`${kind} editing uses its resource ID, whitelists fields, and keeps the editor revision`, async (t) => {
    let item = detail(),
      writes = 0
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      assert.equal(url, `https://server.invalid/api/v1/${path}/${id}`)
      assert.equal(new Headers(options.headers).get('authorization'), 'Bearer oauth-token')
      if (!options.method || options.method === 'GET') return response(item)
      writes++
      assert.equal(options.method, 'PUT')
      const body = JSON.parse(options.body as string)
      assert.deepEqual(body, input)
      if (new Headers(options.headers).get('if-match') !== `"${item.revision}"`) return Response.json({ error: 'conflict' }, { status: 412 })
      item = { ...item, ...body, revision: item.revision + 1 }
      return response(item)
    })
    const api = client(),
      original = await api.get(kind, id)
    assert.equal(original.etag, '"1"')
    const updated = await api.save(kind, { ...input, grants: [{ user_id: other }], ownership_type: 'system' } as any, id, original.etag)
    assert.equal(updated.etag, '"2"')
    await assert.rejects(api.save(kind, input, id, original.etag), /HTTP 412/)
    assert.equal(item.revision, 2)
    assert.equal(writes, 2)
    await assert.rejects(api.save(kind, input, id), /resource_revision_required/)
    assert.equal(writes, 2)
  })
}

test('creation and deletion use the documented methods and require an acknowledged revision', async (t) => {
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    seen.push(`${options.method ?? 'GET'} ${new URL(url).pathname}`)
    if (options.method === 'POST') {
      assert.deepEqual(JSON.parse(options.body as string), { name: 'Rule', content: '' })
      assert.equal(new Headers(options.headers).has('if-match'), false)
      return response(detail({ name: 'Rule', content: '' }))
    }
    if (options.method === 'DELETE') {
      assert.equal(new Headers(options.headers).get('if-match'), '"1"')
      return new Response(null, { status: 204 })
    }
    return response()
  })
  const api = client(),
    created = await api.save('rule', { name: 'Rule', content: '' })
  await api.delete('rule', created.resource.id, created.etag)
  assert.deepEqual(seen, ['POST /api/v1/rules', `GET /api/v1/rules/${id}`, `DELETE /api/v1/rules/${id}`])
})

test('personal experts use UUID dependencies, preserve tool filters and omit unchanged fields on update', async (t) => {
  const provider = 'aaaaaaaa-0000-4000-8000-000000000001'
  const rule = 'bbbbbbbb-0000-4000-8000-000000000002'
  const skill = 'cccccccc-0000-4000-8000-000000000003'
  const input = {
    name: 'Review', prompt: 'Review the project', default_model_id: null,
    rule_ids: [rule], skill_ids: [skill],
    connectors: [{ connector_id: provider, required: false, tool_allowlist: ['read'], tool_denylist: ['delete'] }],
  }
  let item = { ...detail(), ...input }
  const writes: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    if (!options.method || options.method === 'GET') return response(item)
    const body = JSON.parse(options.body as string)
    writes.push(body)
    if (options.method === 'POST') assert.equal(new URL(url).pathname, '/api/v1/experts')
    else {
      assert.equal(new URL(url).pathname, `/api/v1/experts/${id}`)
      assert.equal(new Headers(options.headers).get('if-match'), '"1"')
    }
    item = { ...item, ...body }
    return response(item)
  })
  const api = client()
  await api.save('expert', {
    ...input, rule_ids: [rule.toUpperCase(), rule],
    connectors: [{ ...input.connectors[0], connector_id: provider.toUpperCase(), credential: 'must-not-be-sent' }],
    ownership_type: 'system', grants: [{ user_id: other }],
  } as any)
  assert.deepEqual(writes[0], input)
  await api.save('expert', { name: 'Renamed' }, id, '"1"')
  assert.deepEqual(writes[1], { name: 'Renamed' })
  assert.deepEqual(item.connectors, input.connectors)
  assert.deepEqual(item.rule_ids, input.rule_ids)
  assert.deepEqual(item.skill_ids, input.skill_ids)
})

test('invalid expert inputs and local expert IDs cannot reach the server', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return response() })
  const api = client()
  for (const extra of [
    { prompt: '' }, { default_model_id: 'local-model' }, { rule_ids: ['local-rule'] }, { skill_ids: 'not-an-array' },
    { connectors: [{ connector_id: other, required: 'yes' }] },
    { connectors: [{ connector_id: other, tool_allowlist: [false] }] },
    { connectors: [{ connector_id: other }, { connector_id: other }] },
  ]) await assert.rejects(api.save('expert', { name: 'Example', prompt: 'Instructions', ...extra } as any))
  await assert.rejects(api.save('expert', { name: 'Missing prompt' }))
  await assert.rejects(api.share('expert', 'local-expert', [other]))
  assert.equal(calls, 0)
})

test('system resources are read-only and removed resource types are rejected', async (t) => {
  const writes: string[] = []
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    requests++
    if (options.method && options.method !== 'GET') writes.push(options.method)
    return response(detail({ ownership_type: 'system', user: { id: other, name: 'Owner' } }))
  })
  const api = client()
  await assert.rejects(api.get('provider' as ManagedResourceType, id), /Invalid resource type/)
  for (const kind of ['rule', 'skill', 'connector', 'expert'] as ManagedResourceType[]) await assert.rejects(api.get(kind, id), /not owned/)
  await assert.rejects(api.delete('rule', id, '"1"'), /not owned/)
  await assert.rejects(api.share('skill', id, [other]), /not owned/)
  const beforeUnsupported = requests
  for (const kind of ['provider'] as const) {
    await assert.rejects(api.recipients(kind as 'skill', id), /cannot be shared/)
    await assert.rejects(api.share(kind as 'skill', id, [other]), /cannot be shared/)
    await assert.rejects(api.share(kind as 'skill', id, [other], true), /cannot be shared/)
  }
  assert.equal(requests, beforeUnsupported)
  assert.deepEqual(writes, [])
})

for (const kind of ['rule', 'skill', 'connector', 'expert'] as const) {
  test(`${kind} sharing reads and mutations do not require an editing ETag`, async (t) => {
    let etag: string | undefined
    const writes: string[] = []
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
      if (new URL(url).pathname === '/api/v1/resources/shares') {
        assert.equal(new Headers(options.headers).has('if-match'), false)
        writes.push(options.method!)
        return new Response(null, { status: 204 })
      }
      return Response.json(detail({ grants: [{ user_id: other, usage_requirement: 'optional' }] }), { headers: etag ? { etag } : {} })
    })
    const api = client()
    for (const value of [undefined, 'W/"1"', '"sha256:content"']) {
      etag = value
      assert.deepEqual(await api.recipients(kind, id), [{ id: other, name: other }])
      await api.share(kind, id, [other])
      await api.share(kind, id, [other], true)
      await assert.rejects(api.get(kind, id), /resource_revision_unavailable/, 'editing still requires a valid revision ETag')
      await assert.rejects(api.delete(kind, id, '"1"'), /resource_revision_unavailable/)
    }
    assert.deepEqual(writes, ['POST', 'DELETE', 'POST', 'DELETE', 'POST', 'DELETE'])
  })

  test(`${kind} sharing uses shared_users for names while grants remain authoritative`, async (t) => {
    const known = 'aaaaaaaa-0000-4000-8000-000000000001'
    const deleted = 'bbbbbbbb-0000-4000-8000-000000000002'
    t.mock.method(globalThis, 'fetch', async () => Response.json(detail({
      grants: [
        { user_id: known.toUpperCase(), usage_requirement: 'optional' },
        { user_id: known, usage_requirement: 'optional' },
        { user_id: deleted, usage_requirement: 'optional' },
        { user_id: owner, usage_requirement: 'optional' },
        { group_id: id, usage_requirement: 'optional' },
      ],
      shared_users: [
        { id: known.toUpperCase(), name: '共享用户', email: 'recipient@example.test', private_field: 'not-for-ui' },
        { id: other, name: 'No longer shared', email: 'stale@example.test' },
      ],
    })))
    assert.deepEqual(await client().recipients(kind, id), [
      { id: known, name: '共享用户', email: 'recipient@example.test' },
      { id: deleted, name: deleted },
    ])
  })

  test(`${kind} sharing without ETags still rejects unowned, mismatched and malformed resources`, async (t) => {
    let item: unknown
    let writes = 0
    t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit = {}) => {
      if (options.method && options.method !== 'GET') writes++
      return Response.json(item)
    })
    const api = client()
    for (const invalid of [
      detail({ user: { id: other, name: 'Owner' } }),
      detail({ ownership_type: 'system' }),
      detail({ id: other }),
      detail({ grants: null }),
      detail({ grants: [null] }),
      null,
    ]) {
      item = invalid
      await assert.rejects(api.recipients(kind, id))
      await assert.rejects(api.share(kind, id, [other]))
      await assert.rejects(api.share(kind, id, [other], true))
    }
    assert.equal(writes, 0)
  })

  test(`${kind} shares append and revoke explicit recipients without replacing other grants`, async (t) => {
    const writes: { method: string; body: unknown }[] = []
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      if (new URL(url).pathname === '/api/v1/resources/shares') {
        writes.push({ method: options.method!, body: JSON.parse(options.body as string) })
        return new Response(null, { status: 204 })
      }
      return response(
        detail({
          grants: [
            { user_id: other, usage_requirement: 'optional' },
            { user_id: other, usage_requirement: 'optional' },
            { group_id: id, usage_requirement: 'optional' },
          ],
        }),
      )
    })
    const api = client()
    assert.deepEqual(await api.recipients(kind, id), [{ id: other, name: other }])
    await api.share(kind, id, [other, other])
    await api.share(kind, id, [other], true)
    await assert.rejects(api.share(kind, id, [owner]), /yourself/)
    await assert.rejects(api.share(kind, id, []), /1–100/)
    await assert.rejects(api.share(kind, id, Array(101).fill(other)), /1–100/)
    await assert.rejects(api.share(kind, id, ['invalid']), /Invalid resource/)
    assert.deepEqual(
      writes,
      ['POST', 'DELETE'].map((method) => ({ method, body: { resources: [{ type: kind, id }], user_ids: [other] } })),
    )
  })
}

function manifestInZip(bytes: Buffer): string {
  assert.equal(bytes.readUInt32LE(0), 0x04034b50)
  const nameLength = bytes.readUInt16LE(26),
    size = bytes.readUInt32LE(18),
    start = 30 + nameLength + bytes.readUInt16LE(28)
  assert.equal(bytes.subarray(30, 30 + nameLength).toString(), 'SKILL.md')
  const text = inflateRawSync(bytes.subarray(start, start + size))
  assert.equal(bytes.readUInt32LE(14), crc32(text), 'ZIP CRC is verified independently of the package writer')
  assert.equal(bytes.readUInt32LE(22), text.length)
  return text.toString()
}

test('skill creation and replacement send real multipart ZIPs; manifest edits retain their own revision', async (t) => {
  const uploads: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (!options.method) return response()
    assert.ok(options.body instanceof FormData)
    assert.equal(new Headers(options.headers).has('content-type'), false, 'fetch must generate the multipart boundary')
    const request = new Request(url, options)
    assert.match(request.headers.get('content-type')!, /^multipart\/form-data; boundary=/)
    const form = await request.formData(),
      file = form.get('package') as File
    uploads.push(manifestInZip(Buffer.from(await file.arrayBuffer())))
    if (options.method === 'PUT') {
      assert.equal(new Headers(options.headers).get('if-match'), '"1"')
      assert.equal(new URL(url).pathname, `/api/v1/skills/${id}/package`)
    } else assert.equal(new URL(url).pathname, '/api/v1/skills')
    return response()
  })
  const api = client(),
    input = { name: 'sample-skill', description: 'A useful skill', content: '# Instructions\nRead the project first.' }
  await api.createSkill(input)
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skill-upload-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const archive = join(root, 'package.zip')
  writeFileSync(archive, createSkillPackage(input))
  await api.importSkill(archive, id, '"1"')
  assert.equal(uploads.length, 2)
  assert.ok(uploads.every((text) => text.includes('name: "sample-skill"') && text.includes(input.content)))
  await assert.rejects(api.importSkill(archive, id), /resource_revision_required/)
})

test('skill folders preserve attachments and imports enforce the server limits', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-skill-folder-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'SKILL.md'), '---\nname: skill\ndescription: text\n---\nContent')
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts', 'script.py'), 'print("hello")')
  assert.ok(readSkillPackage(root).includes(Buffer.from('scripts/script.py')))
  assert.throws(() => createSkillPackage({ name: '../bad', description: 'description', content: '' }), /Invalid skill/)
  assert.throws(() => createSkillPackage({ name: 'valid', description: '', content: '' }), /Invalid skill/)
  assert.throws(() => createSkillPackage({ name: 'valid', description: 'description', content: 'x'.repeat(512 * 1024) }), /512 KiB/)
  writeFileSync(join(root, 'bad.zip'), Buffer.alloc(20 * 1024 * 1024 + 1))
  assert.throws(() => readSkillPackage(join(root, 'bad.zip')), /20 MiB/)
})

test('credential IDs scope editing, discovery and OAuth, with independent revision locks', async t => {
  const writes: { method: string; path: string; body: any; etag: string | null }[] = []
  const metadata = { id: other, connector_id: id, user: { id: owner, name: 'Owner' }, name: 'Work', revision: 1, authorization_status: 'authorized', connection_status: 'unknown' }
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const path = new URL(url).pathname, method = options.method ?? 'GET', headers = new Headers(options.headers)
    assert.equal(headers.get('authorization'), 'Bearer oauth-token')
    if (method !== 'GET') writes.push({ method, path, body: options.body && JSON.parse(options.body as string), etag: headers.get('if-match') })
    if (path.endsWith('/test')) return Response.json({ connection_status: 'connected', tool_count: 2 })
    if (path.endsWith('/tools')) return Response.json({ items: [{ name: 'read', description: 'Read data' }] })
    if (path.endsWith('/oauth/authorizations')) return Response.json({ id, authorization_url: 'https://auth.invalid/authorize?state=fixture', expires_at: null })
    if (path.includes('/connector-authorizations/')) return Response.json({ id, status: 'succeeded', credential_id: other, expires_at: null })
    if (method === 'DELETE') return new Response(null, { status: 204 })
    if (method === 'GET' && path.endsWith('/credentials')) return Response.json({ items: [metadata] })
    return Response.json(metadata, { headers: { etag: '"1"' } })
  })
  const api = client()
  assert.equal((await api.credentials(id)).length, 1)
  const created = await api.createCredential(id, { name: 'Work', http_headers: { Authorization: 'Bearer upstream-secret' } })
  assert.equal(created.credential.id, other)
  const fetched = await api.credential(id, other)
  await api.updateCredential(id, other, { name: 'Personal' }, fetched.etag)
  assert.deepEqual(writes[1].body, { name: 'Personal' }, 'renaming keeps the existing secrets')
  await api.revokeCredential(id, other, fetched.etag)
  assert.equal(writes[0].path, `/api/v1/connectors/${id}/credentials`)
  assert.equal(writes[0].method, 'POST')
  assert.equal(writes[1].path, `/api/v1/connectors/${id}/credentials/${other}`)
  assert.equal(writes[1].method, 'PATCH')
  assert.equal(writes[1].etag, '"1"')
  assert.equal(writes[2].method, 'DELETE')
  assert.equal(writes[2].etag, '"1"')
  for (const http_headers of [{}, { Host: 'another.invalid' }, { Authorization: 'secret\nInjected: true' }, { 'mcp-session-id': 'forged' }, { Token: 'a', token: 'b' }, { Accept: 'json' }, { 'Content-Type': 'json' }] as Record<string, string>[]) await assert.rejects(api.createCredential(id, { name: 'Test', http_headers }), /Invalid authentication headers/)
  await assert.rejects(api.updateCredential(id, other, { name: 'Changed' }, ''), /resource_revision_required/)
  await assert.rejects(api.createCredential(id, { name: '', http_headers: { Token: 'secret' } }), /name is required/)
  assert.equal(writes.length, 3)
  assert.equal((await api.testConnector(id, other)).tool_count, 2)
  assert.equal(writes.at(-1)!.path, `/api/v1/connectors/${id}/credentials/${other}/test`)
  assert.equal((await api.tools(id, other))[0].name, 'read')
  await api.authorizeConnector(id, 'Work')
  assert.deepEqual(writes.at(-1)!.body, { name: 'Work' })
  await api.authorizeConnector(id, 'Work', other, '"1"')
  assert.equal(writes.at(-1)!.path, `/api/v1/connectors/${id}/credentials/${other}/oauth/authorizations`)
  assert.equal(writes.at(-1)!.etag, '"1"')
  assert.equal((await api.authorization(id)).status, 'succeeded')
})

test('connections directly submit URL and authentication configuration', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(new URL(url).pathname, '/api/v1/connectors')
    assert.deepEqual(JSON.parse(options.body as string), { name: 'Direct', url: 'https://mcp.invalid', authorization_mode: 'independent', authorization_method: 'http_header' })
    return response(detail())
  })
  await client().save('connector', { name: 'Direct', url: 'https://mcp.invalid', authorization_mode: 'independent', authorization_method: 'http_header' })
})
