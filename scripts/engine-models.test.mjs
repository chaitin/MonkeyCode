import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ENGINE_MODEL_COPIES, syncEngineModels } from './engine-models.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-engine-models-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'engine')
  mkdirSync(join(source, 'internal/provider'), { recursive: true })
  writeFileSync(join(source, 'internal/provider/models.json'), JSON.stringify({
    'model:gpt-*': { context_window: 128000, max_output: 4096, supports_images: true, thinking_control: 'binary', thinking_efforts: ['low', 'high'], pricing: { input: 1 } },
    'protocol:anthropic': { protocols: { anthropic: { thinking_control: 'budget', thinking_efforts: ['low'], extra: true } } },
  }))
  for (const copy of ENGINE_MODEL_COPIES) mkdirSync(join(root, copy, '..'), { recursive: true })
  return { root, source }
}

// 引擎的模型能力表有两份副本：前端用的和 Go 内核嵌入的。pnpm engine 必须两份一起写，不然 pnpm test:runtime-go 的核对会失败。
test('syncing the engine model table writes the protocol copy and the Go runtime copy identically', t => {
  const { root, source } = fixture(t)
  syncEngineModels(source, root, 'abc123')
  const copies = ENGINE_MODEL_COPIES.map(copy => readFileSync(join(root, copy), 'utf8'))
  assert.equal(copies[0], copies[1], 'both copies carry the same bytes')
  assert.deepEqual(JSON.parse(copies[0]), {
    revision: 'abc123',
    models: {
      'model:gpt-*': { context_window: 128000, max_output: 4096, supports_images: true, thinking_control: 'binary', thinking_efforts: ['low', 'high'] },
      'protocol:anthropic': { protocols: { anthropic: { thinking_control: 'budget', thinking_efforts: ['low'] } } },
    },
  })
})

// Windows 的 core.autocrlf 会把检出内容变成 CRLF。只有换行不同时不能重写，
// 否则 git status --porcelain 会认为工作区有改动，发行门禁直接拦下打包。
test('a CRLF checkout that already matches the catalog is left byte-for-byte untouched', t => {
  const { root, source } = fixture(t)
  syncEngineModels(source, root, 'abc123')
  for (const copy of ENGINE_MODEL_COPIES) {
    const path = join(root, copy)
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll('\n', '\r\n'))
  }
  syncEngineModels(source, root, 'abc123')
  for (const copy of ENGINE_MODEL_COPIES) {
    assert.ok(readFileSync(join(root, copy), 'utf8').includes('\r\n'), `${copy} keeps the CRLF the checkout produced`)
  }

  // 真正的差异仍然要重写，并且写回规范的 LF。
  syncEngineModels(source, root, 'def456')
  for (const copy of ENGINE_MODEL_COPIES) {
    const content = readFileSync(join(root, copy), 'utf8')
    assert.ok(!content.includes('\r\n'), `${copy} is written back with LF`)
    assert.equal(JSON.parse(content).revision, 'def456')
  }
})
