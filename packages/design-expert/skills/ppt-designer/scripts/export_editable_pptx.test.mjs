import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { preserveBrowserTextBounds } from './editable_export_core.mjs'

const script = fileURLToPath(new URL('./export_editable_pptx.mjs', import.meta.url))
const chrome = process.env.MONKEYAI_PPT_CHROMIUM ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined)

test('固定可编辑文本框尺寸，避免 Office 自动改写浏览器布局', () => {
  const entries = Array.from({ length: 4 }, (_, index) => `text${index} autoFit: true, wrap: !(style.whiteSpace === 'nowrap' || style.whiteSpace === 'pre'),`)
  const tableEngine = `const hSpacePt = hSpace * 0.75 * scale;
    const vSpacePt = vSpace * 0.75 * scale;
    const margin = [padding[0] * 72 + vSpacePt / 2, padding[1] * 72 + hSpacePt / 2, padding[2] * 72 + vSpacePt / 2, padding[3] * 72 + hSpacePt / 2,]`
  const patched = preserveBrowserTextBounds(`${entries.join('\n')}\n${tableEngine}`)
  assert.equal(patched.includes('autoFit: true,'), false)
  assert.equal(patched.split("autoFit: false, fit: 'shrink',").length - 1, 4)
  assert.equal(patched.split('data-ppt-nowrap').length - 1, 4)
  assert.match(patched, /Math\.min\(0\.99, padding\[3\] \+ hSpaceIn \/ 2\)/)
  assert.throws(() => preserveBrowserTextBounds('autoFit: true,'), /editable_export_text_layout_hook_unavailable/)
})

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

test('把跨行业常用图表导出为 Office 原生图表和工作簿', { skip: !chrome || spawnSync('unzip', ['-v']).status !== 0 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'pptx-native-charts-'))
  try {
    const artifact = join(root, 'slide')
    mkdirSync(artifact)
    const categorical = type => ({ type, title: type, alt: `${type} chart`, categories: ['Q1', 'Q2', 'Q3'], series: type === 'combo' ? [{ name: '收入', type: 'column', values: [12, 18, 24] }, { name: '增速', type: 'line', values: [8, 12, 10] }] : [{ name: '收入', values: [12, 18, 24] }] })
    const points = type => ({ type, title: type, alt: `${type} chart`, series: [{ name: '样本', points: [{ x: 1, y: 4, ...(type === 'bubble' ? { size: 10 } : {}) }, { x: 2, y: 7, ...(type === 'bubble' ? { size: 20 } : {}) }] }] })
    const types = ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter', 'bubble', 'radar', 'combo']
    const figures = types.map((type, index) => {
      const spec = ['scatter', 'bubble'].includes(type) ? points(type) : categorical(type)
      const left = 40 + (index % 5) * 372, top = 150 + Math.floor(index / 5) * 420
      return `<figure data-ppt-chart style="position:absolute;left:${left}px;top:${top}px;width:340px;height:360px"><script type="application/json" data-ppt-chart-spec>${JSON.stringify(spec)}</script><svg viewBox="0 0 100 100"><text x="5" y="50">${type}</text></svg></figure>`
    }).join('')
    writeFileSync(join(artifact, 'index.html'), `<!doctype html><style>body{margin:0}main{position:relative;width:1920px;height:1080px;background:#fff;font-family:Arial;color:#334155}</style><main data-ppt-slide><h1 style="position:absolute;left:40px;top:30px">原生图表测试</h1>${figures}</main>`)
    const manifest = join(root, 'manifest.json'), output = join(root, 'charts.pptx')
    writeFileSync(manifest, JSON.stringify({ workspace: root, slides: [{ slide_index: 1, artifact_path: artifact }] }))
    const result = spawnSync(process.execPath, [script, manifest, output], { encoding: 'utf8', env: { ...process.env, MONKEYAI_PPT_CHROMIUM: chrome } })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /"nativeCharts":10/)
    const entries = execFileSync('unzip', ['-Z1', output], { encoding: 'utf8' }).trim().split('\n')
    assert.equal(entries.filter(name => /^ppt\/charts\/chart\d+\.xml$/.test(name)).length, 10)
    assert.equal(entries.filter(name => /^ppt\/embeddings\/.+\.xlsx$/.test(name)).length, 10)
    const charts = entries.filter(name => /^ppt\/charts\/chart\d+\.xml$/.test(name)).map(name => execFileSync('unzip', ['-p', output, name], { encoding: 'utf8' })).join('\n')
    for (const tag of ['barChart', 'lineChart', 'areaChart', 'pieChart', 'doughnutChart', 'scatterChart', 'bubbleChart', 'radarChart']) assert.match(charts, new RegExp(`<c:${tag}>`), tag)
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
      writeFileSync(join(dir, 'index.html'), `<!doctype html><style>body{margin:0}main{position:relative;width:1920px;height:1080px;overflow:hidden;background:#fff}h1{position:absolute;left:120px;top:100px;font-size:80px}th,td{padding:0 20px}</style><main class="slide"><h1>第${index}页可编辑标题</h1><div style="position:absolute;left:40px;top:260px;width:70px;font-size:72px">02</div><table style="position:absolute;left:400px;top:300px;width:900px;border-collapse:collapse"><thead><tr><th>品牌</th><th>策略</th></tr></thead><tbody><tr><td>白象</td><td>五级关联</td></tr></tbody></table><img src="picture.png" onload="document.querySelector('h1').textContent='事件不应执行'" style="position:absolute;left:120px;top:400px;width:180px;height:180px"><p style="position:absolute;left:120px;top:1400px">裁剪区外文字不应导出</p><script>document.querySelector('h1').textContent='脚本不应执行'</script></main>`)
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
      assert.match(xml, /<a:t>02<\/a:t>/, '编号应保持为一个可编辑文本对象')
      for (const text of ['品牌', '策略', '白象', '五级关联']) assert.match(xml, new RegExp(`<a:t>${text}</a:t>`), `表格文字“${text}”不得丢失`)
      const tableMargins = [...xml.matchAll(/<a:tcPr marL="(\d+)"/g)].map(match => Number(match[1]))
      assert.ok(tableMargins.length > 0 && tableMargins.every(margin => margin <= 200_000), '20px 单元格内边距不得被误写成数英寸')
      assert.match(xml, /wrap="none"/, '浏览器中的单行文本不得由 Office 二次换行')
      assert.doesNotMatch(xml, /<a:spAutoFit\/>/, '文本框不得脱离浏览器测量边界自动伸缩')
      assert.match(xml, /<a:normAutofit\/>/, 'Office 字体度量导致溢出时应缩小文字而不是覆盖相邻内容')
      assert.doesNotMatch(xml, /裁剪区外文字不应导出/, '页面边界外的元素不得泄漏到 PPT 画布')
    }
    assert.ok(readFileSync(output).length > 1000)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
