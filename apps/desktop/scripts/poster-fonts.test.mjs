/**
 * [INPUT]: 海报字体声明解析与 unicode-range 覆盖判断模块。
 * [OUTPUT]: 验证字族解析、字符范围及字体失败后的关联诊断与清理。
 * [POS]: 字体 CSS 解析回归；不启动 Electron 或浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => require(id), module.exports, module)
  return module.exports
}

const { fontFaceCoversText, parsePosterFontFaces } = loadModule(join(desktop, 'poster-fonts.ts'))

test('poster font declarations keep quoted and unquoted families distinct from display labels', () => {
  const faces = parsePosterFontFaces(`
    @font-face{font-family:'ZCOOL KuaiLe';src:url('../assets/zcool-kuaile.ttf') format('truetype')}
    @font-face{font-family:MiSans VF;font-display:swap;src: url('MiSansVF.0.woff2') format('woff2');unicode-range:U+20,U+4e00-4e0b,U+ff0c;}
  `)
  assert.deepEqual(faces.map(face => face.family), ['ZCOOL KuaiLe', 'MiSans VF'])
  assert.deepEqual(faces.map(face => face.source), ['../assets/zcool-kuaile.ttf', 'MiSansVF.0.woff2'])
  assert.equal(faces[0].unicodeRange, undefined)
  assert.match(faces[1].css, /^@font-face\{/)
  assert.match(faces[1].unicodeRange, /U\+20/)
})

test('poster font unicode ranges decide which slices cover actual copy', () => {
  const [cjk, latin] = parsePosterFontFaces(`
    @font-face{font-family:'MiSans VF';src:url('a.woff2');unicode-range:U+4e00-4e0b,U+ff0c;}
    @font-face{font-family:'MiSans VF';src:url('b.woff2');unicode-range:U+20,U+41-5a;}
  `)
  assert.equal(fontFaceCoversText(cjk, '向上生长'), true)
  assert.equal(fontFaceCoversText(latin, '向上生长'), false)
  assert.equal(fontFaceCoversText(latin, 'GROW, UP'), true)
  assert.equal(fontFaceCoversText(latin, '向上 GROW'), true, '混合文本只需要任一字符命中该切片')
  assert.equal(fontFaceCoversText(cjk, 'ABC'), false)
})

test('malformed poster font declarations fail instead of silently dropping a family', () => {
  assert.throws(() => parsePosterFontFaces("@font-face{font-family:'Broken';font-display:swap}"), /缺少字族或资源路径/)
  assert.throws(() => parsePosterFontFaces('@font-face{src:url(broken.ttf)}'), /缺少字族或资源路径/)
})

for (const cleanupHangs of [false, true]) test('font cleanup is bounded without recording target text: ' + cleanupHangs, async () => {
  const { preparePosterFonts } = loadModule(join(desktop, 'poster-fonts.ts'))
  const { createPreviewTrace } = loadModule(join(desktop, '../../../../packages/capability-kit/src/preview-trace.ts'))
  const logs = []
  const { createPreviewTask } = loadModule(join(desktop, '../../../../packages/capability-kit/src/preview-task.ts'))
  const task = createPreviewTask(cleanupHangs ? 20 : 50_000)
  const baseTrace = createPreviewTrace('font-request', 'font-test', line => logs.push(JSON.parse(line.slice('[preview-trace] '.length))))
  const trace = { ...baseTrace, step: (stage, run) => baseTrace.step(stage, () => task.run(run)) }
  let scripts = 0, attached = false
  const error = new Error('private target text')
  const contents = {
    executeJavaScript: async () => ++scripts === 1 ? [{ id: '0', parent: '0', family: 'Test', text: 'private-copy', weight: '400', style: 'normal' }] : scripts === 3 && cleanupHangs ? new Promise(() => {}) : undefined,
    debugger: {
      isAttached: () => attached,
      attach: () => { attached = true },
      detach: () => { attached = false },
      sendCommand: async name => { if (name === 'DOM.getDocument') throw error; return {} },
    },
  }
  try { await assert.rejects(preparePosterFonts(contents, ['Test'], () => 'private-css', trace), value => cleanupHangs ? value.code === 'canvas_preview_timeout' : value === error) }
  finally { task.close(); trace.close() }
  assert.equal(scripts, 3, 'collect, install and cleanup scripts all ran')
  assert.equal(attached, false)
  assert.ok(logs.some(event => event.stage === 'fonts-dom-document' && event.status === 'error'))
  assert.ok(logs.some(event => event.stage === 'fonts-debugger-detach' && event.status === 'done'))
  assert.ok(logs.some(event => event.stage === 'fonts-cleanup' && event.status === (cleanupHangs ? 'error' : 'done')))
  assert.ok(!JSON.stringify(logs).includes('private'))
})
