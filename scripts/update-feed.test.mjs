import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { RELEASE_NOTES_HISTORY_LIMIT, releaseNotesFile, releaseNotesHistory, stageUpdateFeed, updateFeedUrl } from './update-feed.mjs'
import { packageCommands } from './package.mjs'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { parseUpdateInfo } = require('electron-updater/out/providers/Provider.js')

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

test('release history includes archived stable versions in descending version order and preserves current overrides', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-release-history-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const directory = join(root, 'release-notes')
  mkdirSync(directory)
  for (const [name, note] of Object.entries({
    '26.912.1.md': 'Current release', '26.911.9.md': 'Ninth release', '26.911.10.md': 'Tenth release',
    '26.910.1.md': 'Older release', '26.912.2.md': 'Future draft', '26.911.11-beta.1.md': 'Prerelease draft',
    '26.911.00.md': 'Invalid version', '26.904.2.md': '  ', 'UNRELEASED.md': 'Unreleased draft', 'README.md': 'Instructions',
  })) writeFileSync(join(directory, name), note)
  const expected = [
    { version: '26.912.1', note: 'Current release' }, { version: '26.911.10', note: 'Tenth release' },
    { version: '26.911.9', note: 'Ninth release' }, { version: '26.910.1', note: 'Older release' },
  ]
  assert.deepEqual(releaseNotesHistory(root, '26.912.1'), expected)
  const overridden = [{ version: '26.912.1', note: 'Custom current notes' }, ...expected.slice(1)]
  assert.deepEqual(releaseNotesHistory(root, '26.912.1', ' Custom current notes '), overridden)
  assert.deepEqual(releaseNotesHistory(root, '26.912.1', overridden), overridden)
  assert.throws(() => releaseNotesHistory(root, 'not-a-version'), /无效/)
})

test('the feed carries only the most recent release notes so the index stops growing with every version', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-release-history-limit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const directory = join(root, 'release-notes')
  mkdirSync(directory)
  for (let day = 1; day <= 25; day++) writeFileSync(join(directory, `26.9${String(day).padStart(2, '0')}.1.md`), `Release ${day}`)
  const history = releaseNotesHistory(root, '26.925.1')
  assert.equal(RELEASE_NOTES_HISTORY_LIMIT, 15)
  assert.equal(history.length, RELEASE_NOTES_HISTORY_LIMIT)
  assert.equal(history[0].version, '26.925.1')
  assert.equal(history.at(-1).version, '26.911.1', '最早的记录被裁掉，最新的保留')
  assert.equal(releaseNotesHistory(root, '26.925.1', 'Custom notes', 3).length, 3)
  assert.equal(releaseNotesHistory(root, '26.925.1', 'Custom notes', 3)[0].note, 'Custom notes')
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
    mkdirSync(join(root, 'release-notes'))
    writeFileSync(join(root, 'release-notes/26.904.2.md'), 'Earlier release notes')
    writeFileSync(join(root, 'release-notes/26.909.1.md'), 'Default current notes')
    writeFileSync(join(root, 'release-notes/26.910.1.md'), 'Unpublished future notes')
    const directory = stageUpdateFeed(root, { os, arch })
    assert.deepEqual(readFileSync(join(directory, name)), payload)
    const published = readFileSync(join(directory, metadata), 'utf8')
    const info = parseUpdateInfo(published, metadata, new URL('https://updates.example.test/' + metadata))
    const original = parseUpdateInfo(data, metadata, new URL('https://updates.example.test/' + metadata))
    assert.deepEqual(info, { ...original, releaseNotes: [
      { version: '26.909.1', note: '### New\n- Update notes' },
      { version: '26.904.2', note: 'Earlier release notes' },
    ] })
    assert.equal(readFileSync(join(out, metadata), 'utf8'), published)
    // 上次本地打包留下的旧版本产物不能跟着一起上传：再次整理时目录先清空
    const stale = join(directory, `MonkeyAI-26.908.9-${os}-${suffix}`)
    writeFileSync(stale, 'previous local build')
    stageUpdateFeed(root, { os, arch })
    assert.equal(existsSync(stale), false, 'staging clears artifacts from earlier versions')
    assert.equal(readFileSync(join(directory, metadata), 'utf8'), published, 'repeat staging preserves overrides without duplicating history')
    assert.ok(existsSync(join(directory, name + '.blockmap')))
    writeFileSync(join(out, name), 'damaged')
    assert.throws(() => stageUpdateFeed(root, { os, arch }), /校验失败/)
    writeFileSync(join(out, metadata), data.replace('version: 26.909.1', 'version: 26.904.2'))
    assert.throws(() => stageUpdateFeed(root, { os, arch }), /元数据版本/)
  })
}

test('未签名产物的 -unsigned 文件名会被更新索引认出来，签名产物不会', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-update-feed-unsigned-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const out = join(root, 'apps/desktop/dist')
  mkdirSync(out, { recursive: true })
  writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ productName: 'MonkeyAI', version: '26.909.1' }))
  mkdirSync(join(root, 'release-notes'))
  writeFileSync(join(root, 'release-notes/26.909.1.md'), 'Unsigned notes')

  const unsigned = 'MonkeyAI-26.909.1-mac-arm64-unsigned.zip'
  const payload = Buffer.from('unsigned payload')
  writeFileSync(join(out, unsigned), payload)
  const metadata = `version: 26.909.1\nfiles:\n  - url: ${unsigned}\n    sha512: ${createHash('sha512').update(payload).digest('base64')}\n    size: ${payload.length}\n`
  writeFileSync(join(out, 'latest-mac.yml'), metadata)

  // 未签名目标认它，并整理进更新目录
  const staged = stageUpdateFeed(root, { os: 'mac', arch: 'arm64', unsigned: true })
  assert.deepEqual(readFileSync(join(staged, unsigned)), payload)

  // 同一份元数据在签名目标下不能通过：文件名必须与是否未签名一致
  assert.throws(() => stageUpdateFeed(root, { os: 'mac', arch: 'arm64' }), /路径或架构不正确/)
})
