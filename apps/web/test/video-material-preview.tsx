import React from 'react'
import { createRoot } from 'react-dom/client'
import type { ModelListing, VideoCanvasNode } from '@monkeyai/protocol'
import { VideoPromptComposer } from '../src/features/design-canvas/VideoTools'
import '../src/app/styles.css'
import '../src/features/design-canvas/design-canvas.css'

const node: VideoCanvasNode = { id: 'preview-video', type: 'video', empty: true, x: 0, y: 0, width: 800, height: 450, zIndex: 0 }
const model: ModelListing = {
  id: 'preview-model', model: 'preview-model', kind: 'video', ready: true, display_name: '预览视频模型', source: 'system', protocol: 'video_generation', ownership_type: 'system', user: { id: 'preview', name: '组件预览' }, credit_multiplier: 1, context_window_tokens: 0, max_output_tokens: 0, supports_vision: false,
  video_config: { modes: ['text_to_video', 'reference_image_to_video', 'first_last_to_video'], params: [{ name: 'aspect_ratio', type: 'string', choices: ['16:9', '9:16'] }, { name: 'duration_seconds', type: 'number', min: 1, max: 15, step: 1 }], defaults: {}, references: [], reference_modes: [], prompt_max_characters: 2000 },
}
const textOptions = [
  { id: 'untitled', title: '文本容器', content: '# 第一锅糖\n\n清晨的厨房里，糖浆在铜锅中慢慢沸腾。镜头从灶台推向人物，记录第一锅糖出炉的瞬间。' },
  { id: 'storyboard', title: 'EP001 分镜 · 第一锅糖：从清晨厨房到街边糖铺的完整拍摄计划', content: '镜头 01：厨房全景，晨光穿过窗户。\n镜头 02：糖浆特写，缓慢推近。' },
]
const query = new URLSearchParams(location.search)
const frameOptions = query.has('empty-images') ? [] : Array.from({ length: 12 }, (_, index) => ({ id: `image-${index}`, title: `画面参考 ${index + 1}`, sourcePath: `preview-${index + 1}.png` }))

createRoot(document.getElementById('root')!).render(<main className="design-canvas-viewport" style={{ position: 'relative', height: '100vh', overflow: 'hidden', background: 'var(--background)' }}>
  <div style={{ position: 'absolute', inset: '24px 24px auto', color: 'var(--muted-foreground)', fontSize: 12 }}>视频素材选择器 · 组件预览，不调用模型</div>
  <div className="design-video-composer-position" style={{ left: '50%', bottom: 24, width: 'min(520px, calc(100% - 48px))', transform: 'translateX(-50%)', '--canvas-composer-max-height': 'min(280px, 60vh)' } as React.CSSProperties}>
    <VideoPromptComposer sessionId="preview" node={node} models={[model]} textOptions={textOptions} frameOptions={frameOptions} onSubmit={() => {}} />
  </div>
</main>)
