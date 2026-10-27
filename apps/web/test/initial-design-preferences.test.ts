import test from 'node:test'
import assert from 'node:assert/strict'
import { DESIGN_TYPES } from '@monkeyai/protocol'
import { designPreferencesKey, saveDesignPreferences, withDesignPreferences, withInitialDesignPreferences } from '../src/features/sessions/initial-design-preferences.ts'

test('initial prototype and slide-deck messages carry selected design resources', () => {
  const style = '视觉风格「温暖工坊」。'
  const system = '设计系统「Linear」。'

  assert.equal(
    withInitialDesignPreferences('制作公司介绍', 'slide_deck', '设计偏好：', style, system),
    '制作公司介绍\n\n设计偏好：视觉风格「温暖工坊」。设计系统「Linear」。',
  )
  assert.equal(
    withInitialDesignPreferences('制作官网', 'prototype', '设计偏好：', style, system),
    '制作官网\n\n设计偏好：视觉风格「温暖工坊」。设计系统「Linear」。',
  )
})

test('follow-up slide-deck messages carry switched style and design system tags', () => {
  assert.equal(
    withDesignPreferences('把封面调整得更简洁', 'slide_deck', '设计偏好：', '视觉风格「瑞士极简」。', '设计系统「Arc Browser」。'),
    '把封面调整得更简洁\n\n设计偏好：视觉风格「瑞士极简」。设计系统「Arc Browser」。',
  )
})

for (const designType of DESIGN_TYPES) test(`${designType} 首条及后续消息携带实际选择，单选和清空不遗留另一项`, () => {
  const style = '视觉风格「黑白胶片」。'
  const system = '设计系统「Artistic」。'
  for (const build of [withInitialDesignPreferences, withDesignPreferences]) {
    for (const [chosenStyle, chosenSystem] of [[style, system], [style, ''], ['', system]]) {
      assert.equal(build('你好', designType, '设计偏好：', chosenStyle!, chosenSystem!), `你好\n\n设计偏好：${chosenStyle}${chosenSystem}`)
    }
    assert.equal(build('你好', designType, '设计偏好：', '', ''), '你好')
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

test('initial messages stay unchanged without applicable design resources', () => {
  assert.equal(withInitialDesignPreferences('普通消息', undefined, '设计偏好：', '', ''), '普通消息')
  assert.equal(withInitialDesignPreferences('普通消息', undefined, '设计偏好：', '视觉风格「温暖工坊」。', '设计系统「Linear」。'), '普通消息')
  assert.equal(withInitialDesignPreferences('制作演示文稿', 'slide_deck', '设计偏好：', '', ''), '制作演示文稿')
})
