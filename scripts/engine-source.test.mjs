import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pinnedEngineRevision, resolveEngineSource } from './engine-source.mjs'

const git = (cwd, args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function fixture(t) {
  const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-engine-source-'))
  t.after(() => rmSync(temporary, { recursive: true, force: true }))
  const root = join(temporary, 'desktop'), original = join(temporary, 'engine source')
  for (const directory of [root, original]) { mkdirSync(directory); git(directory, ['init', '-q']) }
  writeFileSync(join(original, 'go.mod'), 'module github.com/chaitin/ohmyagent\n\ngo 1.24\n')
  git(original, ['add', 'go.mod']); git(original, ['commit', '-qm', 'fixture'])
  const revision = git(original, ['rev-parse', 'HEAD'])
  return { root, original, revision, source: join(root, 'vendor/ohmyagent'), initialize() {
    git(root, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '--name', 'ohmyagent', original, 'vendor/ohmyagent'])
    git(root, ['commit', '-qm', 'submodule'])
  } }
}

test('an uninitialized submodule reports the exact setup command', t => {
  const f = fixture(t)
  assert.throws(() => resolveEngineSource(f.root), /git submodule update --init --recursive/)
})

test('the default engine is the recorded submodule revision and resolves after a recursive clone', t => {
  const f = fixture(t); f.initialize()
  assert.equal(pinnedEngineRevision(f.root), f.revision)
  assert.deepEqual(resolveEngineSource(f.root), { directory: f.source, revision: f.revision, version: f.revision.slice(0, 12), dirty: false })
  const clone = join(f.root, '..', 'fresh clone')
  git(f.root, ['-c', 'protocol.file.allow=always', 'clone', '--recurse-submodules', f.root, clone])
  assert.equal(resolveEngineSource(clone).revision, f.revision)
})

test('default builds reject dirty engines and unstaged submodule upgrades', t => {
  const f = fixture(t); f.initialize()
  writeFileSync(join(f.source, 'change.txt'), 'changed')
  assert.throws(() => resolveEngineSource(f.root), /clean source tree/)
  git(f.source, ['add', 'change.txt']); git(f.source, ['commit', '-qm', 'upgrade'])
  const next = git(f.source, ['rev-parse', 'HEAD'])
  assert.throws(() => resolveEngineSource(f.root), /recorded revision/)
  git(f.root, ['add', 'vendor/ohmyagent'])
  assert.equal(resolveEngineSource(f.root).revision, next)
  assert.throws(() => resolveEngineSource(f.root, { revision: f.revision }), /recorded revision/)
})

test('explicit development sources retain dirty version reporting, while locked overrides remain strict', t => {
  const f = fixture(t)
  assert.equal(resolveEngineSource(f.root, { source: f.original }).revision, f.revision)
  writeFileSync(join(f.original, 'local.txt'), 'local changes')
  assert.equal(resolveEngineSource(f.root, { source: f.original }).version, f.revision.slice(0, 12) + '-dirty')
  assert.throws(() => resolveEngineSource(f.root, { source: f.original, revision: f.revision }), /clean source tree/)
  assert.throws(() => resolveEngineSource(f.root, { source: f.original, revision: '0'.repeat(40) }), /recorded revision/)
})

test('a directory inside the parent repository cannot masquerade as an engine checkout', t => {
  const f = fixture(t)
  mkdirSync(f.source, { recursive: true })
  writeFileSync(join(f.source, 'go.mod'), 'module fake\n')
  assert.throws(() => resolveEngineSource(f.root), /own Git checkout/)
  assert.throws(() => pinnedEngineRevision(f.root), /resolved submodule/)
})
