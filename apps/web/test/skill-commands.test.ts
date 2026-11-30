/**
 * [INPUT]: 使用桌面输入框的斜杠命令补全、内置命令与候选菜单。
 * [OUTPUT]: 验证光标范围、候选顺序、同名技能与内置命令的选择提示。
 * [POS]: 会话输入框命令解析及菜单展示的回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SkillCommand } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { beginSkillCommand, builtinCommand, completeSkillCommand, matchSkillCommands, slashQuery, withBuiltinCommands } from '../src/features/sessions/skill-commands.ts'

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

test('builtin commands lead the list, shadow same-named skills, and are only recognized as a bare command', () => {
  const commands = withBuiltinCommands([{ name: 'Compact', description: 'a skill' }, { name: 'review', description: 'Review changes' }], [{ name: 'compact', description: 'built in' }])
  assert.deepEqual(commands, [{ name: 'compact', description: 'built in', builtin: true }, { name: 'review', description: 'Review changes' }])
  assert.equal(builtinCommand('/compact', commands), 'compact')
  assert.equal(builtinCommand('  /Compact \n', commands), 'compact')
  assert.equal(builtinCommand('/compact now', commands), null, 'arguments make it an ordinary message')
  assert.equal(builtinCommand('/review', commands), null, 'skills are expanded by the engine, not locally')
  assert.equal(builtinCommand('compact', commands), null)
  assert.deepEqual(matchSkillCommands(commands, 'comp').map(s => s.name), ['compact'])
})

test('菜单只为可选项提示回车动作，同名技能仍插入命令', () => {
  const loader = createSourceLoader({ 'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) } })
  const { SkillCommandMenu } = loader.load(loader.source('features/sessions/SkillCommandMenu.tsx'))
  function menu(commands: SkillCommand[], loading = false) {
    return renderToStaticMarkup(createElement(SkillCommandMenu, {
      id: 'commands', commands, activeIndex: 0, loading, onChoose() {}, onActiveChange() {},
    }))
  }
  const skill = { name: 'goal', description: 'A library skill' }
  assert.match(menu([skill]), /capabilities\.skills\.pickHint/)
  assert.match(menu([{ ...skill, builtin: true }]), /capabilities\.skills\.goalPickHint/)
  assert.doesNotMatch(menu([]), /pickHint/i)
  assert.doesNotMatch(menu([skill], true), /pickHint/i)
})
