/**
 * [INPUT]: 依赖十语资源原文、偏好拼接、历史读取与会话草稿转换。
 * [OUTPUT]: 验证首条及后续偏好、单选与清空、禁用时保留正文、账号隔离和原任务路径。
 * 核对十语新旧格式、跨界面语言回读与普通正文中的近似标题。
 * 逐语检验新旧历史格式以及设计专家要打开的两个真实文件名。
 * [POS]: 设计偏好纯转换回归；类型与专家入口的联动由页面交互测试验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { readDesignPreferences } from '../src/features/sessions/design-preference-history.ts'
import { designPreferenceText } from '../src/features/sessions/design-resource-copy.ts'
import { createInstance } from 'i18next'
import zh from '../src/shared/i18n/locales/zh-CN.ts'
import en from '../src/shared/i18n/locales/en-US.ts'
import { designPreferencesKey, designTaskFilePath, saveDesignPreferences, withDesignPreferences, withInitialDesignPreferences } from '../src/features/sessions/initial-design-preferences.ts'

test('initial design messages carry selected design resources', () => {
  const style = '视觉风格「温暖工坊」。'
  const system = '设计系统「Linear」。'

  assert.equal(
    withInitialDesignPreferences('制作公司介绍', true, '设计偏好：', style, system),
    '制作公司介绍\n\n设计偏好：\n视觉风格「温暖工坊」。\n设计系统「Linear」。',
  )
  assert.equal(
    withInitialDesignPreferences('制作官网', true, '设计偏好：', style, system),
    '制作官网\n\n设计偏好：\n视觉风格「温暖工坊」。\n设计系统「Linear」。',
  )
})

test('follow-up design messages carry switched style and design system tags', () => {
  assert.equal(
    withDesignPreferences('把封面调整得更简洁', true, '设计偏好：', '视觉风格「瑞士极简」。', '设计系统「Arc Browser」。'),
    '把封面调整得更简洁\n\n设计偏好：\n视觉风格「瑞士极简」。\n设计系统「Arc Browser」。',
  )
})

test('启用设计偏好时首条及后续消息携带实际选择，单选和清空不遗留另一项', () => {
  const style = '视觉风格「黑白胶片」。'
  const system = '设计系统「Artistic」。'
  for (const build of [withInitialDesignPreferences, withDesignPreferences]) {
    for (const [chosenStyle, chosenSystem] of [[style, system], [style, ''], ['', system]]) {
      assert.equal(build('你好', true, '设计偏好：', chosenStyle!, chosenSystem!), `你好\n\n设计偏好：\n${[chosenStyle, chosenSystem].filter(Boolean).join('\n')}`)
    }
    assert.equal(build('你好', true, '设计偏好：', '', ''), '你好')
  }
})

test('creation selections are saved for every follow-up message in the session', () => {
  const values = new Map<string, string>()
  saveDesignPreferences({ setItem: (key, value) => values.set(key, value) }, 'account-1', 'session-1', {
    style: { ref: { id: 'deck-bold-storytelling' }, name: 'Bold storytelling' },
    designSystem: { ref: { id: 'arc' }, name: 'Arc Browser' },
    skipped: false,
  })
  assert.equal(designPreferencesKey('account-1', 'session-1'), 'design-preferences:account-1:session-1')
  assert.deepEqual(JSON.parse(values.get('design-preferences:account-1:session-1')!), {
    style: { ref: { id: 'deck-bold-storytelling' }, name: 'Bold storytelling' },
    designSystem: { ref: { id: 'arc' }, name: 'Arc Browser' },
    skipped: false,
  })
})

for (const [language, locale] of [['zh', zh], ['en', en]] as const) test(`${language} 设计系统首条与后续消息不生成虚假资源路径`, async () => {
  const i18n = createInstance()
  await i18n.init({ lng: language, resources: { [language]: { translation: locale } }, interpolation: { escapeValue: false } })
  const system = i18n.t('design.preference.system', { name: 'Linear', description: 'Product UI', taskFile: 'DESIGN_TASK.md', contextFile: 'design-context.json', colors: '#fff', capabilities: 'tokens' })
  for (const build of [withInitialDesignPreferences, withDesignPreferences]) {
    const message = build('Make a website', true, i18n.t('design.preference.header'), '', system)
    assert.ok(message.includes('Linear'))
    assert.ok(message.includes('DESIGN_TASK.md'))
    assert.ok(message.includes('design-context.json'))
    assert.doesNotMatch(message, /\{\{|resources\/design-systems\//)
  }
  const workspace = '/project/original workspace'
  const path = designTaskFilePath(workspace, '.monkeyai/design/canvas-1')
  const location = i18n.t('design.preference.location', { path, workspace })
  const followup = withDesignPreferences('Continue in another worktree', true, '', '', system, location)
  assert.ok(followup.includes(path))
  assert.ok(followup.includes(workspace))
  assert.doesNotMatch(followup, /\{\{/)
})

test('资源入口绑定会话原目录，支持空格和 Windows 路径', () => {
  const local = '.monkeyai/design/canvas-1'
  assert.equal(designTaskFilePath('/project/original with spaces/', local), '/project/original with spaces/.monkeyai/design/canvas-1/DESIGN_TASK.md')
  assert.equal(designTaskFilePath('C:\\project\\original', local), 'C:/project/original/.monkeyai/design/canvas-1/DESIGN_TASK.md')
  assert.equal(withDesignPreferences('继续', true, '偏好：', '风格', '', '原任务入口'), '继续\n\n偏好：\n风格\n原任务入口')
  assert.equal(withDesignPreferences('继续', true, '偏好：', '', '', '原任务入口'), '继续')
})

test('initial messages stay unchanged without applicable design resources', () => {
  assert.equal(withInitialDesignPreferences('普通消息', false, '设计偏好：', '', ''), '普通消息')
  assert.equal(withInitialDesignPreferences('普通消息', false, '设计偏好：', '视觉风格「温暖工坊」。', '设计系统「Linear」。'), '普通消息')
  assert.equal(withInitialDesignPreferences('制作演示文稿', true, '设计偏好：', '', ''), '制作演示文稿')
})

test('十语偏好在切换窗口语言后仍能区分正文、历史标签和资源原文', async () => {
  const body = 'Café · مثال\n\nDesign preferences: I typed this heading.'
  const style = { ref: { kind: 'style' as const, id: 'style', version: 'v1', digest: 'one' }, name: 'Style A', description: 'Precise spacing', localizedTitle: { ja: '余白', fr: 'Espaces' } }
  const system = { ref: { kind: 'design-system' as const, id: 'system', version: 'v1', digest: 'two' }, name: 'System B', description: 'UI', colors: ['#fff', '#000'], capabilities: ['tokens'] }
  for (const { value } of DESKTOP_LOCALES) {
    const pack = (await import('../src/shared/i18n/locales/' + value + '.ts')).default
    const i18n = createInstance()
    await i18n.init({ lng: value, resources: { [value]: { translation: pack } }, interpolation: { escapeValue: false } })
    const t = i18n.t.bind(i18n)
    const header = String(t('design.preference.header'))
    const styleText = designPreferenceText(style, value, t)
    const systemText = designPreferenceText(system, value, t)
    assert.ok(styleText.includes(value === 'ja-JP' ? '余白' : value === 'fr-FR' ? 'Espaces' : 'Style A'))
    assert.ok(systemText.includes('DESIGN_TASK.md') && systemText.includes('design-context.json'), value + ' 必须引用执行端的真实文件')
    assert.doesNotMatch(systemText, /{{[^}]+}}/)
    for (const tags of [[styleText], [systemText], [styleText, systemText]]) {
      const old = body + '\n\n' + header + tags.join('')
      const current = withDesignPreferences(body, true, header, tags.includes(styleText) ? styleText : '', tags.includes(systemText) ? systemText : '')
      assert.deepEqual(readDesignPreferences(old), { body, tags }, value)
      assert.deepEqual(readDesignPreferences(current), { body, tags }, value)
    }
    for (const key of ['selected', 'selectedDeck']) {
      const answer = String(t('design.preference.' + key, { name: 'Café · مثال', description: 'Original' }))
      assert.deepEqual(readDesignPreferences(answer), { body: '', tags: [answer] }, value)
    }
    const handwritten = body + '\n\n' + header + '\nPersonal notes'
    assert.deepEqual(readDesignPreferences(handwritten), { body: handwritten, tags: [] })
  }
  for (const [header, oldStyle, oldSystem] of [
    ['デザイン設定:', 'ビジュアルスタイル「Atlas」: A.', 'デザインシステム「B」: B.'],
    ['디자인 선호 설정:', '시각 스타일 “Atlas”: A.', '디자인 시스템 “B”: B.'],
    ['Design-Vorlieben:', 'Visuelle Stil „Atlas“: A.', 'Design-System „B“: B.'],
    ['Предпочтения по дизайну:', 'Визуальный стиль «Atlas»: A.', 'Система дизайна «B»: B.'],
    ['Préférences de conception :', 'Style visuel «Atlas» : A.', 'Système de conception «B» : B.'],
  ]) {
    assert.deepEqual(readDesignPreferences(body + '\n\n' + header + oldStyle + oldSystem), { body, tags: [oldStyle, oldSystem] })
  }
})
