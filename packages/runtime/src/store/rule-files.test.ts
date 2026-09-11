import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ConversationRule } from '@monkeyai/protocol'
import { ruleFilesDir, syncRuleFiles } from './rule-files.ts'
import { localRulesFile } from './resource-paths.ts'

const teamId = '11111111-1111-4111-8111-111111111111'
const userId = '22222222-2222-4222-8222-222222222222'
const rules: ConversationRule[] = [
  { id: 'rule/server/' + teamId, referenceId: teamId, name: 'Team conventions', source: 'team', content: '# Team conventions\nUse Chinese.\n' },
  { id: 'rule/server/' + userId, referenceId: userId, name: 'Personal style', source: 'personal', content: '---\npaths: ["src/**/*.ts"]\n---\nKeep functions small.\n' },
]

test('rule catalogs are stored as individual Markdown files, independent of conversations and isolated by account', t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-rule-library-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  syncRuleFiles(profile, rules, true)
  const directory = ruleFilesDir(profile)
  assert.equal(directory, join(profile, 'runtime', 'ohmyagent', 'rules'))
  assert.equal(readFileSync(join(directory, 'team', teamId + '.md'), 'utf8'), rules[0].content)
  const personal = join(directory, 'user', userId + '.md')
  assert.equal(readFileSync(personal, 'utf8'), rules[1].content, 'frontmatter and body are preserved verbatim')
  const before = statSync(personal).mtimeMs
  syncRuleFiles(profile, [...rules].reverse(), true)
  assert.equal(statSync(personal).mtimeMs, before, 'unchanged catalog refreshes do not rewrite files')
  assert.deepEqual(readdirSync(join(directory, 'user')), [userId + '.md'])
  assert.equal(existsSync(join(profile, 'runtime', 'sessions')), false)
  const other = join(profile, 'another-account')
  syncRuleFiles(other, [{ ...rules[1], content: 'Other account content' }], true)
  assert.equal(readFileSync(personal, 'utf8'), rules[1].content)
  assert.equal(readFileSync(join(ruleFilesDir(other), 'user', userId + '.md'), 'utf8'), 'Other account content')
})

test('updates replace one rule and complete catalogs prune only files registered by the client', t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-rule-prune-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  syncRuleFiles(profile, rules, true)
  const directory = ruleFilesDir(profile), team = join(directory, 'team', teamId + '.md'), personal = join(directory, 'user', userId + '.md')
  const manual = join(directory, 'user', 'manual.md')
  writeFileSync(manual, 'User-created file')
  syncRuleFiles(profile, [{ ...rules[0], content: 'Updated rule' }], false)
  assert.equal(readFileSync(team, 'utf8'), 'Updated rule')
  assert.equal(existsSync(personal), true, 'an unready catalog must not prune previous resources')
  syncRuleFiles(profile, [rules[0]], true)
  assert.equal(existsSync(personal), false)
  assert.equal(readFileSync(manual, 'utf8'), 'User-created file')
  syncRuleFiles(profile, [], true)
  assert.equal(existsSync(team), false)
  assert.equal(existsSync(manual), true)
})

test('local rule identities cannot escape the rule directory and unsafe index paths are never deleted', t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-rule-identity-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  syncRuleFiles(profile, [{ ...rules[1], id: 'rule/local/my-rules', referenceId: '../outside' }], true)
  const directory = ruleFilesDir(profile)
  assert.match(readdirSync(join(directory, 'user'))[0], /^[a-f0-9]{64}\.md$/)
  const outside = join(profile, 'outside.md')
  writeFileSync(outside, 'Keep this file')
  writeFileSync(join(directory, '.monkeyai-managed.json'), JSON.stringify(['../../../../outside.md']))
  syncRuleFiles(profile, [], true)
  assert.equal(readFileSync(outside, 'utf8'), 'Keep this file')
})

test('local rules use their original file under user/local without another materialized copy', t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-local-rule-file-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const local: ConversationRule = { id: 'rule/local/my-rules', referenceId: 'local/my-rules', name: 'My rules', source: 'personal', scope: 'mine', origin: 'local', content: 'My local instructions' }
  syncRuleFiles(profile, [local], true)
  const path = localRulesFile(profile)
  assert.equal(readFileSync(path, 'utf8'), local.content)
  assert.deepEqual(readdirSync(join(ruleFilesDir(profile), 'user')), ['local'])
  const before = statSync(path).mtimeMs
  syncRuleFiles(profile, [local], true)
  assert.equal(statSync(path).mtimeMs, before)
  syncRuleFiles(profile, [], true)
  assert.equal(existsSync(path), false)
})
