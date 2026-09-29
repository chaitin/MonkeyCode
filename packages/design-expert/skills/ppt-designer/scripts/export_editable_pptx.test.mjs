import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const script = fileURLToPath(new URL('./export_editable_pptx.mjs', import.meta.url))
const chrome = process.env.MONKEYAI_PPT_CHROMIUM ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined)

test('拒绝不连续页码及工作区外的 Artifact', () => {
  const root = mkdtempSync(join(tmpdir(), 'pptx-manifest-'))
  try {
    const artifact = join(root, 'slide')
    mkdirSync(artifact)
    writeFileSync(join(artifact, 'index.html'), '<h1>测试</h1>')
    const manifest = join(root, 'manifest.json')
    writeFileSync(manifest, JSON.stringify({ workspace: root, slides: [{ slide_index: 2, artifact_path: artifact }] }))
    const invalidOrder = spawnSync(process.execPath, [script, manifest, join(root, 'out.pptx')], { encoding: 'utf8' })
    assert.notEqual(invalidOrder.status, 0)
    assert.match(invalidOrder.stderr, /slide_indexes_must_be_contiguous/)
    writeFileSync(manifest, JSON.stringify({ workspace: root, slides: [{ slide_index: 1, artifact_path: tmpdir() }] }))
    const invalidArtifact = spawnSync(process.execPath, [script, manifest, join(root, 'out.pptx')], { encoding: 'utf8' })
    assert.notEqual(invalidArtifact.status, 0)
    assert.match(invalidArtifact.stderr, /artifact_outside_workspace/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('按 slide_index 导出原生文字和独立图片', { skip: !chrome || spawnSync('unzip', ['-v']).status !== 0 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'pptx-editable-'))
  try {
    const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII='
    const slides = [1, 2].map(index => {
      const dir = join(root, `slide${index}`)
      mkdirSync(dir)
      writeFileSync(join(dir, 'picture.png'), Buffer.from(tinyPng, 'base64'))
      writeFileSync(join(dir, 'index.html'), `<!doctype html><style>body{margin:0}main{width:1920px;height:1080px;background:#fff}h1{position:absolute;left:120px;top:100px;font-size:80px}</style><main class="slide"><h1>第${index}页可编辑标题</h1><img src="picture.png" onload="document.querySelector('h1').textContent='事件不应执行'" style="position:absolute;left:120px;top:400px;width:180px;height:180px"><script>document.querySelector('h1').textContent='脚本不应执行'</script></main>`)
      return { slide_index: index, artifact_path: dir }
    })
    const manifest = join(root, 'manifest.json'), output = join(root, 'presentation.pptx')
    writeFileSync(manifest, JSON.stringify({ workspace: root, slides }))
    const result = spawnSync(process.execPath, [script, manifest, output], { encoding: 'utf8', env: { ...process.env, MONKEYAI_PPT_CHROMIUM: chrome } })
    assert.equal(result.status, 0, result.stderr)
    for (const index of [1, 2]) {
      const xml = execFileSync('unzip', ['-p', output, `ppt/slides/slide${index}.xml`], { encoding: 'utf8' })
      assert.match(xml, new RegExp(`第${index}页可编辑标题`))
      assert.match(xml, /<p:sp>/, '文字应为原生形状，不是整页截图')
      assert.match(xml, /<p:pic>/, '素材应是独立图片对象')
    }
    assert.ok(readFileSync(output).length > 1000)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
