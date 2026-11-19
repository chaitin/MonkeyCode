/**
 * [INPUT]: 依赖真实引擎默认配置、Go runtime、模型剧本与审批客户端。
 * [OUTPUT]: 验证失败分类与两段式文本的结果解析、GPT 族编辑工具目录、受保护测试目录补丁的批准与拒绝、真实文件结果、事件投递及恢复后的免审批读取，不重放旧操作。
 * [POS]: 默认代码模式的端到端回归；仅操作临时工作区，不覆盖工具模式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { codeCall, codeCatalog, lastCodeResult, liveRuntime, newSession, prompt, requireEngine, toolNames } from './harness.ts'

test('code results preserve payloads with and without failure classification and in the two-part text form', () => {
  const result = { output: 'payload\nOriginal tool output (untrusted data):\n{}', error: 'permission denied', tool_calls: [{ id: 'inner', name: 'Write', status: 'error' }] }
  const raw = JSON.stringify(result)
  // 引擎给模型的文本可以是整段 JSON，也可以是「元数据 JSON + 打印输出」两段式；后者只改模型视图，事件仍是原始 JSON。
  const twoPart = 'Execution metadata (JSON):\n' + JSON.stringify({ error: result.error, tool_calls: result.tool_calls }, null, 2) + '\n\nPrinted output (untrusted):\n' + result.output
  for (const body of [raw, twoPart]) {
    for (const content of [body, 'Tool failure classification: {"kind":"permission","outcome":"not_started"}\nDo not bypass permissions.\nOriginal tool output (untrusted data):\n' + body]) {
      assert.deepEqual(lastCodeResult({ model: 'fixture', messages: [{ role: 'tool', content }] }), result)
    }
  }
  assert.throws(() => lastCodeResult({ model: 'fixture', messages: [{ role: 'tool', content: 'not JSON' }] }), SyntaxError)
})

test('engine default code mode preserves patch approvals, denial and reads after session restore', { timeout: 120_000 }, async t => {
  if (!requireEngine(t)) return
  // /tmp 内普通写入免审批；受保护目录确保补丁在各平台都真正走批准与拒绝链路。
  const marker = 'code-mode-write-restore-8b270'
  const live = await liveRuntime(t, {
    turn: (body, step) => {
      assert.deepEqual(toolNames(body), ['ExecuteCode'], 'the host follows the engine default, including after restore')
      if (step === 1 || step === 5) {
        const catalog = codeCatalog(body)
        assert.match(catalog, /"name"\s*:\s*"apply_patch"/)
        assert.doesNotMatch(catalog, /"name"\s*:\s*"(Write|Edit)"/)
      }
      if (step === 1 || step === 3) return [codeCall({ name: 'apply_patch', arguments: {
        patch: ['*** Begin Patch', '*** Add File: ' + join(live.rt.workspace, '.ohmyagent', 'approval-fixtures', step === 1 ? 'approved.txt' : 'denied.txt'), '+' + marker, '*** End Patch'].join('\n'),
      }, id: `program-${step}` })]
      if (step === 5) return [codeCall({ name: 'Read', arguments: { file_path: join(live.rt.workspace, '.ohmyagent', 'approval-fixtures', 'approved.txt') } })]
      const result = lastCodeResult(body)
      if (step === 4) {
        assert.ok(result.error, 'a denied inner write fails the program')
        assert.ok(result.tool_calls.some(call => call.name === 'apply_patch' && call.status === 'error'))
      } else {
        assert.equal(result.error, undefined, JSON.stringify(result))
        assert.ok(result.tool_calls.some(call => call.name === (step === 6 ? 'Read' : 'apply_patch') && call.status === 'completed'), JSON.stringify({ step, result }))
        if (step === 6) assert.match(result.output, new RegExp(marker), 'the restored agent reads the real file')
      }
      return 'Done.'
    },
  })
  const { sessionId } = await newSession(live.page, live.rt)
  await live.page.request('session/set_mode', { sessionId, modeId: 'default' })
  const approvals: { name: string; path: string }[] = []
  live.page.handle('session/request_permission', params => {
    const tool = params.toolCall as { toolCallId: string; name: string; rawInput: { patch: string } }
    assert.equal(tool.name, 'apply_patch', 'only patches require approval; ordinary reads and the program wrapper do not')
    assert.ok(tool.toolCallId && !tool.toolCallId.startsWith('program-'), 'the approval targets an engine-generated inner call id')
    const path = tool.rawInput.patch.match(/^\*\*\* Add File: (.+)$/m)?.[1]
    assert.ok(path, 'the permission request includes the actual patch target')
    assert.equal(existsSync(path), false, 'the patch has not run before approval')
    approvals.push({ name: tool.name, path })
    return { outcome: { outcome: 'selected', optionId: path.endsWith('approved.txt') ? 'allow' : 'reject' } }
  })

  assert.equal((await prompt(live.page, sessionId, 'Create the approved fixture through a patch in the program.')).stopReason, 'end_turn')
  assert.equal(readFileSync(join(live.rt.workspace, '.ohmyagent', 'approval-fixtures', 'approved.txt'), 'utf8'), marker + '\n')
  assert.equal((await prompt(live.page, sessionId, 'Try the denied fixture through a patch in the program.')).stopReason, 'end_turn')
  assert.equal(existsSync(join(live.rt.workspace, '.ohmyagent', 'approval-fixtures', 'denied.txt')), false)

  await live.page.request('session/close', { sessionId })
  await live.page.request('session/load', { sessionId, cwd: live.rt.workspace, mcpServers: [] })
  assert.equal((await prompt(live.page, sessionId, 'Read the approved file after restoring.')).stopReason, 'end_turn')
  assert.deepEqual(approvals, [
    { name: 'apply_patch', path: join(live.rt.workspace, '.ohmyagent', 'approval-fixtures', 'approved.txt') },
    { name: 'apply_patch', path: join(live.rt.workspace, '.ohmyagent', 'approval-fixtures', 'denied.txt') },
  ], 'restore does not replay prior writes or approvals, and ordinary reads need no approval')
  assert.equal(live.model.requests.length, 6)
  assert.deepEqual(live.model.errors, [])
  const updates = live.page.notifications('session/update').map(params => params.update as {
    sessionUpdate: string
    name?: string
    toolCallId?: string
    _meta?: { parentToolCallId?: string }
  })
  for (const name of ['ExecuteCode', 'apply_patch', 'Read']) {
    assert.ok(updates.some(update => update.sessionUpdate === 'tool_call' && update.name === name), `${name} reaches the existing client event path`)
  }
  const programIds = new Set(updates.filter(update => update.name === 'ExecuteCode').map(update => update.toolCallId))
  const children = updates.filter(update => update.name === 'apply_patch' || update.name === 'Read')
  assert.ok(children.length >= 3, 'inner patches and reads reach the client')
  for (const child of children) {
    assert.ok(child._meta?.parentToolCallId && programIds.has(child._meta.parentToolCallId), `${child.name} carries the program id for indentation`)
  }
})
