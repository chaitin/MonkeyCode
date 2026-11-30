/**
 * [INPUT]: 依赖 _locales 下的消息文件与扩展清单。
 * [OUTPUT]: 验证每种语言定义默认语言的全部消息、清单引用的消息都存在、简繁中文品牌名一致。
 * [POS]: 扩展 i18n 回归；Chrome 缺默认语言的消息会拒绝加载整个扩展。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = new URL('../_locales/', import.meta.url)
const read = (locale: string): Record<string, { message: string }> => JSON.parse(readFileSync(new URL(`${locale}/messages.json`, root), 'utf8'))

test('每种语言都定义默认语言的全部消息，清单引用的消息都在；各中文目录使用相同品牌名', () => {
  const locales = readdirSync(fileURLToPath(root)).sort()
  assert.deepEqual(locales, ['ar', 'de', 'en', 'es_419', 'fr', 'ja', 'ko', 'ru', 'zh', 'zh_CN', 'zh_TW'])
  const keys = Object.keys(read('en')).sort()
  for (const locale of locales) assert.deepEqual(Object.keys(read(locale)).sort(), keys, locale)
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', root), 'utf8'))
  for (const [, key] of JSON.stringify(manifest).matchAll(/__MSG_(\w+)__/g)) assert.ok(keys.includes(key), key)
  // Chrome 按 zh_XX → zh → 默认语言回退：zh 兜住 zh_HK 等没单列的中文界面；简繁沿用同一个品牌写法，和应用内一致
  for (const locale of ['zh_CN', 'zh_TW']) assert.equal(read(locale).extensionName.message, read('zh').extensionName.message)
  assert.equal(read('zh').extensionName.message, '百智办公浏览器助手')
  assert.equal(read('en').extensionName.message, 'MonkeyAI Browser')
})
