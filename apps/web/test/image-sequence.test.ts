/**
 * [INPUT]: 使用画布命中、帧时长与序列画幅算法。
 * [OUTPUT]: 验证拖放拒绝原因、帧排序、裁剪坐标和循环播放。
 * [POS]: 图片序列纯逻辑回归。界面负责按语言解释原因。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { sequenceCanvasRatio, sequenceCanvasSize, sequencePanCrop, sequenceClips, sequenceFrameDuration, sequencePlaybackPosition, imageSequenceDropTarget, imageSequenceTargetReason, sortSequenceImages } from '../src/features/design-canvas/image-sequence.ts'

import { videoSequenceCanvas, videoSequenceCrop } from '@monkeyai/protocol'

const base = { x: 0, y: 0, width: 100, height: 100, zIndex: 0 }
const image = { ...base, id: 'image', type: 'image' as const, source: 'assets/images/frame.png' }
const target = { ...base, id: 'target', type: 'video' as const, empty: true }

test('sequence drops hit the frontmost video in the same scope, excluding dragged images', () => {
  const hit = (nodes: any[], ids = ['image'], groupId?: string) => imageSequenceDropTarget(nodes, ids, { x: 50, y: 50 }, groupId)?.id
  assert.equal(hit([target, image]), 'target')
  assert.equal(hit([target, image, { ...image, id: 'cover', zIndex: 2 }]), undefined)
  assert.equal(hit([target, image, { ...image, id: 'hidden', hidden: true, zIndex: 2 }]), 'target')
  assert.equal(hit([target, { ...image, empty: true }]), undefined)
  assert.equal(hit([target, image], ['missing']), undefined)
  assert.equal(hit([target, image], ['image', 'target']), undefined)
  assert.equal(hit([{ ...target, groupId: 'g' }, image]), undefined)
  assert.equal(hit([{ ...target, groupId: 'g' }, { ...image, groupId: 'g' }], ['image'], 'g'), 'target')
  assert.equal(hit([{ ...target, locked: true }, image]), 'target', '返回拒绝目标以显示原因，而非穿透它')
  assert.equal(imageSequenceTargetReason({ ...target, source: 'assets/videos/a.mp4' }, false), 'hasVideo')
  assert.equal(imageSequenceTargetReason(target, true), 'locked')
  const frame = { id: 'f', source: image.source, startMs: 0, durationMs: 100 }
  assert.equal(imageSequenceTargetReason({ ...target, clips: Array(120).fill(frame) }, false), 'full')
  assert.equal(imageSequenceTargetReason(target, false), undefined)
})

test('canvas images use spatial order, and edits close gaps without changing inputs', () => {
  const images = [{ ...image, id: 'bottom', y: 120 }, { ...image, id: 'right', x: 120 }, { ...image, id: 'left' }]
  assert.deepEqual(sortSequenceImages(images).map(item => item.id), ['left', 'right', 'bottom'])
  assert.equal(images[0]!.id, 'bottom')
  const clips = [{ id: 'b', source: image.source, startMs: 500, durationMs: 100 }, { id: 'a', source: image.source, startMs: 0, durationMs: 250 }]
  assert.deepEqual(sequenceClips(clips).map(clip => [clip.id, clip.startMs, clip.durationMs]), [['b', 0, 100], ['a', 100, 250]])
  assert.equal(clips[0]!.startMs, 500)
  assert.equal(sequenceFrameDuration(1000 / 12), 80)
  assert.equal(sequenceFrameDuration(1), 20)
  assert.equal(sequenceFrameDuration(60001), 60000)
})

test('output sizes and crop coordinates are independent of display geometry and stay within limits', () => {
  const canvas = videoSequenceCanvas({ width: 1600, height: 900 })
  assert.deepEqual(canvas, { width: 800, height: 450, fit: 'contain', positionX: .5, positionY: .5 })
  const square = sequenceCanvasRatio(canvas, 1)
  assert.deepEqual([square.width, square.height], [800, 800])
  assert.deepEqual(sequenceCanvasSize(square, 'width', 240, 4 / 3), { ...square, width: 240, height: 180 })
  assert.deepEqual(sequenceCanvasSize(square, 'height', 800, 16 / 9), { ...square, width: 800, height: 450 })
  const custom = sequenceCanvasSize(square, 'width', 900)
  assert.equal(custom.width, 800)
  assert.deepEqual(videoSequenceCrop(400, 200, { ...square, width: 100, height: 100, positionX: 1 }), { left: 200, top: 0, width: 200, height: 200 })
  assert.deepEqual(videoSequenceCrop(10000, 1, { ...square, positionX: 1 }), { left: 9999, top: 0, width: 1, height: 1 })
  assert.deepEqual(sequencePanCrop(square, { width: 400, height: 200 }, { width: 200, height: 200 }, 100, 100), { ...square, positionX: 0 })
  assert.deepEqual(sequencePanCrop(square, { width: 400, height: 200 }, { width: 200, height: 200 }, -1000, 0), { ...square, positionX: 1 })
  assert.equal(videoSequenceCanvas({ width: 999, height: 999, sequenceCanvas: custom }).width, 800)
})

test('preview looping uses Sharp total iterations, including a single play and infinite loops', () => {
  assert.deepEqual(sequencePlaybackPosition(1000, 1000, 1), { positionMs: 1000, ended: true })
  assert.deepEqual(sequencePlaybackPosition(2500, 1000, 3), { positionMs: 500, ended: false })
  assert.deepEqual(sequencePlaybackPosition(3000, 1000, 3), { positionMs: 1000, ended: true })
  assert.deepEqual(sequencePlaybackPosition(3000, 1000, 0), { positionMs: 0, ended: false })
})
