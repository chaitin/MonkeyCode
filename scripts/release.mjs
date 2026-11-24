/**
 * [INPUT]: 依赖干净的 main 工作区、origin/main、锁定引擎的模型表、版本规则、两端更新日志与 Web 构建依赖。
 * [OUTPUT]: 提供 prepareRelease。两份模型表、Web 测试及 Win7 构建通过后才升版本、提交并打 tag，可选推送。
 * [POS]: 发版准备的一步入口；tag 推送后由 build.yml 出包，本地出包同样要过发行门禁。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { isMain } from './is-main.mjs'
import { newerReleaseTags, runGit } from './release-gate.mjs'
import { nextVersion, writeDesktopVersions } from './version.mjs'
import { changelogItems } from './mobile-release-info.mjs'
import { checkPinnedEngineModels } from './engine-models.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const NOTES_TEMPLATE = '### 新增\n\n- \n\n### 改进\n\n- \n\n### 修复\n\n- \n'

/** 日志空白、还是模板原样，或者留着没填的空条目，都不能发 */
export function notesReady(content) {
  const text = content.trim()
  if (!text || text === NOTES_TEMPLATE.trim()) return false
  return !text.split('\n').some(line => /^-\s*$/.test(line.trim()))
}

/**
 * 在 main 上准备一次发版。日志没写好时创建模板并返回 notes-needed，不改任何已提交内容；
 * 写好后先核对锁定引擎的模型表，再跑 Web 测试和 Win7 前端构建；通过后才升版本、提交并打 tag。
 */
export function prepareRelease(project, { argument, build, push = false, git = runGit, run = execFileSync, now = new Date() } = {}) {
  const branch = git(project, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch !== 'main') throw new Error(`发版必须在 main 分支进行，当前在 ${branch}`)
  const pkgFile = join(project, 'apps/desktop/package.json')
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
  const version = nextVersion({ current: pkg.version, argument, build, now })
  const tag = `v${version}`
  const notesPath = `release-notes/${version}.md`
  // 工作区只允许 release-notes 下有改动：这一版的日志可能刚写好还没提交。
  // 不用 status --porcelain：它的状态列可能是空格，经 git() 的 trim 后首行会丢掉前导空格，按固定偏移截路径就错位。
  const changed = [...git(project, ['diff', '--name-only', 'HEAD']).split('\n'), ...git(project, ['ls-files', '--others', '--exclude-standard']).split('\n')].filter(Boolean)
  const foreign = changed.filter(path => !path.startsWith('release-notes/'))
  if (foreign.length) throw new Error(`工作区有发版之外的改动，先提交或撤销：${foreign.slice(0, 5).join('、')}${foreign.length > 5 ? '…' : ''}`)
  git(project, ['fetch', '--tags', 'origin', 'main'])
  if (git(project, ['rev-parse', 'HEAD']) !== git(project, ['rev-parse', 'origin/main'])) throw new Error('本地 main 与 origin/main 不一致：先 git pull --ff-only，或把本地提交推上去')
  const tags = git(project, ['tag', '--list', 'v*']).split('\n').filter(Boolean)
  if (tags.includes(tag)) throw new Error(`${tag} 已经存在；发过的版本号不能复用`)
  const newer = newerReleaseTags(tag, tags)
  if (newer.length) throw new Error(`已存在更高的版本 tag：${newer.slice(-3).join('、')}；请指定更晚的日期或更大的序号`)
  const mobileNotesPath = `release-notes/mobile/${version}.md`
  mkdirSync(join(project, 'release-notes/mobile'), { recursive: true })
  const pending = []
  for (const path of [notesPath, mobileNotesPath]) {
    const file = join(project, path)
    const created = !existsSync(file)
    if (created) writeFileSync(file, NOTES_TEMPLATE)
    const contents = readFileSync(file, 'utf8')
    let ready = notesReady(contents) || (path === mobileNotesPath && !contents.trim())
    if (ready && path === mobileNotesPath) {
      try { changelogItems(contents) } catch { ready = false }
    }
    if (!ready) pending.push({ path, created })
  }
  if (pending.length) return { status: 'notes-needed', version, notes: pending[0].path, created: pending[0].created }
  checkPinnedEngineModels(project)
  // 复用 CI 的真实 Web 测试与兼容构建；任一步失败都不能留下版本提交或 tag。
  for (const script of ['test', 'build:win7']) {
    try {
      run(process.execPath, ['--run', script], { cwd: join(project, 'apps/web'), stdio: 'inherit' })
    } catch (error) {
      throw new Error(`Web 发布检查失败（${script}）；版本号、提交和 tag 尚未修改`, { cause: error })
    }
  }
  const versions = writeDesktopVersions(project, version)
  git(project, ['add', ...versions, 'release-notes'])
  git(project, ['commit', '-q', '-m', `chore: 准备 ${version} 发布`])
  git(project, ['tag', tag])
  if (push) {
    git(project, ['push', 'origin', 'main'])
    git(project, ['push', 'origin', tag])
  }
  return { status: 'tagged', version, tag, pushed: push }
}

if (isMain(import.meta.url)) {
  const { values, positionals } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: { build: { type: 'string' }, push: { type: 'boolean', default: false } } })
  try {
    const result = prepareRelease(process.env.MONKEYAI_ROOT ?? ROOT, { argument: positionals[0], build: values.build, push: values.push })
    if (result.status === 'notes-needed') {
      console.log(`${result.created ? '已创建' : '请填写'} ${result.notes}：写好面向用户的更新日志，删掉用不到的小节，再运行一次 pnpm release:prepare${values.push ? ' --push' : ''}`)
      process.exitCode = 2
    } else {
      console.log(result.pushed
        ? `已提交版本 ${result.version}，推送了 main 与 ${result.tag}，build.yml 开始出包`
        : `已提交版本 ${result.version} 并打上 ${result.tag}。推送后由 CI 出包：git push origin main ${result.tag}`)
    }
  } catch (error) {
    console.error(`[release] ${error.message}`)
    process.exitCode = 1
  }
}
