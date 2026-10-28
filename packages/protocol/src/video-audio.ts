import type { MediaProjectTrack, VideoAudioTrack } from './design-canvas'

export const VIDEO_AUDIO_MAX_TRACKS = 8

/** 把原片时间上的附加音轨裁到片段区间，转为工程中可独立编辑的音频轨。 */
export function videoAudioProjectTracks(audio: VideoAudioTrack[], sourceStartMs: number, sourceEndMs: number, timelineStartMs: number, createId: () => string): MediaProjectTrack[] {
  return audio.flatMap(track => {
    const start = Math.max(track.startMs, sourceStartMs)
    const end = Math.min(track.startMs + track.sourceEndMs - track.sourceStartMs, sourceEndMs)
    if (end <= start) return []
    const sourceStart = track.sourceStartMs + start - track.startMs
    return [{ id: createId(), kind: 'audio' as const, name: track.title || '附加音轨', ...(track.muted === undefined ? {} : { muted: track.muted }), clips: [{ id: createId(), kind: 'audio' as const, source: track.source, title: track.title, startMs: timelineStartMs + start - sourceStartMs, durationMs: end - start, sourceStartMs: sourceStart, sourceEndMs: sourceStart + end - start, volume: track.volume }] }]
  })
}
