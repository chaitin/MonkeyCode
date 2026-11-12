import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sha256 } from './mobile-release-info.mjs'
import { publishMobileRelease, platformList, prepareCandidate, platformRelease } from './publish-mobile-release.mjs'
import { createOssStore, ossConfiguration, safeRelativePath } from './mobile-oss.mjs'
import { createServer } from 'node:http'
import { readRemote } from './publish-mobile-release.mjs'
import { versionCodeOf } from './version-format.mjs'

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'mobile-publish-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const objects = new Map()
  const writes = []
  const privateObjects = new Set()
  let webdavState = null
  let sourceWrites = 0
  const source = {
    async load() { return webdavState ? { state: structuredClone(webdavState), etag: `"${sha256(Buffer.from(JSON.stringify(webdavState)))}"` } : null },
    async save(state, etag) {
      assert.equal(etag, webdavState ? `"${sha256(Buffer.from(JSON.stringify(webdavState)))}"` : null)
      sourceWrites++
      webdavState = structuredClone(state)
    },
  }
  let locks = 0
  const store = {
    async get(path) { assert.ok(!path.startsWith('versions/'), '不得从 OSS 读取旧版本归档'); const bytes = objects.get(path); return bytes ? { bytes: Buffer.from(bytes), etag: '"' + sha256(bytes) + '"' } : null },
    async list() { throw new Error('发布器不得再列举 OSS 版本归档') },
    async put(path, input, options = {}) { assert.ok(!path.startsWith('versions/'), '不得向 OSS 写独立版本 JSON'); writes.push(path); if (options.private) privateObjects.add(path); else privateObjects.delete(path); objects.set(path, Buffer.isBuffer(input) ? input : readFileSync(input)) },
    async lock(action) { locks++; return action() },
  }
  const apk = Buffer.from('已正式签名的测试 APK 占位（本测试不伪造真实签名验证）')
  const file = join(directory, 'fixture.apk')
  writeFileSync(file, apk)
  const candidate = version => ({
    version, tag: `v${version}`, commit: 'a'.repeat(40),
    changelog: { items: ['手机变化。'] },
    android: { applicationId: 'com.chaitin.monkeyai', versionCode: versionCodeOf(version), minSdk: 24, certificateSha256: 'b'.repeat(64), artifacts: [{ abi: 'arm64-v8a', path: `apk/MonkeyAI-${version}-android-arm64.apk`, size: apk.length, sha256: sha256(apk) }] },
    ios: { bundleId: 'com.chaitin.monkeyai', appStoreUrl: 'https://apps.apple.com/cn/app/id123456' },
  })
  const dependencies = {
    store, source, environment: { OTA_PUBLIC_BASE_URL: 'https://download.example.invalid/mobile/' }, log() {}, now: () => '2026-11-11T08:00:00Z',
    async prepare(tag) { const info = candidate(tag.slice(1)); return { info, previousTag: 'v26.1110.1', files: [{ file, artifact: info.android.artifacts[0] }], cleanup() {} } },
    async publicRead(url) { const path = new URL(url).pathname.replace('/mobile/', ''); if (privateObjects.has(path)) throw new Error('不允许匿名读取私有归档'); const bytes = objects.get(path); if (!bytes) throw new Error('公开文件不存在'); return { bytes, size: bytes.length, sha256: sha256(bytes) } },
  }
  const run = (command, options) => publishMobileRelease(command, options, dependencies)
  const json = path => path.startsWith('versions/') ? structuredClone(webdavState.versions[path.slice(9, -5)]) : JSON.parse(objects.get(path).toString())
  const seed = info => { webdavState ??= { updatedAt: '2026-11-11T08:00:00Z', versions: {} }; webdavState.versions[info.version] = structuredClone(info) }
  return { run, objects, writes, privateObjects, json, seed, state: () => structuredClone(webdavState), sourceWrites: () => sourceWrites, release: (platform = 'android') => json(`release-${platform}.json`), dependencies, candidate, file, directory, locks: () => locks }
}

test('同步不默认发布；索引最后提交，Android 和 iOS 发布状态独立推进', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1' })
  assert.equal(f.release().latest, null)
  for (const platform of ['android', 'ios', 'harmonyos']) assert.deepEqual(f.release(platform).versions, {})
  assert.equal(f.json('versions/26.1111.1.json').publishedAt, null)
  assert.deepEqual(f.writes.slice(-3), ['release-android.json', 'release-ios.json', 'release-harmonyos.json'])
  assert.equal(f.objects.has('versions/26.1111.1.json'), false)
  assert.equal(f.sourceWrites(), 1)
  assert.equal(f.objects.has('release.json'), false)
  assert.equal(f.objects.has('version-history.json'), false)
  await f.run('alter-platforms', { version: '26.1111.1', add: 'android' })
  assert.equal(f.release().latest.version, '26.1111.1')
  assert.equal(f.release('ios').latest, null)
  assert.deepEqual(f.release('ios').versions, {})
  f.dependencies.now = () => '2026-11-12T08:00:00Z'
  await f.run('alter-platforms', { version: '26.1111.1', add: 'ios' })
  const record = f.json('versions/26.1111.1.json')
  assert.deepEqual(record.platforms, ['android', 'ios'])
  assert.equal(record.publishedAt, '2026-11-11T08:00:00Z')
  assert.equal(f.release('ios').latest.version, '26.1111.1')
  assert.equal(f.release('ios').latest.versionCode, 26111101)
  await f.run('alter-platforms', { version: '26.1111.1', remove: 'ios' })
  assert.equal(f.release('ios').latest, null)
  assert.deepEqual(f.release('ios').versions, {})
  assert.deepEqual(Object.keys(f.release().versions), ['26.1111.1'])
})

test('每个平台一份自含快照，latest 无详情路径，原始历史与平台状态只存 WebDAV', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  const firstAt = f.release().updatedAt
  await f.run('alter-platforms', { version: '26.1111.1', add: 'ios' })
  const release = f.release()
  assert.deepEqual(Object.keys(release).sort(), ['latest', 'platform', 'updatedAt', 'versions'])
  assert.equal(release.platform, 'android')
  assert.equal(release.latest.versionInfo, undefined)
  const { platforms, ...publicInfo } = f.json('versions/26.1111.1.json')
  assert.deepEqual(platforms, ['android', 'ios'])
  assert.deepEqual(release.versions['26.1111.1'], publicInfo)
  for (const platform of ['android', 'ios', 'harmonyos']) {
    assert.doesNotMatch(JSON.stringify(f.release(platform)), /"(?:recentVersions|platforms)"/)
  }
  assert.deepEqual(Object.keys(release.versions), ['26.1111.1'])
  assert.equal(release.publishedAt, undefined)
  assert.ok(Date.parse(release.updatedAt) > Date.parse(firstAt))
  f.dependencies.now = () => '2026-11-10T08:00:00Z'
  await f.run('alter-platforms', { version: '26.1111.1', remove: 'ios' })
  assert.ok(Date.parse(f.release().updatedAt) > Date.parse(release.updatedAt))
  assert.equal(f.objects.has('version-history.json'), false)
  for (const path of ['release-android.json', 'release-ios.json', 'release-harmonyos.json']) {
    const value = f.json(path)
    assert.equal(value.schemaVersion, undefined)
    assert.equal(value.revision, undefined)
    assert.equal(value.previousTag, undefined)
    assert.equal(value.changelog?.fromTag, undefined)
    assert.equal(value.changelog?.toTag, undefined)
    assert.doesNotMatch(JSON.stringify(value), /published_platforms/)
  }
})

test('先按平台筛选已发布版本再数值降序截取五版，撤回只移除该平台快照记录', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'ios' })
  for (const suffix of [2, 3, 4, 5, 6, 10]) await f.run('sync', { tag: `v26.1111.${suffix}`, 'published-platforms': 'android' })
  const recent = ['26.1111.10', '26.1111.6', '26.1111.5', '26.1111.4', '26.1111.3']
  assert.deepEqual(Object.keys(f.release().versions), recent)
  assert.equal(f.release('ios').latest.version, '26.1111.1')
  assert.equal(f.release('ios').versions['26.1111.1'].version, '26.1111.1')
  assert.deepEqual(Object.keys(f.release('ios').versions), ['26.1111.1'])
  assert.deepEqual(f.release('harmonyos').versions, {})
  assert.equal(Object.keys(f.state().versions).length, 7)
  await f.run('alter-platforms', { version: '26.1111.10', remove: 'android' })
  assert.equal(f.release().latest.version, '26.1111.6')
  assert.deepEqual(Object.keys(f.release().versions), ['26.1111.6', '26.1111.5', '26.1111.4', '26.1111.3', '26.1111.2'])
  const publishedAt = f.json('versions/26.1111.6.json').publishedAt
  await f.run('alter-platforms', { version: '26.1111.6', remove: 'android' })
  assert.equal(f.release().latest.version, '26.1111.5')
  assert.equal(f.json('versions/26.1111.6.json').publishedAt, publishedAt)
  assert.deepEqual(Object.keys(f.release().versions), ['26.1111.5', '26.1111.4', '26.1111.3', '26.1111.2'])
  await f.run('alter-platforms', { version: '26.1111.2', add: 'ios' })
  assert.deepEqual(Object.keys(f.release('ios').versions), ['26.1111.2', '26.1111.1'])
  assert.equal(f.release('ios').latest.version, '26.1111.2')
  assert.deepEqual(f.json('versions/26.1111.2.json').platforms, ['android', 'ios'])
  assert.equal(Object.keys(f.state().versions).length, 7)
})

test('WebDAV 状态先写，OSS 平台文件中断后可由 WebDAV 完整历史重建', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  const before = f.objects.get('release-android.json')
  const put = f.dependencies.store.put
  f.dependencies.store.put = async (path, ...args) => { if (path === 'release-android.json') throw new Error('平台入口写入暂时失败'); return put(path, ...args) }
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', remove: 'android' }), /暂时失败/)
  assert.deepEqual(f.json('versions/26.1111.1.json').platforms, [])
  assert.equal(f.objects.get('release-android.json'), before)
  f.dependencies.store.put = put
  await f.run('alter-platforms', { version: '26.1111.1', remove: 'android' })
  assert.equal(f.release().latest, null)
})

test('所有平台跳版均把中间日志按数值版本升序前置到下一发布版，生成不改原归档且不重复追加', t => {
  const f = fixture(t)
  for (const platform of ['android', 'ios', 'harmonyos']) {
    const archive = Object.fromEntries([10, 1, 3, 2].map(suffix => {
      const version = `26.1111.${suffix}`
      return [version, { ...f.candidate(version), harmonyos: { downloadUrl: 'https://download.example.invalid/app.hap' },
        platforms: suffix === 2 || suffix === 3 ? [] : ['android', 'ios', 'harmonyos'],
        publishedAt: suffix === 2 || suffix === 3 ? null : '2026-11-11T08:00:00Z',
        changelog: { items: suffix === 3 ? [] : [`${suffix}-第一条`, `${suffix}-第二条`] },
      }]
    }))
    const before = structuredClone(archive)
    const release = platformRelease(archive, platform, '2026-11-11T08:00:00Z')
    assert.deepEqual(Object.keys(release.versions), ['26.1111.10', '26.1111.1'])
    assert.deepEqual(release.versions['26.1111.1'].changelog.items, ['1-第一条', '1-第二条'])
    assert.deepEqual(release.versions['26.1111.10'].changelog.items, ['2-第一条', '2-第二条', '10-第一条', '10-第二条'])
    assert.deepEqual(archive, before)
    assert.deepEqual(platformRelease(archive, platform, release.updatedAt), release)
  }
})

test('跳版日志勘误、补标与撤回会重算合并区间，连续发布的平台仍保留独立日志', async t => {
  const f = fixture(t)
  const prepare = f.dependencies.prepare
  f.dependencies.prepare = async tag => {
    const candidate = await prepare(tag)
    candidate.info.changelog.items = [tag.slice(1)]
    return candidate
  }
  for (const suffix of [1, 2, 3]) await f.run('sync', { tag: `v26.1111.${suffix}`, 'published-platforms': 'android' })
  await f.run('alter-platforms', { version: '26.1111.1', add: 'ios' })
  await f.run('alter-platforms', { version: '26.1111.3', add: 'ios' })
  assert.deepEqual(f.release('ios').versions['26.1111.3'].changelog.items, ['26.1111.2', '26.1111.3'])
  assert.deepEqual(f.release().versions['26.1111.3'].changelog.items, ['26.1111.3'])
  await f.run('alter-changelog', { version: '26.1111.2', add: '补充说明' })
  assert.deepEqual(f.release('ios').versions['26.1111.3'].changelog.items, ['26.1111.2', '补充说明', '26.1111.3'])
  await f.run('sync', { tag: 'v26.1111.3' })
  assert.deepEqual(f.release('ios').versions['26.1111.3'].changelog.items, ['26.1111.2', '补充说明', '26.1111.3'])
  assert.deepEqual(f.json('versions/26.1111.3.json').changelog.items, ['26.1111.3'])
  await f.run('alter-platforms', { version: '26.1111.2', add: 'ios' })
  assert.deepEqual(f.release('ios').versions['26.1111.2'].changelog.items, ['26.1111.2', '补充说明'])
  assert.deepEqual(f.release('ios').versions['26.1111.3'].changelog.items, ['26.1111.3'])
  await f.run('alter-platforms', { version: '26.1111.2', remove: 'ios' })
  assert.deepEqual(f.release('ios').versions['26.1111.3'].changelog.items, ['26.1111.2', '补充说明', '26.1111.3'])
  await f.run('alter-platforms', { version: '26.1111.3', remove: 'ios' })
  assert.deepEqual(Object.keys(f.release('ios').versions), ['26.1111.1'])
  assert.deepEqual(f.release('ios').versions['26.1111.1'].changelog.items, ['26.1111.1'])
})

test('首次平台发布汇总此前归档日志，五版窗口的边界仍以窗口外上一平台发布版划分', t => {
  const f = fixture(t)
  const archive = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(suffix => {
    const version = `26.1111.${suffix}`
    return [version, { ...f.candidate(version), platforms: suffix >= 2 ? ['android'] : [],
      publishedAt: suffix >= 2 ? '2026-11-11T08:00:00Z' : null, changelog: { items: [`${suffix}`] } }]
  }))
  const release = platformRelease(archive, 'android', '2026-11-11T08:00:00Z')
  assert.deepEqual(Object.keys(release.versions), ['26.1111.7', '26.1111.6', '26.1111.5', '26.1111.4', '26.1111.3'])
  assert.deepEqual(release.versions['26.1111.3'].changelog.items, ['3'])
  const firstRelease = platformRelease(Object.fromEntries(Object.entries(archive).slice(0, 2)), 'android', release.updatedAt)
  assert.deepEqual(firstRelease.versions['26.1111.2'].changelog.items, ['1', '2'])
})

test('缺少迁移后的发布状态时拒绝发布，不从废弃历史猜测或覆盖状态', async t => {
  const f = fixture(t)
  const legacy = f.candidate('26.1111.1')
  f.seed(legacy)
  await assert.rejects(f.run('sync', { tag: 'v26.1111.1' }), /先迁移/)
  assert.equal(f.writes.length, 0)
})

test('快照匿名校验失败不误报成功，且不会尝试匿名获取私有版本对象', async t => {
  const f = fixture(t)
  const read = f.dependencies.publicRead
  const paths = []
  f.dependencies.publicRead = async url => {
    paths.push(new URL(url).pathname)
    if (url.endsWith('/release-android.json')) return { bytes: Buffer.from('{}') }
    return read(url)
  }
  await assert.rejects(f.run('sync', { tag: 'v26.1111.1' }), /公开平台快照校验失败/)
  assert.equal(paths.some(path => path.includes('/versions/')), false)
  assert.equal(f.objects.has('release-ios.json'), false)
})

test('所有平台快照在写入前预检大小，不向客户端发布超过 4 MiB 的文件', async t => {
  const f = fixture(t)
  for (const suffix of [1, 2, 3, 4]) {
    const info = { ...f.candidate(`26.1111.${suffix}`), platforms: ['android'], publishedAt: '2026-11-11T08:00:00Z', changelog: { items: Array(300).fill('x'.repeat(4000)) } }
    f.seed(info)
  }
  await assert.rejects(f.run('sync', { tag: 'v26.1111.5' }), /快照超过客户端大小限制/)
  assert.equal(f.writes.some(path => path.startsWith('release-')), false)
})

test('跳版合并后的单份日志超过 4 MiB 时也拒绝发布，不因原始单版本较小而绕过限制', async t => {
  const f = fixture(t)
  for (const suffix of [1, 2, 3, 4]) {
    const info = { ...f.candidate(`26.1111.${suffix}`), platforms: [], publishedAt: null, changelog: { items: Array(300).fill('x'.repeat(4000)) } }
    f.seed(info)
  }
  await assert.rejects(f.run('sync', { tag: 'v26.1111.5', 'published-platforms': 'android' }), /快照超过客户端大小限制/)
  assert.equal(f.writes.some(path => path.startsWith('release-')), false)
})

test('线上已有发布而 WebDAV 状态缺失时停止，不借用公开五版或 OSS 旧归档猜测状态', async t => {
  const f = fixture(t)
  f.objects.set('release-android.json', Buffer.from(JSON.stringify({ platform: 'android', updatedAt: '2026-11-11T08:00:00Z', latest: { version: '26.1111.1', versionCode: 26111101 }, versions: {} })))
  f.objects.set('versions/26.1111.1.json', Buffer.from('废弃 OSS 归档不可作为新真源'))
  await assert.rejects(f.run('sync', { tag: 'v26.1111.2' }), /WebDAV 发布状态缺失/)
  assert.equal(f.writes.length, 0)
  assert.equal(f.sourceWrites(), 0)
})

test('WebDAV 读写失败或条件冲突时不重写 OSS 平台文件，alter 不读取 WebDAV APK', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1' })
  const before = f.writes.length
  f.dependencies.prepare = async () => { throw new Error('alter 不应读取候选或 APK') }
  f.dependencies.source.save = async () => { throw new Error('WebDAV 412') }
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', add: 'android' }), /WebDAV 412/)
  assert.equal(f.writes.length, before)
  assert.deepEqual(f.state().versions['26.1111.1'].platforms, [])
  f.dependencies.source.load = async () => { throw new Error('WebDAV 读取失败') }
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', add: 'android' }), /WebDAV 读取失败/)
  assert.equal(f.writes.length, before)
})

test('同步保留详情内的文案、发布时间和平台；旧历史文件既不读取也不写入', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  const obsolete = Buffer.from('旧历史已废弃且不再是发布真源')
  f.objects.set('version-history.json', obsolete)
  f.objects.set('release.json', obsolete)
  const info = f.json('versions/26.1111.1.json')
  info.schemaVersion = 1
  info.revision = 7
  info.changelog = { fromTag: 'v26.1110.1', toTag: info.tag, items: ['人工修改的日志。'] }
  f.seed(info)
  f.objects.set('versions/26.1111.1.json', obsolete)
  await f.run('sync', { tag: 'v26.1111.1' })
  assert.deepEqual(f.json('versions/26.1111.1.json').changelog, { items: ['人工修改的日志。'] })
  assert.deepEqual(f.json('versions/26.1111.1.json').android, info.android)
  assert.equal(f.json('versions/26.1111.1.json').publishedAt, info.publishedAt)
  assert.deepEqual(f.json('versions/26.1111.1.json').platforms, ['android'])
  assert.equal(f.objects.get('version-history.json'), obsolete)
  assert.equal(f.objects.get('release.json'), obsolete)
  assert.equal(f.objects.get('versions/26.1111.1.json'), obsolete)
  assert.equal(f.json('versions/26.1111.1.json').revision, undefined)
})

for (const legacy of [false, true]) test(`WebDAV ${legacy ? '旧' : '新'}候选溯源只在内部使用，公开 changelog 不带 tag 字段`, async t => {
  const f = fixture(t)
  const info = f.candidate('26.1111.1')
  const markdown = Buffer.from('- 手机变化。\n')
  Object.assign(info.changelog, { path: '.mobile-release-info/changelog.md', sha256: sha256(markdown) })
  if (legacy) {
    info.schemaVersion = 1
    info.changelog.fromTag = 'v26.1110.1'
    info.changelog.toTag = info.tag
  } else info.previousTag = 'v26.1110.1'
  const prepared = await prepareCandidate(info.tag, {
    environment: { ARTIFACTS_WEBDAV: 'https://files.example.invalid/root/', OTA_ANDROID_CERT_SHA256: info.android.certificateSha256 },
    inspect: () => ({ ...info.android, version: info.version, abis: ['arm64-v8a'] }),
    async read(url, options) {
      const bytes = url.endsWith('/release-entry.json') ? Buffer.from(JSON.stringify(info))
        : url.endsWith('/changelog.md') ? markdown : readFileSync(f.file)
      if (options.file) writeFileSync(options.file, bytes)
      return { bytes, size: bytes.length, sha256: sha256(bytes) }
    },
  })
  t.after(prepared.cleanup)
  assert.equal(prepared.previousTag, 'v26.1110.1')
  assert.equal(prepared.info.previousTag, undefined)
  assert.equal(prepared.info.schemaVersion, undefined)
  assert.equal(prepared.info.changelog.fromTag, undefined)
  assert.equal(prepared.info.changelog.toTag, undefined)
})

test('日志查看、改写、追加与整表替换仅修改正文；重同步保留人工编辑', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  const before = f.json('versions/26.1111.1.json')
  const list = await f.run('list-changelog', { version: '26.1111.1', json: true })
  await f.run('alter-changelog', { version: '26.1111.1', set: '1', text: '改好的手机说明。', 'if-match': list.etag })
  await assert.rejects(f.run('alter-changelog', { version: '26.1111.1', remove: '1', 'if-match': list.etag }), /ETag/)
  await f.run('alter-changelog', { version: '26.1111.1', add: '第二项。' })
  await f.run('sync', { tag: 'v26.1111.1' })
  assert.deepEqual(f.json('versions/26.1111.1.json').changelog.items, ['改好的手机说明。', '第二项。'])
  assert.deepEqual(f.release().versions['26.1111.1'].changelog.items, ['改好的手机说明。', '第二项。'])
  assert.equal(f.json('versions/26.1111.1.json').publishedAt, before.publishedAt)
  const itemsFile = join(f.directory, 'items.json')
  writeFileSync(itemsFile, JSON.stringify(['第二项。', '第一项。']))
  const current = await f.run('list-changelog', { version: '26.1111.1' })
  await f.run('alter-changelog', { version: '26.1111.1', 'items-file': itemsFile, 'if-match': current.etag })
  const reordered = await f.run('list-changelog', { version: '26.1111.1' })
  await f.run('alter-changelog', { version: '26.1111.1', remove: '2', 'if-match': reordered.etag })
  assert.deepEqual(f.json('versions/26.1111.1.json').changelog.items, ['第二项。'])
  const last = await f.run('list-changelog', { version: '26.1111.1' })
  await f.run('alter-changelog', { version: '26.1111.1', remove: '1', 'if-match': last.etag })
  assert.deepEqual(f.json('versions/26.1111.1.json').changelog.items, [])
  await assert.rejects(f.run('alter-changelog', { version: '26.1111.1', add: '   ' }), /字符串数组/)
})

test('无手机变更的空日志可同步并标注发布，整表替换为空仍要求 ETag', async t => {
  const f = fixture(t)
  const prepare = f.dependencies.prepare
  f.dependencies.prepare = async tag => {
    const candidate = await prepare(tag)
    candidate.info.changelog.items = []
    return candidate
  }
  await f.run('sync', { tag: 'v26.1111.1' })
  await f.run('alter-platforms', { version: '26.1111.1', add: 'android' })
  assert.deepEqual(f.json('versions/26.1111.1.json').changelog.items, [])
  assert.equal(f.release().latest.version, '26.1111.1')
  const file = join(f.directory, 'empty-items.json')
  writeFileSync(file, '[]')
  await assert.rejects(f.run('alter-changelog', { version: '26.1111.1', 'items-file': file }), /ETag/)
  const { etag } = await f.run('list-changelog', { version: '26.1111.1' })
  await f.run('alter-changelog', { version: '26.1111.1', 'items-file': file, 'if-match': etag })
  await f.run('sync', { tag: 'v26.1111.1' })
  assert.deepEqual(f.json('versions/26.1111.1.json').changelog.items, [])
})

test('所有 dry-run 与 list 不取写锁、不写任何对象；非法平台与无下载信息被拒绝', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'dry-run': true })
  assert.equal(f.writes.length, 0)
  assert.equal(f.locks(), 0)
  await f.run('sync', { tag: 'v26.1111.1' })
  const writes = f.writes.length
  const locks = f.locks()
  await f.run('alter-platforms', { version: '26.1111.1', add: 'ios', 'dry-run': true })
  await f.run('alter-changelog', { version: '26.1111.1', add: '预演。', 'dry-run': true })
  await f.run('list-changelog', { version: '26.1111.1' })
  assert.equal(f.writes.length, writes)
  const previousSourceWrites = f.sourceWrites()
  await f.run('alter-platforms', { version: '26.1111.1', add: 'android', 'dry-run': true })
  assert.equal(f.sourceWrites(), previousSourceWrites)
  assert.equal(f.locks(), locks)
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', add: 'harmonyos' }), /下载元数据/)
  assert.throws(() => platformList('android|ios'))
})

test('同版本 APK 变化被拒绝；公开校验失败不推进最新入口', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1' })
  const prepare = f.dependencies.prepare
  f.dependencies.prepare = async tag => {
    const candidate = await prepare(tag)
    candidate.info.android.artifacts[0].sha256 = 'c'.repeat(64)
    return candidate
  }
  await assert.rejects(f.run('sync', { tag: 'v26.1111.1' }), /拒绝覆盖/)
  const failed = fixture(t)
  failed.dependencies.publicRead = async () => { throw new Error('公开地址不可读') }
  await assert.rejects(failed.run('sync', { tag: 'v26.1111.1' }), /公开地址/)
  assert.equal(failed.objects.has('release-android.json'), false)
})

test('阿里云配置严格验证且不泄露凭据；路径不能越界', () => {
  for (const path of ['../a', '/a', 'a//b', 'https://evil/a', 'a/%2e%2e/b', 'a\\b']) assert.throws(() => safeRelativePath(path))
  assert.equal(safeRelativePath('.mobile-release-info/changelog.md'), '.mobile-release-info/changelog.md')
  assert.throws(() => ossConfiguration({ OTA_OSS_ENDPOINT: 'https://secret:password@example.invalid' }), /缺少环境变量/)
})

test('阿里云发布锁拒绝已启用版本控制的 bucket，并用防覆盖头互斥', async () => {
  const client = { async getBucketVersioning() { return { versionStatus: 'Enabled' } } }
  const store = createOssStore({ prefix: 'mobile', bucket: 'fixture' }, client)
  await assert.rejects(store.lock(() => {}), /版本控制/)
})

test('较旧版本补标不覆盖较新 latest；跳过 tag 独立归档日志，重同步和补齐 APK 均不重复合并', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  f.dependencies.prepare = async tag => {
    const info = f.candidate(tag.slice(1))
    info.changelog.items = ['最新变化。']
    return { info, previousTag: 'v26.1112.1', files: [{ file: f.file, artifact: info.android.artifacts[0] }], cleanup() {}, async readPrevious() {
      const previous = f.candidate('26.1112.1')
      previous.changelog.items = ['中间变化。']
      return { info: previous, previousTag: 'v26.1111.1' }
    } }
  }
  await f.run('sync', { tag: 'v26.1113.1', 'published-platforms': 'android' })
  assert.deepEqual(f.json('versions/26.1113.1.json').changelog.items, ['最新变化。'])
  assert.deepEqual(f.json('versions/26.1112.1.json').changelog.items, ['中间变化。'])
  assert.deepEqual(f.json('versions/26.1112.1.json').platforms, [])
  assert.equal(f.json('versions/26.1112.1.json').android, undefined)
  await f.run('sync', { tag: 'v26.1113.1' })
  await f.run('alter-platforms', { version: '26.1111.1', add: 'android,ios' })
  assert.equal(f.release().latest.version, '26.1113.1')
  assert.equal(f.release('ios').latest.version, '26.1111.1')
  const middle = f.json('versions/26.1112.1.json')
  middle.changelog.items = ['人工勘误的中间变化。']
  f.seed(middle)
  f.dependencies.prepare = async tag => {
    const info = f.candidate(tag.slice(1))
    return { info, previousTag: 'v26.1111.1', files: [{ file: f.file, artifact: info.android.artifacts[0] }], cleanup() {} }
  }
  await f.run('sync', { tag: 'v26.1112.1' })
  assert.ok(f.json('versions/26.1112.1.json').android)
  assert.deepEqual(f.json('versions/26.1112.1.json').changelog.items, ['人工勘误的中间变化。'])
  assert.deepEqual(f.json('versions/26.1113.1.json').changelog.items, ['最新变化。'])
  assert.equal(f.release().latest.version, '26.1113.1')
  assert.deepEqual(f.json('versions/26.1112.1.json').platforms, [])
})

test('分发 JSON/APK 的 PUT 显式公共读，锁保持私有；写入 404 不能误报成功', async () => {
  const objects = new Map()
  const calls = []
  const client = {
    async getBucketVersioning() { return {} },
    async get(key) { if (!objects.has(key)) throw { status: 404 }; return { content: objects.get(key), res: { headers: { etag: 'etag' } } } },
    async put(key, bytes, options) {
      calls.push({ key, headers: options.headers })
      if (key.endsWith('missing.json')) throw { status: 404, code: 'NoSuchBucket' }
      if (options.headers['x-oss-forbid-overwrite'] && objects.has(key)) throw { status: 409, code: 'FileAlreadyExists' }
      objects.set(key, bytes)
      return { res: { status: 200 } }
    },
    async delete(key) { objects.delete(key); return {} },
  }
  const store = createOssStore({ prefix: 'mobile', bucket: 'fixture' }, client)
  await store.lock(async () => {
    assert.equal(calls[0].headers['x-oss-forbid-overwrite'], 'true')
    assert.equal(calls[0].headers['x-oss-object-acl'], 'private')
    for (const path of ['release-android.json', 'release-ios.json', 'release-harmonyos.json']) {
      await store.put(path, Buffer.from('{}'))
      assert.equal(calls.at(-1).headers['x-oss-object-acl'], 'public-read')
      assert.equal(calls.at(-1).headers['Cache-Control'], 'no-cache')
    }
    await store.put('apk/app.apk', Buffer.from('apk'), { immutable: true, contentType: 'application/vnd.android.package-archive' })
    assert.equal(calls.at(-1).headers['x-oss-object-acl'], 'public-read')
    assert.equal(calls.at(-1).headers['x-oss-forbid-overwrite'], 'true')
    assert.equal(calls.at(-1).headers['Cache-Control'], 'public, max-age=31536000, immutable')
    await assert.rejects(store.put('missing.json', Buffer.from('{}')), /404/)
  })
  assert.equal(objects.has('mobile/.mobile-publish.lock'), false)
})

test('源下载不跟随重定向，不转发认证，按大小流式拒绝过大文件', async t => {
  let redirected = false
  const server = createServer((request, response) => {
    if (request.url === '/redirect') response.writeHead(302, { location: '/target' }).end()
    else if (request.url === '/target') { redirected = true; response.end('target') }
    else response.end('123456789')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const root = `http://127.0.0.1:${server.address().port}`
  await assert.rejects(readRemote(root + '/redirect', { authorization: 'Basic fixture' }), /302/)
  assert.equal(redirected, false)
  await assert.rejects(readRemote(root + '/file', { limit: 2 }), /大小限制/)
  const result = await readRemote(root + '/file', { discard: true })
  assert.equal(result.size, 9)
  assert.equal(result.bytes, undefined)
})
