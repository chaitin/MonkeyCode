/**
 * [INPUT]: 真实 Markdown、白板、资源详情弹窗与共享主题。
 * [OUTPUT]: 提供强调嵌套、表头、代码及用户作品字体的浏览器验收场景。
 * [POS]: ui-consistency-preview 的 typography 场景；只渲染本地样例。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import type { TextCanvasNode } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Markdown } from '../src/shared/markdown/Markdown'
import { TextNodeCard, TextWhiteboardPreview } from '../src/features/design-canvas/TextWhiteboard'
import { ResourceDetailsDialog } from '../src/pages/settings/ResourceEditor'

const content = `## **阅读标题**

普通正文与 **强调内容**，保留阅读层级。

1. **列表强调**与正文。

> 引用正文与 **引用强调**。

| **强调表头** | 普通表头 |
| --- | --- |
| **单元格强调** | 普通单元格 |

行内代码：\`const value = 42\`

\`\`\`ts
const value = 42
\`\`\`
`

const artwork: TextCanvasNode = {
  id: 'typography-artwork', type: 'text', title: '字体验收', x: 0, y: 0, width: 400, height: 260, zIndex: 0,
  content, contentFormat: 'markdown', fontFamily: 'Arial', fontSize: 14, fontWeight: 700,
  color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0,
}

export function TypographyPreview() {
  const [dialog, setDialog] = useState<'skill' | 'whiteboard' | null>(null)
  return <main className="mx-auto max-w-5xl space-y-6 p-6" data-typography-root>
    <div className="flex gap-3">
      <Button onClick={() => setDialog('skill')}>查看技能预览</Button>
      <Button onClick={() => setDialog('whiteboard')}>查看白板预览</Button>
    </div>
    <section data-typography="semantics">
      <p>界面正文 <b>普通加粗</b> <strong>普通强调</strong></p>
      <p><strong className="font-semibold">显式字重 <strong>嵌套强调</strong></strong></p>
      <h2 className="font-semibold">标题 <strong>标题强调</strong></h2>
    </section>
    <div className="grid gap-6 sm:grid-cols-2">
      <section data-typography="document"><Markdown text={content} /></section>
      <section data-typography="chat"><Markdown text={content} variant="chat" /></section>
      <section data-typography="artwork"><TextNodeCard node={artwork} /></section>
      <section data-typography="artwork-regular"><TextNodeCard node={{ ...artwork, id: 'regular', fontWeight: 400 }} /></section>
      <section data-typography="artwork-variable"><TextNodeCard node={{ ...artwork, id: 'variable', fontFamily: 'MiSans VF', fontWeight: 400 }} /></section>
      <section data-typography="empty"><TextNodeCard node={{ ...artwork, id: 'empty', content: '' }} /></section>
    </div>
    {dialog === 'skill' && <ResourceDetailsDialog title="技能预览" onClose={() => setDialog(null)}><Markdown text={content} /></ResourceDetailsDialog>}
    {dialog === 'whiteboard' && <TextWhiteboardPreview node={artwork} onClose={() => setDialog(null)} />}
  </main>
}
