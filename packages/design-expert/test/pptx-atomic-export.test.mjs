import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const chrome = process.env.MONKEYAI_PPT_CHROMIUM ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '')
const exporter = fileURLToPath(new URL('../skills/ppt-designer/scripts/export_editable_pptx.mjs', import.meta.url))
test('真实转换完成后写入失败，上一版 PPTX 不被覆盖且没有残留临时文件', {
  skip: process.platform === 'win32' || process.getuid?.() === 0 || !chrome || !existsSync(chrome),
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'pptx-atomic-'))
  try {
    const artifact = join(root, 'slide')
    mkdirSync(artifact)
    writeFileSync(join(artifact, 'index.html'), '<!doctype html><html><style>body{margin:0}main{width:1920px;height:1080px}h1{font:64px Arial}</style><body><main><h1>新版可编辑标题</h1></main></body></html>')
    const manifest = join(root, 'manifest.json')
    writeFileSync(manifest, JSON.stringify({ workspace: root, slides: [{ slide_index: 1, artifact_path: artifact }] }))
    const output = join(root, 'presentation.pptx')
    writeFileSync(output, '上一版完整文件')
    chmodSync(root, 0o555)
    const result = spawnSync(process.execPath, [exporter, manifest, output], { encoding: 'utf8', env: { ...process.env, MONKEYAI_PPT_CHROMIUM: chrome }, timeout: 60000 })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /EACCES|EPERM/, result.stderr)
    assert.equal(readFileSync(output, 'utf8'), '上一版完整文件')
    assert.equal(readdirSync(root).some(name => name.endsWith('.tmp')), false)
  } finally {
    chmodSync(root, 0o755)
    rmSync(root, { recursive: true, force: true })
  }
})
