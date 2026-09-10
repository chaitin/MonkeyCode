import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TerminalHost } from '../src/main/terminal-host.ts'

function fixture() {
  const processes = []
  const host = new TerminalHost((_file, _args, options) => {
    const process = {
      options,
      writes: [],
      sizes: [],
      paused: 0,
      resumed: 0,
      killed: 0,
      onData(fn) {
        this.data = fn
        return { dispose() {} }
      },
      onExit(fn) {
        this.exit = fn
        return { dispose() {} }
      },
      write(data) {
        this.writes.push(data)
      },
      resize(cols, rows) {
        this.sizes.push([cols, rows])
      },
      pause() {
        this.paused++
      },
      resume() {
        this.resumed++
      },
      kill() {
        this.killed++
      },
    }
    processes.push(process)
    return process
  })
  return { host, processes }
}
const scope = { accountId: 'a', sessionId: 'same-session' }

test('a terminal retains its process and output across detach, and stale detach cannot disconnect a new viewer', () => {
  const { host, processes } = fixture(),
    events = []
  const first = host.open(scope, 1, '/workspace', 80, 24, (event) => events.push(event), 'first')
  processes[0].data('first output\r\n')
  host.detach(scope, 1, first.id, 'first')
  processes[0].data('background output\r\n')
  assert.equal(events.length, 1)
  const second = host.open(scope, 1, '/workspace', 80, 24, (event) => events.push(event), 'second')
  assert.equal(second.id, first.id)
  assert.equal(processes.length, 1)
  assert.ok(second.output.includes('background output'))
  host.detach(scope, 1, first.id, 'first')
  processes[0].data('still connected')
  assert.equal(events.length, 2)
  host.write(scope, 1, first.id, 'pwd\r')
  assert.deepEqual(processes[0].writes, ['pwd\r'])
  host.release()
  assert.equal(processes[0].killed, 1)
})

test('PTY output applies backpressure, acknowledgements resume it, and detached history stays bounded', () => {
  const { host, processes } = fixture(),
    events = []
  const state = host.open(scope, 1, '/workspace', 80, 24, (event) => events.push(event), 'viewer')
  processes[0].data('x'.repeat(300000))
  assert.equal(processes[0].paused, 1)
  host.acknowledge(scope, 1, state.id, events[0].sequence)
  assert.equal(processes[0].resumed, 1)
  host.detach(scope, 1, state.id, 'viewer')
  processes[0].data('line\r\n'.repeat(250000) + 'END')
  const snapshot = host.open(scope, 1, '/workspace', 80, 24, () => {}, 'next')
  assert.ok(snapshot.output.length <= 1024 * 1024)
  assert.ok(snapshot.output.endsWith('END'))
  host.release()
})

test('terminal ownership, sizes, and old process IDs are checked before any input is written', () => {
  const { host, processes } = fixture()
  const first = host.open(scope, 1, '/workspace', 80, 24, () => {})
  assert.throws(() => host.write({ ...scope, accountId: 'b' }, 1, first.id, 'bad'), /not_found/)
  assert.throws(() => host.write(scope, 2, first.id, 'bad'), /not_found/)
  assert.throws(() => host.resize(scope, 1, first.id, 0, 24), /invalid_terminal_size/)
  host.close(scope, 1, first.id)
  const next = host.open(scope, 1, '/workspace', 80, 24, () => {})
  assert.notEqual(next.id, first.id)
  assert.throws(() => host.write(scope, 1, first.id, 'bad'), /not_found/)
  assert.deepEqual(
    processes.flatMap((process) => process.writes),
    [],
  )
  processes[1].exit({ exitCode: 0 })
  assert.equal(host.open(scope, 1, '/workspace', 80, 24, () => {}).running, false)
  assert.throws(() => host.write(scope, 1, next.id, 'bad'), /terminal_exited/)
  host.release()
})
