/**
 * [INPUT]: 依赖 mediabunny、源文件容器检测和调用方指定的剪辑区间。
 * [OUTPUT]: 向调用方传回 WAV 与同容器无声视频的字节、时长或分离失败原因码；保留底层异常详情。
 * [POS]: 画布分离任务的 Worker，在同一裁剪区间中分别写出声音和画面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, WavOutputFormat, WebMOutputFormat } from 'mediabunny'
import { detectVideoContainer } from './media-container'
import type { AudioExtractionResponse } from './audio-extraction'

interface ExtractAudioRequest {
  blob: Blob
  startSeconds?: number
  endSeconds?: number
}

self.onmessage = async (event: MessageEvent<ExtractAudioRequest>) => {
  const input = new Input({ source: new BlobSource(event.data.blob), formats: ALL_FORMATS })
  let stage = 'canvas_extract_read'
  try {
    const videoMime = detectVideoContainer(new Uint8Array(await event.data.blob.slice(0, 12).arrayBuffer()))
    if (!videoMime) throw new Error('canvas_extract_format')
    const webm = videoMime === 'video/webm'

    const audioTrack = await input.getPrimaryAudioTrack()
    if (!audioTrack) throw new Error('canvas_extract_no_audio')

    const videoTrack = await input.getPrimaryVideoTrack()
    if (!videoTrack) throw new Error('canvas_extract_no_video')
    const trackStarts = await Promise.all([audioTrack.getFirstTimestamp(), videoTrack.getFirstTimestamp()])
    const timelineStart = Math.max(0, Math.min(...trackStarts))
    const audioEnd = await input.getDurationFromMetadata([audioTrack]) ?? await input.computeDuration([audioTrack])
    const sourceDuration = audioEnd - timelineStart
    const relativeStart = Math.max(0, event.data.startSeconds ?? 0)
    const relativeEnd = Math.min(sourceDuration, event.data.endSeconds ?? sourceDuration)
    if (!Number.isFinite(relativeStart) || !Number.isFinite(relativeEnd) || relativeEnd <= relativeStart) throw new Error('canvas_extract_range')

    stage = 'canvas_extract_wav'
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
      throw new Error(undecodable ? 'canvas_extract_decoder' : 'canvas_extract_wav')
    }

    await conversion.execute()
    if (!target.buffer?.byteLength) throw new Error('canvas_extract_no_samples')

    stage = 'canvas_extract_no_samples'
    const extracted = new Input({ source: new BlobSource(new Blob([target.buffer])), formats: ALL_FORMATS })
    let durationMs = 0
    try {
      const extractedTrack = await extracted.getPrimaryAudioTrack()
      if (!extractedTrack) throw new Error('canvas_extract_no_samples')
      const extractedStart = Math.max(0, await extractedTrack.getFirstTimestamp())
      const extractedEnd = await extracted.computeDuration([extractedTrack])
      durationMs = Math.round((extractedEnd - extractedStart) * 1000)
    } finally {
      extracted.dispose()
    }
    if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error('canvas_extract_no_samples')

    stage = 'canvas_extract_silent'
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
        if (cannotCopy) throw new Error(webm ? 'canvas_extract_copy_webm' : 'canvas_extract_copy_mp4')
        throw new Error('canvas_extract_silent')
      }
      await videoConversion.execute()
    } finally {
      videoInput.dispose()
    }
    if (!videoTarget.buffer?.byteLength) throw new Error('canvas_extract_silent')

    const response: AudioExtractionResponse = { audioBuffer: target.buffer, videoBuffer: videoTarget.buffer, videoMime, durationMs }
    self.postMessage(response, { transfer: [target.buffer, videoTarget.buffer] })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const response: AudioExtractionResponse = detail.startsWith('canvas_extract_') ? { error: detail } : { error: stage, detail }
    self.postMessage(response)
  } finally {
    input.dispose()
  }
}
