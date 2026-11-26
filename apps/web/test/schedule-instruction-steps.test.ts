import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { instructionSteps } from '../src/features/schedules/instruction-steps.ts'

const lead = '给飞书客户发送消息：'
const items = ['先按姓名“示例客户”和邮箱 reader@example.org 核对接收人；', '再向匹配到的接收人发送文字消息，内容为“早上好”。', '发送后确认回执包含消息 ID。']

test('详情把旧聊天任务和已编号的新任务渲染成三个独立的列表项', () => {
  const container = ({ children }: { children: ReactNode }) => children
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), '@/services/acp': {},
    '@monkeyai/ui/components/dialog': { Dialog: container, DialogContent: container, DialogTitle: 'h1' },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    './ScheduleDetailAttachments': { ScheduleDetailAttachments: () => null },
  })
  const { ScheduleDetail } = loader.load(loader.source('pages/ScheduleDetail.tsx'))
  for (const prompt of [lead + items.join(''), items.map((s, i) => (i + 1) + '. ' + s).join('\n')]) {
    const html = renderToStaticMarkup(createElement(ScheduleDetail, { plan: { originSession: 'chat', prompt, rule: 'daily' } }))
    assert.ok(html.includes('<ol>' + items.map(s => '<li>' + s + '</li>').join('') + '</ol>'))
    if (prompt.startsWith(lead)) assert.ok(html.includes('<p>' + lead + '</p>'))
  }
})

test('不拆引文内的连接词，不改写单步、手写段落或混合格式', () => {
  const quoted = '先核对客户；再发送「通知：先登记；再签到。最后离场」。'
  assert.deepEqual(instructionSteps(quoted, true)?.items, ['先核对客户；', '再发送「通知：先登记；再签到。最后离场」。'])
  for (const prompt of ['发送消息“先登记；再签到”。', '发送以下文字：先登记；再签到。', '先发送“未闭合；再检查。', '一行原文\n另一行原文', '1. 原文\n  子段\n2. 后续']) {
    assert.equal(instructionSteps(prompt, true), null)
  }
  assert.equal(instructionSteps(quoted, false), null)
})
