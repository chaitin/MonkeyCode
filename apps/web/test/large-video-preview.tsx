/**
 * [INPUT]: 实际对话视频组件、生产 CSS 和本机 Go 文件服务。
 * [OUTPUT]: 真实大视频的双卡片、错误与恢复验收页，不登录账号，不调用模型。
 * [POS]: 大视频端到端测试入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'
import '../src/shared/ui/video-playback.css'

const params = new URLSearchParams(location.search)
const mode = params.get('mode') ?? 'bunny'
installPreviewRuntime(request => request.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  : request.method === '_monkeyai/workspace/link' ? fetch(`/video-link?${new URLSearchParams({ path: request.params.path, mode, purpose: request.params.purpose ?? 'resource' })}`).then(response => response.json()) : {})
window.monkeyai = { ...createBrowserHost(), getRuntimeEndpoint: async () => PREVIEW_ENDPOINT }
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { GeneratedVideo } = await import('../src/features/sessions/GeneratedVideo')
function Preview() {
  const [mounted, setMounted] = useState(true)
  const count = params.get('multiple') ? 3 : 1
  const filename = ['tail', '4k', 'corrupt'].includes(mode) ? mode : 'bunny'
  return <main style={{ maxWidth: 1120, padding: 24, margin: 'auto' }}>
    <h1>真实大视频验收</h1><button data-test="toggle" onClick={() => setMounted(value => !value)}>切换预览</button>
    <div style={{ display: 'grid', gridTemplateColumns: count > 1 ? '1fr 1fr 1fr' : '1fr', gap: 12 }}>
      {mounted && Array.from({ length: count }, (_, index) => <GeneratedVideo key={index} sessionId="large-video-test" call={{ id: `video-${index}`, name: 'media_generate_video', title: '测试视频', status: 'completed', output: JSON.stringify({ source_path: `.monkeyai/media/generated/${filename}.mp4`, mime_type: 'video/mp4', width: mode === '4k' ? 3840 : 1920, height: mode === '4k' ? 2160 : 1080, duration_ms: mode === '4k' ? 6000 : 596461 }) }} />)}
    </div><div style={{ height: 1800 }} /><div data-test="bottom">滚动释放验收</div>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
