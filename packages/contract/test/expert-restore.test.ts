import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { client, newSession, prompt, scenario } from '../src/harness.ts'
import { WEB_ORIGIN } from '../src/launch.ts'

// 从磁盘恢复的专家会话（关闭后再打开）在激活之前就知道自己的专家：资源面板列出专家，"/技能" 点名与资源修改的校验按专家来，
// 不用等到发出一条消息、引擎把会话恢复起来之后。

test('a restored expert session knows its expert before it is reactivated', { timeout: 60_000 }, async (t) => {
  const { rt } = await scenario(t)
  const page = await client(rt, { origin: WEB_ORIGIN })
  const skillDir = join(rt.root, 'skill-source')
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: review\ndescription: Inspect changes carefully\n---\nReview instructions.')
  await page.request('_monkeyai/config/skills/import', { path: skillDir })
  await page.request('_monkeyai/config/experts/set', { experts: [{ id: 'reviewer', name: 'Reviewer', description: 'Review', prompt: 'EXPERT_PROMPT', default_model: '', builtin_tools: {}, skill_ids: ['skill/local/review'], rule_ids: [], connectors: [] }] })
  const sessionId = await newSession(page, rt, { profile: 'reviewer' })
  await prompt(page, sessionId, 'echo:first')
  await page.request('session/close', { sessionId })

  const creates = () => rt.engineLog().filter((entry) => entry.direction === 'in' && entry.message.method === 'session/create').length
  const before = creates()
  const state = await page.request<{ expert?: { id: string; skills: { name: string }[] } }>('_monkeyai/session/resources', { sessionId })
  assert.equal(state.expert?.id, 'reviewer', 'the resource panel of the restored session shows its expert')
  assert.ok(state.expert?.skills.some((skill) => skill.name === 'review'))
  assert.equal(creates(), before, 'reading the panel does not resume the session in the engine')
})
