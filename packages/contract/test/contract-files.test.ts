/**
 * [INPUT]: 依赖协议导出、清单解析器、Schema 和边界样例。
 * [OUTPUT]: 验证生成文件与输入校验一致，包含远程只读服务约束。
 * [POS]: 跨语言协议的生成与声明回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv from 'ajv'
import { CAPABILITY_MANIFEST_SCHEMA, isManifestError, parseCapabilityManifest } from '@monkeyai/protocol'
import { contractFiles } from '../src/contract-files.ts'

// 导出的契约文件不能过期；清单的 JSON Schema 与解析器对同一批样例给出同样的结论（schema 表达不了的跨字段约束除外）。

test('generated contract files match the protocol package', () => {
  for (const [name, text] of Object.entries(contractFiles())) {
    assert.equal(readFileSync(new URL(`../generated/${name}`, import.meta.url), 'utf8'), text, `generated/${name} is stale; run pnpm --filter @monkeyai/contract export`)
  }
})

const server = (extra: Record<string, unknown> = {}) => ({ name: 'tools', url: 'http://127.0.0.1:4100/mcp', agent: true, tools: ['echo', 'draw.v2'], ...extra })
const base = (extra: Record<string, unknown> = {}) => ({ schema_version: 1, kind: 'capability', id: 'sample', version: '1.0.0', provides: { mcp: [server()] }, ...extra })

/** [说明, 清单, 解析器是否接受, schema 是否接受（省略时与解析器相同）] */
const SAMPLES: [string, unknown, boolean, boolean?][] = [
  ['remote read UI', base({ provides: { mcp: [server({ agent: false, remote_read: true })] } }), true],
  ['remote read engine rejected', base({ provides: { mcp: [server({ agent: true, remote_read: true })] } }), false],
  ['remote read boolean required', base({ provides: { mcp: [server({ agent: false, remote_read: 'yes' })] } }), false],
  ['minimal', { schema_version: 1, kind: 'capability', id: 'a', version: '1', provides: {} }, true],
  ['servers, experts, profiles', base({
    provides: { mcp: [server({ headers: { 'X-Token': 'secret' } }), server({ name: 'ui', agent: false, url: 'http://localhost:4100/ui', tools: ['ui_call'] })], experts: [{ id: 'designer', path: '/opt/experts/designer' }, { id: 'win', path: 'C:\\experts\\win' }] },
    requires: { capabilities: ['render'] },
    lifecycle: true,
    session: { auto: false, profiles: { default: { expert: 'designer', rules: [{ id: 'task', path: '${cwd}/${capability.file}' }], mcp: { tools: { whitelist: ['echo'] } }, preload_tools: ['echo'], builtin_tools: { whitelist: ['Read'] }, variants: [{ when: { kind: 'deck', count: 2, on: true }, preload_tools: ['browser.open'] }], restrict_servers: [{ match: ['a', 'b'], whitelist: ['a'] }] } } },
  }), true],
  ['ipv6 loopback', base({ provides: { mcp: [server({ url: 'http://[::1]:9/x' })] } }), true],
  ['wrong schema_version', base({ schema_version: 2 }), false],
  ['wrong kind', base({ kind: 'expert' }), false],
  ['bad id', base({ id: 'has space' }), false],
  ['empty version', base({ version: '' }), false],
  ['version of 64 code points', base({ version: '😀'.repeat(64) }), true],
  ['version of 65 code points', base({ version: '😀'.repeat(65) }), false],
  ['provides missing', { schema_version: 1, kind: 'capability', id: 'a', version: '1' }, false],
  ['https server', base({ provides: { mcp: [server({ url: 'https://127.0.0.1/mcp' })] } }), false],
  ['remote server', base({ provides: { mcp: [server({ url: 'http://example.com/mcp' })] } }), false],
  ['tool name with space', base({ provides: { mcp: [server({ tools: ['bad tool'] })] } }), false],
  ['header with newline', base({ provides: { mcp: [server({ headers: { 'X-Token': 'a\nb' } })] } }), false],
  ['agent not boolean', base({ provides: { mcp: [server({ agent: 'yes' })] } }), false],
  ['relative expert path', base({ provides: { experts: [{ id: 'e', path: 'experts/e' }] } }), false],
  ['too many servers', base({ provides: { mcp: Array.from({ length: 17 }, (_, i) => server({ name: 's' + i })) } }), false],
  ['profile name invalid', base({ session: { profiles: { 'bad name': {} } } }), false],
  ['empty restrict match', base({ session: { profiles: { default: { restrict_servers: [{ match: [], whitelist: ['a'] }] } } } }), false],
  ['empty restrict whitelist', base({ session: { profiles: { default: { restrict_servers: [{ match: ['a'], whitelist: [] }] } } } }), false],
  // 引擎把空白名单当作不限制，所以清单不许写空数组
  ['empty mcp whitelist', base({ session: { profiles: { default: { mcp: { tools: { whitelist: [] } } } } } }), false],
  ['empty builtin whitelist', base({ session: { profiles: { default: { builtin_tools: { whitelist: [] } } } } }), false],
  ['variant value is an object', base({ session: { profiles: { default: { variants: [{ when: { kind: {} } }] } } } }), false],
  ['lifecycle not boolean', base({ lifecycle: 1 }), false],
  // 跨字段：schema 表达不了，只有解析器拒绝
  ['duplicate server names', base({ provides: { mcp: [server(), server()] } }), false, true],
  ['profile names a server that is not declared', base({ session: { profiles: { default: { mcp: { other: {} } } } } }), false, true],
  ['profile whitelists a tool the server does not have', base({ session: { profiles: { default: { mcp: { tools: { whitelist: ['missing'] } } } } } }), false, true],
  ['profile names a UI-only server', base({ provides: { mcp: [server({ agent: false })] }, session: { profiles: { default: { mcp: { tools: {} } } } } }), false, true],
  ['url with credentials', base({ provides: { mcp: [server({ url: 'http://user:pass@127.0.0.1/mcp' })] } }), false],
]

test('the manifest JSON Schema and the parser agree on accepted and rejected manifests', () => {
  const validate = new Ajv({ allErrors: true, strict: true, allowUnionTypes: true }).compile(CAPABILITY_MANIFEST_SCHEMA)
  for (const [name, manifest, parsed, schema = parsed] of SAMPLES) {
    let accepted = true
    try { parseCapabilityManifest(manifest) } catch (error) {
      assert.ok(isManifestError(error), name)
      accepted = false
    }
    assert.equal(accepted, parsed, `parser on "${name}"`)
    assert.equal(validate(manifest), schema, `schema on "${name}": ${JSON.stringify(validate.errors)}`)
  }
})
