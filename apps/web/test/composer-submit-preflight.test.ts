/**
 * [INPUT]: 依赖真实输入框、ReportedError 与共享输入框夹具。
 * [OUTPUT]: 验证发送前已展示恢复入口时保留新会话原稿和附件，不重复弹错，用户再次发送才清空草稿。
 * [POS]: 新会话凭证预检的输入框回归；首页的配置选择与创建边界由 home-project-session 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ReportedError } from '../src/shared/errors.ts'
import { fixture, tick } from './helpers/composer.ts'

test('credential selection before submission retains the draft and attachments until the user sends again', async () => {
  const f = fixture()
  const files = [{ name: 'notes.md', uri: 'file:///notes.md' }]
  f.files(files)
  const sent: unknown[][] = []
  let needsCredential = true
  const composer = f.mount('credential-preflight', { newSession: true, onSubmit: async (...args: unknown[]) => {
    if (needsCredential) throw new ReportedError('Select a credential')
    sent.push(args)
  } })
  composer.text('Keep my draft')
  composer.button('composer.addAttachment').props.onClick()
  await tick()
  composer.key()
  await tick()
  assert.equal(composer.input().props.value, 'Keep my draft')
  assert.deepEqual(composer.filenames(), ['notes.md'])
  assert.deepEqual(f.notifications, [])
  needsCredential = false
  await tick()
  assert.equal(sent.length, 0, '配置凭证不自动重放发送')
  composer.key()
  await tick()
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 'Keep my draft')
  assert.deepEqual(sent[0][1], files)
  assert.equal(composer.input().props.value, '')
  assert.deepEqual(composer.filenames(), [])
})
