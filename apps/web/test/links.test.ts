/**
 * [INPUT]: 依赖 shared/links 源码。
 * [OUTPUT]: 验证官网链接带 UTM 来源参数、仓库地址原样。
 * [POS]: 对外链接的回归；官网那边按这些参数分流量，值改了要一起改。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GITHUB_URL, WEBSITE_URL, websiteUrl } from '../src/shared/links.ts'

test('website links from the app carry a utm source and say which entry they came from', () => {
  const sidebar = new URL(websiteUrl('sidebar-menu'))
  assert.equal(sidebar.origin + sidebar.pathname, WEBSITE_URL.replace(/\/$/, '') + '/')
  assert.equal(sidebar.searchParams.get('utm_source'), 'monkeyai-desktop')
  assert.equal(sidebar.searchParams.get('utm_medium'), 'app')
  assert.equal(sidebar.searchParams.get('utm_content'), 'sidebar-menu')
  assert.equal(new URL(websiteUrl('about')).searchParams.get('utm_content'), 'about')
  // 仓库地址不带追踪参数
  assert.equal(GITHUB_URL, 'https://github.com/chaitin/monkeycode')
})
