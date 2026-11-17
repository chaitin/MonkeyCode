/**
 * [INPUT]: 依赖共享 composer 夹具，驱动真实输入框的粘贴回调与宿主附件边界。
 * [OUTPUT]: 验证多格式剪贴板优先保留文本，纯图片与复制文件仍进入附件通道，Escape 优先取消拖入。
 * [POS]: 输入框文件传入回归；原生文本插入由浏览器执行，本测试检查事件是否放行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, tick } from './helpers/composer.ts'

test('Office text takes priority over image and PDF representations in every composer surface', async () => {
  const data = {
    'text/plain': '项目\t进度\n剪贴板修复\t进行中',
    'text/html': '<table><tr><td>项目</td><td>进度</td></tr><tr><td>剪贴板修复</td><td>进行中</td></tr></table>',
    'text/rtf': '{\\rtf1 Office content}',
  }
  for (const platform of ['darwin', 'win32', 'web']) {
    for (const surface of [{}, { newSession: true }, { appearance: 'canvas' }]) {
      const f = fixture({ platform })
      if (platform === 'web') f.hostKind('browser')
      const composer = f.mount('office', surface)
      composer.text('已有草稿')
      const files = [{ name: 'image.png', type: 'image/png' }, { name: 'content.pdf', type: 'application/pdf' }]
      assert.equal(composer.paste(files, data).prevented, false, '交还浏览器插入文本并保留选区和撤销')
      await tick()
      assert.deepEqual(f.pastes, [])
      assert.deepEqual(composer.filenames(), [])
      assert.deepEqual(f.notifications, [])
      assert.equal(composer.input().props.value, '已有草稿', '附件回调不能提前改写草稿')
    }
  }
})

test('plain text wins without HTML, including whitespace copied for indentation', () => {
  for (const text of ['普通文本', '0', ' ', '\t\n']) {
    const f = fixture()
    const composer = f.mount('plain-text')
    assert.equal(composer.paste([{ name: 'image.png', type: 'image/png' }], { 'text/plain': text }).prevented, false)
    assert.deepEqual(f.pastes, [])
    assert.deepEqual(composer.filenames(), [])
  }
})

test('text paste stays native while uploads are unavailable or another attachment is pending', async () => {
  const f = fixture()
  const composer = f.mount('paste-availability')
  const files = [{ name: 'image.png', type: 'image/png' }]
  const data = { 'text/plain': '可编辑文本' }
  f.uploads(false)
  assert.equal(composer.paste(files, data).prevented, false)
  assert.deepEqual(f.notifications, [])
  f.uploads(true)
  let finish!: (files: unknown[]) => void
  f.pasteResolver(() => new Promise(resolve => { finish = resolve }))
  assert.equal(composer.paste(files).prevented, true)
  assert.equal(composer.paste(files, data).prevented, false)
  assert.equal(f.pastes.length, 1)
  finish([{ name: 'image.png', uri: 'file:///temp/image.png' }])
  await tick()
  assert.deepEqual(composer.filenames(), ['image.png'])
  assert.deepEqual(f.notifications, [])
})

test('screenshots and copied files still become attachments when plain text is empty', async () => {
  const formats: Record<string, string>[] = [{}, { 'text/plain': '' }, { 'text/plain': '', 'text/html': '<img src="file:///temp/image.png">' }]
  for (const data of formats) {
    const f = fixture()
    const composer = f.mount('image-only')
    const files = [{ name: 'image.png', type: 'image/png' }, { name: 'report.docx' }]
    f.files([{ name: 'image.png', uri: 'file:///temp/image.png' }, { name: 'report.docx', uri: 'file:///report.docx' }])
    assert.equal(composer.paste(files, data).prevented, true)
    await tick()
    assert.deepEqual(f.pastes, [files])
    assert.deepEqual(composer.filenames(), ['image.png', 'report.docx'])
  }
})

test('Escape cancels a file drag before stopping the task, even before the next render', async () => {
  let cancelled = 0
  const composer = fixture().mount('cancel-drag', { running: true, onCancel: async () => { cancelled++ } })
  const input = composer.input()
  composer.drag('onDragEnter')
  const event = { key: 'Escape', nativeEvent: {}, currentTarget: { selectionStart: 0, selectionEnd: 0 }, prevented: false, preventDefault() { this.prevented = true } }
  input.props.onKeyDown(event)
  assert.equal(event.prevented, true)
  assert.equal(composer.dragging(), undefined)
  assert.equal(cancelled, 0)
  assert.equal(composer.key({ key: 'Escape' }), true)
  await tick()
  assert.equal(cancelled, 1)
})
