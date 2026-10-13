import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, WavOutputFormat, WebMOutputFormat } from 'mediabunny'
import { detectVideoContainer } from './media-container'

interface ExtractAudioRequest {
  blob: Blob
  startSeconds?: number
  endSeconds?: number
}

interface ExtractAudioResponse {
  audioBuffer?: ArrayBuffer
  videoBuffer?: ArrayBuffer
  videoMime?: 'video/mp4' | 'video/webm'
  durationMs?: number
  error?: string
}

self.onmessage = async (event: MessageEvent<ExtractAudioRequest>) => {
  const input = new Input({ source: new BlobSource(event.data.blob), formats: ALL_FORMATS })
  try {
    const videoMime = detectVideoContainer(new Uint8Array(await event.data.blob.slice(0, 12).arrayBuffer()))
    if (!videoMime) throw new Error('仅支持 MP4 或 WebM 视频分离')
    const webm = videoMime === 'video/webm'

    const audioTrack = await input.getPrimaryAudioTrack()
    if (!audioTrack) throw new Error('视频中没有可分离的音轨')

    const videoTrack = await input.getPrimaryVideoTrack()
    const trackStarts = await Promise.all([audioTrack.getFirstTimestamp(), videoTrack?.getFirstTimestamp()])
    const timelineStart = Math.max(0, Math.min(...trackStarts.filter((value): value is number => value !== undefined)))
    const audioEnd = await input.getDurationFromMetadata([audioTrack]) ?? await input.computeDuration([audioTrack])
    const sourceDuration = audioEnd - timelineStart
    const relativeStart = Math.max(0, event.data.startSeconds ?? 0)
    const relativeEnd = Math.min(sourceDuration, event.data.endSeconds ?? sourceDuration)
    if (!Number.isFinite(relativeEnd) || relativeEnd <= relativeStart) throw new Error('音频时间范围无效')

    const target = new BufferTarget()
    const output = new Output({ format: new WavOutputFormat(), target })
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: { discard: true },
      audio: { codec: 'pcm-s16' },
      trim: relativeStart > 0 || relativeEnd < sourceDuration
        ? { start: timelineStart + relativeStart, end: timelineStart + relativeEnd }
        : undefined,
      tags: {},
      showWarnings: false,
    })
    if (!conversion.isValid) {
      const undecodable = conversion.discardedTracks.some(track => track.reason === 'undecodable_source_codec')
      throw new Error(undecodable ? '当前平台不支持解码该视频的音频编码' : '该视频的音频编码暂不支持分离')
    }

    await conversion.execute()
    if (!target.buffer) throw new Error('音频分离没有生成结果')

    const extracted = new Input({ source: new BlobSource(new Blob([target.buffer])), formats: ALL_FORMATS })
    let durationMs = 0
    try {
      const extractedTrack = await extracted.getPrimaryAudioTrack()
      if (!extractedTrack) throw new Error('音频分离没有生成有效音轨')
      const extractedStart = Math.max(0, await extractedTrack.getFirstTimestamp())
      const extractedEnd = await extracted.computeDuration([extractedTrack])
      durationMs = Math.round((extractedEnd - extractedStart) * 1000)
    } finally {
      extracted.dispose()
    }
    if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error('音频分离没有生成有效内容')

    const videoInput = new Input({ source: new BlobSource(event.data.blob), formats: ALL_FORMATS })
    const videoTarget = new BufferTarget()
    try {
      const videoOutput = new Output({ format: webm ? new WebMOutputFormat() : new Mp4OutputFormat(), target: videoTarget })
      const videoConversion = await Conversion.init({
        input: videoInput,
        output: videoOutput,
        tracks: 'primary',
        audio: { discard: true },
        copy: { mode: 'forced', shiftTolerance: Infinity },
        trim: relativeStart > 0 || relativeEnd < sourceDuration
          ? { start: timelineStart + relativeStart, end: timelineStart + relativeEnd }
          : undefined,
        tags: {},
        showWarnings: false,
      })
      if (!videoConversion.isValid) {
        const cannotCopy = videoConversion.discardedTracks.some(track => track.reason === 'cannot_copy')
        throw new Error(cannotCopy ? `该视频编码无法复制到 ${webm ? 'WebM' : 'MP4'} 无声容器` : '当前平台暂不支持生成该视频的无声版本')
      }
      await videoConversion.execute()
    } finally {
      videoInput.dispose()
    }
    if (!videoTarget.buffer) throw new Error('没有生成无声视频')

    const response: ExtractAudioResponse = { audioBuffer: target.buffer, videoBuffer: videoTarget.buffer, videoMime, durationMs }
    self.postMessage(response, { transfer: [target.buffer, videoTarget.buffer] })
  } catch (error) {
    const response: ExtractAudioResponse = { error: error instanceof Error ? error.message : '音频分离失败' }
    self.postMessage(response)
  } finally {
    input.dispose()
  }
}
