/**
 * [INPUT]: 使用模型配置样例、真实桌面词表与本地测试宿主。
 * [OUTPUT]: 渲染视频生成输入框并展示提交参数。
 * [POS]: 视频素材及生成设置的浏览器测试入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React, { useState } from 'react'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import { MEDIA_MODEL_PRESETS } from '../src/features/settings/media-models'
import { initI18n } from '../src/shared/i18n'
import { createRoot } from 'react-dom/client'
import type { ModelListing, VideoCanvasNode } from '@monkeyai/protocol'
import { VideoPromptComposer } from '../src/features/design-canvas/VideoTools'
import '../src/app/styles.css'
import '../src/features/design-canvas/design-canvas.css'

await initI18n('zh-CN')
const query = new URLSearchParams(location.search)
document.documentElement.classList.toggle('dark', query.get('theme') === 'dark')
installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} } : request.method.includes('workspace/link') ? { url: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#608482"/></svg>') } : {})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const node: VideoCanvasNode = { id: 'preview-video', type: 'video', empty: true, x: 0, y: 0, width: 800, height: 450, zIndex: 0 }
const model: ModelListing = {
  id: 'preview-model', model: 'preview-model', kind: 'video', ready: true, display_name: '预览视频模型', source: 'system', protocol: 'video_generation', ownership_type: 'system', user: { id: 'preview', name: '组件预览' }, credit_multiplier: 1, context_window_tokens: 0, max_output_tokens: 0, supports_vision: false,
  video_config: { modes: ['text_to_video', 'reference_image_to_video', 'first_last_to_video'], params: [{ name: 'aspect_ratio', type: 'string', choices: ['16:9', '9:16'] }, { name: 'duration_seconds', type: 'number', min: 1, max: 15, step: 1 }], defaults: {}, references: [], reference_modes: [], prompt_max_characters: 2000 },
}
const textOptions = [
  { id: 'untitled', title: '文本容器', content: '# 第一锅糖\n\n清晨的厨房里，糖浆在铜锅中慢慢沸腾。镜头从灶台推向人物，记录第一锅糖出炉的瞬间。' },
  { id: 'storyboard', title: 'EP001 分镜 · 第一锅糖：从清晨厨房到街边糖铺的完整拍摄计划', content: '镜头 01：厨房全景，晨光穿过窗户。\n镜头 02：糖浆特写，缓慢推近。' },
]
// 目录样例用于验证控件，不代表已连接的真实账号或已部署的网关能力。
const configuredModels: ModelListing[] = MEDIA_MODEL_PRESETS.filter(preset => ['agnes-video', 'agnes-video-flash', 'minimax-video'].includes(preset.id)).map(preset => ({ ...model, id: preset.id, model: preset.modelId, display_name: preset.label, video_config: {
  ...preset.video!, params: [...preset.video!.params, ...preset.provider === 'agnes' ? [{ name: 'seed', type: 'integer' }] : []],
  references: [{ role: 'reference_image', media_type: 'image', max_count: preset.id === 'agnes-video-flash' ? 5 : 9, mime: ['image/png'], max_bytes: 10 << 20 }, { role: 'reference_audio', media_type: 'audio', max_count: 3, mime: ['audio/wav'], max_bytes: 30 << 20 }, ...preset.id === 'agnes-video-flash' ? [] : [{ role: 'reference_video', media_type: 'video', max_count: 3, mime: ['video/mp4'], max_bytes: 30 << 20 }]], reference_modes: [], prompt_max_characters: 2000,
} }))
const frameOptions = query.has('empty-images') ? [] : Array.from({ length: 12 }, (_, index) => ({ id: `image-${index}`, title: `画面参考 ${index + 1}`, sourcePath: `preview-${index + 1}.png` }))

function Preview() {
  const [submitted, setSubmitted] = useState('')
  return <main className="design-canvas-viewport" style={{ position: 'relative', height: '100vh', overflow: 'hidden', background: 'var(--background)' }}>
  <div style={{ position: 'absolute', inset: '24px 24px auto', color: 'var(--muted-foreground)', fontSize: 12 }}>视频素材选择器 · 组件预览，不调用模型</div>
  <div className="design-video-composer-position" style={{ left: '50%', bottom: 24, width: 'min(520px, calc(100% - 48px))', transform: 'translateX(-50%)', '--canvas-composer-max-height': 'min(280px, 60vh)' } as React.CSSProperties}>
    <VideoPromptComposer sessionId="preview" node={query.has('models') ? { ...node, parameters: { model: 'agnes-video' } } : node} models={query.has('models') ? configuredModels : [model]} textOptions={textOptions} frameOptions={frameOptions} mediaOptions={[{ id: 'audio', role: 'reference_audio', title: '声音参考', sourcePath: 'preview.wav' }, { id: 'video', role: 'reference_video', title: '动作参考', sourcePath: 'preview.mp4' }]} onSubmit={(prompt, parameters, generation) => setSubmitted(JSON.stringify({ prompt, parameters, generation }))} />
    <output data-submitted hidden>{submitted}</output>
  </div>
</main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
