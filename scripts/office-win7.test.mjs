/**
 * [INPUT]: 依赖 Office 产物校验、真实 Windows PE 夹具与临时源码目录。
 * [OUTPUT]: 验证跨主机暂存、源码/字节/字体不匹配拒绝与缓存隔离。
 * [POS]: Win7 Office 预编译输入回归；夹具不代表执行过 Rust 或 Windows 构建。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { inspectWin7Office, officeOutput, stageWin7Office } from './office-win7.mjs'
import { digest, inspectRustBinary, officeLock, treeHash } from './rust-win7.mjs'
import { cleanBuildInputs } from './package.mjs'

function fixture(t) {
  const project = mkdtempSync(join(tmpdir(), 'win7-office-input-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const source = join(project, 'vendor/docserver')
  mkdirSync(join(source, 'office-preview-server'), { recursive: true })
  writeFileSync(join(source, 'office-preview-server/Cargo.lock'), 'fixture lock')
  writeFileSync(join(source, 'font_subtitution.yaml'), 'fixture font mapping')
  const input = officeOutput(project)
  mkdirSync(input, { recursive: true })
  const load = createRequire(new URL('../apps/desktop-win7/package.json', import.meta.url))
  const data = readFileSync(join(dirname(load.resolve('node-pty/package.json')), 'prebuilds/win32-x64/winpty-agent.exe'))
  const record = { schema:1,flavor:'win7',program:'office-preview-server',channel:officeLock.channel,target:officeLock.target,compiler:`rustc ${officeLock.rustVersion} (test fixture)`,msvc:{kind:'windows-msvc'},crtStatic:true,win32Winnt:officeLock.win32Winnt,buildStd:officeLock.buildStd,sourceSha256:treeHash(source),cargoLockSha256:digest(readFileSync(join(source,'office-preview-server/Cargo.lock'))),sha256:digest(data),payloadSha256:inspectRustBinary(data,'test PE fixture').payloadSha256 }
  writeFileSync(join(input, 'office-preview-server.exe'), data)
  writeFileSync(join(input, 'office-build.json'), JSON.stringify(record))
  copyFileSync(join(source, 'font_subtitution.yaml'), join(input, 'font_subtitution.yaml'))
  return { project, source, input, record, data }
}

test('任何组包主机均可暂存校验后的 Office 输入；清理输出不会删除缓存', t => {
  const f = fixture(t)
  stageWin7Office(f.project, f.input)
  assert.deepEqual(readFileSync(join(f.project, 'apps/desktop-win7/resources/bin/win-x64/office-preview-server.exe')), f.data)
  cleanBuildInputs(f.project, { os:'win',arch:'x64',flavor:'win7' })
  assert.deepEqual(inspectWin7Office(f.project, f.input).data, f.data)
  stageWin7Office(f.project, f.input)
  assert.deepEqual(JSON.parse(readFileSync(join(f.project, 'apps/desktop-win7/resources/build/office-build.json'))), f.record)
})

test('已构建文件被修改、来源不明或源码变更时拒绝复用', t => {
  const f = fixture(t)
  writeFileSync(join(f.input, 'office-preview-server.exe'), Buffer.concat([f.data, Buffer.from('changed')]))
  assert.throws(() => inspectWin7Office(f.project, f.input), /digest mismatch/)
  writeFileSync(join(f.input, 'office-preview-server.exe'), f.data)
  writeFileSync(join(f.input, 'office-build.json'), JSON.stringify({ ...f.record,msvc:{kind:'unknown'} }))
  assert.throws(() => inspectWin7Office(f.project, f.input), /compiler configuration/)
  writeFileSync(join(f.input, 'office-build.json'), JSON.stringify(f.record))
  writeFileSync(join(f.source, 'office-preview-server/Cargo.lock'), 'updated lock')
  assert.throws(() => inspectWin7Office(f.project, f.input), /different source/)
})

test('字体映射必须与当前源码一致', t => {
  const f = fixture(t)
  writeFileSync(join(f.input, 'font_subtitution.yaml'), 'another mapping')
  assert.throws(() => stageWin7Office(f.project, f.input), /font mapping/)
})
