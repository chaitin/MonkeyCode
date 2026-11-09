/**
 * [INPUT]: 依赖真实文稿组件、画布状态、输入框与共用工作区样式。
 * [OUTPUT]: 提供隔离文稿编辑、制作进度与画布对话布局预览。
 * [POS]: 浏览器验收夹具；模型调用由拒绝执行的替身隔离。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { TextCanvasNode } from '@monkeyai/protocol'
import { TextNodeCard, TextWhiteboardEditor, TextWhiteboardPreview } from '../src/features/design-canvas/TextWhiteboard'
import { productionPrompt } from '../src/features/design-canvas/production-workflow'
import { DesignCanvas } from '../src/features/design-canvas/DesignCanvas'
import { useDesignCanvas } from '../src/entities/design-canvas/store'
import '../src/app/styles.css'
import '../src/features/workspace/session-workspace.css'
import { ConversationComposer } from '../src/features/sessions/ConversationComposer'
import { initI18n } from '../src/shared/i18n'

const base: TextCanvasNode = { id: 'note', type: 'text', title: '灵感备忘', x: 0, y: 0, width: 280, height: 180, zIndex: 0, content: '', contentFormat: 'markdown', textRole: 'note', fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 }
const sample: TextCanvasNode = { ...base, id: 'outline', title: '雨夜的猫咪侦探', textRole: 'outline', versions: [{ content: '## 雨夜初稿\n\n猫咪沿着脚印找到了一只小狗。', contentFormat: 'markdown', createdAt: 1770000000000 }], content: '## 一条消失的鱼\n\n一只怕水的猫咪，为了找回朋友的晚餐，第一次走进雨夜。\n\n- **开始**：鱼不见了，窗边留下湿脚印\n- **转折**：脚印通向一只受伤的小狗\n- **结尾**：猫咪分享晚餐，也交到了朋友\n\n### 角色与场景\n\n**阿橘**：谨慎、怕水，但不愿让朋友失望。\n\n**豆豆**：躲在巷尾的小狗，受伤后不敢开口求助。\n\n场景：温暖的小厨房、雨夜巷口。\n\n### 时长与基调\n\n约 60 秒 · 温暖、轻悬疑 · 无旁白，以动作推进。' }

function Preview() {
  const [nodes, setNodes] = useState([base, { ...base, id: 'memo', title: '拍摄备忘', content: '## 周末拍摄\n\n- 带上 35mm 镜头\n- 下午四点，巷口集合\n- 留意雨后地面的反光' }, sample])
  const [editing, setEditing] = useState<string>()
  const [previewing, setPreviewing] = useState<string>()
  const [prompt, setPrompt] = useState('')
  const productionNode: TextCanvasNode = { ...sample, production: { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 1, kind: 'storyboard', sealed: true, targetDurationMs: 60000, jobs: [{ inputContent: 'source', id: 'script', kind: 'script', title: '剧本', nodeId: 'script-output', status: 'completed', dependsOn: [] }] } }
  const selected = nodes.find(node => node.id === editing)
  const preview = nodes.find(node => node.id === previewing)
  return <div style={{ minHeight: '100vh', background: '#f7f8fa', backgroundImage: 'radial-gradient(#dfe2e7 .8px, transparent .8px)', backgroundSize: '20px 20px', padding: '54px 64px', fontFamily: 'Inter, system-ui, sans-serif' }}>
    <span style={{ color: '#9297a0', fontSize: 11 }}>MonkeyAI / 画布组件预览</span>
    <h1 style={{ fontSize: 22, fontWeight: 550, margin: '14px 0 8px', letterSpacing: '-.03em' }}>文本容器</h1>
    <p style={{ color: '#9297a0', fontSize: 12, marginBottom: 48 }}>记录想法，也可以继续写成故事。</p>
    <div style={{ display: 'flex', gap: 32, alignItems: 'start' }}>{nodes.map(node => <div key={node.id}>
      <p style={{ fontSize: 11, color: '#91918a', marginBottom: 12 }}>{node.id === 'note' ? '01 / 空白' : node.id === 'memo' ? '02 / 备忘' : '03 / 故事方案'}</p>
      <div style={{ width: 280, height: 180, border: '1px solid #e2e4e8', borderRadius: 10, boxShadow: '0 2px 5px #00000006, 0 12px 30px #00000006', overflow: 'hidden' }} onDoubleClick={() => setEditing(node.id)}><TextNodeCard node={node} /></div>
      <button type="button" onClick={() => setPreviewing(node.id)} style={{ marginTop: 14, marginRight: 16, fontSize: 12, color: '#8b919b' }}>预览完整文稿</button>
      <button type="button" onClick={() => setEditing(node.id)} style={{ marginTop: 14, fontSize: 12, color: '#8b919b' }}>{node.id === 'note' ? '打开白板' : node.id === 'memo' ? '编辑备忘' : '编辑完整文稿'} →</button>
    </div>)}</div>
    <button type="button" style={{ marginTop: 48 }} onClick={() => setPrompt(productionPrompt(productionNode))}>生成分镜（仅预览请求）</button>
    <p style={{ marginTop: 20, color: '#9297a0', fontSize: 12 }}>文稿独立保存 <span style={{ paddingLeft: 24 }}>需要时生成分镜</span></p>
    {prompt && <div style={{ maxWidth: 650, marginTop: 20, padding: 20, background: '#fff', border: '1px solid #ddd', borderRadius: 8 }}><strong>待发送的分镜请求（组件预览，不调用模型）</strong><pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, marginTop: 12 }}>{prompt}</pre></div>}
    {preview && <TextWhiteboardPreview key={preview.id} node={preview} onClose={() => setPreviewing(undefined)} />}
    {selected && <TextWhiteboardEditor key={selected.id} node={selected} onClose={() => setEditing(undefined)} onSave={async content => { setNodes(current => current.map(node => node.id === selected.id ? { ...node, content } : node)) }} />}
  </div>
}
const layout = new URLSearchParams(location.search).has('layout')
if (layout) {
  const sessionId = 'production-layout-preview'
  const root: TextCanvasNode = { ...sample, production: { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 0, kind: 'storyboard', sealed: true, targetDurationMs: 60000, jobs: [{ inputContent: 'source', id: 'script', kind: 'script', title: '剧本', nodeId: 'script-output', status: 'completed', dependsOn: [] }] } }
  const extraNodes: TextCanvasNode[] = []
  if (new URLSearchParams(location.search).has('issues')) {
    root.production!.kind = 'storyboard'
    root.production!.jobs = [{ inputContent: 'source', id: 'script', kind: 'script', title: '剧本', nodeId: root.id, status: 'completed', dependsOn: [] }]
    for (let index = 1; index <= 30; index++) {
      const id = `legacy-shot-${index}`
      root.production!.jobs.push({ id, kind: 'storyboard', title: `分镜 ${index}`, nodeId: id, status: 'completed', dependsOn: ['script'], order: index, durationMs: 2000 })
      extraNodes.push({ ...base, id, title: `分镜 ${index}`, content: '时长2秒，猫咪寻找鱼。', textRole: 'storyboard', x: (index % 3) * 340, y: 260 + Math.floor(index / 3) * 220 })
    }
  }
  useDesignCanvas.setState({
    documents: { [sessionId]: { id: 'layout', schemaVersion: 1, title: '制作布局预览', nodes: [root, { ...base, id: 'shot-01', x: 340, title: '分镜 01 · 雨夜的厨房', content: '## 分镜 01\n\n猫咪望向空盘，发现晚餐消失了。', textRole: 'storyboard' }, { ...base, id: 'shot-02', x: 680, title: '分镜 02 · 窗边的脚印', content: '## 分镜 02\n\n窗边留着一串湿脚印。', textRole: 'storyboard' }, ...extraNodes], createdAt: 1, updatedAt: 1 } },
    selected: { [sessionId]: { nodeIds: [root.id], focusedNodeId: root.id } },
    load: async () => {}, syncSelection: async () => {},
    select: (id, nodeIds = [], focusedNodeId) => useDesignCanvas.setState(state => ({ selected: { ...state.selected, [id]: { nodeIds, focusedNodeId } } })),
    production: async () => { throw new Error('独立预览不会提交制作或付费任务') },
  })
}
function LayoutPreview() {
  const [browser, setBrowser] = useState(false)
  const [collapsed, setCollapsed] = useState(new URLSearchParams(location.search).has('collapsed'))
  return <div style={{ height: '100dvh', display: 'flex', background: 'var(--sidebar)' }}>
    <div className={`session-workspace${collapsed ? ' is-chat-collapsed' : ''}`}>
      <div className="session-workspace-tools">
        <div className="design-surface-switch"><button type="button" aria-label={browser ? '画布' : '浏览器'} onClick={() => setBrowser(!browser)}>{browser ? '画布' : '浏览器'}</button></div>
        <div className="design-surface-pane" hidden={browser}><DesignCanvas sessionId="production-layout-preview" cwd="/preview" designPath=".monkeyai/design/layout" designType="video" onOpenSettings={() => {}} onOpenFeedback={() => {}} onOpenProduction={() => setCollapsed(false)} onSendTextPrompt={async () => { throw new Error('布局预览不调用模型；制作进度保留') }} /></div>
        <div className="design-surface-pane" hidden={!browser} style={{ padding: 80 }}>浏览器预览 · 创作任务由用户主动发起</div>
      </div>
      <div className="session-workspace-chat" hidden={collapsed} style={{ width: 360, padding: 20, display: 'flex', flexDirection: 'column' }}><button type="button" onClick={() => setCollapsed(true)}>收起对话</button><h2 style={{ marginTop: 30 }}>文稿已保存</h2><p style={{ marginTop: 12, flex: 1 }}>可继续编辑文稿，也可主动生成分镜；无需继续制作视频。</p><ConversationComposer draftKey="production-layout-preview" modelControl={<span>模型</span>} mode="ask" onModeChange={() => {}} onSubmit={async () => {}} placeholder="输入消息…" /></div>
    </div>
  </div>
}
void initI18n('zh-CN').then(() => createRoot(document.getElementById('root')!).render(layout ? <LayoutPreview /> : <Preview />))
