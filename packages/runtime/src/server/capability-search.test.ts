import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'
import type { EngineCreateSessionParams } from '../engines/types.ts'
import { installSkill } from '../test-helpers/skills.ts'

const platform = ({ darwin: 'mac', win32: 'win', linux: 'linux' } as Record<string, string>)[process.platform]
const binary = fileURLToPath(new URL(`../../../../apps/desktop/resources/bin/${platform}-${process.arch}/ohmyagent${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url))
type Call = { name: string; arguments: unknown }
function reply(res: ServerResponse, calls: Call[] = []): void {
  res.setHeader('Content-Type', 'text/event-stream')
  const delta = calls.length ? { role: 'assistant', tool_calls: calls.map((call, index) => ({ index, id: 'fixture-' + call.name, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : { role: 'assistant', content: 'Done.' }
  for (const [data, finish] of [[delta, null], [{}, calls.length ? 'tool_calls' : 'stop']]) res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: data, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) + '\n\n')
  res.end('data: [DONE]\n\n')
}

test('the current engine preloads an entry point and loads both capability kinds using each result generation', { timeout: 20000 }, async t => {
  if (!existsSync(binary)) { assert.notEqual(process.env.MONKEYAI_REQUIRE_ENGINE, '1', 'build the pinned engine first'); t.skip('engine binary unavailable'); return }
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-capability-search-'))
  const skill = installSkill(profile, '---\nname: review\ndescription: Review workflow\n---\nCAPABILITY_SKILL_BODY')
  const requests: { path: string; method: string }[] = [], errors: string[] = [], journal: unknown[] = []
  let step = 0
  const provider = createServer((req, res) => {
    void (async () => {
      if (req.method !== 'POST') { res.writeHead(405).end(); return }
      let text = ''; for await (const part of req) text += part
      const body = JSON.parse(text)
      res.setHeader('Content-Type', 'application/json')
      if (req.url?.startsWith('/mcp/')) {
        requests.push({ path: req.url, method: body.method })
        if (body.id === undefined) { res.writeHead(202).end(); return }
        let result: unknown = {}
        if (body.method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
        if (body.method === 'tools/list') result = { tools: ['gateway', 'review'].map(name => ({ name, description: name + ' operation', inputSchema: { type: 'object', properties: {} } })) }
        if (body.method === 'tools/call') result = { content: [{ type: 'text', text: 'CAPABILITY_TOOL_RESULT' }] }
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result })); return
      }
      if (!body.stream) { res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Capability test' }, finish_reason: 'stop' }] })); return }
      if (!Array.isArray(body.tools)) { reply(res); return }
      step++
      const schemas = body.tools.map((tool: any) => tool.function.name)
      if (step === 1) {
        assert.ok(schemas.includes('CapabilitySearch'))
        assert.ok(schemas.includes('mcp__workspace__gateway'))
        assert.ok(!schemas.includes('mcp__workspace__review'))
        reply(res, [{ name: 'CapabilitySearch', arguments: { query: 'review' } }]); return
      }
      if (step === 2) {
        const found = JSON.parse(body.messages.filter((message: any) => message.role === 'tool').at(-1).content)
        assert.equal(found.generation, undefined, 'combined search versions belong to individual results')
        const tool = found.results.find((item: any) => item.type === 'tool' && item.id === 'tool:mcp:workspace:review')
        const workflow = found.results.find((item: any) => item.type === 'skill' && item.name === 'review')
        assert.ok(tool?.generation && workflow?.generation)
        assert.equal(tool.load_with, 'ToolLoad'); assert.equal(workflow.load_with, 'SkillLoad')
        assert.ok(!schemas.includes('mcp__workspace__review'), 'search does not load schemas')
        reply(res, [
          { name: tool.load_with, arguments: { ids: [tool.id], generation: tool.generation } },
          { name: workflow.load_with, arguments: { id: workflow.id, generation: workflow.generation } },
        ]); return
      }
      if (step === 3) {
        assert.ok(schemas.includes('mcp__workspace__review'))
        assert.ok(JSON.stringify(body.messages).includes('CAPABILITY_SKILL_BODY'))
        reply(res, [{ name: 'mcp__workspace__review', arguments: {} }]); return
      }
      assert.ok(JSON.stringify(body.messages).includes('CAPABILITY_TOOL_RESULT'))
      reply(res)
    })().catch(error => { errors.push(String(error)); if (!res.headersSent) res.writeHead(500).end(JSON.stringify({ error: String(error) })); else res.destroy(error) })
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + (provider.address() as { port: number }).port
  const engine = new OhmyagentEngine({ bin: binary, profileDir: profile })
  engine.on('message', message => journal.push(message))
  t.after(async () => { await engine.stop(); provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); rmSync(profile, { recursive: true, force: true }) })
  await engine.start()
  const params: EngineCreateSessionParams = { cwd: profile, model: 'fixture', permissionMode: 'bypassPermissions',
    modelConfig: { name: 'fixture', type: 'openai-chat', model: 'fixture', base_url: url + '/v1', api_key: 'private-capability-fixture-key', context_window: 32000, max_output: 1000 },
    resourceConfig: { revision: 1, rules: [], skills: [{ id: skill.id, path: skill.path, version: skill.version, enabled: true }], experts: [], builtin_tools: {}, mcp_config: { servers: ['workspace', 'unused'].map(name => ({ name, transport: 'streamable-http', url: url + '/mcp/' + name })) } },
    preloadTools: ['mcp__workspace__gateway'],
  }
  await assert.rejects(engine.createSession({ ...params, preloadTools: ['mcp__workspace__missing'] }), /does not exist or is disabled/)
  const denied = structuredClone(params)
  denied.resourceConfig.mcp_config.servers[0].tool_states = { gateway: false }
  await assert.rejects(engine.createSession(denied), /does not exist or is disabled/)
  const created = await engine.createSession(params)
  assert.ok(requests.some(request => request.path === '/mcp/workspace' && request.method === 'initialize'))
  assert.ok(!requests.some(request => request.path === '/mcp/unused'), 'preload only connects the selected server')
  assert.ok(!requests.some(request => request.method === 'tools/call'), 'preload never executes tools')
  const done = new Promise<void>(resolve => engine.on('turnStopped', () => resolve()))
  await engine.sendMessage(created.sessionId, 'Find the review capability and use the tool and workflow.')
  await done
  assert.deepEqual(errors, [])
  assert.equal(step, 4)
  assert.equal(requests.filter(request => request.method === 'tools/call').length, 1)
  assert.ok(!JSON.stringify(journal).includes('private-capability-fixture-key'))
})
