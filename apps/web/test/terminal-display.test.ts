/**
 * [INPUT]: 依赖真实 xterm、共用尺寸样例、Unicode 提供方与 UTF-8 边界适配。
 * [OUTPUT]: 验证历史重排与 Go VT 一致、逐字节输出及自动应答隔离。
 * [POS]: 显示器与 runtime VT 的行为对照门禁。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { TERMINAL_SCROLLBACK, TerminalUtf8 } from '@monkeyai/protocol'
import { terminalReplyGuard } from '../src/features/workspace/terminal-display.ts'
const require = createRequire(import.meta.url)
const { Terminal } = require('@xterm/xterm') as typeof import('@xterm/xterm')
const { UnicodeGraphemesAddon } = require('@xterm/addon-unicode-graphemes') as typeof import('@xterm/addon-unicode-graphemes')

test('resizing uses the same history and cursor rules as the runtime', async () => {
  const cases = JSON.parse(readFileSync(new URL('../../runtime/internal/terminal/vt/testdata/resize.json', import.meta.url), 'utf8')) as Array<{ name: string; steps: Array<{ output?: string; repeat?: number; cols: number; rows: number }>; reply: string }>
  for (const example of cases) {
    const terminal = new Terminal({ cols: 80, rows: 24, scrollback: TERMINAL_SCROLLBACK, allowProposedApi: true })
    terminal.loadAddon(new UnicodeGraphemesAddon())
    const write = (data: string): Promise<void> => new Promise(resolve => terminal.write(data, resolve))
    try {
      for (const step of example.steps) {
        if (step.output) {
          const bytes = new TextEncoder().encode(step.output.repeat(step.repeat ?? 1)), decoder = new TerminalUtf8()
          for (let offset = 0; offset < bytes.length; offset += 1024) {
            const data = decoder.write(bytes.slice(offset, offset + 1024))
            if (data.length) await new Promise<void>(resolve => terminal.write(data, resolve))
          }
        } else terminal.resize(step.cols, step.rows)
      }
      const replies: string[] = []
      terminal.onData(data => replies.push(data))
      await write('\x1b[6n')
      assert.deepEqual(replies, [example.reply], example.name)
      assert.ok(terminal.buffer.normal.length <= TERMINAL_SCROLLBACK + terminal.rows)
    } finally { terminal.dispose() }
  }
})

test('UTF-8 fragmentation does not change rendered graphemes or cursor position', async () => {
  for (const chunk of [1, 2, 3, 7, 16384]) {
    const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
    terminal.loadAddon(new UnicodeGraphemesAddon())
    const decoder = new TerminalUtf8()
    const text = '你好e\u0301' + String.fromCodePoint(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467, 0x200d, 0x1f466)
    const data = new TextEncoder().encode(text)
    for (let i = 0; i < data.length; i += chunk) {
      const ready = decoder.write(data.slice(i, i + chunk))
      if (ready.length) await new Promise<void>(resolve => terminal.write(ready, resolve))
    }
    assert.equal(terminal.buffer.active.cursorX, 7, `chunk=${chunk}`)
    assert.equal(terminal.buffer.active.getLine(0)?.translateToString(true), text)
    terminal.dispose()
  }
})

test('automatic terminal replies are suppressed without blocking later user input', async () => {
  const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true, windowOptions: { getWinSizeChars: true } })
  const input: string[] = []
  const release = terminalReplyGuard(terminal, data => input.push(new TextDecoder().decode(data)))
  await new Promise<void>(resolve => terminal.write('abc\x1b[6n\x1b[c\x1b[18t\x1bP$qm\x1b\\', resolve))
  assert.deepEqual(input, [])
  await Promise.resolve()
  terminal.input('中文', true)
  assert.deepEqual(input, ['中文'])
  release(); terminal.dispose()
})
