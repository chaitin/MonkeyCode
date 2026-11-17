/**
 * [INPUT]: 共享文件图标、真实类型分类与输入框附件句柄；图标与宿主使用替身。
 * [OUTPUT]: 验证附件按指定类别使用单色图标、不改文件树配色，图片图标保留执行设备预览来源。
 * [POS]: 附件分类与预览入口回归；不读取真实文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'
import { fixture } from './helpers/composer.ts'

test('成果与附件使用单色分类图标，默认文件树保持原图标和配色', () => {
  const names = ['File01Icon', 'FileCodeIcon', 'FileCogIcon', 'FileTextIcon', 'FileImageIcon', 'FileAudioIcon', 'FileVideoIcon', 'Pdf01Icon', 'FileSpreadsheetIcon', 'FileChartPieIcon', 'FileZipIcon', 'FileTerminalIcon', 'Doc01Icon', 'Xls01Icon', 'HtmlFile01Icon', 'DocumentCodeIcon', 'DocumentValidationIcon', 'Image02Icon', 'AudioWaveformIcon', 'AiVideo01Icon']
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': Object.fromEntries(names.map(name => [name, name])),
  })
  const { FileTypeIcon } = loader.load(loader.source('shared/FileTypeIcon.tsx')) as typeof import('../src/shared/FileTypeIcon')
  const examples = [
    ['report.pdf', 'Pdf01Icon'], ['brief.doc', 'Doc01Icon'], ['BRIEF.DOCX', 'Doc01Icon'],
    ['data.xls', 'Xls01Icon'], ['data.xlsx', 'Xls01Icon'], ['data.csv', 'Xls01Icon'],
    ['page.html', 'HtmlFile01Icon'], ['page.htm', 'HtmlFile01Icon'],
    ['app.tsx', 'DocumentCodeIcon'], ['config.json', 'DocumentCodeIcon'], ['run.sh', 'DocumentCodeIcon'],
    ['photo.png', 'Image02Icon'], ['logo.svg', 'Image02Icon'], ['voice.mp3', 'AudioWaveformIcon'],
    ['movie.mp4', 'AiVideo01Icon'], ['notes.md', 'DocumentValidationIcon'],
    ['archive.zip', 'DocumentValidationIcon'], ['unknown.bin', 'DocumentValidationIcon'],
  ]
  for (const [path, expected] of examples) {
    const icon = FileTypeIcon({ path, size: 24, variant: 'attachment' })
    assert.equal(icon.props.icon, expected, path)
    assert.equal(icon.props.style, undefined, path + ' 不得使用分类颜色')
    assert.equal(icon.props.size, 24)
  }
  const original = FileTypeIcon({ path: 'report.pdf' })
  assert.equal(original.props.icon, 'Pdf01Icon')
  assert.deepEqual(original.props.style, { color: 'var(--color-red-500)' })
  assert.equal(original.props.size, 15)
})

test('选中图片改用单色图标，但保留来源设备的点击预览入口', () => {
  const f = fixture(), composer = f.mount('image-icon')
  composer.inputs()
  const fileRef = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', sessionId: 'source', path: 'photo.png' }
  composer.props.ref.current.insertMessage('', [{ name: 'photo.png', uri: 'device-file:photo', fileRef }])
  composer.inputs()
  const image = composer.attachmentImages()[0]
  assert.equal(image.props.variant, 'chip')
  assert.deepEqual(image.props.source, { kind: 'workspace', sessionId: 'source', path: 'device-file:photo', fileRef })
  assert.equal(image.props.children.props.path, 'photo.png')
  assert.equal(image.props.children.props.variant, 'attachment')
})
