/**
 * [INPUT]: 读取桌面十语词表、原文件标题和媒体容器签名。
 * [OUTPUT]: 验证分离产物的扩展名、创建语言、标题清理和导入长度限制。
 * [POS]: 文件名进入执行端前的回归，实际音视频由浏览器 Worker 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import assert from 'node:assert/strict'
import { detectVideoContainer } from '../src/features/design-canvas/media-container.ts'
import { extractedAudioName, silentVideoName } from '../src/features/design-canvas/audio-extraction.ts'

test('audio separation preserves MP4 and WebM container families', () => {
  assert.equal(detectVideoContainer(Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])), 'video/mp4')
  assert.equal(detectVideoContainer(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3])), 'video/webm')
  assert.equal(detectVideoContainer(Uint8Array.from([0x52, 0x49, 0x46, 0x46])), undefined)
  assert.equal(silentVideoName('产品.mp4', 'video/mp4'), '产品-无声.mp4')
  assert.equal(silentVideoName('产品.webm', 'video/webm'), '产品-无声.webm')
  assert.equal(extractedAudioName('产品.webm'), '产品-音频.wav')
})

test('分离产物保留混排标题、本地化类型和可导入的扩展名', async () => {
  for (const { value } of DESKTOP_LOCALES) {
    const { names } = (await import('../src/shared/i18n/locales/' + value + '.ts')).default.videoEdit.extraction
    const title = 'مشهد · Café:02.webm'
    assert.equal(extractedAudioName(title, names), 'مشهد · Café_02-' + names.audio + '.wav')
    assert.equal(silentVideoName(title, 'video/webm', names), 'مشهد · Café_02-' + names.silent + '.webm')
    assert.equal(silentVideoName('.mp4', 'video/mp4', names), names.video + '-' + names.silent + '.mp4')
    const long = extractedAudioName('🎞'.repeat(254), names)
    assert.ok(long.length <= 255)
    assert.doesNotMatch(long, /[\uD800-\uDFFF]/u)
    assert.ok(long.endsWith('-' + names.audio + '.wav'))
  }
})
