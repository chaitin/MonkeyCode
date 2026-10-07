import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as errors from '../src/shared/errors.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'

const reason = 'thinking effort "max" is not supported by this model (supported: minimal, low, medium, high, xhigh)'
const t = (key: string, values: Record<string, unknown> = {}) => {
  const text = key.split('.').reduce((value: any, key: string) => value?.[key], zhCN) as string
  return String(text ?? key).replace(/{{(\w+)}}/g, (_, key: string) => String(values[key] ?? ''))
}

test('ACP and Electron error envelopes retain their actual reason without stacks', () => {
  const wrapped = Object.assign(new Error('Internal error'), { data: { details: reason } })
  assert.equal(errors.errorMessage(wrapped), reason)
  assert.equal(errors.errorMessage({ message: 'Internal error', data: { message: reason, stack: 'DO NOT SHOW' } }), reason)
  assert.equal(errors.errorMessage(new Error("Error invoking remote method 'models:set': Error: " + reason)), reason)
  assert.equal(errors.errorMessage({ message: 'A specific error', data: { details: 'secondary' } }), 'A specific error')
  assert.equal(errors.errorMessage({ message: 'Invalid params', data: { reason: 'session_running' } }), 'session_running')
  const cyclic: any = { message: 'Internal error' }; cyclic.data = cyclic
  assert.equal(errors.errorMessage(cyclic), 'Internal error')
  assert.equal(errors.errorMessage(null), 'Unknown error')
})

test('unsupported thinking and running-session errors explain the available action in Chinese', () => {
  assert.equal(errors.friendlyError({ message: 'Internal error', data: { details: reason } }, t), '当前模型不支持「最高」。可选档位：最低、较低、中等、较高、更高。')
  assert.equal(errors.friendlyError({ message: 'Invalid params', data: { reason: 'session_running' } }, t), '任务正在执行，请在结束后修改设置。')
  assert.equal(errors.friendlyError(new Error('Internal error'), t), '操作失败，未收到具体原因，请重试。')
})

test('a working folder that vanished is explained in prose instead of showing the raw reason code', () => {
  const invalidParams = (reason: string) => ({ message: 'Invalid params', data: { reason } })
  assert.equal(errors.friendlyError(invalidParams('project_folder_missing'), t), '项目文件夹不见了，可能被改名、移走或删掉了。在侧栏的项目菜单里重新指定文件夹，或把它放回原位。')
  assert.equal(errors.friendlyError(invalidParams('workspace_missing'), t), '这个任务的工作目录不见了，可能被改名、移走或删掉了。')
  assert.equal(errors.friendlyError(invalidParams('invalid_cwd'), t), '这个文件夹不可用，请选择一个已存在的文件夹。')
})

test('skill preparation errors explain recovery without exposing internal IDs', () => {
  for (const details of ['skill_not_found: 2d8e14b6-9b6a-4e2b-a2fa-31260479d06b', 'skill_download_failed', 'skill_version_changed']) {
    assert.equal(errors.friendlyError({ message: 'Internal error', data: { details } }, t), '所选技能暂时无法使用，请重试或取消选择')
  }
})

test('the shared reporter displays a detailed operation error and skips a previously reported turn failure', () => {
  const require = createRequire(import.meta.url)
  const ts = require('typescript')
  const calls: any[] = []
  const dependencies: Record<string, unknown> = { './errors': errors, i18next: { __esModule: true, default: { t } }, sonner: { toast: { error: (...args: unknown[]) => calls.push(args) } } }
  const code = ts.transpileModule(readFileSync(new URL('../src/shared/notify-error.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)((name: string) => dependencies[name], module.exports, module)
  module.exports.notifyError({ message: 'Internal error', data: { details: reason } }, '无法修改思考深度')
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], '无法修改思考深度')
  assert.equal(calls[0][1].description, '当前模型不支持「最高」。可选档位：最低、较低、中等、较高、更高。')
  assert.equal(calls[0][1].closeButton, true)
  module.exports.notifyError(new errors.ReportedError('Task already notified'))
  assert.equal(calls.length, 1)
})

test('friendly errors translate shared error codes, including codes wrapped by Electron IPC', () => {
  assert.equal(errors.friendlyError(new Error("Error invoking remote method 'runtime:endpoint': Error: runtime_failed"), t), '运行时反复崩溃，稍后会自动重试。')
  assert.equal(errors.friendlyError(new Error('login_timeout'), t), '登录超时，请重试。')
  assert.equal(errors.friendlyError(new Error('attachment_unavailable: report.pdf'), t), '附件不存在或无法读取。')
  assert.equal(errors.friendlyError({ code: 'credentials_locked', message: 'anything' }, t), '无法解锁系统密钥库中的凭据，请解锁钥匙串后重试。')
  // 没有文案的码退回原样，未知文案保持原样
  assert.equal(errors.friendlyError(new Error('invalid_sender'), t), 'invalid_sender')
  assert.equal(errors.friendlyError(new Error('a plain message'), t), 'a plain message')
})
