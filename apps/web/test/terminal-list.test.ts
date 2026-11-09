/**
 * [INPUT]: 真实终端列表和面板状态，隔离的终端服务、路由与 DOM。
 * [OUTPUT]: 验证列表跳转恢复原面板并打开终端，以及清理失败后的确认重试。
 * [POS]: 终端列表操作回归；不连接 runtime 或创建 shell。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { act, cloneElement, createElement, type ReactElement, type ReactNode } from 'react'
import type { TerminalState } from '@monkeyai/protocol'
import { FILE_TREE_WIDTH, type SessionUiState } from '../src/shared/session-ui-state.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

async function fixture(t: TestContext, phase: 'running' | 'closing' = 'running', lastError?: string) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const support = { runtimeInstanceId: 'runtime' }
  const item: TerminalState = {
    runtimeInstanceId: 'runtime', sessionId: 'target', terminalId: 'terminal', slot: 2,
    slotRevision: 1, deleting: false, state: phase, cwd: '/project', shell: '/bin/zsh',
    cols: 80, rows: 24, initialSize: { cols: 80, rows: 24 }, firstSeq: 1, lastSeq: 1, controlGeneration: 0, lastError,
  }
  let items = [item]
  const actions: unknown[][] = []
  const saved = new Map<string, SessionUiState>([['account:target', { workbenchPanels: ['files'], workspaceTab: 'files', workspaceFileTreeWidth: 300 }]])
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'react-router': { useNavigate: () => async (path: string) => { actions.push(['navigate', path]) } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: Record<string, unknown>) => createElement('button', props) },
    '@monkeyai/ui/components/tooltip': {
      Tooltip: ({ children }: { children: ReactNode }) => children,
      TooltipTrigger: ({ render, children }: { render: ReactElement<{ children?: ReactNode }>; children: ReactNode }) => cloneElement(render, {}, children),
      TooltipContent: () => null,
    },
    '@monkeyai/ui/components/dialog': {
      Dialog: ({ children, open }: { children: ReactNode; open: boolean }) => open ? children : null,
      DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
      DialogHeader: 'header', DialogTitle: 'h2', DialogDescription: 'p',
    },
    '@/services/host': { host: { features: {} } },
    '@/shared/session-ui-state': {
      FILE_TREE_WIDTH,
      readSessionUiState: (key: string) => saved.get(key) ?? {},
      writeSessionUiState: (key: string, value: SessionUiState) => saved.set(key, { ...saved.get(key), ...value }),
    },
    '@/services/terminal/index.ts': { clientTerminals: {
      subscribe: () => () => {}, snapshot: () => support,
      list: async () => ({ ...support, items, activeCount: items.length, maxTerminals: 8 }),
      workspace: (scope: unknown) => ({ refresh: async () => { actions.push(['refresh', scope]) }, select: (slot: number) => actions.push(['select', slot]) }),
      end: async (identity: unknown) => { actions.push(['end', identity]); items = [] },
    } },
  })
  const { TerminalListDialog } = loader.load(loader.source('features/workspace/TerminalListDialog.tsx'))
  const { useWorkspacePanel } = loader.load(loader.source('features/workspace/store.ts'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  await act(async () => root.render(createElement(TerminalListDialog, { accountId: 'account', open: true, onOpenChange: (open: boolean) => actions.push(['open', open]) })))
  return { actions, container, useWorkspacePanel, saved }
}

test('opening a listed terminal restores the target workspace and reveals its selected terminal tab', async t => {
  const { container, actions, useWorkspacePanel, saved } = await fixture(t)
  const button = container.querySelector<HTMLButtonElement>('[aria-label^="workspace.terminal.openTerminal"]')!
  await act(async () => button.click())
  assert.deepEqual(actions, [
    ['refresh', { accountId: 'account', sessionId: 'target' }], ['select', 2],
    ['navigate', '/sessions/target'], ['open', false],
  ])
  assert.equal(useWorkspacePanel.getState().visible, true)
  assert.deepEqual(useWorkspacePanel.getState().views['account:target'].panels, ['files', 'terminal'])
  assert.equal(saved.get('account:target')?.workspaceFileTreeWidth, 300, 'opening a terminal keeps the target workspace preferences')
})

test('a failed cleanup can be retried with confirmation and the exact terminal identity', async t => {
  const { container, actions } = await fixture(t, 'closing', 'terminal_cleanup_failed')
  const stop = container.querySelector<HTMLButtonElement>('.terminal-list-stop')!
  assert.equal(stop.disabled, false)
  await act(async () => stop.click())
  assert.equal(actions.length, 0, 'the row requires confirmation before ending a process')
  const confirm = [...container.querySelectorAll<HTMLButtonElement>('.terminal-list-confirm button')].find(button => button.textContent === 'workspace.terminal.end')!
  await act(async () => confirm.click())
  assert.deepEqual(actions, [['end', { sessionId: 'target', runtimeInstanceId: 'runtime', terminalId: 'terminal' }]])
  assert.match(container.textContent!, /workspace.terminal.noneRunning/)
})

test('an in-progress cleanup cannot be submitted again', async t => {
  const { container } = await fixture(t, 'closing')
  assert.equal(container.querySelector<HTMLButtonElement>('.terminal-list-stop')!.disabled, true)
})
