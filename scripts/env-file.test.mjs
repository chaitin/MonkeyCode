import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mergeEnvFile, parseEnvFile } from './env-file.mjs'

test('.env 支持注释、空行、export、引号与行尾注释', () => {
  const parsed = parseEnvFile(`
# 注释
OTA_OSS_REGION=oss-cn-hangzhou

export OTA_OSS_BUCKET="my-bucket"
OTA_OSS_PREFIX='public/mobile'
OTA_PUBLIC_BASE_URL=https://example.invalid/mobile/   # 行尾注释
OTA_EMPTY=
OTA_QUOTED_HASH="a#b"
OTA_SPACED = value with spaces
`)
  assert.deepEqual(parsed, {
    OTA_OSS_REGION: 'oss-cn-hangzhou',
    OTA_OSS_BUCKET: 'my-bucket',
    OTA_OSS_PREFIX: 'public/mobile',
    OTA_PUBLIC_BASE_URL: 'https://example.invalid/mobile/',
    OTA_EMPTY: '',
    OTA_QUOTED_HASH: 'a#b',
    OTA_SPACED: 'value with spaces',
  })
})

test('.env 双引号展开转义，单引号保持原样', () => {
  assert.deepEqual(parseEnvFile('A="line1\\nline2"\nB=\'line1\\nline2\'\nC="say \\"hi\\""'), {
    A: 'line1\nline2',
    B: 'line1\\nline2',
    C: 'say "hi"',
  })
})

test('.env 拒绝非法变量名与无法解析的行，且不泄露行内容', () => {
  for (const text of ['9BAD=x', 'BAD-NAME=x', 'no equals sign', '=novalue']) {
    assert.throws(() => parseEnvFile(text), error => {
      assert.ok(!error.message.includes('novalue') && !error.message.includes('equals'))
      return true
    })
  }
})

test('.env 缺失时原样返回环境，存在时只补缺失键且环境变量优先', t => {
  const directory = mkdtempSync(join(tmpdir(), 'env-file-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  assert.deepEqual(mergeEnvFile({ A: '1' }, directory), { A: '1' })

  writeFileSync(join(directory, '.env'), 'A=from-file\nB=from-file\nC=\n')
  const merged = mergeEnvFile({ A: 'from-env', C: 'from-env', D: 'kept' }, directory)
  // 非空环境变量优先；空白值视为未设置，可被 .env 补齐。
  assert.deepEqual(merged, { A: 'from-env', B: 'from-file', C: 'from-env', D: 'kept' })
  assert.deepEqual(mergeEnvFile({ A: 'from-env', C: '   ' }, directory), { A: 'from-env', B: 'from-file', C: '' })
})

test('.env 里无法解析时直接失败，不静默忽略配置错误', t => {
  const directory = mkdtempSync(join(tmpdir(), 'env-file-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, '.env'), 'OK=1\nthis line is broken\n')
  assert.throws(() => mergeEnvFile({}, directory), /无法解析/)
})
