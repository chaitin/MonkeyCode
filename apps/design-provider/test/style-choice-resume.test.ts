/**
 * [INPUT]: 依赖真实 runtime/MCP、设计能力、离线资源以及已落盘任务文件。
 * [OUTPUT]: 验证风格等待直接回传完整本地规范、目录拒绝时跳过并恢复、通用会话切换设计专家和空容器选区等待；拒绝规范符号链接越界。
 * [POS]: 风格选择保存与同轮等待结果的跨进程回归；普通用例使用协议引擎替身，专家切换使用已有真实引擎，均不调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CAPABILITY_SESSION_HEADER, type DesignTaskState, type SessionHistoryPage } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { ENGINE_BIN } from '../../../packages/contract/src/launch.ts'
import { selection, startDesign, until } from './harness.ts'
import { createFixtureResources, styleRef } from './resource-fixtures.ts'

interface Choice {
  decision: 'selected' | 'skipped'
  styleRef?: { id: string }
  style?: { name: string; description: string; path: string; content: string }
  task_path?: string
  guidance?: string
}

for (const kind of ['prototype', 'slide_deck', 'switched'] as const) {
  for (const decision of ['selected', 'skipped'] as const) {
    test(kind + ' 的' + decision + '直接回到原风格等待结果', { timeout: 30_000, skip: kind === 'switched' && !existsSync(ENGINE_BIN) ? '缺少已编译的真实引擎' : false }, async t => {
      const resources = createFixtureResources()
      let probes = 0
      if (decision === 'skipped') resources.available = async () => { probes++; throw new Error('design_forbidden') }
      const detail = resources.detail
      let detailCalls = 0
      resources.detail = async (...args) => { detailCalls++; return detail(...args) }
      const f = await startDesign(t, { resources, ...(kind === 'switched' ? { engineBin: ENGINE_BIN } : {}) })
      const client = f.client('style-resume-' + kind + '-' + decision)
      await client.init()
      t.after(() => client.close())
      const sessionId = kind === 'switched'
        ? await client.newSession()
        : await client.newSession({ capabilities: { design: { ...selection, designType: kind } } })
      if (kind === 'switched') {
        const page = await client.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId })
        await client.agent.request('_monkeyai/session/expert/set', { sessionId, expertId: 'monkeyai-design', _meta: { expectedRevision: page.session.configurationRevision ?? 0 } })
      }
      const state = await f.ui<DesignTaskState>('design_state', { sessionId })
      const selectedRef = styleRef(kind === 'slide_deck' ? 'deck-bento' : 'prototype-swiss-minimal')
      // 真实引擎没有假引擎的配置日志，直接使用能力已注册的地址和正式会话头。
      const server = f.design.manifest()?.provides?.mcp?.find(item => item.name === 'monkeyai-canvas')
      assert.ok(server?.url)
      const engine = new Client({ name: 'style-resume-engine', version: '1' })
      t.after(() => engine.close())
      await engine.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: { ...server.headers, [CAPABILITY_SESSION_HEADER]: sessionId } } }))
      let completed = false
      const waiting = engine.callTool({ name: 'design_await_style_choice', arguments: {} }).then(response => {
        const text = (response.content as { type: string; text?: string }[]).find(part => part.type === 'text')?.text
        if (!response.isError) assert.deepEqual(JSON.parse(text!), response.structuredContent, '文本和结构化回执必须一致')
        completed = true
        return { isError: response.isError ? true : undefined, result: response.structuredContent as Choice | undefined, text }
      })
      await setImmediate()
      assert.equal(completed, false, '没有选择时不能提前返回')
      await f.ui('design_style_decision', { sessionId, decision, ...(decision === 'selected' ? { styleRef: selectedRef } : {}) })
      const result = await waiting
      assert.equal(result.isError, undefined, result.text)
      assert.equal(result.result?.decision, decision)
      if (decision === 'selected') {
        const style = result.result?.style
        assert.ok(style, '等待结果必须直接携带完整风格')
        assert.equal(result.result?.styleRef?.id, selectedRef.id)
        assert.equal(style.name, kind === 'slide_deck' ? 'Bento deck' : 'Swiss minimal')
        assert.equal(style.description, kind === 'slide_deck' ? 'Modular bento grid for presentation decks.' : 'Precise grid, red geometric accents, and disciplined whitespace.')
        const root = join(f.workspace, state.localDesignPath)
        const context = JSON.parse(readFileSync(join(root, 'design-context.json'), 'utf8'))
        assert.equal(style.path, join(root, context.styleResources.path, 'STYLE.md'))
        assert.equal(style.content, readFileSync(style.path, 'utf8'))
        assert.equal(result.result?.task_path, join(root, 'DESIGN_TASK.md'))
        assert.match(readFileSync(result.result!.task_path!, 'utf8'), /STYLE.md/)
        assert.match(result.result!.guidance!, /当前轮次继续/)
        assert.equal(detailCalls, 1, '等待结果复用已落地规范，不再查询远程详情')
      } else {
        assert.equal(result.result?.style, undefined)
        assert.equal(detailCalls, 0)
        assert.equal(probes, 0)
      }
      const page = await client.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId })
      assert.equal(page.messages.length, 0, '保存选择和等待完成不合成用户补充指令')
    })
  }
}

test('选中空 HTML 的等待也直接返回完整风格', { timeout: 30_000 }, async t => {
  const f = await startDesign(t)
  const client = f.client('empty-style-resume')
  await client.init()
  t.after(() => client.close())
  const sessionId = await client.newSession({ capabilities: { design: { ...selection } } })
  const created = await f.ui<{ nodeIds: string[] }>('canvas_create_html', { sessionId, x: 100, y: 150, width: 800, height: 600 })
  const nodeId = created.nodeIds[0]!
  await client.agent.request(M.sessionQueue.name, { sessionId, action: 'add', id: 'original-input', text: 'hang\n制作选中的页面', canvasNodes: [{ id: nodeId, title: '空页面', nodeType: 'html' }], sendIfIdle: true })
  await until(() => f.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === sessionId), '原始画布输入已交给引擎')
  assert.deepEqual((await f.design.canvas.getSelection(sessionId)).selection.nodeIds, [nodeId])
  const waiting = f.agentTool<{ style_choice?: Choice }>(sessionId, 'monkeyai-canvas', 'canvas_get_selection', {})
  await setImmediate()
  await f.ui('design_style_decision', { sessionId, decision: 'selected', styleRef: styleRef('prototype-swiss-minimal') })
  const result = await waiting
  assert.equal(result.isError, undefined, result.text)
  assert.equal(result.result?.style_choice?.decision, 'selected')
  assert.equal(result.result?.style_choice?.style?.name, 'Swiss minimal')
  assert.equal(result.result?.style_choice?.style?.content, readFileSync(result.result!.style_choice!.style!.path, 'utf8'))
  const ready = await f.agentTool<{ style_choice?: Choice }>(sessionId, 'monkeyai-canvas', 'canvas_get_selection', {})
  assert.deepEqual(ready.result?.style_choice, result.result?.style_choice, '选择已就绪也不能遗漏完整风格')
  await client.cancel(sessionId)
})

test('风格规范的符号链接不能越出任务目录', { timeout: 30_000 }, async t => {
  const f = await startDesign(t)
  const client = f.client('style-path-boundary')
  await client.init()
  t.after(() => client.close())
  const sessionId = await client.newSession({ capabilities: { design: { ...selection } } })
  const state = await f.ui<DesignTaskState>('design_state', { sessionId })
  await f.ui('design_style_decision', { sessionId, decision: 'selected', styleRef: styleRef('prototype-swiss-minimal') })
  const root = join(f.workspace, state.localDesignPath)
  const context = JSON.parse(readFileSync(join(root, 'design-context.json'), 'utf8'))
  const path = join(root, context.styleResources.path, 'STYLE.md')
  const outside = join(f.workspace, 'outside-style.txt')
  writeFileSync(outside, '不得返回的目录外内容')
  unlinkSync(path)
  symlinkSync(outside, path)
  const result = await f.agentTool<Choice>(sessionId, 'monkeyai-canvas', 'design_await_style_choice', {})
  assert.equal(result.isError, true)
  assert.match(result.text!, /invalid_style_choice_resource/)
  assert.ok(!result.text!.includes('不得返回的目录外内容'))
})
