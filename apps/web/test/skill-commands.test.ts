import { test } from 'node:test'
import assert from 'node:assert/strict'
import { beginSkillCommand, completeSkillCommand, matchSkillCommands, slashQuery } from '../src/features/sessions/skill-commands.ts'

test('slash completion targets only a leading command and never treats paths or selected text as one', () => {
  assert.deepEqual(slashQuery('/rev', 4), { start: 0, end: 4, query: 'rev' })
  assert.deepEqual(slashQuery('  /报告', 5), { start: 2, end: 5, query: '报告' })
  assert.equal(slashQuery('Explain /review', 15), null)
  assert.equal(slashQuery('/Users/max/file', 15), null)
  assert.equal(slashQuery('/C:\\work', 8), null)
  assert.equal(slashQuery('/review task', 12), null)
  assert.equal(slashQuery('/review', 3), null)
  assert.equal(slashQuery('/review', 1, 7), null)
})

test('using a skill keeps the existing task and fills a canonical command without submitting it', () => {
  const begin = beginSkillCommand('Check the login page\nKeep the current styling.')
  assert.deepEqual(begin, { text: '/ Check the login page\nKeep the current styling.', caret: 1 })
  const completed = completeSkillCommand(begin.text, slashQuery(begin.text, begin.caret)!, 'code-review')
  assert.equal(completed.text, '/code-review Check the login page\nKeep the current styling.')
  assert.equal(completed.caret, '/code-review '.length)
  assert.deepEqual(completeSkillCommand('/rev', slashQuery('/rev', 4)!, 'review'), { text: '/review ', caret: 8 })
  assert.deepEqual(beginSkillCommand('/review keep this'), { text: '/review keep this', caret: 7 })
  assert.throws(() => completeSkillCommand('/', slashQuery('/', 1)!, 'bad name'))
})

test('skill search matches names and descriptions and prioritizes exact command names', () => {
  const commands = [
    { name: 'write', description: 'Review and write text' },
    { name: 'review-code', description: '检查代码' },
    { name: 'review', description: 'Review changes' },
    { name: 'bad/path', description: 'Review' },
  ]
  assert.deepEqual(matchSkillCommands(commands, 'review').map(s => s.name), ['review', 'review-code', 'write'])
  assert.deepEqual(matchSkillCommands(commands, '检查').map(s => s.name), ['review-code'])
})
