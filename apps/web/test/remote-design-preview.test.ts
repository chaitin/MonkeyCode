/**
 * [INPUT]: 依赖真实产物预览、文件协调器、DOM 与可控宿主文件和 HTML 预览。
 * [OUTPUT]: 验证远程 HTML/PPT 正文走文件通道，翻页和关闭释放原生预览。
 * [POS]: 远程设计消费回归；禁止临时发布和本机会话浏览器回退。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { DeviceFileLink, DeviceTarget, HtmlCanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const target: DeviceTarget = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: '执行设备' }
const scope = { accountId: 'a', sessionId: 's' }
const nodes: HtmlCanvasNode[] = [1, 2].map(index => ({ id: `page-${index}`, type: 'html', title: `页面 ${index}`, entry: `page-${index}/index.html`, x: 0, y: 0, width: 1280, height: 720, zIndex: index }))

for (const deck of [false, true]) test(`remote ${deck ? 'PPT' : 'HTML'} preview uses file reads and releases hidden previews`, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const calls: string[] = [], reads: string[] = [], revoked: string[] = []
  const pages: Array<{ path: string; content: string; url: string }> = []
  const turns = new Set<(delta: 1 | -1) => void>()
  const agent = { request: async (method: string, params: { path: string }) => {
    calls.push(method)
    assert.equal(method, '_monkeyai/workspace/link', '不得从远程 ACP 读取正文或发布页面')
    const ref = { serverId: target.serverId, userId: target.userId, machineId: target.machineId, sessionId: scope.sessionId, path: params.path }
    const claims = { type: 'monkeyai.file-grant.v1', version: 1, authorization: { server_id: ref.serverId, owner_user_id: ref.userId, machine_id: ref.machineId }, session_id: ref.sessionId, path: ref.path, purpose: 'resource' }
    const grant = `fg1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'a'.repeat(86)}`
    return { fileRef: ref, url: `https://files.test/endpoints/${ref.machineId}/files/${grant}/${ref.path}`, expires_in: 299, expires_at: '2026-11-16T00:05:00Z' }
  } } as unknown as ClientContext
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/services/acp': { connect: async () => agent },
    '@/services/host': { windowTarget: () => target, host: {
      kind: 'electron',
      files: { preview: async (link: DeviceFileLink) => {
        assert.match(link.url, /^https:\/\/control\.test\//)
        const path = link.fileRef.path
        reads.push(path)
        return path.endsWith('.png') ? { path, kind: 'image', imageUrl: 'data:image/png;base64,AA==' }
          : { path, kind: 'html', content: `<html><body>${path}<img src="photo.png"></body></html>` }
      } },
      browser: new Proxy({}, { get: () => { throw new Error('远程预览不得调用本机会话浏览器') } }),
      htmlPreview: {
        create: async (_scope: unknown, path: string, content: string) => { const url = `http://127.0.0.1/preview/${pages.length}`; pages.push({ path, content, url }); return url },
        revoke: async (url: string) => { revoked.push(url) },
        onPageTurn: (listener: (delta: 1 | -1) => void) => { turns.add(listener); return () => turns.delete(listener) },
      },
    } },
    '@/features/workspace/BrowserPane': { BrowserPane: () => { throw new Error('远程预览不得挂载本机会话浏览器') } },
    '@/shared/ui/SelectField': { SelectField: () => null },
    './HtmlPreviewViewport': { HtmlPreviewViewport: ({ url }: { url: string }) => createElement('div', { 'data-preview-url': url }) },
  })
  const { clientFiles } = loader.load(loader.source('services/acp/files.ts')) as typeof import('../src/services/acp/files.ts')
  clientFiles.attach(agent, { target, token: 'test', httpBase: `https://control.test/api/v1/endpoints/${target.machineId}/proxy/`, filesOrigin: 'https://files.test' }, { version: 1, scope: 'file', purposes: ['resource', 'download'] })
  const { DesignBrowserSurface } = loader.load(loader.source('pages/DesignBrowserSurface.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); clientFiles.detach(); dom.close() })
  const render = (active: boolean) => act(async () => root.render(createElement(DesignBrowserSurface, { scope, designPath: '.monkeyai/design/s', nodes, focusedNodeId: nodes[0]!.id, deck, active, navigation: null })))
  await render(true)
  assert.ok(container.querySelector('[data-preview-url]'))
  assert.match(pages.at(-1)!.content, /data:image\/png;base64,AA==/)
  assert.equal(turns.size, deck ? 1 : 0, '只有一处订阅翻页')
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="下一页"]')!.click())
  assert.match(pages.at(-1)!.path, /page-2\/index.html$/)
  const currentUrl = pages.at(-1)!.url
  await render(false)
  assert.equal(container.querySelector('[data-preview-url]'), null)
  assert.equal(turns.size, 0)
  assert.ok(revoked.includes(currentUrl), '隐藏面板必须释放原生预览')
  await render(true)
  assert.match(pages.at(-1)!.path, /page-2\/index.html$/, '重开仍在已选择页面')
  assert.ok(reads.some(path => path.endsWith('photo.png')), '缩略图及引用图片也使用文件通道')
  assert.ok(calls.every(method => method === '_monkeyai/workspace/link'))
})
