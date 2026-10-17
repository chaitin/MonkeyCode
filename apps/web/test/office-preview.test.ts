import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const scope = { accountId: 'account', sessionId: 'session' }
const url = 'http://127.0.0.1:9000/p/abc123?t=token'

test('office preview creates a session, hands the url to the viewport, and revokes on unmount', async () => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const created: Array<[unknown, string]> = []
  const revoked: string[] = []
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@monkeyai/ui/components/button': { Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => React.createElement('button', { onClick }, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/services/host': { windowTarget: () => null, host: { kind: 'electron', officePreview: {
      create: async (value: unknown, path: string) => { created.push([value, path]); return { id: 'abc123', url } },
      revoke: async (value: string) => { revoked.push(value) },
    } } },
    './OfficePreviewViewport': { OfficePreviewViewport: ({ url }: { url: string }) => React.createElement('div', { 'data-testid': 'office-viewport' }, url) },
  })
  const { OfficePreview } = loader.load(loader.source('features/workspace/OfficePreview.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await React.act(async () => root.render(React.createElement(OfficePreview, { scope, path: 'docs/report.docx' })))
    assert.deepEqual(created, [[scope, 'docs/report.docx']])
    assert.equal(container.querySelector('[data-testid="office-viewport"]')?.textContent, url)
    await React.act(async () => root.unmount())
    assert.deepEqual(revoked, [url])
  } finally {
    dom.close()
  }
})

test('office preview retries create after a failed attempt', async () => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let calls = 0
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@monkeyai/ui/components/button': { Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => React.createElement('button', { onClick }, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/services/host': { windowTarget: () => null, host: { kind: 'electron', officePreview: {
      create: async () => { calls += 1; if (calls === 1) throw new Error('office_preview_unavailable'); return { id: 'abc123', url } },
      revoke: async () => {},
    } } },
    './OfficePreviewViewport': { OfficePreviewViewport: ({ url }: { url: string }) => React.createElement('div', { 'data-testid': 'office-viewport' }, url) },
  })
  const { OfficePreview } = loader.load(loader.source('features/workspace/OfficePreview.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await React.act(async () => root.render(React.createElement(OfficePreview, { scope, path: 'docs/report.docx' })))
    assert.equal(calls, 1)
    const retry = container.querySelector<HTMLButtonElement>('[role="alert"] button')
    assert.ok(retry, 'the error state offers a retry')
    await React.act(async () => retry.click())
    assert.equal(calls, 2)
    assert.equal(container.querySelector('[data-testid="office-viewport"]')?.textContent, url)
  } finally {
    await React.act(async () => root.unmount())
    dom.close()
  }
})

test('office preview degrades instead of calling the host when not running in electron', async () => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let called = false
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@monkeyai/ui/components/button': { Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => React.createElement('button', { onClick }, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/services/host': { windowTarget: () => null, host: { kind: 'browser', officePreview: {
      create: async () => { called = true; return { id: 'abc123', url } },
      revoke: async () => {},
    } } },
    './OfficePreviewViewport': { OfficePreviewViewport: () => React.createElement('div', { 'data-testid': 'office-viewport' }) },
  })
  const { OfficePreview } = loader.load(loader.source('features/workspace/OfficePreview.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await React.act(async () => root.render(React.createElement(OfficePreview, { scope, path: 'docs/report.pptx' })))
    assert.equal(called, false)
    assert.equal(container.querySelector('[data-testid="office-viewport"]'), null)
    assert.ok(container.querySelector('[role="alert"]'))
  } finally {
    await React.act(async () => root.unmount())
    dom.close()
  }
})
