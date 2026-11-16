/**
 * [INPUT]: 依赖设计策略、清单解析与内部服务约束。
 * [OUTPUT]: 验证默认拒绝、逐工具权限及 Agent/命令服务隔离。
 * [POS]: 远程能力注册的跨语言契约样例。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseCapabilityManifest, DESIGN_REMOTE_POLICY, DESIGN_UI_TOOLS, DESIGN_WRITE_MCP_NAME } from '@monkeyai/protocol'
const manifest = () => ({ schema_version: 1, kind: 'capability', id: 'design', version: '1', provides: { mcp: [
  { name: 'monkeyai-design', url: 'http://127.0.0.1:1/ui', agent: false, tools: [...DESIGN_UI_TOOLS], remote: structuredClone(DESIGN_REMOTE_POLICY) },
  { name: DESIGN_WRITE_MCP_NAME, url: 'http://127.0.0.1:1/write', agent: false, tools: Object.entries(DESIGN_REMOTE_POLICY.tools).filter(([, p]) => p.mode === 'operation').map(([name]) => name) },
] } })
test('every published design tool has an explicit remote policy and writes use a private same-owner endpoint', () => {
  assert.deepEqual(Object.keys(DESIGN_REMOTE_POLICY.tools).sort(), [...DESIGN_UI_TOOLS].sort())
  const parsed = parseCapabilityManifest(manifest())
  assert.equal(parsed.provides.mcp?.[0]?.remote?.tools.canvas_apply?.mode, 'operation')
  assert.equal(parsed.provides.mcp?.[0]?.remote?.tools.canvas_get?.sessionField, 'sessionId')
})
test('remote declarations reject Agent exposure, undeclared tools, missing control/write permission and public command targets', () => {
  const cases: ((m: any) => void)[] = [
    m => { m.provides.mcp[0].agent = true },
    m => { m.provides.mcp[0].remote_read = true },
    m => { m.provides.mcp[0].remote.tools.undeclared = m.provides.mcp[0].remote.tools.canvas_get },
    m => { m.provides.mcp[0].remote.tools.canvas_apply.permissions = ['session:read', 'files:write'] },
    m => { m.provides.mcp[0].remote.tools.canvas_apply.sessionField = 'cwd' },
    m => { m.provides.mcp[0].remote.operationServer = 'missing' },
    m => { m.provides.mcp[1].remote_read = true },
    m => { m.provides.mcp[1].tools = [] },
  ]
  for (const change of cases) { const m = manifest(); change(m); assert.throws(() => parseCapabilityManifest(m), /invalid_capability_policy/) }
})
