/**
 * [INPUT]: 依赖共享错误解包、中文文案和 RPC 错误信封。
 * [OUTPUT]: 设计素材拒绝签发时保留资源 ID 并翻译原因。知识库详情 403 显示设备访问指引。验证目标内部停止不误报目标变更，业务错误展示为可操作提示，保留依赖名称和具体原因且不泄漏堆栈。 验证网关嵌套错误解包不改写服务端原文。
 * 核对执行端返回空思考档位列表时的中文提示。使用真实十语词表核对技能校验提示中的文件名、YAML 字段、边界符、编码和大小上限。
 * [POS]: 界面错误文案的集成回归。区分专家失效时的改选指引与版本更新时的刷新提示，以及专家必需连接器的两种引擎错误和目录缺失时的去向。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as errors from '../src/shared/errors.ts'
import { KNOWLEDGE_BASE_CONNECTOR_ID } from '@monkeyai/protocol'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'

const reason = 'thinking effort "max" is not supported by this model (supported: minimal, low, medium, high, xhigh)'
const t = (key: string, values: Record<string, unknown> = {}) => {
  const text = key.split('.').reduce((value: any, key: string) => value?.[key], zhCN) as string
  return String(text ?? key).replace(/{{(\w+)}}/g, (_, key: string) => String(values[key] ?? ''))
}

test('GIF 错误从执行端信封或本机异常匹配完整原因码，未知消息保留原文', () => {
  const reasons = zhCN.videoEdit.importFrames
  assert.equal(errors.friendlyError({ message: 'Invalid params', data: { reason: 'invalid_canvas_gif_range' } }, t), reasons.invalidRange)
  assert.equal(errors.friendlyError(new Error('canvas_gif_timeline_too_large'), t), reasons.gifLarge)
  assert.equal(errors.friendlyError('invalid_canvas_gif_frames', t), reasons.decodeFailed)
  assert.equal(errors.friendlyError('invalid_canvas_gif_frames: decoder detail', t), 'invalid_canvas_gif_frames: decoder detail')
})

test('目标内部停止错误显示真实原因，真实版本冲突不指称用户修改了目标', () => {
  assert.equal(errors.friendlyError('usage_unknown: Provider usage could not be determined; inspect the previous invocation before resuming.', t), zhCN.goal.stopReasons.usage_unknown)
  assert.equal(errors.friendlyError(new Error('token_budget: goal execution stopped: token_budget'), t), zhCN.goal.stopReasons.token_budget)
  assert.equal(errors.friendlyError('stale_goal: goal changed during execution', t), zhCN.goal.errors.stale_goal)
  const ordinary = 'Log contains usage_unknown: or stale_goal: but this is not a goal stop.'
  assert.equal(errors.friendlyError(ordinary, t), ordinary)
})

test('专家连接器未连通和未提供使用不同提示，目录缺项时指向专家详情', () => {
  const catalog = [{ id: 'docs', name: '文档搜索' }]
  for (const [suffix, expected] of [['connected instance', '未能连接'], ['supplied server', '在当前会话中不可用']]) {
    const message = `required connector provider "docs" has no ${suffix}`
    const known = errors.expertConnectorFailure(message, t, catalog)!
    assert.ok(known.message.includes(expected) && known.message.includes('文档搜索'))
    assert.equal(known.section, 'tools')
    const missing = errors.expertConnectorFailure(message, t, [])!
    assert.equal(missing.section, 'experts')
    assert.match(missing.message, /专家详情/)
    assert.doesNotMatch(missing.message, /docs|授权/)
    assert.equal(errors.friendlyError(new Error(message), t), missing.message)
    const other = 'Model reported: ' + message
    assert.equal(errors.friendlyError(other, t), other)
  }
})

test('内置知识库依赖失败指向知识库入口，旧目录无需包含它', () => {
  for (const catalog of [[], [{ id: KNOWLEDGE_BASE_CONNECTOR_ID, name: 'Knowledge base' }]]) {
    for (const suffix of ['connected instance', 'supplied server']) {
      const issue = errors.expertConnectorFailure(`required connector provider "${KNOWLEDGE_BASE_CONNECTOR_ID}" has no ${suffix}`, t, catalog)!
      assert.equal(issue.section, 'knowledgeBases')
      assert.match(issue.message, /知识库/)
      assert.doesNotMatch(issue.message, /c7b5d0e2|刷新连接器/)
    }
  }
})

test('provider details unwrap nested gateway messages without rewriting or guessing their meaning', () => {
  const message = '每次命中后续期 1 小时，请新建会话后重试。'
  const nested = { error: { message: JSON.stringify({ error: { code: 'invalid_prompt', type: 'invalid_request_error', message } }) } }
  assert.equal(errors.upstreamErrorMessage('API error 502 (Bad Gateway): ' + JSON.stringify(nested)), message)
  assert.equal(errors.upstreamErrorMessage(JSON.stringify({ error: { message } })), message)
  assert.equal(errors.upstreamErrorMessage(JSON.stringify({ message })), message)
  assert.equal(errors.upstreamErrorMessage('API error 502: <html>Bad Gateway</html>'), undefined)
  assert.equal(errors.upstreamErrorMessage('API error 502: {"error":{"type":"invalid_request_error"}}'), undefined)
  assert.equal(errors.upstreamErrorMessage('API error 502: {"message":"{truncated"}'), '{truncated')
  assert.equal(errors.upstreamErrorMessage('plain error'), undefined)
})

test('remote size and configuration conflicts use localized actionable messages', () => {
  assert.equal(errors.friendlyError({ message: 'Invalid params', data: { reason: 'media_model_not_configured', submitted: false } }, t), zhCN.errors.codes.media_model_not_configured)
  assert.equal(errors.friendlyError(new Error('design_tool_unavailable'), t), zhCN.errors.codes.design_tool_unavailable)
  const imageFailure = { schemaVersion: 1, error: 'image_processing_unavailable', executor: 'design_image', retryable: false, reason: 'unsupported_cpu', submitted: false }
  assert.equal(errors.friendlyError({ data: { imageFailure } }, t), zhCN.imageProcessing.unsupported_cpu)
  assert.match(errors.friendlyError({ message: 'Invalid params', data: { reason: 'model_unavailable' } }, t), /刷新模型列表/)
  for (const code of ['remote_request_too_large', 'interaction_answer_too_large', 'configuration_conflict', 'configuration_version_required']) {
    const displayed = errors.friendlyError({ message: 'Invalid params', data: { reason: code } }, t)
    assert.notEqual(displayed, code)
    assert.ok(/[\u4e00-\u9fff]/.test(displayed))
  }
})

test('历史会话的专家不可用时提示改选角色', () => {
  const expected = zhCN.settings.experts.selectionUnavailable
  const reason = 'expert_unavailable: 083536af-b493-4406-afe1-5380ad593d7e'
  assert.equal(errors.friendlyError({ message: 'Internal error', data: { details: reason } }, t), expected)
  assert.equal(errors.friendlyError('expert_unavailable', t), expected)
  assert.equal(errors.friendlyError('expert_version_changed', t), zhCN.errors.codes.directory_changed)
  assert.match(expected, /专家菜单.*通用助理/)
  const unrelated = 'Model reported: ' + reason
  assert.equal(errors.friendlyError(unrelated, t), unrelated)
})

test('设计素材签发拒绝显示准确原因，创建失败时保留资源名称', () => {
  for (const [code, key] of [['design_forbidden', 'permissions'], ['design_unauthorized', 'unauthorized']] as const) {
    const expected = zhCN.design.resourceFailure[key]
    assert.equal(errors.friendlyError(code, t), expected)
    const failure = { message: 'Invalid params', data: { reason: `所选模板「example」准备失败，请重试或重新选择：${code}` } }
    assert.equal(errors.friendlyError(failure, t), `所选模板「example」准备失败。${expected}。`)
  }
})

test('知识库详情 403 在即时错误和恢复记录中说明设备访问限制', () => {
  const url = 'https://kb.example.test/api/v1/kb/18ba59d8-3142-47b4-a190-486f170dd8b3'
  const denied = `GET ${url}: HTTP 403`
  for (const failure of [new Error(denied), { message: 'Internal error', data: { details: denied } }]) {
    assert.equal(errors.friendlyError(failure, t), zhCN.settings.knowledgeBases.selectionDenied)
  }
  const prefixed = denied.replace('/api/', '/team/monkeyai/api/')
  assert.equal(errors.friendlyError(prefixed, t), zhCN.settings.knowledgeBases.selectionDenied)
  for (const other of [`GET ${url}: HTTP 500`, `POST ${url}: HTTP 403`, `GET ${url}/documents: HTTP 403`]) {
    assert.equal(errors.friendlyError(other, t), other)
  }
})

test('operation recovery and device storage failures use localized messages', () => {
  for (const code of ['operation_storage_unavailable', 'device_storage_unavailable', 'operation_pending', 'operations_unavailable', 'operations_busy', 'outcome_unknown', 'invalid_operation_response', 'recovery_draft_exists']) {
    assert.match(errors.friendlyError(new Error(code), t), /[\u4e00-\u9fff]/)
  }
  assert.equal(errors.friendlyError('operation_storage_unavailable', t), '无法读取或保存本机提交记录，请重试。')
})

test('ACP and Electron error envelopes retain their actual reason without stacks', () => {
  const wrapped = Object.assign(new Error('Internal error'), { data: { details: reason } })
  assert.equal(errors.errorMessage(wrapped), reason)
  assert.equal(errors.errorMessage({ message: 'Internal error', data: { message: reason, stack: 'DO NOT SHOW' } }), reason)
  assert.equal(errors.errorMessage(new Error("Error invoking remote method 'models:set': Error: " + reason)), reason)
  assert.equal(errors.errorMessage({ message: 'A specific error', data: { details: 'secondary' } }), 'A specific error')
  assert.equal(errors.errorMessage({ message: 'Invalid params', data: { reason: 'session_running' } }), 'session_running')
  assert.equal(errors.errorMessage({ message: 'Invalid request', data: { reason: 'skill_package_rejected' } }), 'skill_package_rejected')
  const cyclic: any = { message: 'Internal error' }; cyclic.data = cyclic
  assert.equal(errors.errorMessage(cyclic), 'Internal error')
  assert.equal(errors.errorMessage(null), 'Unknown error')
})

test('skill failures distinguish exact validation causes from server rejection', () => {
  const cause = '技能包包含根目录外文件'
  assert.equal(errors.friendlyError({ message: 'Invalid request', data: { reason: `skill_package_rejected: ${cause}` } }, t), `服务端拒绝上传：${cause}`)
  assert.equal(errors.friendlyError('skill_package_outside_root: notes.txt', t), '文件“notes.txt”位于技能根目录之外。请只打包包含 SKILL.md 的技能目录。')
  for (const [code, text] of [
    ['skill_manifest_missing', '缺少 SKILL.md'],
    ['skill_manifest_frontmatter_missing', '必须以独占一行'],
    ['skill_manifest_frontmatter_unclosed', '缺少结束分隔行'],
    ['skill_manifest_yaml_invalid', 'YAML 头部格式错误'],
    ['skill_manifest_encoding', '不是有效的 UTF-8'],
    ['skill_manifest_bom', '含有 BOM'],
    ['skill_content_too_large', '512 KiB'],
    ['Skill ZIP exceeds 20 MiB', '20 MiB'],
    ['ZIP contents exceed the size limit', '50 MiB'],
    ['skill_upload_too_large', 'HTTP 413'],
    ['zip: checksum error', '完整性校验失败'],
    ['skill_package_corrupt', '完整性校验失败'],
    ['skill_package_truncated', '内容不完整'],
    ['skill_package_too_many_entries', '目录也计入'],
    ['Too many files in ZIP', '文件数超过'],
    ['Encrypted ZIP packages are not supported', '不支持加密 ZIP'],
    ['skill_import_multiple_manifests', '多个独立技能目录'],
  ]) {
    const displayed = errors.friendlyError(code, t)
    assert.ok(displayed.includes(text), `${code}: ${displayed}`)
    assert.doesNotMatch(displayed, /可能|或许/)
  }
  assert.equal(errors.friendlyError('skill_instructions_required', t), '请填写技能指令。')
  assert.match(errors.friendlyError('skill_package_rejected', t), /未取得具体原因/)
  assert.doesNotMatch(errors.friendlyError('skill_package_rejected', t), /体积|文件数|SKILL.md/)
  assert.equal(errors.friendlyError('unexpected EOF', t), 'unexpected EOF')
})

test('expert dependency validation retains the skill name and translates each known cause', () => {
  for (const [code, detail] of [
    ['skill_import_missing_description', 'description 必须填写非空文本'],
    ['skill_manifest_yaml_invalid', 'YAML 头部格式错误'],
    ['skill_manifest_encoding', '不是有效的 UTF-8'],
    ['skill_content_too_large', '512 KiB'],
    ['skill_package_outside_root: notes.txt', '文件“notes.txt”位于技能根目录之外'],
  ]) {
    const error = { message: 'Internal error', data: { details: `技能 "Alpha_2" 预检失败: ${code}` } }
    const displayed = errors.friendlyError(error, t)
    assert.ok(displayed.startsWith('技能“Alpha_2”预检失败：'))
    assert.ok(displayed.includes(detail), displayed)
    assert.doesNotMatch(displayed, /skill_(?:import|manifest|content|package)_/)
  }
  const unknown = '技能 "alpha" 预检失败: custom runtime detail'
  assert.equal(errors.friendlyError(unknown, t), unknown)
})

test('unsupported thinking and running-session errors explain the available action in Chinese', () => {
  assert.equal(errors.friendlyError({ message: 'Internal error', data: { details: reason } }, t), '当前模型不支持「最高」。可选档位：最低、较低、中等、较高、更高。')
  const empty = 'thinking effort "medium" is not supported by this model (supported: )'
  assert.equal(errors.friendlyError({ message: 'Internal error', data: { details: empty } }, t), '当前模型不支持「中等」。可选档位：无。')
  assert.equal(errors.friendlyError({ message: 'Invalid params', data: { reason: 'session_running' } }, t), '任务正在执行，请在结束后修改设置。')
  assert.equal(errors.friendlyError(new Error('Internal error'), t), '操作失败，未收到具体原因，请重试。')
})

test('a steer rejected after the turn ended says the message becomes the next turn', () => {
  // 引擎收尾后拒收这条输入：运行时已经把它排到队首、当新一轮发，界面不能只把引擎原文丢给用户
  assert.equal(errors.friendlyError(new Error('Session is not running'), t), '本轮已经结束，这条消息会作为新一轮接着发出。')
  assert.equal(errors.friendlyError(new Error('Session is no longer accepting steer messages'), t), '本轮已经结束，这条消息会作为新一轮接着发出。')
})

test('a working folder that vanished is explained in prose instead of showing the raw reason code', () => {
  const invalidParams = (reason: string) => ({ message: 'Invalid params', data: { reason } })
  assert.equal(errors.friendlyError(invalidParams('project_folder_missing'), t), '项目文件夹不见了，可能被改名、移走或删掉了。在侧栏的项目菜单里重新指定文件夹，或把它放回原位。')
  assert.equal(errors.friendlyError(invalidParams('workspace_missing'), t), '这个任务的工作目录不见了，可能被改名、移走或删掉了。')
  assert.equal(errors.friendlyError(invalidParams('invalid_cwd'), t), '这个文件夹不可用，请选择一个已存在的文件夹。')
})

test('canvas write conflicts and group limits are explained instead of showing the raw reason code', () => {
  const invalidParams = (reason: string) => ({ message: 'Invalid params', data: { reason } })
  assert.equal(errors.friendlyError(invalidParams('canvas_html_content_conflict'), t), '这个网页容器刚在别处被修改过，为避免覆盖新内容，本次保存已取消。请重新打开容器再编辑。')
  assert.equal(errors.friendlyError(invalidParams('invalid_canvas_html_expected_content'), t), '保存网页容器时缺少原始内容基线，请重新打开容器再编辑。')
  assert.equal(errors.friendlyError(invalidParams('canvas_group_full'), t), '这个收纳分组里的容器已达上限，请先移出一些容器再加入。')
  assert.equal(errors.friendlyError(invalidParams('canvas_node_busy'), t), '这个容器正在处理中或已被锁定，完成后才能继续。')
  assert.equal(errors.friendlyError(new Error('canvas_node_locked'), t), '这个容器已锁定，请先解锁再操作。')
  assert.equal(errors.friendlyError(new Error('invalid_canvas_group_selection'), t), '当前选中的容器不能执行这个分组操作。')
})

test('cutout failures explain how to recover instead of exposing internal reason codes', () => {
  for (const reason of ['media_remove_background_not_isolated', 'media_cutout_chroma_missing', 'media_cutout_background_insufficient']) {
    assert.equal(errors.friendlyError({ message: 'Internal error', data: { reason } }, t), '这次未能把主体与背景可靠分开，图片未替换。可以在「消除背景」中明确描述要保留的主体后重新处理。')
  }
  assert.equal(errors.friendlyError(new Error('media_cutout_quality_failed'), t), '这次抠图的透明区域或边缘不合格，图片未替换。请明确要保留的主体后重新处理。')
})

test('a bundled decryptor that will not unlock the Chrome key is explained without the helper wording', () => {
  // 主进程把失败统一写成 "chrome_import_unavailable: <英文细节>"；中间的细节既不能进界面，也不能让整条消息失去错误码
  const wrapped = new Error("Error invoking remote method 'browser:import-cookies': Error: chrome_import_unavailable: helper exited with code 1: CryptUnprotectData failed: 数据无效")
  assert.equal(errors.errorMessage(wrapped), 'chrome_import_unavailable: helper exited with code 1: CryptUnprotectData failed: 数据无效')
  assert.equal(errors.friendlyError(wrapped, t), '本机解密程序不可用或无法解开 Chrome 的密钥。')
})

test('an engine that did not answer is explained without the engine wording', () => {
  const envelope = { message: 'Internal error', data: { reason: 'engine_no_response' } }
  assert.equal(errors.errorMessage(envelope), 'engine_no_response')
  assert.equal(errors.friendlyError(envelope, t), '运行时长时间没有响应，请重试。')
})

test('skill preparation errors explain recovery without exposing internal IDs', () => {
  for (const details of ['skill_not_found: 2d8e14b6-9b6a-4e2b-a2fa-31260479d06b', 'skill_download_failed', 'skill_version_changed']) {
    assert.equal(errors.friendlyError({ message: 'Internal error', data: { details } }, t), '所选技能暂时无法使用，请重试或取消选择')
  }
})

test('the shared reporter displays a detailed operation error and skips a previously reported turn failure', () => {
  const calls: { title: string; description: ReactNode; closeButton: boolean }[] = []
  const loader = createSourceLoader({
    './errors': errors,
    'react-i18next': { useTranslation: () => ({ t }) },
    sonner: { toast: { error: (title: string, options: { description: ReactNode; closeButton: boolean }) => calls.push({ title, ...options }) } },
  })
  const { notifyError } = loader.load(loader.source('shared/notify-error.ts')) as typeof import('../src/shared/notify-error')
  notifyError({ message: 'Internal error', data: { details: reason } }, '无法修改思考深度')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.title, '无法修改思考深度')
  assert.equal(renderToStaticMarkup(calls[0]!.description), '当前模型不支持「最高」。可选档位：最低、较低、中等、较高、更高。')
  assert.equal(calls[0]!.closeButton, true)
  notifyError(new errors.ReportedError('Task already notified'))
  assert.equal(calls.length, 1)
})

test('friendly errors translate shared error codes, including codes wrapped by Electron IPC', () => {
  assert.equal(errors.friendlyError(new Error("Error invoking remote method 'runtime:endpoint': Error: runtime_failed"), t), '运行时反复崩溃，稍后会自动重试。')
  assert.equal(errors.friendlyError(new Error('login_timeout'), t), '登录超时，请重试。')
  assert.equal(errors.friendlyError(new Error('attachment_unavailable: report.pdf'), t), '附件不存在或无法读取。')
  assert.equal(errors.friendlyError({ code: 'credentials_locked', message: 'anything' }, t), '无法读取已保存的凭据。请解锁原系统密钥库后重试。')
  assert.match(errors.friendlyError(new Error('linux_secure_storage_unavailable'),t), /托盘菜单.*安全存储设置/)
  assert.match(errors.friendlyError(new Error('wsl_secure_storage_unavailable'),t), /同一个 WSL D-Bus 会话/)
  assert.match(errors.friendlyError(new Error('secure_storage_unavailable'),t), /解锁系统凭据存储/)
  // 没有文案的码退回原样，未知文案保持原样
  assert.equal(errors.friendlyError(new Error('invalid_sender'), t), 'invalid_sender')
  assert.equal(errors.friendlyError(new Error('a plain message'), t), 'a plain message')
})


test('十种语言的技能导入恢复提示使用执行端实际读取的文件和 YAML 字段', async () => {
  const i18n = await initTestI18n(...DESKTOP_LOCALES.map(option => option.value))
  const checks: [string, string[]][] = [
    ['skill_manifest_encoding', ['SKILL.md', 'UTF-8']],
    ['skill_manifest_bom', ['SKILL.md', 'BOM', 'UTF-8']],
    ['skill_manifest_frontmatter_missing', ['SKILL.md', '---', 'name', 'description']],
    ['skill_manifest_frontmatter_unclosed', ['SKILL.md', '---']],
    ['skill_manifest_yaml_invalid', ['SKILL.md', 'YAML']],
    ['skill_import_missing_description', ['SKILL.md', 'description']],
    ['skill_content_too_large', ['SKILL.md', '512']],
  ]
  for (const { value } of DESKTOP_LOCALES) {
    await i18n.changeLanguage(value)
    for (const [code, terms] of checks) {
      const detail = errors.friendlyError(code, i18n.t.bind(i18n))
      for (const term of terms) assert.ok(detail.includes(term), value + ' ' + code + ' 缺少 ' + term)
    }
  }
})
