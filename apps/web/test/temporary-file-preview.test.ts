/**
 * [INPUT]: 实际文件链接组件、设备引用协调器、路径显示函数和隔离 DOM。
 * [OUTPUT]: 验证临时报告点击刷新、真实路径显示、失效原因及远程身份不退化。
 * [POS]: 临时报告入口回归，不修改既有文字拖选测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as React from 'react'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { WorkspaceReference, WorkspaceResolveRequest } from '@monkeyai/protocol'
import type { MarkdownFiles } from '../src/shared/markdown/MarkdownFile'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { workspaceAbsolutePath, workspaceRelativePath } from '../src/shared/workspace-path.ts'
import { fileReferenceLabel } from '../src/shared/markdown/file-reference.ts'

const dom = createMarkdownDom()
after(() => dom.close())
const { createRoot } = await import('react-dom/client')
const markstream = await import('markstream-react')
const loader = createSourceLoader({ 'markstream-react': markstream, 'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) } })
const { MarkdownLink, FileReference, MarkdownFileContext } = loader.load(loader.source('shared/markdown/MarkdownFile.tsx'))
const path = '/tmp/pptwork/layout-smoke-nybjqr1e/REPORT.md'
const canonical = '@temporary/%2Fprivate%2Ftmp/pptwork/layout-smoke-nybjqr1e/REPORT.md'

async function mount(t: TestContext, files: MarkdownFiles, inferred = false) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.clear() })
  const content = inferred
    ? React.createElement(FileReference, { candidate: { path }, inferred: true }, React.createElement('code', null, path))
    : React.createElement(MarkdownLink, { node: { type: 'link', href: path, text: '查看测试报告', children: [] } })
  await React.act(async () => root.render(React.createElement(MarkdownFileContext.Provider, { value: files }, content)))
  await dom.settle()
  return container
}

test('临时引用在路径显示和复制中还原原路径，不混入项目目录', () => {
  assert.equal(workspaceAbsolutePath(canonical, '/project'), '/private/tmp/pptwork/layout-smoke-nybjqr1e/REPORT.md')
  assert.equal(workspaceRelativePath(canonical, '/project'), null)
  assert.equal(fileReferenceLabel({ path }, canonical, '当前工作区'), '/private/tmp/pptwork/layout-smoke-nybjqr1e/REPORT.md')
  assert.equal(workspaceAbsolutePath('@temporary/C:%5CUsers%5Ctest%5CAppData%5CLocal%5CTemp/report.md', 'D:/project'), 'C:/Users/test/AppData/Local/Temp/report.md')
  assert.equal(workspaceAbsolutePath('@temporary/%5C%5Cserver%5Cshare%5Ctemp/report.md', '/project'), '//server/share/temp/report.md')
})

test('临时报告保留标题，点击重新验证，失效时显示路径且不打开旧结果', async t => {
  let present = true
  const opened: string[] = [], requests: boolean[] = []
  const files: MarkdownFiles = {
    resolve: async (input, refresh) => {
      requests.push(Boolean(refresh))
      return present ? { input, status: 'resolved', kind: 'file', path: canonical } : { input, status: 'missing' }
    },
    open: file => { opened.push(file.path) },
  }
  const view = await mount(t, files)
  assert.equal(view.querySelector('button')?.textContent, '查看测试报告')
  await React.act(async () => view.querySelector<HTMLButtonElement>('button')!.click())
  assert.deepEqual(opened, [canonical])
  present = false
  await React.act(async () => view.querySelector<HTMLButtonElement>('button')!.click())
  assert.deepEqual(opened, [canonical])
  assert.deepEqual(requests, [false, true, true])
  assert.equal(view.querySelector('button'), null)
  assert.match(view.querySelector('.markdown-file-failure-detail')!.textContent!, /files.reference.missing/)
  assert.equal(view.querySelector('.markdown-file-failure-detail code')?.textContent, path)
})

for (const status of ['outside', 'denied', 'invalid', 'unsupported', 'unavailable'] as const) {
  test('显式不可用链接直接显示路径与原因：' + status, async t => {
    const view = await mount(t, { resolve: async input => ({ input, status }), open: () => assert.fail('不可打开失效文件') })
    const detail = view.querySelector('.markdown-file-failure-detail')!
    assert.ok(detail.textContent!.includes('files.reference.' + status))
    assert.equal(detail.querySelector('code')?.textContent, path)
    assert.equal(Boolean(view.querySelector('button')), status === 'unavailable')
  })
}

test('自动推断但未验证的临时路径仍保持原文', async t => {
  const view = await mount(t, { resolve: async input => ({ input, status: 'missing' }), open: () => assert.fail('不可打开推断路径') }, true)
  assert.equal(view.textContent, path)
  assert.equal(view.querySelector('.markdown-file-failure-detail, button'), null)
})

test('临时文件引用继续经过远程设备和会话身份校验', async t => {
  const { ClientFileReferences } = loader.load(loader.source('services/acp/file-references.ts'))
  const target = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID(), transport: 'relay', name: '执行设备' }
  const fileRef = { serverId: target.serverId, userId: target.userId, machineId: target.machineId, sessionId: 'session', path: canonical }
  let reference: WorkspaceReference = { input: path, status: 'resolved', kind: 'file', path: canonical, fileRef }
  const agent = { request: async (_method: string, request: WorkspaceResolveRequest) => ({ sessionId: request.sessionId, items: [reference] }) } as unknown as ClientContext
  const files = new ClientFileReferences()
  t.after(() => files.detach())
  files.attach(agent, { target, token: 'fixture', httpBase: 'https://control.example.test' })
  assert.deepEqual(await files.resolveCurrent('session', path), reference)
  reference = { ...reference, fileRef: { ...fileRef, sessionId: 'other-session' } }
  await assert.rejects(files.resolveCurrent('session', path, true), /device_target_changed/)
})
