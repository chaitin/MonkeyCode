import { test } from 'node:test'
import assert from 'node:assert/strict'
import { client, newSession, scenario } from '../src/harness.ts'

const interactions = [
  { name: 'permission', method: 'session/request_permission', command: 'tool:Read:approved after reconnect', answer: { outcome: { outcome: 'selected', optionId: 'allow' } }, engineMethod: 'permission/respond' },
  { name: 'question', method: '_monkeyai/session/question', command: 'question:选择|要哪一个？|甲,乙', answer: { answers: [{ header: '选择', question: '要哪一个？', selected: ['乙'] }] }, engineMethod: 'question/respond' },
]

for (const interaction of interactions) {
  test(`an unanswered ${interaction.name} is redelivered after the owning page disconnects`, { timeout: 60_000 }, async t => {
    const { rt } = await scenario(t)
    const first = await client(rt)
    const id = await newSession(first, rt)
    await first.request('session/set_mode', { sessionId: id, modeId: 'default' })
    // Leave the server request pending, as a page with an unanswered dialog does.
    first.handle(interaction.method, () => new Promise(() => {}))
    const pending = first.call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: interaction.command }] })
    await first.until(() => first.requests(interaction.method).length === 1, 'interaction offered to the original page')
    await first.close()
    assert.ok('error' in await pending, 'the old RPC connection is gone')
    const second = await client(rt)
    const replies = () => rt.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === interaction.engineMethod)
    assert.equal(replies().length, 0, 'disconnect does not auto-decline the interaction')
    second.handle(interaction.method, () => interaction.answer)
    await second.request('session/load', { sessionId: id, cwd: rt.workspace, mcpServers: [] })
    await second.until(() => second.requests(interaction.method).length === 1 && second.notifications('_monkeyai/session/state').some(p => (p.state as { status?: string }).status === 'idle'), 'redelivered interaction finishes the turn')
    assert.equal(replies().length, 1, 'exactly one answer reaches the engine')
    const history = await second.request<{ messages: { role: string; parts: unknown[] }[]; toolCalls: Record<string, { status: string }> }>('_monkeyai/session/messages', { sessionId: id })
    assert.deepEqual(history.messages.map(m => m.role), ['user', 'assistant'])
    assert.ok(history.messages[1]!.parts.length > 0)
    if (interaction.name === 'permission') assert.deepEqual(Object.values(history.toolCalls).map(tool => tool.status), ['completed'])
  })

  test(`a cancelled ${interaction.name} is not offered to later clients`, { timeout: 60_000 }, async t => {
    const { rt } = await scenario(t)
    const first = await client(rt)
    const id = await newSession(first, rt)
    await first.request('session/set_mode', { sessionId: id, modeId: 'default' })
    first.handle(interaction.method, () => new Promise(() => {}))
    const pending = first.request<{ stopReason: string }>('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: interaction.command }] })
    await first.until(() => first.requests(interaction.method).length === 1, 'interaction waiting')
    first.notify('session/cancel', { sessionId: id })
    assert.equal((await pending).stopReason, 'cancelled')
    await first.close()
    const second = await client(rt)
    second.handle(interaction.method, () => interaction.answer)
    await second.request('session/load', { sessionId: id, cwd: rt.workspace, mcpServers: [] })
    const result = await second.request<{ stopReason: string }>('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'echo:next turn' }] })
    assert.equal(result.stopReason, 'end_turn')
    assert.equal(second.requests(interaction.method).length, 0, 'the cancelled dialog must not reappear')
  })
}
