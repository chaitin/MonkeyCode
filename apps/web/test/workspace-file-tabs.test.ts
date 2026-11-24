import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

test('文件页签去重、按会话隔离，关闭时只切换阅读器', () => {
  const loader = createSourceLoader({ '@/services/host': { host: {} } })
  const { useWorkspacePanel: store } = loader.load(loader.source('features/workspace/store.ts'))
  const state = store.getState(), scope = { accountId: 'a', sessionId: 's' }
  const a = { source: 'workspace', path: 'one/readme.md', mode: 'preview' }, b = { ...a, path: 'two/readme.md' }
  const view = () => store.getState().views['a:s']
  state.showTool(scope, 'files')
  state.selectFile(scope, a); state.selectFile(scope, b); state.selectFile(scope, a)
  state.fileMode(scope, 'content')
  assert.deepEqual(view().fileTabs.map((f: typeof a) => f.mode), ['content', 'preview'])
  state.selectFile({ ...scope, sessionId: 'other' }, b)
  assert.equal(store.getState().views['a:other'].fileTabs.length, 1)
  state.closeFileTab(scope, b)
  assert.equal(view().files.path, a.path)
  state.selectFile(scope, b); state.closeFileTab(scope, b)
  assert.equal(view().files.mode, 'content')
  state.closeFileTab(scope, a)
  assert.equal(view().files, null)
  assert.deepEqual(view().panels, ['files'])
})
