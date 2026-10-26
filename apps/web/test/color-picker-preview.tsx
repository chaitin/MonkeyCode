/**
 * [INPUT]: 真实选色入口、生产样式和隔离运行时。
 * [OUTPUT]: 为画布设置、标注、字幕、水印和调色盘提供可观察的浏览器夹具；标注尺寸记录实时值与手势提交。
 * [POS]: 仅测试，不调用模型或写真实偏好和工作区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { VideoCanvasNode, VideoSubtitle, VideoWatermark } from '@monkeyai/protocol'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'
import '../src/features/design-canvas/design-canvas.css'
import '../src/app/emboss.css'

installPreviewRuntime(() => ({}))
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => PREVIEW_ENDPOINT, listFonts: async () => [] }
const params = new URLSearchParams(location.search)
const theme = params.get('theme') ?? 'light'
document.documentElement.dataset.theme = theme
document.documentElement.classList.toggle('dark', theme === 'dark' || theme === 'textured-gray')
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { ColorField } = await import('../src/shared/ui/ColorField')
const { CanvasSettingsPanel } = await import('../src/features/design-canvas/CanvasSettings')
const { ImageMarkupToolbar } = await import('../src/features/design-canvas/ImageMarkupLayer')
const { VideoSubtitlePanel } = await import('../src/features/design-canvas/VideoSubtitleTools')
const { VideoWatermarkDialog } = await import('../src/features/design-canvas/VideoTools')
const node: VideoCanvasNode = { id: 'preview', type: 'video', x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 3000 }

function Preview() {
  const scene = params.get('scene') ?? 'picker'
  const [color, setColor] = useState('#3478f681')
  const [tool, setTool] = useState<import('../src/features/design-canvas/image-markups').MarkupTool>('brush')
  const [strokeSize, setStrokeSize] = useState(4)
  const [textSize, setTextSize] = useState(24)
  const [sizeCommits, setSizeCommits] = useState<number[]>([])
  const [events, setEvents] = useState<string[]>([])
  const [closed, setClosed] = useState(false)
  const [appearance, setAppearance] = useState<import('../src/features/design-canvas/canvas-appearance').CanvasAppearance>({ pattern: 'dots', tone: 'default' })
  const [subtitles, setSubtitles] = useState<VideoSubtitle[]>([{ id: 's', text: '字幕示例', color: '#ffffff', fontSize: 48, fontFamily: 'Arial', fontWeight: 400, startMs: 0, x: .5, y: .85 }])
  const [watermark, setWatermark] = useState<VideoWatermark>()
  const [saved, setSaved] = useState<unknown>()
  const record = (event: string) => setEvents(value => [...value, event])
  const disabled = params.has('disabled')
  return <main style={{ minHeight: '100svh', padding: 24, background: 'var(--background)', color: 'var(--foreground)' }}>
    {!closed && (scene === 'canvas' ? <div className="design-canvas-navigation" style={{ position: 'relative', top: 0, left: 0, width: 280 }}><CanvasSettingsPanel appearance={appearance} onChange={setAppearance} onClose={() => setClosed(true)} /></div>
      : scene === 'markup' ? <div className="design-canvas-image-toolbar" role="toolbar" aria-label="标注工具" style={{ top: 24, left: 24, transform: 'none', maxWidth: 'calc(100vw - 48px)' }}><ImageMarkupToolbar tool={tool} color={color} size={tool === 'text' ? textSize : strokeSize} sizingText={tool === 'text'} disabled={disabled} canDelete={false} canClear={false} onTool={setTool} onColor={value => { setColor(value); record('preview') }} onColorCommit={value => { setSaved(value); record('commit') }} onSize={tool === 'text' ? setTextSize : setStrokeSize} onSizeCommit={value => setSizeCommits(current => [...current, value])} onDelete={() => {}} onClear={() => {}} onDone={() => setClosed(true)} /></div>
      : scene === 'subtitle' ? <VideoSubtitlePanel node={node} editor={{ subtitles, selectedId: 's', disabled, onSelect() {}, onChange: setSubtitles }} style={{ top: 24, left: 24, width: 300, maxHeight: 'calc(100svh - 48px)' }} onClose={() => setClosed(true)} />
      : scene === 'watermark' ? <VideoWatermarkDialog node={node} style={{ top: 24, left: 24, width: 370 }} onClose={() => setClosed(true)} onPreview={setWatermark} onConfirm={setSaved} onRemove={() => {}} />
      : <div style={{ position: 'absolute', right: 24, bottom: 24 }}><ColorField label="测试颜色" value={color} alpha disabled={disabled} onChange={setColor} onBeginChange={() => record('begin')} onCommit={value => { record('commit'); setSaved(value) }} onEndChange={() => record('end')} /></div>)}
    <output hidden data-result>{JSON.stringify({ color, events, appearance, subtitles, watermark, saved, closed, strokeSize, textSize, sizeCommits })}</output>
    <button type="button" data-outside style={{ position: 'absolute', right: 8, top: 8 }}>外部焦点</button>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
