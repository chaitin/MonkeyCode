/**
 * [INPUT]: 依赖真实默认专家头像、GraduationCapIcon、固定的 sRGB 对比度校正、React 服务端渲染与源码加载器。
 * [OUTPUT]: 验证无状态明暗配色 v2、相似 ID 的颜色分布，以及独立加载、重排和不同尺寸下的一致性。
 * [POS]: 默认头像的身份稳定性回归；固定生成结果，防止后续修改让专家换色。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HugeiconsIcon } from '@hugeicons/react'
import { GraduationCapIcon } from '@hugeicons/core-free-icons'
import { createSourceLoader } from './helpers/load-source.ts'

function renderer() {
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon },
    '@hugeicons/core-free-icons': { GraduationCapIcon },
  })
  const { ExpertAvatarFallback } = loader.load(loader.source('features/settings/ExpertAvatarFallback.tsx'))
  return (id: string, className?: string) => {
    const html = renderToStaticMarkup(createElement(ExpertAvatarFallback, { id, className }))
    assert.match(html, /<svg/, '默认头像始终使用专家图形')
    return {
      light: /--expert-avatar-light:(#[0-9a-f]{6})/.exec(html)?.[1],
      dark: /--expert-avatar-dark:(#[0-9a-f]{6})/.exec(html)?.[1],
    }
  }
}

test('专家 ID 的无状态明暗配色保持固定', () => {
  const render = renderer()
  const expected = {
    writer: { light: '#85641e', dark: '#c7a869' },
    analyst: { light: '#b12fa7', dark: '#e48dde' },
    reviewer: { light: '#1b7579', dark: '#52bbc0' },
    researcher: { light: '#247195', dark: '#72b4d2' },
    assistant: { light: '#1c7664', dark: '#30c8aa' },
    '百变专家': { light: '#2f2fc0', dark: '#a6a6e4' },
  }
  for (const [id, colors] of Object.entries(expected)) {
    assert.deepEqual(render(id), colors, id)
  }
})

test('不同窗口、重排和头像尺寸不改变同一专家的配色', () => {
  const firstWindow = renderer()
  const ids = ['writer', 'analyst', 'reviewer', '百变专家']
  const original = new Map(ids.map(id => [id, firstWindow(id)]))
  const secondWindow = renderer()
  for (const id of [...ids].reverse()) {
    for (const size of ['size-4', 'size-6', 'size-9', 'size-full']) {
      assert.deepEqual(secondWindow(id, size), original.get(id), id + ' ' + size)
    }
  }
})

test('相似编号生成丰富配色，不退回有限的六色循环', () => {
  const render = renderer()
  const colors = Array.from({ length: 64 }, (_, index) => render('expert-' + index))
  assert.ok(new Set(colors.map(color => color.light)).size >= 60)
  assert.ok(new Set(colors.map(color => color.dark)).size >= 60)
  assert.notDeepEqual(render('writer'), render('百变专家'), '原先同为蓝色的 ID 使用不同配色')
})
