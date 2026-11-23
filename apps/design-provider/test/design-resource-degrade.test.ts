// [INPUT]: 依赖设计会话入口、资源传输替身与临时工作区。
// [OUTPUT]: 验证空白画布和图片案例离线创建，内置与远程混选、离线清除和已选资源失败时的身份与原因。
// [POS]: 覆盖创建会话时目录鉴权、匿名探测与工作区写入的边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CapabilitySessionRequest, DesignCatalog, DesignTaskState } from '@monkeyai/protocol'
import { initializeDesignTask } from '../src/task/task.ts'
import { bundledDesignSystemRef, bundledStyleRef, createBundledResources } from '../src/catalog/bundled-resources.ts'
import { DesignCapability } from '../src/capability.ts'
import { createFixtureResources, designSystemRef, styleRef } from './resource-fixtures.ts'

import { startDesign } from './harness.ts'

const EXPERT_DIR = new URL('../../../packages/design-expert/', import.meta.url).pathname
const digest = `sha256:${'a'.repeat(64)}`

function workspace(t: TestContext): string {
  const cwd = mkdtempSync(join(tmpdir(), 'design-degrade-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return cwd
}

const selection = {
  designType: 'prototype' as const,
  designTypeSource: 'user' as const,
  templateRef: null,
  designSystemRef: designSystemRef('linear-app'),
  styleRef: styleRef('prototype-quiet-saas'),
  mediaModelId: null,
}

for (const kind of ['style', 'design-system'] as const) test(`已选 ${kind} 准备失败时拒绝创建，不清空选择`, async t => {
  const cwd = workspace(t)
  const resources = createFixtureResources()
  const failing = { ...resources, detail: async (...args: Parameters<typeof resources.detail>) => {
    if (args[1] === kind) throw new Error('design_unavailable')
    return resources.detail(...args)
  } }
  const before = structuredClone(selection)
  await assert.rejects(initializeDesignTask(cwd, 'strict', selection, undefined, undefined, failing), (error: { data?: { reason?: string; resourceKind?: string } }) => {
    assert.equal(error.data?.resourceKind, kind)
    assert.match(error.data?.reason ?? '', /准备失败.*design_unavailable/)
    return true
  })
  assert.deepEqual(selection, before)
  const root = join(cwd, '.monkeyai/design')
  if (existsSync(root)) for (const entry of readdirSync(root)) {
    assert.equal(existsSync(join(root, entry, 'canvas.json')), false)
    assert.equal(existsSync(join(root, entry, 'DESIGN_TASK.md')), false)
  }
})

test('没有资源客户端时拒绝已选资源，无选择时照常创建', async t => {
  const cwd = workspace(t)
  await assert.rejects(initializeDesignTask(cwd, 'missing-client', selection), (error: { data?: { reason?: string } }) => /design_resource_client_required/.test(error.data?.reason ?? ''))
  const state = await initializeDesignTask(cwd, 'no-selection', { ...selection, styleRef: null, designSystemRef: null })
  assert.ok(state.canvasId)
})

test('资源准备错误保留桥接返回的实际原因', async t => {
  const cwd = workspace(t)
  const failing = { ...createFixtureResources(), detail: async () => {
    throw Object.assign(new Error('Invalid request'), { data: { reason: 'design_unauthorized' } })
  } }
  await assert.rejects(initializeDesignTask(cwd, 'auth-failed', { ...selection, styleRef: null }, undefined, undefined, failing), (error: { data?: { reason?: string } }) => /设计系统.*design_unauthorized/.test(error.data?.reason ?? ''))
})

test('资源可用时正常物化并保留选择', async t => {
  const cwd = workspace(t)
  const state = await initializeDesignTask(cwd, 'normal', selection, undefined, undefined, createFixtureResources())
  assert.equal(state.styleRef?.id, 'prototype-quiet-saas')
  assert.equal(state.designSystemRef?.id, 'linear-app')
  const context = JSON.parse(readFileSync(join(cwd, state.localDesignPath, 'design-context.json'), 'utf8'))
  assert.equal(context.styleResources.files[0], 'STYLE.md')
  assert.ok(context.designSystemResources.files.length >= 1)
})

function capability(cwd: string, options: { configError?: string; resourceError?: string } = {}) {
  const logs: string[] = []
  const cap = new DesignCapability({
    version: 'test',
    expertDir: EXPERT_DIR,
    endpoint: () => null,
    log: line => logs.push(line),
    debug: null,
    request: async <T>(method: string): Promise<T> => {
      if (method === '_monkeyai/design/resources/config') {
        if (options.configError) throw Object.assign(new Error(options.configError), { data: { reason: options.configError } })
        return { schema_version: 1, respub: null, monkeyai: { base_url: 'https://demo.example.com/api/v1/design-resources', available: false, snapshot: null } } as T
      }
      if (method === '_monkeyai/session/workspace') return { cwd, capabilities: {} } as T
      return {} as T
    },
    resources: options.resourceError ? { ...createFixtureResources(), detail: async () => { throw new Error(options.resourceError) } } : createFixtureResources(),
  })
  return { cap, logs }
}

function request(cwd: string, payload: Record<string, unknown>): CapabilitySessionRequest {
  return { sessionId: 'degrade-session', phase: 'creating', cwd, payload, model: { supportsImages: true } } as unknown as CapabilitySessionRequest
}

function deniedCatalog(t: TestContext, imagesOnly: boolean) {
  const calls: string[] = []
  const cap = new DesignCapability({
    version: 'test', expertDir: EXPERT_DIR, imagesOnly, endpoint: () => null, debug: null, log: () => {},
    request: async method => {
      calls.push(method)
      assert.equal(method, '_monkeyai/design/resources/token')
      throw Object.assign(new Error('Invalid request'), { data: { reason: 'design_unauthorized' } })
    },
    fetch: async () => {
      calls.push('anonymous')
      throw new Error('Connect Timeout Error')
    },
  })
  t.after(() => cap.close())
  return { cap, calls }
}

const templateRef = { kind: 'template' as const, id: 'example', version: 'current:' + 'b'.repeat(64), digest }

for (const ref of [null, templateRef]) test(`独立设备创建图片任务跳过目录探测（${ref ? '引用案例' : '空白画布'}）`, async t => {
  const cwd = workspace(t)
  const { cap, calls } = deniedCatalog(t, true)
  const result = await cap.session(request(cwd, {
    designType: 'image', designTypeSource: 'user', initialArtifactType: 'poster',
    templateRef: ref, designSystemRef: null, mediaModelId: null,
  }))
  assert.deepEqual(calls, [])
  const dir = join(cwd, String(result.payload?.localDesignPath))
  const context = JSON.parse(readFileSync(join(dir, 'design-context.json'), 'utf8'))
  assert.equal(context.canvasId, result.payload?.canvasId)
  assert.deepEqual(context.templateRef, ref)
  assert.equal(context.templateResources, undefined)
  assert.ok(existsSync(join(dir, 'canvas.json')))
})

for (const [field, ref] of [
  ['templateRef', templateRef], ['styleRef', selection.styleRef], ['designSystemRef', selection.designSystemRef],
] as const) test(`目录拒绝授权且匿名源超时时，创建失败标明所选 ${ref.kind}`, async t => {
  const cwd = workspace(t)
  const { cap, calls } = deniedCatalog(t, false)
  await assert.rejects(cap.session(request(cwd, {
    ...selection, templateRef: null, styleRef: null, designSystemRef: null, [field]: ref,
  })), (error: { data?: { reason?: string; resourceKind?: string; resourceId?: string } }) => {
    assert.equal(error.data?.resourceKind, ref.kind)
    assert.equal(error.data?.resourceId, ref.id)
    assert.match(error.data?.reason ?? '', /design_unauthorized/)
    return true
  })
  assert.deepEqual(calls, ['_monkeyai/design/resources/token', 'anonymous'])
  assert.equal(existsSync(join(cwd, '.monkeyai/design')), false)
})

test('已选资源不可用时会话创建返回明确原因', async t => {
  const cwd = workspace(t)
  const { cap } = capability(cwd, { configError: 'design_unsupported', resourceError: 'design_unsupported' })
  await cap.start()
  t.after(() => cap.close())
  await assert.rejects(cap.session(request(cwd, selection)), (error: { data?: { reason?: string } }) => /设计风格.*准备失败.*design_unsupported/.test(error.data?.reason ?? ''))
})

test('已选模板不可用或版本变化时都拒绝创建', async t => {
  const cwd = workspace(t)
  const withTemplate = { ...selection, templateRef: { kind: 'template' as const, id: 'landing', version: 'current:' + 'b'.repeat(64), digest } }
  const unavailable = capability(cwd, { resourceError: 'design_unavailable' })
  await unavailable.cap.start()
  t.after(() => unavailable.cap.close())
  await assert.rejects(unavailable.cap.session(request(cwd, withTemplate)), (error: { data?: { reason?: string } }) => /所选模板.*准备失败.*design_unavailable/.test(error.data?.reason ?? ''))

  const stale = capability(cwd, { resourceError: 'resource_version_mismatch' })
  await stale.cap.start()
  t.after(() => stale.cap.close())
  await assert.rejects(stale.cap.session(request(cwd, withTemplate)), (error: { data?: { reason?: string } }) => /resource_version_mismatch/.test(String(error.data?.reason)))
})

test('调试配置不合法时降级为未启用，能力进程照常启动', async t => {
  const previous = { base: process.env.MONKEYAI_DESIGN_RESPUB_BASEURL, secret: process.env.MONKEYAI_DESIGN_RESPUB_JWT_SECRET }
  process.env.MONKEYAI_DESIGN_RESPUB_BASEURL = 'https://hub.example.com/api/design'
  delete process.env.MONKEYAI_DESIGN_RESPUB_JWT_SECRET
  t.after(() => {
    if (previous.base === undefined) delete process.env.MONKEYAI_DESIGN_RESPUB_BASEURL
    else process.env.MONKEYAI_DESIGN_RESPUB_BASEURL = previous.base
    if (previous.secret === undefined) delete process.env.MONKEYAI_DESIGN_RESPUB_JWT_SECRET
    else process.env.MONKEYAI_DESIGN_RESPUB_JWT_SECRET = previous.secret
  })
  const cwd = workspace(t)
  const logs: string[] = []
  const cap = new DesignCapability({
    version: 'test', expertDir: EXPERT_DIR, endpoint: () => null, log: line => logs.push(line), debug: undefined,
    request: async <T>() => ({}) as T,
  })
  await cap.start()
  t.after(() => cap.close())
  assert.ok(logs.some(line => line.includes('debug mode ignored')), logs.join('\n'))
  assert.equal(cap.manifest()?.id, 'design')
})

test('远程不可用时不能用内置资源静默替换已选远程资源', async t => {
  const cwd = workspace(t)
  const logs: string[] = []
  const cap = new DesignCapability({
    version: 'test', expertDir: EXPERT_DIR, endpoint: () => null, log: line => logs.push(line), debug: null,
    request: async <T>(method: string): Promise<T> => {
      if (method === '_monkeyai/design/resources/config') {
        return { schema_version: 1, respub: null, monkeyai: { base_url: 'https://demo.example.com/api/v1/design-resources', available: false, snapshot: null } } as T
      }
      if (method === '_monkeyai/session/workspace') return { cwd, capabilities: {} } as T
      return {} as T
    },
    // 远程两源都不可用：available 全 false 才会切到内置资源
    resources: { ...createFixtureResources(), available: async () => ({ respub: false, monkeyai: false }) },
  })
  await cap.start()
  t.after(() => cap.close())
  await assert.rejects(cap.session(request(cwd, selection)), (error: { data?: { reason?: string } }) => /准备失败/.test(error.data?.reason ?? ''))
  const result = await cap.session(request(cwd, { ...selection, styleRef: null, designSystemRef: null }))
  assert.ok(result.payload?.canvasId, '没有选择资源时仍可离线创建')
})

test('内置资源客户端可直接物化内置风格与系统', async t => {
  const cwd = workspace(t)
  const bundled = createBundledResources()
  const state = await initializeDesignTask(cwd, 'bundled', {
    designType: 'prototype', designTypeSource: 'user', templateRef: null,
    designSystemRef: bundledDesignSystemRef('apple')!, styleRef: bundledStyleRef('prototype-swiss-minimal')!, mediaModelId: null,
  }, undefined, undefined, bundled)
  assert.equal(state.styleRef?.id, 'prototype-swiss-minimal')
  const context = JSON.parse(readFileSync(join(cwd, state.localDesignPath, 'design-context.json'), 'utf8'))
  assert.match(context.styleResources.path, /resources\/styles\/prototype-swiss-minimal_[a-f0-9]{24}/)
  assert.deepEqual(context.designSystemResources.files.sort(), ['DESIGN.md', 'components.html', 'tokens.css'])
})

test('云端探测失败才请求 config；云端可用时不碰 config', async () => {
  const createClient = async (options: { cloudOk: boolean }) => {
    const calls: string[] = []
    const { createDesignResourceClient } = await import('../src/catalog/transport.ts')
    const client = createDesignResourceClient({
      request: async <T>(method: string): Promise<T> => {
        calls.push(method)
        if (method === '_monkeyai/design/resources/config') {
          return { schema_version: 1, respub: null, monkeyai: { base_url: 'https://demo.example.com/api/v1/design-resources', available: false, snapshot: null } } as T
        }
        return { token: 'server-token', expires_at: '2030-01-01T00:00:00Z' } as T
      },
      endpoint: () => ({ httpBase: 'http://127.0.0.1:1234', token: 'local' }),
      fetch: (async () => options.cloudOk
        ? new Response(JSON.stringify({ code: 0, data: { publisher_id: 'hub-pub', revision: 'a'.repeat(64), schema_version: 1, digest_schema: 'design-content-v1' } }), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response('', { status: 503 })) as typeof fetch,
    })
    return { client, calls }
  }

  const cloud = await createClient({ cloudOk: true })
  const snapshot = await cloud.client.snapshot('respub')
  assert.equal(snapshot.source.publisherId, 'hub-pub')
  assert.deepEqual(cloud.calls, ['_monkeyai/design/resources/token'], '云端可用时只申请 token，不请求 config')

  const offline = await createClient({ cloudOk: false })
  assert.deepEqual(await offline.client.available(), { respub: false, monkeyai: false })
  assert.ok(offline.calls.includes('_monkeyai/design/resources/config'), '探测失败后才读 config')
})

test('内置风格与远程设计系统逐项准备，断网后可清除系统或选择内置风格', async t => {
  const resources = createFixtureResources()
  const detail = resources.detail
  const reads: string[] = []
  resources.detail = async (...args) => { reads.push(args[2]); return detail(...args) }
  const f = await startDesign(t, { resources })
  const client = f.client('mixed-resources')
  await client.init()
  t.after(() => client.close())
  const localStyle = bundledStyleRef('prototype-swiss-minimal')!
  const sessionId = await client.newSession({ capabilities: { design: { ...selection, styleRef: localStyle } } })
  const state = await f.ui<DesignTaskState>('design_state', { sessionId })
  assert.deepEqual(state.styleRef, localStyle)
  assert.deepEqual(state.designSystemRef, selection.designSystemRef)
  assert.ok(reads.includes(selection.designSystemRef.id))
  assert.ok(!reads.includes(localStyle.id))
  const root = join(f.workspace, state.localDesignPath)
  const context = () => JSON.parse(readFileSync(join(root, 'design-context.json'), 'utf8'))
  const revision = context().revision ?? 0
  let probes = 0
  resources.available = async () => {
    probes++
    throw Object.assign(new Error('Invalid request'), { data: { reason: 'design_forbidden' } })
  }
  await f.ui('design_system_set', { sessionId, designSystemRef: null })
  await f.ui('design_style_decision', { sessionId, decision: 'selected', styleRef: localStyle })
  assert.equal(probes, 0)
  assert.equal(context().revision, revision + 2)
  assert.equal(context().designSystemResources, null)
  assert.equal(context().designSystemRef, null)
  assert.deepEqual(context().styleRef, localStyle)
  assert.ok(existsSync(join(root, context().styleResources.path, 'STYLE.md')))
  const catalog = await f.ui<DesignCatalog>('design_catalog', { resource: 'style' })
  assert.equal(catalog.resourceSource, 'bundled')
  assert.ok(catalog.styles?.some(item => item.ref.id === localStyle.id))
  const templates = await f.ui<DesignCatalog>('design_catalog', {})
  assert.equal(templates.error, 'design_forbidden')
  assert.equal(templates.templates.length, 0)
  assert.ok(templates.designSystems.length > 0)
})

test('远程发布者、版本或摘要不同的同名风格不能命中内置资源', async t => {
  const cwd = workspace(t)
  const { cap, calls } = deniedCatalog(t, false)
  const style = bundledStyleRef('prototype-swiss-minimal')!
  for (const change of [{ publisherId: 'pub-1' }, { version: 'release:remote' }, { digest }]) {
    await assert.rejects(cap.session(request(cwd, { ...selection, designSystemRef: null, styleRef: { ...style, ...change } })),
      (err: { data?: { reason?: string } }) => err.data?.reason?.includes('design_unauthorized') === true)
  }
  assert.deepEqual(calls, ['_monkeyai/design/resources/token', 'anonymous'])
  const result = await cap.session(request(cwd, { ...selection, styleRef: style, designSystemRef: bundledDesignSystemRef('apple') }))
  assert.ok(result.payload?.canvasId)
  assert.deepEqual(calls, ['_monkeyai/design/resources/token', 'anonymous'])
})
