/**
 * [INPUT]: 依赖真实默认专家头像、React 服务端渲染与共享源码加载器。
 * [OUTPUT]: 验证固定 ID 的配色契约，以及独立加载、重排和不同尺寸下的配色一致性。
 * [POS]: 默认头像的身份稳定性回归；冻结已分配色相，防止后续修改让专家换色。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiUserIcon } from '@hugeicons/core-free-icons'
import { createSourceLoader } from './helpers/load-source.ts'

function renderer() {
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon },
    '@hugeicons/core-free-icons': { AiUserIcon },
  })
  const { ExpertAvatarFallback } = loader.load(loader.source('features/settings/ExpertAvatarFallback.tsx'))
  return (id: string, className?: string) => {
    const html = renderToStaticMarkup(createElement(ExpertAvatarFallback, { id, className }))
    assert.match(html, /<svg/, '默认头像始终使用专家图形')
    return /data-accent="([^"]+)"/.exec(html)?.[1]
  }
}

test('已分配的专家色相保持固定', () => {
  const render = renderer()
  for (const [id, accent] of Object.entries({ writer: 'blue', analyst: 'purple', reviewer: 'green', researcher: 'pink', assistant: 'clay', '百变专家': 'blue' })) {
    assert.equal(render(id), accent, id)
  }
})

test('不同窗口、重排和头像尺寸不改变同一专家的配色', () => {
  const firstWindow = renderer()
  const ids = ['writer', 'analyst', 'reviewer', '百变专家']
  const original = new Map(ids.map(id => [id, firstWindow(id)]))
  const secondWindow = renderer()
  for (const id of [...ids].reverse()) {
    for (const size of ['size-4', 'size-6', 'size-9', 'size-full']) {
      assert.equal(secondWindow(id, size), original.get(id), id + ' ' + size)
    }
  }
})
