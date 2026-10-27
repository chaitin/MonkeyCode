import type { MediaProjectMediaClip } from '@monkeyai/protocol'
import { mediaProjectClipSourceTime } from './media-project-transitions'
import { drawVideoSubtitle, subtitleVisible } from './video-subtitles'
import { prepareMediaProjectFont } from './media-project-fonts'

export function prepareMediaProjectVideoSubtitles(clip: MediaProjectMediaClip): Promise<void[]> {
  return Promise.all((clip.subtitles ?? []).map(subtitle => prepareMediaProjectFont({ ...subtitle, textAlign: 'center', lineHeight: 1.25, letterSpacing: 0 }, subtitle.text)))
}

/** 使用原视频时间，避免裁剪、分割、移动或变速后字幕与画面错位。 */
export function drawMediaProjectVideoSubtitles(ctx: CanvasRenderingContext2D, clip: MediaProjectMediaClip, currentMs: number, width: number, height: number) {
  const sourceMs = mediaProjectClipSourceTime(clip, currentMs)
  for (const subtitle of clip.subtitles ?? []) if (subtitleVisible(subtitle, sourceMs)) drawVideoSubtitle(ctx, subtitle, width, height)
}
