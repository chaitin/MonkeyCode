import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('withMediaToken keeps snapshot and publisher and leaves only one token', async () => {
  const loader = createSourceLoader({ '@/services/design': { designCall: async () => ({ url: '', expiresAt: '' }) } })
  const { withMediaToken } = loader.load(loader.source('features/sessions/design-resource-media.ts'))
  const once = withMediaToken('https://hub.example.com/api/design/catalog/previews/x/a.png?snapshot=current:abc&publisher_id=p1', 't1')
  const parsed = new URL(once)
  assert.equal(parsed.searchParams.getAll('token').length, 1)
  assert.equal(parsed.searchParams.get('token'), 't1')
  assert.equal(parsed.searchParams.get('snapshot'), 'current:abc')
  assert.equal(parsed.searchParams.get('publisher_id'), 'p1')
  const twice = new URL(withMediaToken(once, 't2'))
  assert.equal(twice.searchParams.getAll('token').length, 1)
  assert.equal(twice.searchParams.get('token'), 't2')
})

test('useDesignMedia appends a token once and retries a failed load exactly once', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const calls: Array<Record<string, unknown>> = []
  let attempt = 0
  const loader = createSourceLoader({
    '@/services/design': {
      designCall: async (_name: string, args: Record<string, unknown>) => {
        calls.push(args)
        attempt += 1
        return { url: `${String(args.url)}?token=t${attempt}`, expiresAt: '2030-01-01T00:00:00Z' }
      },
    },
  })
  const { useDesignMedia } = loader.load(loader.source('features/sessions/design-resource-media.ts'))
  const seen: Array<{ src?: string; failed: boolean }> = []
  function Probe() {
    const value = useDesignMedia('https://hub.example.com/x.png')
    seen.push({ src: value.src, failed: value.failed })
    React.useEffect(() => { if (value.src) value.retry() }, [value.src])
    return null
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(Probe)))
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  assert.equal(calls.length, 2)
  assert.equal(calls[0]?.refresh, false)
  assert.equal(calls[1]?.refresh, true)
  assert.match(seen.at(-1)?.src ?? '', /token=t2$/)
})

test('useDesignMedia does not re-tokenize an address that already carries one', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let calls = 0
  const loader = createSourceLoader({ '@/services/design': { designCall: async () => { calls += 1; return { url: '', expiresAt: '' } } } })
  const { useDesignMedia } = loader.load(loader.source('features/sessions/design-resource-media.ts'))
  function Probe() {
    const value = useDesignMedia('https://hub.example.com/x.png?token=ready')
    React.useEffect(() => { assert.equal(value.src, 'https://hub.example.com/x.png?token=ready') })
    return null
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(Probe)))
  assert.equal(calls, 0)
})
