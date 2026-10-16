import type { MediaProjectMediaClip } from '@monkeyai/protocol'
import { mediaProjectPlaybackRate, mediaProjectSpeedData } from './media-project-speed'
import { waitForMediaProjectTask } from './media-project-abort'

export const needsMediaProjectAudioRetime = (clip: MediaProjectMediaClip) => (clip.speed ?? 1) !== 1 || Boolean(clip.reversed || clip.speedRamp?.keyframes.length || clip.speedRamp?.freezeFrames.length)

/** WebAudio 不提供保音高的离线变速，复用本地 FFmpeg atempo；非保音高则使用原生播放率。 */
export async function scheduleMediaProjectRetimedAudio(context: OfflineAudioContext, destination: AudioNode, blob: Blob, clip: MediaProjectMediaClip, prepared: { trimmed: boolean; reversed: boolean; retimedSpeed?: number }, signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('导出已取消', 'AbortError')
  const wait = <T>(task: Promise<T>) => waitForMediaProjectTask(task, signal)
  const data = mediaProjectSpeedData(clip), duration = clip.durationMs / 1000, start = clip.startMs / 1000
  const pitchCorrect = data.pitchCorrection
  let decoded: AudioBuffer
  if (prepared.retimedSpeed) {
    const buffer = await wait(context.decodeAudioData(await wait(blob.arrayBuffer())))
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(destination); source.start(start, 0, Math.min(duration, source.buffer.duration))
    return
  }
  if (pitchCorrect) {
    const { timeStretch } = await wait(import('./media-project-ffmpeg'))
    const stretched = await wait(timeStretch(blob, clip, prepared.trimmed))
    decoded = await wait(context.decodeAudioData(await wait(stretched.arrayBuffer())))
    if (data.freezeFrames.length) {
      const expanded = context.createBuffer(decoded.numberOfChannels, Math.ceil(duration * decoded.sampleRate), decoded.sampleRate)
      const freezes = [...data.freezeFrames].sort((a, b) => a.startTime - b.startTime)
      let cursor = 0, removed = 0
      const copy = (end: number) => {
        const from = Math.max(0, Math.round((cursor - removed) * decoded.sampleRate)), to = Math.min(decoded.length, Math.round((end - removed) * decoded.sampleRate)), at = Math.round(cursor * decoded.sampleRate)
        if (to > from && at < expanded.length) for (let channel = 0; channel < decoded.numberOfChannels; channel++) expanded.getChannelData(channel).set(decoded.getChannelData(channel).subarray(from, from + Math.min(to - from, expanded.length - at)), at)
      }
      for (const freeze of freezes) { copy(Math.min(duration, freeze.startTime)); cursor = Math.min(duration, freeze.startTime + freeze.duration); removed += freeze.duration }
      copy(duration)
      decoded = expanded
    }
    const source = context.createBufferSource()
    source.buffer = decoded; source.connect(destination)
    source.start(start, 0, Math.min(duration, decoded.duration))
    return
  }
  decoded = await wait(context.decodeAudioData(await wait(blob.arrayBuffer())))
  const source = context.createBufferSource(), freezeGain = context.createGain()
  source.buffer = decoded; source.connect(freezeGain).connect(destination)
  const offset = prepared.trimmed ? 0 : (clip.sourceStartMs ?? 0) / 1000
  for (let time = 0; time < duration; time += .01) source.playbackRate.setValueAtTime(mediaProjectPlaybackRate(clip, clip.startMs + time * 1000), start + time)
  for (const freeze of data.freezeFrames) {
    freezeGain.gain.setValueAtTime(0, start + freeze.startTime)
    freezeGain.gain.setValueAtTime(1, start + freeze.startTime + freeze.duration)
    source.playbackRate.setValueAtTime(0, start + freeze.startTime)
    source.playbackRate.setValueAtTime(mediaProjectPlaybackRate(clip, clip.startMs + (freeze.startTime + freeze.duration) * 1000), start + freeze.startTime + freeze.duration)
  }
  source.start(start, offset, Math.min(data.originalDuration, Math.max(0, decoded.duration - offset)))
  source.stop(start + duration)
}
