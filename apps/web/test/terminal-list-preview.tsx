/**
 * [INPUT]: 真实 TerminalListDialog、生产样式及内存终端列表。
 * [OUTPUT]: 运行中、结束中、行内确认和空列表的浏览器验收页。
 * [POS]: 本地组件夹具；不连接账号、不创建或结束真实终端。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { TERMINAL_PROFILE, type TerminalState } from '@monkeyai/protocol'
import '../src/app/styles.css'
import '../src/features/workspace/workspace.css'

window.monkeyai = createBrowserHost()
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { clientTerminals } = await import('../src/services/terminal/index')
const { TerminalListDialog } = await import('../src/features/workspace/TerminalListDialog')
const runtimeInstanceId = '11111111-1111-4111-8111-111111111111'
const samples = [
  { sessionId: 'coffee', title: '山野咖啡品牌网站', shell: '/bin/zsh', slot: 0, cwd: '/Users/demo/projects/coffee' },
  { sessionId: 'coffee', title: '山野咖啡品牌网站', shell: '/bin/zsh', slot: 1, cwd: '/Users/demo/projects/coffee' },
  { sessionId: 'report', title: '整理本周工作报告与数据分析', shell: '/bin/bash', slot: 0, cwd: '/Users/demo/projects/reports' },
]
let items: TerminalState[] = samples.map(item => ({ ...item, runtimeInstanceId, terminalId: crypto.randomUUID(), state: 'running', deleting: false, slotRevision: 1, cols: 80, rows: 24, initialSize: { cols: 80, rows: 24 }, firstSeq: 1, lastSeq: 1, controlGeneration: 0 }))
clientTerminals.attach({ request: async () => ({}) } as never, { httpBase: location.origin, token: 'fixture' }, { version: 1, profile: TERMINAL_PROFILE, runtimeInstanceId, maxTerminals: 8, maxAttachmentsPerTerminal: 4, maxInputBytes: 16384 })
clientTerminals.list = async () => ({ runtimeInstanceId, items, activeCount: items.length, maxTerminals: 8 })
clientTerminals.end = async ({ terminalId }) => { items = items.filter(item => item.terminalId !== terminalId) }
function Preview() {
  const [open, setOpen] = useState(true)
  return <MemoryRouter><button onClick={() => setOpen(true)}>运行中的终端</button><TerminalListDialog accountId="fixture" open={open} onOpenChange={setOpen} /></MemoryRouter>
}
createRoot(document.getElementById('root')!).render(<Preview />)
