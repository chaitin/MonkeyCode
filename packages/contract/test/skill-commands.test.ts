import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ServerResources } from '../src/control-plane.ts'
import { client, newSession, prompt, scenario } from '../src/harness.ts'
import { WEB_ORIGIN } from '../src/launch.ts'
import type { Wire } from '../src/wire.ts'
import { zip } from '../src/zip.ts'

// 用户以 "/名字" 点名技能：没启用、不可直接使用、同名启用了多个，都要报错，不能悄悄当普通消息送给引擎；
// 启用的技能要等它在引擎里就绪（skill/list 列出）再发；不是技能名的斜杠文本照常当普通消息。

const SKILL = '33333333-3333-4333-8333-333333333333'
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const SKILL_MD = '---\nname: review\ndescription: Review code\n---\n\n# 审查\n\n先看 diff。\n'
const PACKAGE = zip({ 'SKILL.md': SKILL_MD })
const RESOURCES: Partial<ServerResources> = {
  skills: [{ id: SKILL, name: 'review', description: 'Review code', ownership_type: 'system', package_sha256: sha256(PACKAGE), package_size_bytes: PACKAGE.length, download_path: '/packages/review.zip', tags: [] }],
  files: { '/packages/review.zip': { body: PACKAGE, headers: { 'content-type': 'application/zip' } } },
}

const failure = async (page: Wire, sessionId: string, text: string): Promise<string> => {
  const outcome = await page.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
  assert.ok('error' in outcome, `the prompt ${JSON.stringify(text)} was accepted`)
  return JSON.stringify(outcome.error)
}

test('an explicit skill command is checked against the session choices and waits for the engine before it is sent', { timeout: 90_000 }, async (t) => {
  const { rt } = await scenario(t, { resources: RESOURCES })
  const page = await client(rt, { origin: WEB_ORIGIN })
  const sessionId = await newSession(page, rt)
  const sent = () => rt.engineLog().filter((entry) => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && (entry.message.params as { session_id?: string }).session_id === sessionId).map((entry) => (entry.message.params as { message: string }).message)

  // 技能没在这个会话里启用：拒绝，引擎没收到消息
  assert.match(await failure(page, sessionId, '/review examine diff'), /技能未启用或暂不可用：review/)
  assert.deepEqual(sent(), [])

  // 不是技能名的斜杠文本照常发出去
  assert.equal((await prompt(page, sessionId, '/nothing here')).stopReason, 'end_turn')
  assert.deepEqual(sent(), ['/nothing here'])

  // 启用之后：等引擎列出它再发；发出的正是用户的原文
  await page.request('_monkeyai/session/resources/set', { sessionId, change: { kind: 'resource', id: `skill/server/${SKILL}`, enabled: true } })
  const before = rt.engineLog().length
  assert.equal((await prompt(page, sessionId, '/review examine diff')).stopReason, 'end_turn')
  assert.deepEqual(sent(), ['/nothing here', '/review examine diff'])
  const afterwards = rt.engineLog().slice(before).filter((entry) => entry.direction === 'in').map((entry) => entry.message.method)
  assert.ok(afterwards.indexOf('skill/list') >= 0 && afterwards.indexOf('skill/list') < afterwards.indexOf('session/sendMessage'), `the engine confirmed the skill before the message went out: ${afterwards.join(',')}`)

  // 同名的本机技能也启用了：两个都启用就说不清用户要哪个
  const local = join(rt.root, 'local-review')
  mkdirSync(local, { recursive: true })
  writeFileSync(join(local, 'SKILL.md'), SKILL_MD)
  await page.request('_monkeyai/config/skills/import', { path: local })
  await page.request('_monkeyai/session/resources/set', { sessionId, change: { kind: 'resource', id: 'skill/local/review', enabled: true } })
  assert.match(await failure(page, sessionId, '/review again'), /有多个同名技能，请只启用其中一个：review/)
  assert.equal(sent().length, 2)
})
