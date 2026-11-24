/**
 * [INPUT]: 导出的主题 JSON Schema 与可直接下发的 v1 样例。
 * [OUTPUT]: 验证跨语言交付文件接受完整皮肤、拒绝不完整或非法颜色。
 * [POS]: 仅测试主题字段，不把品牌名称与皮肤的有效性绑定。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv from 'ajv'
import type { ClientTheme } from '@monkeyai/protocol'

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const validate = new Ajv({ strict: true }).compile(json('../generated/client-theme.schema.json'))
const sample: ClientTheme = json('../vectors/client-theme-v1.json')

test('默认明暗样例可直接作为品牌 theme 下发', () => {
  assert.ok(validate(sample), JSON.stringify(validate.errors))
  assert.notEqual(sample.dark.user_bubble, sample.dark.primary)
  assert.ok(validate({ ...sample, dark: { ...sample.dark, border: '#ABCDEF80' } }))
})

test('缺失任一色板或必填角色、未知字段及不支持的版本不能部分应用', () => {
  const { dark, ...withoutDark } = sample
  const { light: _light, ...withoutLight } = sample
  const { primary_foreground: _label, ...withoutLabel } = dark
  for (const value of [null, [], withoutDark, withoutLight, { ...sample, dark: withoutLabel },
    { ...sample, schema_version: 2 }, { ...sample, schema_version: '1' },
    { ...sample, revision: 0 }, { ...sample, revision: 1.1 }, { ...sample, id: 'a/b' },
    { ...sample, url: 'skin.css' }, { ...sample, dark: { ...dark, custom_css: 'none' } },
  ]) assert.equal(validate(value), false)
})

test('仅接受指定角色上的 sRGB 十六进制原色或尾部透明度', () => {
  for (const value of [null, 123456, '#fff', '#12345g', '#abcdef00', '#abcdef\n', 'red', 'var(--primary)', 'url(skin.css)']) {
    assert.equal(validate({ ...sample, light: { ...sample.light, primary: value } }), false, String(value))
  }
  for (const border of ['transparent', '#fffa', '#abcdef123']) {
    assert.equal(validate({ ...sample, dark: { ...sample.dark, border } }), false, border)
  }
})
