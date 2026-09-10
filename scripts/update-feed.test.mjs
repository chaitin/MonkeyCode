import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { releaseNotesFile, stageUpdateFeed, updateFeedUrl } from './update-feed.mjs'
import { packageCommands } from './package.mjs'

test('one update root becomes separate feeds and is embedded in the packaging arguments', () => {
  const target = { os: 'linux', arch: 'x64' }
  const url = updateFeedUrl('https://updates.example.test/releases/', target)
  assert.equal(url, 'https://updates.example.test/releases/linux/x64/')
  assert.ok(packageCommands('/project', target, url).at(-1).args.includes('--config.publish.url=' + url))
  assert.equal(updateFeedUrl('http://127.0.0.1:8765', target), 'http://127.0.0.1:8765/linux/x64/')
  for (const bad of ['http://updates.example.test', 'file:///tmp', 'https://user:password@example.test', 'https://example.test?token=secret']) assert.throws(() => updateFeedUrl(bad, target))
})

test('release builds require notes for the current version and pass the file to electron-builder', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-release-notes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'apps/desktop'), { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ version: '26.909.1' }))
  assert.equal(releaseNotesFile(root), undefined)
  assert.throws(() => releaseNotesFile(root, undefined, true), /更新日志/)
  mkdirSync(join(root, 'release-notes'))
  const file = join(root, 'release-notes/26.909.1.md')
  writeFileSync(file, '## New\n\n- Release notes')
  assert.equal(releaseNotesFile(root, undefined, true), file)
  assert.ok(packageCommands(root, { os: 'linux', arch: 'x64' }, undefined, file).at(-1).args.includes('--config.releaseInfo.releaseNotesFile=' + file))
  writeFileSync(file, '   ')
  assert.throws(() => releaseNotesFile(root, undefined, true), /不能为空/)
})

for (const [os, arch, metadata, suffix] of [['linux', 'x64', 'latest-linux.yml', 'x86_64.AppImage'], ['linux', 'arm64', 'latest-linux-arm64.yml', 'arm64.AppImage'], ['win', 'x64', 'latest.yml', 'x64.exe'], ['mac', 'arm64', 'latest-mac.yml', 'arm64.zip']]) {
  test(`stages a verified ${os}/${arch} feed and rejects stale metadata or damaged downloads`, t => {
    const root = mkdtempSync(join(tmpdir(), 'monkeyai-update-feed-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const out = join(root, 'apps/desktop/dist')
    mkdirSync(out, { recursive: true })
    writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI', version: '26.909.1' }))
    const name = `MonkeyAI-26.909.1-${os}-${suffix}`
    const payload = Buffer.from('test update payload')
    const data = `version: 26.909.1\nreleaseNotes: |\n  ### New\n  - Update notes\nfiles:\n  - url: ${name}\n    sha512: ${createHash('sha512').update(payload).digest('base64')}\n    size: ${payload.length}\n`
    writeFileSync(join(out, name), payload)
    writeFileSync(join(out, name + '.blockmap'), 'block map')
    writeFileSync(join(out, metadata), data)
    const directory = stageUpdateFeed(root, { os, arch })
    assert.deepEqual(readFileSync(join(directory, name)), payload)
    assert.equal(readFileSync(join(directory, metadata), 'utf8'), data)
    assert.ok(existsSync(join(directory, name + '.blockmap')))
    writeFileSync(join(out, name), 'damaged')
    assert.throws(() => stageUpdateFeed(root, { os, arch }), /校验失败/)
    writeFileSync(join(out, metadata), data.replace('version: 26.909.1', 'version: 26.904.2'))
    assert.throws(() => stageUpdateFeed(root, { os, arch }), /元数据版本/)
  })
}
