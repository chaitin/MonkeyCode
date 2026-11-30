/**
 * [INPUT]: 读取浏览器验收提供的原片和音轨，通过隔离 ACP 签发测试文件地址。
 * 音视频分离使用模块 Worker及真实分块上传，成对写入画布并返回可读取的文件地址。
 * [OUTPUT]: 提供真实音轨混合下载、源格式失败通知和可切换语言的后台任务详情。
 * [POS]: 媒体导出验收页。编码与错误展示使用桌面实现，账号和工作区由夹具隔离。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { MediaProjectCanvasNode, VideoCanvasNode } from '@monkeyai/protocol'
import { DESKTOP_LOCALES, isDesktopLocale } from '@monkeyai/protocol/desktop-locale'
import { installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import '../src/app/styles.css'
import '../src/app/emboss.css'

const name = 'Café · لقطة (07).wav'
installPreviewRuntime(({ method, params }) => {
  if (method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  if (method === '_monkeyai/workspace/link') return { url: location.origin + '/' + String(params.path) }
  return {}
})
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin', getRuntimeEndpoint: async () => ({ ...PREVIEW_ENDPOINT, httpBase: location.origin }) }
const { initI18n, setLocale } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { notifyError } = await import('../src/shared/notify-error')
const { withCanvasMediaFile } = await import('../src/features/design-canvas/media-project-canvas-export')
const { useDesignCanvas } = await import('../src/entities/design-canvas/store')
const { extractAudioFromVideo } = await import('../src/features/design-canvas/audio-extraction')
const { default: i18n } = await import('i18next')
const { exportVideoWithAudio } = await import('../src/features/design-canvas/video-audio-export')
const { startMediaProjectExport } = await import('../src/features/design-canvas/media-project-export-jobs')
const { MediaProjectExportStatus } = await import('../src/features/design-canvas/MediaProjectExportStatus')
const video: VideoCanvasNode = {
  id: 'source', type: 'video', x: 0, y: 0, zIndex: 0, width: 80, height: 45,
  source: 'source.webm', durationMs: 2000, trimStartMs: 250, trimEndMs: 1750,
  audioTracks: [{ id: 'added', source: 'added.wav', title: name, startMs: 750, sourceStartMs: 0, sourceEndMs: 500, sourceDurationMs: 1000, volume: 1 }],
}
const missing: MediaProjectCanvasNode = {
  id: 'project', type: 'media-project', projectKind: 'audio', title: 'Atlas · الصوت', x: 0, y: 0, zIndex: 0,
  width: 320, height: 180, durationMs: 1000,
  tracks: [{ id: 'audio', kind: 'audio', name: 'A', clips: [{ id: 'clip', kind: 'audio', title: name, source: 'missing.wav', startMs: 0, durationMs: 1000 }] }],
}
const sessionId = 'media-qa', designPath = 'qa-media'
async function mix(valid: boolean) {
  try {
    const original = valid ? await (await fetch('/qa-media/source.webm')).blob() : new Blob(['invalid'])
    const result = await exportVideoWithAudio(sessionId, designPath, video, original)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(result)
    link.download = 'mix.webm'
    link.textContent = '下载混音'
    document.body.append(link)
  } catch (error) { notifyError(error) }
}
interface SplitFixture { source: string; startMs?: number; endMs?: number; importPair?: boolean }
async function split({ source, startMs, endMs, importPair }: SplitFixture) {
  const names = { video: i18n.t('videoEdit.extraction.names.video'), audio: i18n.t('videoEdit.extraction.names.audio'), silent: i18n.t('videoEdit.extraction.names.silent') }
  try {
    const blob = await (await fetch('/qa-media/' + source)).blob()
    const result = await extractAudioFromVideo(blob, { name: 'مشهد · Café.webm', names, startMs, endMs })
    if (importPair) {
      const signal = new AbortController().signal
      await withCanvasMediaFile('canvas_import_extracted_media', sessionId, result.videoFile, result.videoFile.type, signal, videoId =>
        withCanvasMediaFile('canvas_import_extracted_media', sessionId, result.audioFile, 'audio/wav', signal, audioId =>
          useDesignCanvas.getState().importExtractedMedia(sessionId, {
            video: { name: result.videoFile.name, uploadId: videoId }, audio: { name: result.audioFile.name, uploadId: audioId },
            x: 256, y: 0, width: 160, height: 90, durationMs: result.durationMs,
          })))
    }
    return {
      durationMs: result.durationMs,
      audio: { name: result.audioFile.name, url: URL.createObjectURL(result.audioFile) },
      video: { name: result.videoFile.name, url: URL.createObjectURL(result.videoFile) },
    }
  } catch (error) {
    notifyError(error, i18n.t('videoEdit.separateFailed'))
    return null
  }
}
Object.assign(window, { splitFixture: split })
createRoot(document.getElementById('root')!).render(<main>
  <select aria-label="验收语言" onChange={event => { if (isDesktopLocale(event.target.value)) void setLocale(event.target.value) }}>
    {DESKTOP_LOCALES.map(locale => <option key={locale.value} value={locale.value}>{locale.label}</option>)}
  </select>
  <button onClick={() => void mix(true)}>导出混音</button>
  <button onClick={() => void mix(false)}>验证源格式</button>
  <button onClick={() => void startMediaProjectExport({ sessionId, designPath, node: missing, destination: 'local', untitledName: 'Atlas', choice: { format: 'wav' } })}>导出缺失素材</button>
  <MediaProjectExportStatus sessionId={sessionId} nodeId={missing.id} availableWidth={320} onLocateResult={() => {}} />
  <Toaster />
</main>)
