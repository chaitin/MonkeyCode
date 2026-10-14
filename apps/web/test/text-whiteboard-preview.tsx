import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { TextCanvasNode } from '@monkeyai/protocol'
import { TextNodeCard, TextWhiteboardEditor, TextWhiteboardPreview } from '../src/features/design-canvas/TextWhiteboard'
import { textWorkflowPrompt } from '../src/features/design-canvas/text-workflow'
import '../src/app/styles.css'

const base: TextCanvasNode = { id: 'note', type: 'text', title: '灵感备忘', x: 0, y: 0, width: 280, height: 180, zIndex: 0, content: '', contentFormat: 'markdown', textRole: 'note', fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 }
const sample: TextCanvasNode = { ...base, id: 'outline', title: '雨夜的猫咪侦探', textRole: 'outline', versions: [{ content: '## 雨夜初稿\n\n猫咪沿着脚印找到了一只小狗。', contentFormat: 'markdown', createdAt: 1770000000000 }], content: '## 一条消失的鱼\n\n一只怕水的猫咪，为了找回朋友的晚餐，第一次走进雨夜。\n\n- **开始**：鱼不见了，窗边留下湿脚印\n- **转折**：脚印通向一只受伤的小狗\n- **结尾**：猫咪分享晚餐，也交到了朋友\n\n### 角色与场景\n\n**阿橘**：谨慎、怕水，但不愿让朋友失望。\n\n**豆豆**：躲在巷尾的小狗，受伤后不敢开口求助。\n\n场景：温暖的小厨房、雨夜巷口。\n\n### 时长与基调\n\n约 60 秒 · 温暖、轻悬疑 · 无旁白，以动作推进。' }

function Preview() {
  const [nodes, setNodes] = useState([base, { ...base, id: 'memo', title: '拍摄备忘', content: '## 周末拍摄\n\n- 带上 35mm 镜头\n- 下午四点，巷口集合\n- 留意雨后地面的反光' }, sample])
  const [editing, setEditing] = useState<string>()
  const [previewing, setPreviewing] = useState<string>()
  const [prompt, setPrompt] = useState('')
  const selected = nodes.find(node => node.id === editing)
  const preview = nodes.find(node => node.id === previewing)
  return <div style={{ minHeight: '100vh', background: '#f7f8fa', backgroundImage: 'radial-gradient(#dfe2e7 .8px, transparent .8px)', backgroundSize: '20px 20px', padding: '54px 64px', fontFamily: 'Inter, system-ui, sans-serif' }}>
    <span style={{ color: '#9297a0', fontSize: 11 }}>MonkeyAI / 画布组件预览</span>
    <h1 style={{ fontSize: 22, fontWeight: 550, margin: '14px 0 8px', letterSpacing: '-.03em' }}>文本容器</h1>
    <p style={{ color: '#9297a0', fontSize: 12, marginBottom: 48 }}>记录想法，也可以继续写成故事。</p>
    <div style={{ display: 'flex', gap: 32, alignItems: 'start' }}>{nodes.map(node => <div key={node.id}>
      <p style={{ fontSize: 11, color: '#91918a', marginBottom: 12 }}>{node.id === 'note' ? '01 / 空白' : node.id === 'memo' ? '02 / 备忘' : '03 / 故事方案'}</p>
      <div style={{ width: 280, height: 180, border: '1px solid #e2e4e8', borderRadius: 10, boxShadow: '0 2px 5px #00000006, 0 12px 30px #00000006', overflow: 'hidden' }} onDoubleClick={() => setEditing(node.id)}><TextNodeCard node={node} onEdit={() => setEditing(node.id)} onPlan={() => { setPrompt(textWorkflowPrompt(node, 'outline')) }} /></div>
      <button type="button" onClick={() => setPreviewing(node.id)} style={{ marginTop: 14, marginRight: 16, fontSize: 12, color: '#8b919b' }}>预览完整文稿</button>
      <button type="button" onClick={() => setEditing(node.id)} style={{ marginTop: 14, fontSize: 12, color: '#8b919b' }}>{node.id === 'note' ? '打开白板' : node.id === 'memo' ? '编辑备忘' : '编辑完整文稿'} →</button>
    </div>)}</div>
    <p style={{ marginTop: 70, color: '#9297a0', fontSize: 12 }}>想法 → 故事方案 → 剧本 → 分镜 <span style={{ paddingLeft: 24 }}>每一步由你确认，不自动生成媒体</span></p>
    {prompt && <div style={{ maxWidth: 650, marginTop: 20, padding: 20, background: '#fff', border: '1px solid #ddd', borderRadius: 8 }}><strong>待发送的剧本请求（组件预览，不调用模型）</strong><pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, marginTop: 12 }}>{prompt}</pre></div>}
    {preview && <TextWhiteboardPreview key={preview.id} node={preview} onClose={() => setPreviewing(undefined)} />}
    {selected && <TextWhiteboardEditor key={selected.id} node={selected} onClose={() => setEditing(undefined)} onSave={async content => { setNodes(current => current.map(node => node.id === selected.id ? { ...node, content } : node)) }} onWorkflow={action => setPrompt(textWorkflowPrompt(selected, action))} />}
  </div>
}
createRoot(document.getElementById('root')!).render(<Preview />)
