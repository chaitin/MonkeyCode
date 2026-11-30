/**
 * [INPUT]: 使用会话技能移除回执、真实 Sonner 通知和桌面词表。
 * [OUTPUT]: 验证通知去重、时效、名称或数量展示，以及语言切换。
 * [POS]: 会话资源自动移除的桌面提示回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { setTimeout as delay } from 'node:timers/promises'
import * as React from 'react'
import { I18nextProvider } from 'react-i18next'
import { Toaster } from 'sonner'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { initTestI18n } from './helpers/load-source.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionResourceState } from '@monkeyai/protocol'
import { announceRemovedSkills, removedSkillsTitle, takeRemovedSkillsNotice } from '../src/features/settings/removed-skills.ts'

const t = (key: string, options?: Record<string, unknown>) => key + ' ' + JSON.stringify(options ?? {})
const state = (notice: string, at: number, names: (string | null)[]) => ({
  sessionId: 's', instance: 1, snapshot: null, updating: false, error: null, preferencesRevision: 1,
  preferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} },
  removedSkills: { notice, at, skills: names.map((name, i) => ({ id: 'skill/server/' + i, name })) },
}) as SessionResourceState

test('removed skills are named when every name is known and counted otherwise, never shown by ID', () => {
  assert.equal(removedSkillsTitle([{ id: 'skill/server/a', name: 'Release notes' }, { id: 'skill/server/b', name: 'Style guide' }], t, 'en'),
    t('capabilities.skills.removedNamed', { names: 'Release notes and Style guide' }))
  const counted = removedSkillsTitle([{ id: 'skill/server/a', name: 'Release notes' }, { id: 'skill/server/b', name: null }], t, 'en')
  assert.equal(counted, t('capabilities.skills.removedCount', { count: 2 }))
  assert.doesNotMatch(counted, /skill\/server/)
})

test('each removal is announced once and only while it is recent', () => {
  const now = 1_000_000
  assert.ok(takeRemovedSkillsNotice(state('first', now - 1000, ['A']), now))
  assert.equal(takeRemovedSkillsNotice(state('first', now - 1000, ['A']), now), undefined, 'a later state carrying the same notice does not repeat it')
  assert.equal(takeRemovedSkillsNotice(state('stale', now - 10 * 60_000, ['A']), now), undefined, 'reopening a conversation later does not replay an old removal')
  assert.equal(takeRemovedSkillsNotice(state('empty', now, []), now), undefined)
})

test('切换语言时原位更新两条移除通知的名称列表、双数和说明', async () => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const mount = document.createElement('div')
  document.body.append(mount)
  const root = createRoot(mount)
  const locales = DESKTOP_LOCALES.map(({ value }) => value)
  const i18n = await initTestI18n(...locales)
  const named = state('localized-names', Date.now(), ['Release notes', 'Style guide'])
  const counted = state('localized-count', Date.now(), ['Release notes', null])
  try {
    await React.act(async () => root.render(React.createElement(I18nextProvider, { i18n }, React.createElement(Toaster))))
    await React.act(async () => { announceRemovedSkills(named); announceRemovedSkills(counted) })
    const notices = () => [...mount.querySelectorAll('[data-sonner-toast]')]
    for (let i = 0; i < 50 && notices().length < 2; i++) {
      await React.act(async () => { await delay(10) })
    }
    const original = notices()
    assert.equal(original.length, 2)
    for (const locale of locales) {
      await React.act(async () => {
        await i18n.changeLanguage(locale)
        announceRemovedSkills(named)
      })
      const visible = notices()
      assert.equal(visible.length, 2)
      const titles = visible.map((notice, index) => {
        assert.equal(notice, original[index])
        assert.equal(notice.querySelector('[data-description]')?.textContent, i18n.t('capabilities.skills.removedHint'))
        return notice.querySelector('[data-title]')?.textContent
      })
      const names = new Intl.ListFormat(locale).format(['Release notes', 'Style guide'])
      assert.ok(titles.includes(i18n.t('capabilities.skills.removedNamed', { names })))
      assert.ok(titles.includes(i18n.t('capabilities.skills.removedCount', { count: 2 })))
    }
  } finally {
    await React.act(async () => root.unmount())
    dom.close()
  }
})
