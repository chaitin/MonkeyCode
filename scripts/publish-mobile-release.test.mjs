import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { sha256 } from './mobile-release-info.mjs'
import { harmonyosAppPack, publishMobileRelease, platformList, prepareCandidate, platformRelease, releaseCache } from './publish-mobile-release.mjs'
import { createOssStore, ossConfiguration, safeRelativePath } from './mobile-oss.mjs'
import { createServer } from 'node:http'
import { readRemote } from './publish-mobile-release.mjs'
import { versionCodeOf } from './version-format.mjs'

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'mobile-publish-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const objects = new Map()
  const writes = []
  // WebDAV 侧只模拟 tag 目录与候选文件，没有独立发布状态。
  const candidates = new Map()
  const published = new Map()
  let locks = 0
  const store = {
    async get(path) {
      assert.ok(!path.startsWith('versions/'), '不得读写 OSS 独立版本归档')
      const bytes = objects.get(path)
      return bytes ? { bytes: Buffer.from(bytes), etag: '"' + sha256(bytes) + '"' } : null
    },
    async list() { throw new Error('发布器不得列举 OSS 对象') },
    async put(path, input, options = {}) {
      assert.ok(!path.startsWith('versions/'), '不得向 OSS 写独立版本 JSON')
      writes.push(path)
      objects.set(path, Buffer.isBuffer(input) ? input : readFileSync(input))
    },
    async lock(action) { locks++; events.push('lock'); return action() },
  }
  const apk = Buffer.from('已正式签名的测试 APK 占位（本测试不伪造真实签名验证）')
  const file = join(directory, 'fixture.apk')
  writeFileSync(file, apk)
  // 鸿蒙 App Pack 只在 --appgallery 时被 prepare 带出来，单独放一份夹具。
  const pack = Buffer.from('已正式签名的测试 App Pack 占位')
  const packFile = join(directory, 'MonkeyAI-26.1111.1-ohos-arm64.app')
  writeFileSync(packFile, pack)
  // setNotes 可在 prepare 之前调用：覆盖优先于默认文案。
  const notesOverride = new Map()
  const candidate = version => ({
    version, tag: `v${version}`, commit: 'a'.repeat(40),
    publishedAt: '2026-11-11T08:00:00Z',
    changelog: { items: notesOverride.get(version) ?? [`${version} 的 CI 日志。`] },
    android: { applicationId: 'com.chaitin.monkeyai', versionCode: versionCodeOf(version), minSdk: 24, certificateSha256: 'b'.repeat(64), artifacts: [{ abi: 'arm64-v8a', path: `apk/MonkeyAI-${version}-android-arm64.apk`, size: apk.length, sha256: sha256(apk) }] },
  })
  const uploads = []
  let preparedAppgallery = false
  // 记录关键动作的先后：应用市场必须在取得 OSS 锁之前完成。
  const events = []
  const dependencies = {
    store, environment: { OTA_PUBLIC_BASE_URL: 'https://download.example.invalid/mobile/', OTA_IOS_APP_STORE_URL: 'https://apps.apple.com/cn/app/id123456' }, log() {}, now: () => '2026-11-11T08:00:00Z',
    // 测试不打印进度条：默认实现会往 stderr 写完成行，污染验收输出。
    progress: () => ({ update() {}, done() {}, fail() {} }),
    // 真实实现要连 AGC；这里只记录被上传的文件与配置。
    uploadApp: async (target, { config }) => { events.push('appgallery'); uploads.push({ target, config }); return { fileName: target.split('/').pop(), size: pack.length, sha256: sha256(pack) } },
    appGalleryConfig: () => ({ clientId: 'client', clientSecret: 'secret', appId: '123456789' }),
    // 真实流程里 CI 先上传候选，sync 才读得到；这里由 prepare 同步落盘，已种入的候选优先。
    async prepare(tag, { appgallery } = {}) {
      if (appgallery) preparedAppgallery = true
      const info = structuredClone(candidates.get(tag) ?? candidate(tag.slice(1)))
      candidates.set(tag, structuredClone(info))
      return {
        info, previousTag: 'v26.1110.1', files: [{ file, artifact: info.android.artifacts[0] }],
        ...(appgallery ? { harmonyos: { file: packFile, name: packFile.split('/').pop(), size: pack.length, sha256: sha256(pack) } } : {}),
        cleanup() {},
      }
    },
    async publicRead(url) { const path = new URL(url).pathname.replace('/mobile/', ''); const bytes = objects.get(path); if (!bytes) throw new Error('公开文件不存在'); return { bytes, size: bytes.length, sha256: sha256(bytes) } },
    async listTags() { return [...candidates.keys()].map(tag => ({ tag, lastModified: '2026-11-11T08:00:00Z' })) },
    async readCandidate(tag) { return candidates.has(tag) ? structuredClone(candidates.get(tag)) : null },
    // 每个 tag 一份发布标记，替代中心状态文件；除平台外还记住 iOS 渠道链接。
    async readPublished(tag) { const value = published.get(tag); return { platforms: [...(value?.platforms ?? [])], ...(value?.ios ? { ios: structuredClone(value.ios) } : {}), ...(value?.harmonyos ? { harmonyos: structuredClone(value.harmonyos) } : {}) } },
    async writePublished(tag, record) { published.set(tag, { platforms: [...record.platforms], ...(record.ios ? { ios: structuredClone(record.ios) } : {}), ...(record.harmonyos ? { harmonyos: structuredClone(record.harmonyos) } : {}) }) },
  }
  const seedCandidate = info => candidates.set(info.tag, structuredClone(info))
  const setNotes = (version, items) => { notesOverride.set(version, [...items]); const c = candidates.get(`v${version}`); if (c) c.changelog = { ...c.changelog, items } }
  const dropCandidate = tag => candidates.delete(tag)
  const run = (command, options) => publishMobileRelease(command, options, dependencies)
  const json = path => JSON.parse(objects.get(path).toString())
  return {
    run, objects, writes, json, candidate, file, directory, dependencies, pack, packFile, uploads, events,
    get preparedAppgallery() { return preparedAppgallery },
    seedCandidate, setNotes, dropCandidate,
    release: (platform = 'android') => JSON.parse(objects.get(`release-${platform}.json`).toString()),
    locks: () => locks,
    candidateOf: tag => structuredClone(candidates.get(tag)),
    publishedOf: tag => [...(published.get(tag)?.platforms ?? [])],
    marketOf: tag => (published.get(tag)?.harmonyos ? structuredClone(published.get(tag).harmonyos) : undefined),
    seedPublished: (tag, platforms) => published.set(tag, { platforms: [...platforms] }),
  }
}

test('同步不默认发布；索引最后提交，Android 和 iOS 发布状态独立推进', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1' })
  assert.equal(f.release().latest, null)
  for (const platform of ['android', 'ios', 'harmonyos']) assert.deepEqual(f.release(platform).versions, {})
  assert.equal(f.candidateOf('v26.1111.1').publishedAt, '2026-11-11T08:00:00Z')
  // 三份快照最后落地，固定下载别名紧随其后覆盖。
  assert.deepEqual(f.writes.slice(-4), ['release-android.json', 'release-ios.json', 'release-harmonyos.json', 'apk/MonkeyAI-latest.apk'])
  assert.equal(f.objects.has('release.json'), false)
  assert.equal(f.objects.has('version-history.json'), false)
  await f.run('alter-platforms', { version: '26.1111.1', add: 'android' })
  assert.equal(f.release().latest.version, '26.1111.1')
  assert.equal(f.release('ios').latest, null)
  assert.deepEqual(f.release('ios').versions, {})
  f.dependencies.now = () => '2026-11-12T08:00:00Z'
  await f.run('alter-platforms', { version: '26.1111.1', add: 'ios' })
  // 发布状态只体现在快照里：两个平台都含该版本，publishedAt 来自 CI 候选的 tag 时间。
  assert.deepEqual(Object.keys(f.release().versions), ['26.1111.1'])
  assert.deepEqual(Object.keys(f.release('ios').versions), ['26.1111.1'])
  assert.equal(f.release('ios').versions['26.1111.1'].publishedAt, '2026-11-11T08:00:00Z')
  assert.equal(f.release('ios').latest.version, '26.1111.1')
  assert.equal(f.release('ios').latest.versionCode, 26111101)
  await f.run('alter-platforms', { version: '26.1111.1', remove: 'ios' })
  assert.equal(f.release('ios').latest, null)
  assert.deepEqual(f.release('ios').versions, {})
  assert.deepEqual(Object.keys(f.release().versions), ['26.1111.1'])
})

test('每个平台一份自含快照，latest 无详情路径，状态只存发布元数据而 changelog 来自 CI', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  const firstAt = f.release().updatedAt
  await f.run('alter-platforms', { version: '26.1111.1', add: 'ios' })
  const release = f.release()
  assert.deepEqual(Object.keys(release).sort(), ['latest', 'platform', 'updatedAt', 'versions'])
  assert.equal(release.platform, 'android')
  assert.equal(release.latest.versionInfo, undefined)
  // 没有独立状态文件：版本出现在两个平台快照里，即为已发布到这两个平台。
  assert.deepEqual(Object.keys(f.release('ios').versions), ['26.1111.1'])
  assert.equal(release.versions['26.1111.1'].changelog.items[0], '26.1111.1 的 CI 日志。')
  assert.equal(release.versions['26.1111.1'].tag, 'v26.1111.1')
  assert.equal(release.versions['26.1111.1'].publishedAt, '2026-11-11T08:00:00Z')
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
  await f.run('alter-platforms', { version: '26.1111.10', remove: 'android' })
  assert.equal(f.release().latest.version, '26.1111.6')
  assert.deepEqual(Object.keys(f.release().versions), ['26.1111.6', '26.1111.5', '26.1111.4', '26.1111.3', '26.1111.2'])
  await f.run('alter-platforms', { version: '26.1111.6', remove: 'android' })
  assert.equal(f.release().latest.version, '26.1111.5')
  assert.deepEqual(Object.keys(f.release().versions), ['26.1111.5', '26.1111.4', '26.1111.3', '26.1111.2'])
  await f.run('alter-platforms', { version: '26.1111.2', add: 'ios' })
  assert.deepEqual(Object.keys(f.release('ios').versions), ['26.1111.2', '26.1111.1'])
  assert.equal(f.release('ios').latest.version, '26.1111.2')
  assert.deepEqual(Object.keys(f.release('ios').versions), ['26.1111.2', '26.1111.1'])
  assert.deepEqual(Object.keys(f.release().versions).includes('26.1111.2'), true)
})

test('平台标记先写，OSS 快照写入中断后重跑即可恢复', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  const before = f.objects.get('release-android.json')
  const put = f.dependencies.store.put
  f.dependencies.store.put = async (path, ...args) => { if (path === 'release-android.json') throw new Error('平台入口写入暂时失败'); return put(path, ...args) }
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', remove: 'android' }), /暂时失败/)
  // 标记已经生效，快照还是旧的：重跑即可收敛，不需要额外状态。
  assert.deepEqual(f.publishedOf('v26.1111.1'), [])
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
        ios: { bundleId: 'com.chaitin.monkeyai', channel: 'app-store', appStoreUrl: 'https://apps.apple.com/cn/app/id123456' },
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
  // 每版日志由 CI 各自给出，状态不保存副本。
  for (const suffix of [1, 2, 3]) f.setNotes(`26.1111.${suffix}`, [`26.1111.${suffix}`])
  for (const suffix of [1, 2, 3]) await f.run('sync', { tag: `v26.1111.${suffix}`, 'published-platforms': 'android' })
  await f.run('alter-platforms', { version: '26.1111.1', add: 'ios' })
  await f.run('alter-platforms', { version: '26.1111.3', add: 'ios' })
  assert.deepEqual(f.release('ios').versions['26.1111.3'].changelog.items, ['26.1111.2', '26.1111.3'])
  assert.deepEqual(f.release().versions['26.1111.3'].changelog.items, ['26.1111.3'])
  // CI 重跑改写了中间版本文案：发布状态不动，重新生成快照即生效。
  f.setNotes('26.1111.2', ['26.1111.2', '补充说明'])
  await f.run('sync', { tag: 'v26.1111.3' })
  assert.deepEqual(f.release('ios').versions['26.1111.3'].changelog.items, ['26.1111.2', '补充说明', '26.1111.3'])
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

test('WebDAV 没有任何 tag 目录时拒绝发布，不猜测历史', async t => {
  const f = fixture(t)
  f.dependencies.prepare = async () => ({ info: f.candidate('26.1111.1'), previousTag: 'v26.1110.1', files: [], cleanup() {} })
  await assert.rejects(f.run('sync', { tag: 'v26.1111.1' }), /没有可比对的 tag 目录/)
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
    // 超大日志通过 CI 候选注入，仍应被大小限制挡住。
    f.setNotes(`26.1111.${suffix}`, Array(300).fill('x'.repeat(4000)))
    f.seedCandidate(f.candidate(`26.1111.${suffix}`))
    f.seedPublished(`v26.1111.${suffix}`, ['android'])
  }
  await assert.rejects(f.run('sync', { tag: 'v26.1111.5' }), /快照超过客户端大小限制/)
  assert.equal(f.writes.some(path => path.startsWith('release-')), false)
})

test('跳版合并后的单份日志超过 4 MiB 时也拒绝发布，不因原始单版本较小而绕过限制', async t => {
  const f = fixture(t)
  for (const suffix of [1, 2, 3, 4]) {
    f.setNotes(`26.1111.${suffix}`, Array(300).fill('x'.repeat(4000)))
    f.seedCandidate(f.candidate(`26.1111.${suffix}`))
  }
  // 本次 sync 把 .5 发布到 android，跳版合并后单份日志超过 4 MiB。
  await assert.rejects(f.run('sync', { tag: 'v26.1111.5', 'published-platforms': 'android' }), /快照超过客户端大小限制/)
  assert.equal(f.writes.some(path => path.startsWith('release-')), false)
})

test('OSS 已有发布记录但对应 tag 没有 CI 候选时停止，不猜发布元数据', async t => {
  const f = fixture(t)
  f.seedCandidate(f.candidate('26.1111.1'))
  f.seedPublished('v26.1111.1', ['android'])
  // 让 v26.1111.1 的候选读不到，模拟只有 APK 没有候选元数据的旧 tag。
  f.dependencies.readCandidate = async tag => (tag === 'v26.1111.1' ? null : f.candidateOf(tag))
  await assert.rejects(f.run('sync', { tag: 'v26.1111.2' }), /缺少 CI 候选/)
  assert.equal(f.writes.length, 0)
})

test('发布标记写入失败时不重写 OSS 快照，alter 不读取候选 APK', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  const before = f.writes.length
  f.dependencies.prepare = async () => { throw new Error('alter 不应读取候选或 APK') }
  f.dependencies.writePublished = async () => { throw new Error('WebDAV 发布标记写入失败') }
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', remove: 'android' }), /发布标记写入失败/)
  assert.equal(f.writes.length, before)
  assert.deepEqual(f.publishedOf('v26.1111.1'), ['android'])
  f.dependencies.readPublished = async () => { throw new Error('WebDAV 读取失败') }
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', remove: 'android' }), /WebDAV 读取失败/)
  assert.equal(f.writes.length, before)
})

test('同步只写三份公开快照，不产生独立版本文件或废弃历史文件', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  const obsolete = Buffer.from('旧历史已废弃且不再是发布真源')
  f.objects.set('version-history.json', obsolete)
  f.objects.set('release.json', obsolete)
  f.setNotes('26.1111.1', ['CI 重跑后的文案。'])
  await f.run('sync', { tag: 'v26.1111.1' })
  // 线上只写 release-*.json 和 APK，没有版本归档。
  assert.deepEqual([...f.objects.keys()].filter(path => !path.startsWith('apk/') && !path.startsWith('release-')).sort(), ['release.json', 'version-history.json'])
  assert.deepEqual(f.release().versions['26.1111.1'].changelog.items, ['CI 重跑后的文案。'])
  for (const platform of ['android', 'ios', 'harmonyos']) {
    const value = f.release(platform)
    assert.deepEqual(Object.keys(value).sort(), ['latest', 'platform', 'updatedAt', 'versions'])
    assert.doesNotMatch(JSON.stringify(value), /"(?:schemaVersion|revision|previousTag|published_platforms)"/)
  }
  assert.equal(f.objects.get('version-history.json'), obsolete)
  assert.equal(f.objects.get('release.json'), obsolete)
})

for (const legacy of [false, true]) test(`WebDAV ${legacy ? '旧' : '新'}候选溯源只在内部使用，公开 changelog 不带 tag 字段`, async t => {
  const f = fixture(t)
  const info = f.candidate('26.1111.1')
  const markdown = Buffer.from('- 手机变化。\n')
  Object.assign(info.changelog, { items: ['手机变化。'], path: '.mobile-release-info/changelog.md', sha256: sha256(markdown) })
  if (legacy) {
    info.schemaVersion = 1
    info.changelog.fromTag = 'v26.1110.1'
    info.changelog.toTag = info.tag
  } else info.previousTag = 'v26.1110.1'
  const prepared = await prepareCandidate(info.tag, {
    environment: { ARTIFACTS_WEBDAV: 'https://files.example.invalid/root/', OTA_ANDROID_CERT_SHA256: info.android.certificateSha256, MONKEYAI_RELEASE_CACHE: '0' },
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

test('所有 dry-run 不取写锁、不写任何对象；非法平台与无下载信息被拒绝', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'dry-run': true })
  assert.equal(f.writes.length, 0)
  assert.equal(f.locks(), 0)
  await f.run('sync', { tag: 'v26.1111.1' })
  const writes = f.writes.length
  const locks = f.locks()
  await f.run('alter-platforms', { version: '26.1111.1', add: 'ios', 'dry-run': true })
  assert.equal(f.writes.length, writes)
  const previousPublished = f.publishedOf('v26.1111.1')
  await f.run('alter-platforms', { version: '26.1111.1', add: 'android', 'dry-run': true })
  assert.deepEqual(f.publishedOf('v26.1111.1'), previousPublished)
  assert.equal(f.locks(), locks)
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', add: 'harmonyos' }), /--download-url/)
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

test('过期发布锁自动接管，未到期的锁拒绝抢占', async () => {
  const objects = new Map()
  const client = {
    async getBucketVersioning() { return {} },
    async get(key) { if (!objects.has(key)) throw { status: 404 }; return { content: objects.get(key), res: { headers: { etag: 'e' } } } },
    async put(key, bytes, options) {
      if (options.headers['x-oss-forbid-overwrite'] && objects.has(key)) throw { status: 409, code: 'FileAlreadyExists' }
      objects.set(key, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes))
      return { res: { status: 200 } }
    },
    async delete(key) { objects.delete(key); return {} },
  }
  const store = createOssStore({ prefix: 'mobile', bucket: 'fixture' }, client)
  // 未到期：必须报错，不能抢正在跑的发布
  objects.set('mobile/.mobile-publish.lock', Buffer.from(JSON.stringify({ token: 'other', expiresAt: Date.now() + 10 * 60 * 1000 })))
  await assert.rejects(store.lock(() => {}), /占用/)
  assert.ok(objects.has('mobile/.mobile-publish.lock'), '未过期的锁不能被删除')
  // 已过期：接管并正常收尾
  objects.set('mobile/.mobile-publish.lock', Buffer.from(JSON.stringify({ token: 'crashed', expiresAt: Date.now() - 1000 })))
  let ran = false
  await store.lock(async () => { ran = true })
  assert.equal(ran, true)
  assert.equal(objects.has('mobile/.mobile-publish.lock'), false, '接管后收尾要释放锁')
  // 内容损坏的锁按过期处理，否则一次写坏就永久锁死发布
  objects.set('mobile/.mobile-publish.lock', Buffer.from('not json'))
  await store.lock(async () => {})
  assert.equal(objects.has('mobile/.mobile-publish.lock'), false)
})

test('较旧版本补标不覆盖较新 latest；中间 tag 未发布时日志仍并入下一发布版', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  f.setNotes('26.1113.1', ['最新变化。'])
  f.setNotes('26.1112.1', ['中间变化。'])
  // CI 已上传 v26.1112.1 候选，但尚未发布到任何平台。
  f.seedCandidate(f.candidate('26.1112.1'))
  await f.run('sync', { tag: 'v26.1113.1', 'published-platforms': 'android' })
  assert.deepEqual(f.publishedOf('v26.1112.1'), [])
  assert.deepEqual(f.release().versions['26.1113.1'].changelog.items, ['中间变化。', '最新变化。'])
  // 26.1111.1 已发布，26.1112.1 未发布：只有已发布的进快照。
  assert.deepEqual(Object.keys(f.release().versions), ['26.1113.1', '26.1111.1'])
  // 较旧版本补标不覆盖较新 latest。
  await f.run('alter-platforms', { version: '26.1111.1', add: 'android,ios' })
  assert.equal(f.release().latest.version, '26.1113.1')
  assert.equal(f.release('ios').latest.version, '26.1111.1')
  // CI 重跑改文案：重新 sync 后快照更新，发布标记不变。
  f.setNotes('26.1112.1', ['中间变化（CI 重跑后）。'])
  await f.run('sync', { tag: 'v26.1112.1' })
  assert.deepEqual(f.publishedOf('v26.1112.1'), [])
  assert.deepEqual(f.release().versions['26.1113.1'].changelog.items, ['中间变化（CI 重跑后）。', '最新变化。'])
  assert.equal(f.release().latest.version, '26.1113.1')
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
    // 最新别名每次发布都要覆盖，不能带防覆盖头，也不能被长缓存钉住旧文件。
    await store.put('apk/MonkeyAI-latest.apk', Buffer.from('apk'), { contentType: 'application/vnd.android.package-archive' })
    assert.equal(calls.at(-1).headers['x-oss-object-acl'], 'public-read')
    assert.equal(calls.at(-1).headers['x-oss-forbid-overwrite'], undefined)
    assert.equal(calls.at(-1).headers['Cache-Control'], 'no-cache')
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

test('同步最新 APK 时额外写入固定下载别名，并在快照之后做匿名校验', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1' })
  assert.deepEqual(f.objects.get('apk/MonkeyAI-latest.apk'), f.objects.get('apk/MonkeyAI-26.1111.1-android-arm64.apk'))
  // 先写带版本 APK，再更新快照，最后才覆盖别名：失败时客户端协议仍是完整的。
  assert.ok(f.writes.lastIndexOf('apk/MonkeyAI-26.1111.1-android-arm64.apk') < f.writes.lastIndexOf('apk/MonkeyAI-latest.apk'))
  assert.ok(f.writes.lastIndexOf('release-android.json') < f.writes.lastIndexOf('apk/MonkeyAI-latest.apk'))
  // 幂等重跑仍会刷新别名（覆盖，而不是防覆盖失败）。
  await f.run('sync', { tag: 'v26.1111.1' })
  assert.equal(f.writes.filter(path => path === 'apk/MonkeyAI-latest.apk').length, 2)
  assert.deepEqual(f.objects.get('apk/MonkeyAI-latest.apk'), f.objects.get('apk/MonkeyAI-26.1111.1-android-arm64.apk'))
})

test('重跑较旧 tag 不把 MonkeyAI-latest.apk 降级到旧 APK', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.2' })
  const latest = f.objects.get('apk/MonkeyAI-latest.apk')
  f.dependencies.now = () => '2026-11-12T08:00:00Z'
  await f.run('sync', { tag: 'v26.1111.1' })
  assert.equal(f.writes.filter(path => path === 'apk/MonkeyAI-latest.apk').length, 1)
  assert.deepEqual(f.objects.get('apk/MonkeyAI-latest.apk'), latest)
  assert.ok(f.objects.has('apk/MonkeyAI-26.1111.1-android-arm64.apk'))
})

test('别名校验失败时报错并可重跑，快照已按顺序落地', async t => {
  const f = fixture(t)
  const read = f.dependencies.publicRead
  f.dependencies.publicRead = async url =>
    url.endsWith('/apk/MonkeyAI-latest.apk') ? { bytes: Buffer.from('x'), size: 1, sha256: 'c'.repeat(64) } : read(url)
  await assert.rejects(f.run('sync', { tag: 'v26.1111.1' }), /别名/)
  assert.ok(f.objects.has('release-android.json'))
})

test('CI 候选没有 iOS 信息时按环境变量补齐，后续版本重建不丢已发布版本的跳转链接', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  await f.run('alter-platforms', { version: '26.1111.1', add: 'ios' })
  const expected = { bundleId: 'com.chaitin.monkeyai', channel: 'app-store', appStoreUrl: 'https://apps.apple.com/cn/app/id123456' }
  assert.deepEqual(f.release('ios').versions['26.1111.1'].ios, expected)
  assert.deepEqual(f.publishedOf('v26.1111.1'), ['android', 'ios'])
  // 每个平台快照只带本平台跳转信息，Android 客户端不会解析 iOS 链接。
  assert.equal(f.release().versions['26.1111.1'].ios, undefined)
  // 回归：下一版 sync 重建 iOS 快照时，已发布版本的 iOS 链接不能丢。
  f.dependencies.now = () => '2026-11-12T08:00:00Z'
  await f.run('sync', { tag: 'v26.1111.2', 'published-platforms': 'android' })
  assert.deepEqual(f.release('ios').versions['26.1111.1'].ios, expected)
})

test('鸿蒙链接逐版本由 --download-url 给出，写进发布标记后重建不丢，也不进其他平台快照', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1' })
  // 链接是必需参数：缺失、非 HTTPS、带凭据、配错平台都直接拒绝。
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', add: 'harmonyos' }), /--download-url/)
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', add: 'harmonyos', 'download-url': 'http://appgallery.huawei.com/app/C1' }), /HTTPS/)
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', add: 'harmonyos', 'download-url': 'https://user:pass@appgallery.huawei.com/app/C1' }), /HTTPS/)
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', add: 'android', 'download-url': 'https://appgallery.huawei.com/app/C1' }), /--add harmonyos/)
  await assert.rejects(f.run('sync', { tag: 'v26.1111.1', 'download-url': 'https://appgallery.huawei.com/app/C1' }), /--add harmonyos/)

  const first = 'https://appgallery.huawei.com/app/C1111'
  await f.run('alter-platforms', { version: '26.1111.1', add: 'harmonyos', 'download-url': first })
  assert.deepEqual(f.release('harmonyos').versions['26.1111.1'].harmonyos, { downloadUrl: first })
  assert.equal(f.release('harmonyos').latest.version, '26.1111.1')
  assert.deepEqual(f.marketOf('v26.1111.1'), { downloadUrl: first })

  // 预演不写标记；也不改这一版已记录的链接。
  const writes = f.writes.length
  await f.run('alter-platforms', { version: '26.1111.1', add: 'harmonyos', 'download-url': 'https://appgallery.huawei.com/app/C9999', 'dry-run': true })
  assert.equal(f.writes.length, writes)
  assert.deepEqual(f.marketOf('v26.1111.1'), { downloadUrl: first })

  // 只有本平台快照带鸿蒙跳转；Android 客户端不会解析到应用市场地址。
  await f.run('alter-platforms', { version: '26.1111.1', add: 'android' })
  assert.equal(f.release().versions['26.1111.1'].harmonyos, undefined)
  // 重新标注鸿蒙时不必重复给链接：标记里这一版记录的链接会被沿用，不会串到下个版本。
  await f.run('alter-platforms', { version: '26.1111.1', add: 'harmonyos' })
  assert.deepEqual(f.release('harmonyos').versions['26.1111.1'].harmonyos, { downloadUrl: first })

  // 内测每版链接不同：下一版用新的 --download-url，旧版保持自己的链接。
  f.dependencies.now = () => '2026-11-12T08:00:00Z'
  await f.run('sync', { tag: 'v26.1111.2' })
  const second = 'https://appgallery.huawei.com/app/C2222'
  await f.run('alter-platforms', { version: '26.1111.2', add: 'harmonyos', 'download-url': second })
  const versions = f.release('harmonyos').versions
  assert.equal(versions['26.1111.2'].harmonyos.downloadUrl, second)
  assert.equal(versions['26.1111.1'].harmonyos.downloadUrl, first)
  assert.equal(f.release('harmonyos').latest.version, '26.1111.2')

  // CI 候选自带 harmonyos 时同样可用，不必再传 --download-url。
  const seeded = f.candidate('26.1111.3')
  seeded.harmonyos = { downloadUrl: 'https://appgallery.huawei.com/app/C3333' }
  f.seedCandidate(seeded)
  await f.run('sync', { tag: 'v26.1111.3' })
  await f.run('alter-platforms', { version: '26.1111.3', add: 'harmonyos' })
  assert.equal(f.release('harmonyos').versions['26.1111.3'].harmonyos.downloadUrl, 'https://appgallery.huawei.com/app/C3333')
})

test('旧发布标记没有鸿蒙链接时，用现有 release-harmonyos.json 兜底重建', async t => {
  const f = fixture(t)
  const updatedAt = '2026-11-11T08:00:00Z'
  f.seedCandidate(f.candidate('26.1111.1'))
  f.seedPublished('v26.1111.1', ['harmonyos'])
  f.objects.set('release-harmonyos.json', Buffer.from(JSON.stringify({
    platform: 'harmonyos', updatedAt, latest: { version: '26.1111.1', versionCode: 26111101 },
    versions: {
      '26.1111.1': { version: '26.1111.1', publishedAt: updatedAt, changelog: { items: ['1'] },
        harmonyos: { downloadUrl: 'https://appgallery.huawei.com/app/C1111' } },
    },
  })))
  await f.run('sync', { tag: 'v26.1111.2', 'published-platforms': 'android' })
  assert.deepEqual(f.release('harmonyos').versions['26.1111.1'].harmonyos, { downloadUrl: 'https://appgallery.huawei.com/app/C1111' })
})

test('旧发布标记没有 iOS 链接时，用现有 release-ios.json 兜底重建', async t => {
  const f = fixture(t)
  const updatedAt = '2026-11-11T08:00:00Z'
  f.seedCandidate(f.candidate('26.1111.1'))
  f.seedPublished('v26.1111.1', ['ios'])
  f.objects.set('release-ios.json', Buffer.from(JSON.stringify({
    platform: 'ios', updatedAt, latest: { version: '26.1111.1', versionCode: 26111101 },
    versions: {
      '26.1111.1': { version: '26.1111.1', publishedAt: updatedAt, changelog: { items: ['1'] },
        ios: { bundleId: 'com.chaitin.monkeyai', appStoreUrl: 'https://apps.apple.com/cn/app/id123456' } },
    },
  })))
  await f.run('sync', { tag: 'v26.1111.2', 'published-platforms': 'android' })
  assert.deepEqual(f.release('ios').versions['26.1111.1'].ios, {
    bundleId: 'com.chaitin.monkeyai', channel: 'app-store', appStoreUrl: 'https://apps.apple.com/cn/app/id123456',
  })
})

test('TestFlight 渠道按 --ios-channel 取链接并持久化，缺商店链接时也能标注内测', async t => {
  const f = fixture(t)
  f.dependencies.environment.OTA_IOS_TESTFLIGHT_URL = 'https://testflight.apple.com/join/AbCd1234'
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android' })
  await f.run('alter-platforms', { version: '26.1111.1', add: 'ios', 'ios-channel': 'testflight' })
  assert.deepEqual(f.release('ios').versions['26.1111.1'].ios, {
    bundleId: 'com.chaitin.monkeyai', channel: 'testflight',
    appStoreUrl: 'https://apps.apple.com/cn/app/id123456', testFlightUrl: 'https://testflight.apple.com/join/AbCd1234',
  })
  // 发布标记是渠道真源：不带渠道再次改动平台时不退回 App Store。
  await f.run('alter-platforms', { version: '26.1111.1', add: 'android' })
  assert.equal(f.release('ios').versions['26.1111.1'].ios.channel, 'testflight')
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', add: 'ios', 'ios-channel': 'beta' }), /渠道/)

  const only = fixture(t)
  only.dependencies.environment.OTA_IOS_APP_STORE_URL = ''
  only.dependencies.environment.OTA_IOS_TESTFLIGHT_URL = 'https://testflight.apple.com/join/AbCd1234'
  await only.run('sync', { tag: 'v26.1111.1' })
  await only.run('alter-platforms', { version: '26.1111.1', add: 'ios', 'ios-channel': 'testflight' })
  assert.deepEqual(only.release('ios').versions['26.1111.1'].ios, {
    bundleId: 'com.chaitin.monkeyai', channel: 'testflight', testFlightUrl: 'https://testflight.apple.com/join/AbCd1234',
  })
  // 非 TestFlight 域名和非 iOS 平台使用渠道参数都被拒绝。
  only.dependencies.environment.OTA_IOS_TESTFLIGHT_URL = 'https://evil.invalid/join/AbCd1234'
  await assert.rejects(only.run('alter-platforms', { version: '26.1111.1', add: 'ios', 'ios-channel': 'testflight' }), /TestFlight/)
  await assert.rejects(only.run('alter-platforms', { version: '26.1111.1', add: 'android', 'ios-channel': 'testflight' }), /--add ios/)
})

test('--appgallery 在取得 OSS 锁之前把鸿蒙 App Pack 交给应用市场', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android', appgallery: true })
  assert.equal(f.uploads.length, 1)
  assert.equal(f.uploads[0].target, f.packFile)
  assert.equal(f.uploads[0].config.appId, '123456789')
  // 上传发生在锁内工作之前：两百多兆的传输不该占着 OSS 的发布锁。
  assert.deepEqual(f.events, ['appgallery', 'lock'])
})

test('不带 --appgallery 时既不准备也不上传 App Pack', async t => {
  const f = fixture(t)
  await f.run('sync', { tag: 'v26.1111.1' })
  assert.equal(f.uploads.length, 0)
})

test('--dry-run 不调用应用市场，只提示会传哪个包', async t => {
  const f = fixture(t)
  const lines = []
  f.dependencies.log = line => lines.push(String(line))
  await f.run('sync', { tag: 'v26.1111.1', appgallery: true, 'dry-run': true })
  assert.equal(f.uploads.length, 0)
  assert.equal(f.writes.length, 0)
  assert.ok(lines.some(line => /预演：跳过上传/.test(line)))
  // 预演不该为了打印一句话去下两百多兆的包。
  assert.equal(f.preparedAppgallery, false)
})

test('应用市场凭据缺失时在下载 App Pack 之前就失败', async t => {
  const f = fixture(t)
  f.dependencies.appGalleryConfig = () => { throw new Error('上传到应用市场需要 AGC_APP_ID') }
  let prepared = 0
  const prepare = f.dependencies.prepare
  f.dependencies.prepare = async (...args) => { prepared += 1; return prepare(...args) }
  await assert.rejects(f.run('sync', { tag: 'v26.1111.1', appgallery: true }), /AGC_APP_ID/)
  assert.equal(prepared, 0, '凭据不全时不该先下两百多兆的包')
})

test('--appgallery 只能与 sync 一起使用', async t => {
  const f = fixture(t)
  await assert.rejects(f.run('alter-platforms', { version: '26.1111.1', add: 'android', appgallery: true }), /只能与 sync 一起使用/)
})

test('上传失败时整个 sync 中止，不写任何 OSS 快照', async t => {
  const f = fixture(t)
  f.dependencies.uploadApp = async () => { throw new Error('AGC 文件上传失败：HTTP 503') }
  await assert.rejects(f.run('sync', { tag: 'v26.1111.1', 'published-platforms': 'android', appgallery: true }), /AGC 文件上传失败/)
  assert.equal(f.writes.length, 0)
  assert.equal(f.publishedOf('v26.1111.1').length, 0)
})

test('鸿蒙 App Pack 按校验清单挑正式包并核对摘要', async t => {
  const signed = Buffer.from('正式签名 App Pack')
  const unsigned = Buffer.from('未签名 App Pack')
  const directory = mkdtempSync(join(tmpdir(), 'mobile-pack-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const manifest = [
    `${sha256(unsigned)}  MonkeyAI-26.1111.1-ohos-arm64-unsigned.app`,
    `${sha256(signed)}  MonkeyAI-26.1111.1-ohos-arm64.app`,
  ].join('\n') + '\n'
  const server = createServer((request, response) => {
    if (request.method === 'HEAD') {
      const body = request.url.endsWith('.app') ? signed : Buffer.from(manifest)
      response.writeHead(200, { 'Content-Length': String(body.length) }).end()
      return
    }
    if (request.url.endsWith('SHA256SUMS-ohos-arm64.txt')) { response.end(manifest); return }
    if (request.url.endsWith('-ohos-arm64.app')) { response.end(signed); return }
    response.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const environment = { ARTIFACTS_WEBDAV: `http://127.0.0.1:${server.address().port}/root/`, MONKEYAI_RELEASE_CACHE: '0' }
  const progress = []
  const pack = await harmonyosAppPack('v26.1111.1', {
    environment, directory,
    // 用真实 readRemote，顺带覆盖 HEAD 取长度与 onProgress 的接线。
    progress: (label, total) => { progress.push({ label, total }); return { update(bytes) { progress.push(bytes) }, done() {}, fail() {} } },
  })
  assert.equal(pack.name, 'MonkeyAI-26.1111.1-ohos-arm64.app', '未签名包必须被跳过')
  assert.equal(pack.sha256, sha256(signed))
  assert.equal(pack.size, signed.length)
  assert.equal(progress[0].total, signed.length, 'HEAD 拿到的长度用于进度条')
  assert.equal(progress.at(-1), signed.length)
})

test('本地包缓存命中时跳过下载，摘要不符则丢弃重下', async t => {
  // 同一 tag 常要重跑（改平台标记、补传应用市场），251 MB 的包不该每次重下。
  const cacheRoot = mkdtempSync(join(tmpdir(), 'mobile-cache-test-'))
  const workdir = mkdtempSync(join(tmpdir(), 'mobile-pack-test-'))
  t.after(() => rmSync(cacheRoot, { recursive: true, force: true }))
  t.after(() => rmSync(workdir, { recursive: true, force: true }))
  const signed = Buffer.from('正式签名 App Pack 内容')
  const name = 'MonkeyAI-26.1111.1-ohos-arm64.app'
  const manifest = `${sha256(signed)}  ${name}\n`
  let downloads = 0
  const server = createServer((request, response) => {
    if (request.method === 'HEAD') { response.writeHead(200, { 'Content-Length': String(signed.length) }).end(); return }
    if (request.url.endsWith('SHA256SUMS-ohos-arm64.txt')) { response.end(manifest); return }
    if (request.url.endsWith('.app')) { downloads++; response.end(signed); return }
    response.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const cache = join(cacheRoot, 'cache')
  const environment = { ARTIFACTS_WEBDAV: `http://127.0.0.1:${server.address().port}/root/`, MONKEYAI_RELEASE_CACHE_DIR: cache }

  const first = await harmonyosAppPack('v26.1111.1', { environment, directory: workdir })
  assert.equal(first.cached, false)
  assert.equal(downloads, 1)
  // 包落在缓存目录，而不是被 cleanup 掉的临时目录。
  assert.equal(first.file, join(cache, name))

  // 第二次：同名的包直接复用，不再发出下载请求。
  const second = await harmonyosAppPack('v26.1111.1', { environment, directory: workdir })
  assert.equal(second.cached, true)
  assert.equal(downloads, 1, '命中缓存时不应重新下载')
  assert.equal(second.sha256, sha256(signed))

  // 缓存被换掉：摘要对不上就必须重下，不能把不可信的字节交出去。
  writeFileSync(first.file, Buffer.from('被篡改的包'))
  const third = await harmonyosAppPack('v26.1111.1', { environment, directory: workdir })
  assert.equal(third.cached, false)
  assert.equal(downloads, 2)
  assert.equal(third.sha256, sha256(signed))
  assert.deepEqual(readFileSync(third.file), signed)

  // 关掉缓存后写临时目录，不碰缓存。
  const environmentOff = { ...environment, MONKEYAI_RELEASE_CACHE: '0' }
  const plain = await harmonyosAppPack('v26.1111.1', { environment: environmentOff, directory: workdir })
  assert.equal(plain.cached, false)
  assert.equal(plain.file, join(workdir, name))
  assert.equal(downloads, 3)
})

test('下载中断不会在缓存里留下半截包', async t => {
  const cacheRoot = mkdtempSync(join(tmpdir(), 'mobile-cache-test-'))
  t.after(() => rmSync(cacheRoot, { recursive: true, force: true }))
  const signed = Buffer.from('正式签名 App Pack 内容')
  const name = 'MonkeyAI-26.1111.1-ohos-arm64.app'
  // 声明的长度比实际发送的多：pipeline 会因流提前结束而报错。
  const server = createServer((request, response) => {
    if (request.method === 'HEAD') { response.writeHead(200, { 'Content-Length': String(signed.length) }).end(); return }
    if (request.url.endsWith('SHA256SUMS-ohos-arm64.txt')) { response.end(`${sha256(signed)}  ${name}\n`); return }
    response.writeHead(200, { 'Content-Length': String(signed.length + 1000) })
    response.write(signed)
    response.destroy()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const cache = join(cacheRoot, 'cache')
  const environment = { ARTIFACTS_WEBDAV: `http://127.0.0.1:${server.address().port}/root/`, MONKEYAI_RELEASE_CACHE_DIR: cache }
  await assert.rejects(harmonyosAppPack('v26.1111.1', { environment, directory: cacheRoot }))
  // .part 被删掉、正式名字没出现：下次不会把半截包当缓存命中。
  assert.equal(existsSync(join(cache, name)), false)
  assert.deepEqual(readdirSync(cache).filter(entry => entry.includes('.part')), [])
})

test('APK 也走同一套缓存：命中后不再下载', async t => {
  const f = fixture(t)
  const info = f.candidate('26.1111.1')
  info.previousTag = 'v26.1110.1'
  const markdown = Buffer.from('- 手机变化。\n')
  Object.assign(info.changelog, { items: ['手机变化。'], path: '.mobile-release-info/changelog.md', sha256: sha256(markdown) })
  const cache = mkdtempSync(join(tmpdir(), 'mobile-cache-test-'))
  t.after(() => rmSync(cache, { recursive: true, force: true }))
  const environment = { ARTIFACTS_WEBDAV: 'https://files.example.invalid/root/', OTA_ANDROID_CERT_SHA256: info.android.certificateSha256, MONKEYAI_RELEASE_CACHE_DIR: cache }
  let downloads = 0
  const read = async (url, options) => {
    const bytes = url.endsWith('/release-entry.json') ? Buffer.from(JSON.stringify(info))
      : url.endsWith('/changelog.md') ? markdown : readFileSync(f.file)
    if (!url.endsWith('.apk')) return { bytes, size: bytes.length, sha256: sha256(bytes) }
    downloads++
    if (options.file) writeFileSync(options.file, bytes)
    return { size: bytes.length, sha256: sha256(bytes) }
  }
  const options = { environment, inspect: () => ({ ...info.android, version: info.version, abis: ['arm64-v8a'] }), read }
  const first = await prepareCandidate(info.tag, options)
  assert.equal(downloads, 1)
  assert.equal(first.files[0].file, join(cache, 'MonkeyAI-26.1111.1-android-arm64.apk'))
  // APK 在 cleanup 之后仍然可用：它不在被删掉的临时目录里。
  first.cleanup()
  assert.ok(existsSync(first.files[0].file))
  const second = await prepareCandidate(info.tag, options)
  t.after(second.cleanup)
  assert.equal(downloads, 1, '第二次同步不该重新下载同名 APK')
  assert.equal(second.files[0].cached, true)
})

test('cache 目录解析：默认在仓库 .cache 下，环境变量可覆盖，0 表示关闭', () => {
  assert.equal(releaseCache({}), join(resolve(import.meta.dirname, '..'), '.cache/release-packages'))
  assert.equal(releaseCache({ MONKEYAI_RELEASE_CACHE_DIR: '/tmp/x', MONKEYAI_RELEASE_CACHE: '0' }), null)
  assert.equal(releaseCache({ MONKEYAI_RELEASE_CACHE_DIR: '/tmp/x' }), '/tmp/x')
  assert.equal(releaseCache({ MONKEYAI_RELEASE_CACHE: ' ' }), join(resolve(import.meta.dirname, '..'), '.cache/release-packages'))
})

test('校验清单里只有未签名包或没有 .app 时拒绝上传', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'mobile-pack-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const [manifest, pattern] of [
    [`${'a'.repeat(64)}  MonkeyAI-26.1111.1-ohos-arm64-unsigned.app\n`, /只有未签名的鸿蒙 App Pack/],
    [`${'a'.repeat(64)}  MonkeyAI-26.1111.1-ohos-arm64-electron.hap\n`, /没有 \.app/],
  ]) {
    const server = createServer((_request, response) => { response.end(manifest) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
    await assert.rejects(harmonyosAppPack('v26.1111.1', {
      environment: { ARTIFACTS_WEBDAV: `http://127.0.0.1:${server.address().port}/root/`, MONKEYAI_RELEASE_CACHE: '0' },
      directory,
    }), pattern)
  }
})
