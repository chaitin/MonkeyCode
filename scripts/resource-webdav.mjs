// 大文件复用平台已经上传的版本目录；按 run_id 留小清单，失败 job 重跑可复用成功 job 的结果。
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { artifactSources, defaultArtifactPrefix, uploadWebdavFiles, webdavConfiguration, webdavDestination, webdavRequest } from './artifact-webdav.mjs'
import { isMain } from './is-main.mjs'

const desktops = ['win-x64', 'win7-x64', 'mac-arm64', 'mac-x64', 'linux-x64', 'linux-arm64']
const limit = 5 * 1024 ** 3
function parts(path) {
  const segments = path.split('/')
  if (segments.some(s => !s || s === '.' || s === '..' || /[\\:\x00-\x1f]/.test(s))) throw Error('资源交接路径无效')
  return segments
}
const address = (base, path) => new URL('./' + parts(path).map(encodeURIComponent).join('/'), base).href

export async function handoff(mode, target, env = process.env, root = process.cwd()) {
  if (!/^\d+$/.test(env.GITHUB_RUN_ID ?? '')) throw Error('缺少运行编号')
  const cfg = webdavConfiguration(env)
  const run = 'builds/.resource-input/' + env.GITHUB_RUN_ID
  const version = JSON.parse(await readFile(join(root, 'apps/desktop/package.json'))).version
  const selected = env.BUILD_PLATFORMS ? JSON.parse(env.BUILD_PLATFORMS) : null
  const targets = [...desktops, 'android', 'ohos', ...(env.GITHUB_REF_TYPE === 'tag' ? ['runtime-x64', 'runtime-arm64'] : [])]
    .filter(id => !selected || selected.includes(id.startsWith('runtime-') ? 'linux' : id.split('-')[0]))
  if (env.MONKEYAI_OEM_PROFILE) targets.push('profile')
  if (mode === 'collect') {
    let total = 0
    const out = join(root, 'dist/resource-input')
    for (const id of targets) {
      let records
      const manifest = run + '/' + id + '.json'
      const context = '[collect] 平台/目标 ' + id + '，交接清单 ' + manifest
      const status = await webdavRequest(address(cfg.base, manifest), { ...cfg, method: 'GET', verifyResponse: async body => {
        const chunks = []; let bytes = 0
        for await (const chunk of body) { bytes += chunk.length; if (bytes > 256 * 1024) throw Error(context + '：HTTP 200，清单超过 256 KiB'); chunks.push(chunk) }
        const raw = Buffer.concat(chunks).toString('utf8')
        try { records = JSON.parse(raw) } catch {
          const html = /^\s*(?:<!doctype\s+html\b|<html\b)/i.test(raw) || /^text\/html\b/i.test(body.headers['content-type'] || '')
          throw Error(context + '：HTTP 200，预期 JSON 数组，实际收到' + (html ? ' HTML 页面；请检查 WebDAV 路径和认证代理' : '无效 JSON'))
        }
      } })
      if (status === 404) continue
      if (status !== 200) throw Error(context + '：HTTP ' + status)
      if (!Array.isArray(records)) throw Error(context + '：HTTP 200，JSON 顶层不是数组')
      for (const { local, remote, size, hash } of records) {
        const scoped = id.startsWith('runtime-') ? 'monkeyai-runtime-linux-' + id.slice(8) : 'resource-' + id
        if (!local.startsWith(scoped + '/')) throw Error('交接目标与清单不一致')
        const file = join(out, ...parts(local))
        if (!Number.isSafeInteger(size) || size < 0 || (total += size) > limit || !/^[a-f0-9]{64}$/.test(hash)) throw Error('交接清单大小或摘要无效')
        await mkdir(dirname(file), { recursive: true })
        const result = await webdavRequest(address(cfg.base, remote), { ...cfg, method: 'GET', verifyResponse: async body => {
          const digest = createHash('sha256'); let count = 0
          await pipeline(body, new Transform({ transform(chunk, _, cb) {
            count += chunk.length; digest.update(chunk)
            cb(count > size ? Error('下载超过声明大小') : null, chunk)
          } }), createWriteStream(file, { flags: 'wx' }))
          if (count !== size || digest.digest('hex') !== hash) throw Error(id + ' 产物已改变：' + local)
        } })
        if (result === 404) continue
        if (result !== 200) throw Error(local + ' 下载失败：HTTP ' + result)
      }
    }
    return
  }
  if (mode !== 'record' || ![...desktops, 'android', 'ohos', 'profile', 'runtime-x64', 'runtime-arm64'].includes(target)) throw Error('未知的资源交接目标')
  const records = [], additions = []
  async function record(file, local, existing) {
    const digest = createHash('sha256'); let size = 0
    for await (const chunk of createReadStream(file)) { size += chunk.length; digest.update(chunk) }
    const relative = parts(local)
    if (!existing) additions.push({ path: file, relative })
    records.push({ local, remote: existing || run + '/' + local, size, hash: digest.digest('hex') })
  }
  if (target === 'profile') {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(env.MONKEYAI_OEM_PROFILE || '')) throw Error('OEM 标识无效')
    for (const name of ['brand.json', 'icon-1024.png']) await record(join(root, 'oem', env.MONKEYAI_OEM_PROFILE, name), 'resource-profile/' + name)
  } else if (target.startsWith('runtime-')) {
    const arch = target.slice(8), rel = 'linux/' + arch
    const directory = join(root, 'dist/runtime', rel)
    for (const name of await readdir(directory)) {
      const existing = env.RUNTIME_IN_SHARED === 'true' ? 'release/v' + version + '/runtime/' + rel + '/' + name : null
      if (existing && name === 'SHA256SUMS.txt') continue // 正式发布目录不含该辅助文件
      await record(join(directory, name), 'monkeyai-runtime-linux-' + arch + '/' + rel + '/' + name, existing)
    }
  } else {
    const [platform, arch] = ['android', 'ohos'].includes(target) ? [target, 'arm64'] : target.split('-')
    const spec = { os: platform === 'win7' ? 'win' : platform, arch, ...(platform === 'win7' ? { flavor: 'win7' } : {}) }
    const dir = artifactSources(root, spec).updates
    const prefix = env.ARTIFACTS_WEBDAV_PREFIX || defaultArtifactPrefix(env)
    const dest = webdavDestination(version, spec, cfg.base, prefix, env.ARTIFACTS_WEBDAV_VERSION_DIR || version).slice(cfg.base.length)
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      if (target === 'ohos' && !ent.name.endsWith('.app')) continue
      if (!ent.isFile()) throw Error('更新目录含非普通文件')
      await record(join(dir, ent.name), 'resource-' + target + '/' + (target === 'android' ? 'apk/' : '') + ent.name, dest + ent.name)
    }
    if (target === 'android') {
      await record(join(root, 'mobile/dist/resource-android/release-android.json'), 'resource-android/release-android.json')
    }
  }
  const temp = await mkdtemp(join(tmpdir(), 'resource-handoff-'))
  try {
    const file = join(temp, target + '.json')
    await writeFile(file, JSON.stringify(records))
    await uploadWebdavFiles(cfg, address(cfg.base, run) + '/', [...additions, { path: file, relative: [basename(file)] }])
  } finally { await rm(temp, { recursive: true, force: true }) }
}

if (isMain(import.meta.url)) await handoff(process.argv[2], process.argv[3])
